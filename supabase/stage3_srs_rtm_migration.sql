-- ============================================================================
-- CorridorX Stage 3 SRS RTM Migration (Additive & Idempotent)
-- ============================================================================
-- Implements full SRS v0.2 compliance for REQ-01 through REQ-20:
--   - REQ-01: Online/fresh-GPS ambulance discovery & preferred selection
--   - REQ-03: Optional patient/requester name & guest/auth policy tracking
--   - REQ-05/06/14: Route distance/ETA persistence & custom hospital registration
--   - REQ-07/15/16: Segment-based route-corridor projection, dynamic intersection
--     listing, multi-ambulance alert isolation & 120s automatic alert expiry
--   - REQ-08: Server-computed trip summary (distance, phase durations, alerts)
--   - REQ-11: Full lifecycle timestamps & states
--
-- Safe to run on top of stage2_schema.sql + Stage 2 patches.
-- Run manually in Supabase Dashboard -> SQL Editor.
-- ============================================================================

BEGIN;

-- 1. Schema extensions
ALTER TABLE public.emergency_requests
  ALTER COLUMN requester_name DROP NOT NULL;

ALTER TABLE public.emergency_requests
  ADD COLUMN IF NOT EXISTS requester_user_id uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS preferred_ambulance_id uuid REFERENCES public.ambulances(id),
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS en_route_to_pickup_at timestamptz,
  ADD COLUMN IF NOT EXISTS route_distance_m double precision,
  ADD COLUMN IF NOT EXISTS route_duration_s double precision,
  ADD COLUMN IF NOT EXISTS last_dispatch_event text;

ALTER TABLE public.intersection_alerts
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- 2. Helper: segment-based projection onto LineString GeoJSON
-- Returns (distance_m, progress_index, segment_bearing)
CREATE OR REPLACE FUNCTION public.project_point_onto_route(
  p_lat double precision,
  p_lng double precision,
  p_route_geojson jsonb
)
RETURNS TABLE (
  distance_m double precision,
  progress_index double precision,
  segment_bearing double precision
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_coords jsonb;
  v_n integer;
  v_i integer;
  v_lat_a double precision;
  v_lng_a double precision;
  v_lat_b double precision;
  v_lng_b double precision;
  v_cos_lat double precision;
  v_m_lat constant double precision := 111320.0;
  v_m_lng double precision;
  v_ax double precision;
  v_ay double precision;
  v_bx double precision;
  v_by double precision;
  v_dx double precision;
  v_dy double precision;
  v_len_sq double precision;
  v_t double precision;
  v_px double precision;
  v_py double precision;
  v_d double precision;
  v_best_d double precision := 1e9;
  v_best_prog double precision := 0;
  v_best_bearing double precision := 0;
  v_bearing double precision;
BEGIN
  IF p_lat IS NULL OR p_lng IS NULL OR p_route_geojson IS NULL
     OR p_route_geojson->>'type' <> 'LineString'
     OR jsonb_typeof(p_route_geojson->'coordinates') <> 'array' THEN
    RETURN;
  END IF;

  v_coords := p_route_geojson->'coordinates';
  v_n := jsonb_array_length(v_coords);
  IF v_n < 2 THEN
    RETURN;
  END IF;

  v_cos_lat := cos(radians(p_lat));
  v_m_lng := 111320.0 * v_cos_lat;

  FOR v_i IN 0..(v_n - 2) LOOP
    v_lng_a := (v_coords->v_i->>0)::double precision;
    v_lat_a := (v_coords->v_i->>1)::double precision;
    v_lng_b := (v_coords->(v_i + 1)->>0)::double precision;
    v_lat_b := (v_coords->(v_i + 1)->>1)::double precision;

    v_ax := (v_lng_a - p_lng) * v_m_lng;
    v_ay := (v_lat_a - p_lat) * v_m_lat;
    v_bx := (v_lng_b - p_lng) * v_m_lng;
    v_by := (v_lat_b - p_lat) * v_m_lat;

    v_dx := v_bx - v_ax;
    v_dy := v_by - v_ay;
    v_len_sq := v_dx * v_dx + v_dy * v_dy;

    IF v_len_sq > 0 THEN
      v_t := GREATEST(0.0, LEAST(1.0, -(v_ax * v_dx + v_ay * v_dy) / v_len_sq));
    ELSE
      v_t := 0.0;
    END IF;

    v_px := v_ax + v_t * v_dx;
    v_py := v_ay + v_t * v_dy;
    v_d := sqrt(v_px * v_px + v_py * v_py);

    IF v_d < v_best_d THEN
      v_best_d := v_d;
      v_best_prog := v_i + v_t;
      v_bearing := degrees(atan2(
        sin(radians(v_lng_b - v_lng_a)) * cos(radians(v_lat_b)),
        cos(radians(v_lat_a)) * sin(radians(v_lat_b)) -
        sin(radians(v_lat_a)) * cos(radians(v_lat_b)) * cos(radians(v_lng_b - v_lng_a))
      ));
      v_best_bearing := mod((v_bearing + 360)::numeric, 360)::double precision;
    END IF;
  END LOOP;

  distance_m := v_best_d;
  progress_index := v_best_prog;
  segment_bearing := v_best_bearing;
  RETURN NEXT;
END;
$$;

-- 3. REQ-01: Discover online, suitable ambulances with fresh valid GPS
CREATE OR REPLACE FUNCTION public.list_available_ambulances(
  p_latitude double precision,
  p_longitude double precision,
  p_emergency_type text DEFAULT 'Other'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_prefer_als boolean;
  v_result jsonb;
BEGIN
  IF p_latitude IS NULL OR p_longitude IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  v_prefer_als := p_emergency_type IN (
    'Cardiac Arrest', 'Severe Trauma / Accident', 'Unconscious / Stroke', 'Breathing Difficulty'
  );

  WITH candidates AS (
    SELECT
      a.id,
      a.vehicle_number,
      a.category,
      a.latitude,
      a.longitude,
      a.location_updated_at,
      ROUND(EXTRACT(EPOCH FROM (now() - a.location_updated_at))::numeric, 1) AS gps_age_seconds,
      ROUND((6371000 * 2 * asin(sqrt(
        power(sin(radians((a.latitude - p_latitude) / 2)), 2) +
        cos(radians(p_latitude)) * cos(radians(a.latitude)) *
        power(sin(radians((a.longitude - p_longitude) / 2)), 2)
      )))::numeric, 1) AS distance_m,
      (NOT v_prefer_als OR a.category = 'ALS') AS is_suitable
    FROM public.ambulances a
    WHERE a.status = 'online'
      AND a.driver_user_id IS NOT NULL
      AND a.latitude IS NOT NULL
      AND a.longitude IS NOT NULL
      AND a.location_updated_at > now() - interval '30 seconds'
      AND (a.location_accuracy_m IS NULL OR a.location_accuracy_m <= 50)
    ORDER BY
      CASE WHEN v_prefer_als AND a.category = 'ALS' THEN 0 ELSE 1 END ASC,
      distance_m ASC
  ),
  ranked AS (
    SELECT *,
      ROW_NUMBER() OVER () AS rn
    FROM candidates
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id,
    'vehicle_number', vehicle_number,
    'category', category,
    'latitude', latitude,
    'longitude', longitude,
    'location_updated_at', location_updated_at,
    'gps_age_seconds', gps_age_seconds,
    'distance_m', distance_m,
    'is_suitable', is_suitable,
    'is_recommended', (rn = 1)
  )), '[]'::jsonb)
  INTO v_result
  FROM ranked;

  RETURN v_result;
END;
$$;

-- 4. REQ-01 & REQ-04: Dispatch preferring requester selection if still eligible
CREATE OR REPLACE FUNCTION public.dispatch_next_ambulance(p_request_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_req public.emergency_requests%ROWTYPE;
  v_amb_id uuid;
  v_prefer_als boolean;
BEGIN
  SELECT * INTO v_req
  FROM public.emergency_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_req.status IN (
    'accepted', 'en_route_to_pickup', 'pickup_confirmed',
    'hospital_selection', 'en_route_to_hospital', 'completed', 'cancelled', 'expired'
  ) THEN
    RETURN NULL;
  END IF;

  -- Try requester's explicitly selected ambulance first if still online & fresh
  IF v_req.preferred_ambulance_id IS NOT NULL
     AND NOT (v_req.preferred_ambulance_id = ANY(v_req.rejected_ambulance_ids)) THEN
    SELECT a.id INTO v_amb_id
    FROM public.ambulances a
    WHERE a.id = v_req.preferred_ambulance_id
      AND a.status = 'online'
      AND a.driver_user_id IS NOT NULL
      AND a.latitude IS NOT NULL
      AND a.longitude IS NOT NULL
      AND a.location_updated_at > now() - interval '30 seconds'
      AND (a.location_accuracy_m IS NULL OR a.location_accuracy_m <= 50)
    FOR UPDATE OF a SKIP LOCKED;
  END IF;

  -- Otherwise pick nearest suitable online & fresh ambulance
  IF v_amb_id IS NULL THEN
    v_prefer_als := v_req.emergency_type IN (
      'Cardiac Arrest', 'Severe Trauma / Accident', 'Unconscious / Stroke', 'Breathing Difficulty'
    );

    SELECT a.id INTO v_amb_id
    FROM public.ambulances a
    WHERE a.status = 'online'
      AND a.driver_user_id IS NOT NULL
      AND a.latitude IS NOT NULL
      AND a.longitude IS NOT NULL
      AND a.location_updated_at > now() - interval '30 seconds'
      AND (a.location_accuracy_m IS NULL OR a.location_accuracy_m <= 50)
      AND a.id <> ALL(v_req.rejected_ambulance_ids)
    ORDER BY
      CASE WHEN v_prefer_als AND a.category = 'ALS' THEN 0 ELSE 1 END ASC,
      (2 * 6371 * asin(sqrt(
        power(sin(radians((a.latitude - v_req.pickup_latitude) / 2)), 2) +
        cos(radians(v_req.pickup_latitude)) * cos(radians(a.latitude)) *
        power(sin(radians((a.longitude - v_req.pickup_longitude) / 2)), 2)
      ))) ASC
    LIMIT 1
    FOR UPDATE OF a SKIP LOCKED;
  END IF;

  IF v_amb_id IS NULL THEN
    UPDATE public.emergency_requests
    SET status = 'searching',
        ambulance_id = NULL,
        dispatch_expires_at = NULL,
        last_dispatch_event = COALESCE(last_dispatch_event, 'no_ambulance')
    WHERE id = p_request_id;
    RETURN NULL;
  END IF;

  UPDATE public.ambulances SET status = 'busy' WHERE id = v_amb_id;

  UPDATE public.emergency_requests
  SET ambulance_id = v_amb_id,
      status = 'request_sent',
      dispatch_expires_at = now() + interval '30 seconds',
      last_dispatch_event = 'request_sent'
  WHERE id = p_request_id;

  RETURN v_amb_id;
END;
$$;

-- 5. REQ-03: Create request with optional patient name & optional preferred ambulance
DROP FUNCTION IF EXISTS public.create_emergency_request(text, text, text, integer, double precision, double precision);
CREATE OR REPLACE FUNCTION public.create_emergency_request(
  p_requester_name text DEFAULT NULL,
  p_requester_contact text DEFAULT NULL,
  p_emergency_type text DEFAULT NULL,
  p_victim_count integer DEFAULT 1,
  p_pickup_latitude double precision DEFAULT NULL,
  p_pickup_longitude double precision DEFAULT NULL,
  p_preferred_ambulance_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_raw_token text;
  v_token_hash text;
  v_req_id uuid;
  v_clean_name text;
BEGIN
  v_clean_name := NULLIF(trim(COALESCE(p_requester_name, '')), '');

  IF p_emergency_type IS NULL OR p_emergency_type NOT IN (
    'Cardiac Arrest', 'Severe Trauma / Accident', 'Unconscious / Stroke',
    'Breathing Difficulty', 'Minor Injury', 'Maternity / Transfer', 'Other'
  ) THEN
    RAISE EXCEPTION 'Invalid emergency_type';
  END IF;
  IF p_victim_count IS NULL OR p_victim_count < 1 OR p_victim_count > 50 THEN
    RAISE EXCEPTION 'Invalid victim_count (must be between 1 and 50)';
  END IF;
  IF p_pickup_latitude IS NULL OR p_pickup_latitude < -90 OR p_pickup_latitude > 90
     OR p_pickup_longitude IS NULL OR p_pickup_longitude < -180 OR p_pickup_longitude > 180 THEN
    RAISE EXCEPTION 'Invalid pickup coordinates';
  END IF;
  IF p_requester_contact IS NULL OR length(trim(p_requester_contact)) < 5 THEN
    RAISE EXCEPTION 'Valid requester_contact required';
  END IF;

  v_raw_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := encode(extensions.digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.emergency_requests (
    requester_name, requester_contact, emergency_type, victim_count,
    pickup_latitude, pickup_longitude, status, access_token_hash,
    preferred_ambulance_id, requester_user_id, last_dispatch_event
  ) VALUES (
    v_clean_name, trim(p_requester_contact), p_emergency_type, p_victim_count,
    p_pickup_latitude, p_pickup_longitude, 'searching', v_token_hash,
    p_preferred_ambulance_id, auth.uid(), 'request_created'
  )
  RETURNING id INTO v_req_id;

  PERFORM public.dispatch_next_ambulance(v_req_id);
  RETURN jsonb_build_object('id', v_req_id, 'access_token', v_raw_token);
END;
$$;

-- 6. REQ-06/11: Include route distance, ETA, and lifecycle timestamps in get_requester_trip
CREATE OR REPLACE FUNCTION public.get_requester_trip(p_request_id uuid, p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_token_hash text;
  v_req public.emergency_requests%ROWTYPE;
  v_amb jsonb;
BEGIN
  IF p_token IS NULL OR length(p_token) = 0 THEN
    RAISE EXCEPTION 'Access token required';
  END IF;
  v_token_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');

  SELECT * INTO v_req FROM public.emergency_requests
  WHERE id = p_request_id AND access_token_hash IS NOT NULL AND access_token_hash = v_token_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found or invalid token';
  END IF;

  IF v_req.ambulance_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'id', a.id, 'driver_name', a.driver_name, 'vehicle_number', a.vehicle_number,
      'category', a.category, 'latitude', a.latitude, 'longitude', a.longitude,
      'heading', a.heading, 'location_accuracy_m', a.location_accuracy_m,
      'location_updated_at', a.location_updated_at
    ) INTO v_amb FROM public.ambulances a WHERE a.id = v_req.ambulance_id;
  END IF;

  RETURN jsonb_build_object(
    'id', v_req.id,
    'status', v_req.status,
    'last_dispatch_event', v_req.last_dispatch_event,
    'requester_name', v_req.requester_name,
    'emergency_type', v_req.emergency_type,
    'victim_count', v_req.victim_count,
    'pickup_latitude', v_req.pickup_latitude,
    'pickup_longitude', v_req.pickup_longitude,
    'hospital_name', v_req.hospital_name,
    'hospital_latitude', v_req.hospital_latitude,
    'hospital_longitude', v_req.hospital_longitude,
    'route_geojson', v_req.route_geojson,
    'route_distance_m', v_req.route_distance_m,
    'route_duration_s', v_req.route_duration_s,
    'trip_summary', v_req.trip_summary,
    'dispatch_expires_at', v_req.dispatch_expires_at,
    'created_at', v_req.created_at,
    'accepted_at', v_req.accepted_at,
    'en_route_to_pickup_at', v_req.en_route_to_pickup_at,
    'pickup_confirmed_at', v_req.pickup_confirmed_at,
    'completed_at', v_req.completed_at,
    'ambulance', v_amb
  );
END;
$$;

-- 7. Driver request view & lifecycle RPCs
CREATE OR REPLACE FUNCTION public.get_driver_assigned_request()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
  v_req public.emergency_requests%ROWTYPE;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req FROM public.emergency_requests
  WHERE ambulance_id = v_amb_id
    AND status IN ('request_sent', 'accepted', 'en_route_to_pickup', 'pickup_confirmed', 'hospital_selection', 'en_route_to_hospital')
  ORDER BY created_at DESC LIMIT 1;

  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'id', v_req.id,
    'status', v_req.status,
    'requester_name', v_req.requester_name,
    'requester_contact', v_req.requester_contact,
    'emergency_type', v_req.emergency_type,
    'victim_count', v_req.victim_count,
    'pickup_latitude', v_req.pickup_latitude,
    'pickup_longitude', v_req.pickup_longitude,
    'hospital_id', v_req.hospital_id,
    'hospital_name', v_req.hospital_name,
    'hospital_latitude', v_req.hospital_latitude,
    'hospital_longitude', v_req.hospital_longitude,
    'route_geojson', v_req.route_geojson,
    'route_distance_m', v_req.route_distance_m,
    'route_duration_s', v_req.route_duration_s,
    'dispatch_expires_at', v_req.dispatch_expires_at,
    'created_at', v_req.created_at,
    'accepted_at', v_req.accepted_at,
    'en_route_to_pickup_at', v_req.en_route_to_pickup_at,
    'pickup_confirmed_at', v_req.pickup_confirmed_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_emergency_request(p_request_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
  v_req public.emergency_requests%ROWTYPE;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req FROM public.emergency_requests WHERE id = p_request_id AND ambulance_id = v_amb_id FOR UPDATE;
  IF NOT FOUND OR v_req.status <> 'request_sent' OR v_req.dispatch_expires_at <= now() THEN
    RETURN false;
  END IF;

  UPDATE public.emergency_requests
  SET status = 'accepted',
      accepted_at = now(),
      dispatch_expires_at = NULL,
      last_dispatch_event = 'accepted'
  WHERE id = p_request_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_emergency_request(p_request_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
  v_req public.emergency_requests%ROWTYPE;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req FROM public.emergency_requests WHERE id = p_request_id AND ambulance_id = v_amb_id FOR UPDATE;
  IF NOT FOUND OR v_req.status <> 'request_sent' THEN RETURN false; END IF;

  UPDATE public.ambulances SET status = 'online' WHERE id = v_amb_id;
  UPDATE public.emergency_requests
  SET rejected_ambulance_ids = array_append(rejected_ambulance_ids, v_amb_id),
      ambulance_id = NULL,
      last_dispatch_event = 'rejected'
  WHERE id = p_request_id;
  PERFORM public.dispatch_next_ambulance(p_request_id);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.advance_dispatch_if_expired(p_request_id uuid, p_token text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_token_hash text;
  v_req public.emergency_requests%ROWTYPE;
BEGIN
  v_token_hash := encode(extensions.digest(p_token, 'sha256'), 'hex');
  SELECT * INTO v_req FROM public.emergency_requests
  WHERE id = p_request_id AND access_token_hash IS NOT NULL AND access_token_hash = v_token_hash
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found or invalid token'; END IF;

  IF v_req.status = 'request_sent' AND v_req.dispatch_expires_at <= now() THEN
    IF v_req.ambulance_id IS NOT NULL THEN
      UPDATE public.ambulances SET status = 'online' WHERE id = v_req.ambulance_id;
    END IF;
    UPDATE public.emergency_requests
    SET rejected_ambulance_ids = CASE
          WHEN v_req.ambulance_id IS NOT NULL THEN array_append(rejected_ambulance_ids, v_req.ambulance_id)
          ELSE rejected_ambulance_ids
        END,
        ambulance_id = NULL,
        last_dispatch_event = 'timeout_reassigned'
    WHERE id = p_request_id;
    PERFORM public.dispatch_next_ambulance(p_request_id);
  ELSIF v_req.status = 'searching' AND v_req.created_at <= now() - interval '5 minutes' THEN
    UPDATE public.emergency_requests
    SET status = 'expired', last_dispatch_event = 'expired'
    WHERE id = p_request_id;
  END IF;

  SELECT status INTO v_req.status FROM public.emergency_requests WHERE id = p_request_id;
  RETURN v_req.status;
END;
$$;

DROP FUNCTION IF EXISTS public.set_request_route(uuid, jsonb);
CREATE OR REPLACE FUNCTION public.set_request_route(
  p_request_id uuid,
  p_route_geojson jsonb,
  p_distance_m double precision DEFAULT NULL,
  p_duration_s double precision DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  IF p_route_geojson IS NULL
     OR p_route_geojson->>'type' <> 'LineString'
     OR jsonb_typeof(p_route_geojson->'coordinates') <> 'array'
     OR jsonb_array_length(p_route_geojson->'coordinates') < 2 THEN
    RAISE EXCEPTION 'Invalid route_geojson: must be a LineString with at least 2 coordinates';
  END IF;

  UPDATE public.emergency_requests
  SET route_geojson = p_route_geojson,
      route_distance_m = COALESCE(p_distance_m, route_distance_m),
      route_duration_s = COALESCE(p_duration_s, route_duration_s),
      status = CASE WHEN status = 'accepted' THEN 'en_route_to_pickup' ELSE status END,
      en_route_to_pickup_at = CASE WHEN status = 'accepted' THEN COALESCE(en_route_to_pickup_at, now()) ELSE en_route_to_pickup_at END
  WHERE id = p_request_id AND ambulance_id = v_amb_id
    AND status IN ('accepted', 'en_route_to_pickup', 'en_route_to_hospital');
  RETURN FOUND;
END;
$$;

DROP FUNCTION IF EXISTS public.select_hospital(uuid, uuid, jsonb);
CREATE OR REPLACE FUNCTION public.select_hospital(
  p_request_id uuid,
  p_hospital_id uuid,
  p_route_geojson jsonb DEFAULT NULL,
  p_distance_m double precision DEFAULT NULL,
  p_duration_s double precision DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
  v_hosp public.hospitals%ROWTYPE;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_hosp FROM public.hospitals WHERE id = p_hospital_id AND is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Hospital not found or inactive'; END IF;

  IF p_route_geojson IS NOT NULL AND (
    p_route_geojson->>'type' <> 'LineString'
    OR jsonb_typeof(p_route_geojson->'coordinates') <> 'array'
    OR jsonb_array_length(p_route_geojson->'coordinates') < 2
  ) THEN
    RAISE EXCEPTION 'Invalid route_geojson: must be a LineString with at least 2 coordinates';
  END IF;

  UPDATE public.emergency_requests
  SET hospital_id = v_hosp.id,
      hospital_name = v_hosp.name,
      hospital_latitude = v_hosp.latitude,
      hospital_longitude = v_hosp.longitude,
      route_geojson = COALESCE(p_route_geojson, route_geojson),
      route_distance_m = COALESCE(p_distance_m, route_distance_m),
      route_duration_s = COALESCE(p_duration_s, route_duration_s),
      status = 'en_route_to_hospital'
  WHERE id = p_request_id AND ambulance_id = v_amb_id AND status IN ('pickup_confirmed', 'hospital_selection');
  RETURN FOUND;
END;
$$;

-- REQ-05/14/20: Allow authenticated driver to register a custom hospital found via search
CREATE OR REPLACE FUNCTION public.register_custom_hospital(
  p_name text,
  p_address text,
  p_latitude double precision,
  p_longitude double precision
)
RETURNS public.hospitals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
  v_hosp public.hospitals%ROWTYPE;
  v_clean_name text;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  v_clean_name := trim(COALESCE(p_name, ''));
  IF length(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'Hospital name required';
  END IF;
  IF p_latitude IS NULL OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude IS NULL OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Invalid hospital coordinates';
  END IF;

  INSERT INTO public.hospitals (name, address, latitude, longitude, coordinate_source, is_active)
  VALUES (v_clean_name, NULLIF(trim(COALESCE(p_address, '')), ''), p_latitude, p_longitude, 'custom_search', true)
  ON CONFLICT (name) DO UPDATE
    SET is_active = true
  RETURNING * INTO v_hosp;

  RETURN v_hosp;
END;
$$;

-- 8. REQ-08: Server-computed Trip Summary on complete_trip
DROP FUNCTION IF EXISTS public.complete_trip(uuid, jsonb);
CREATE OR REPLACE FUNCTION public.complete_trip(
  p_request_id uuid,
  p_trip_summary jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
  v_req public.emergency_requests%ROWTYPE;
  v_now timestamptz := now();
  v_total_dist_m double precision := 0;
  v_gps_count integer := 0;
  v_prev_lat double precision := NULL;
  v_prev_lng double precision := NULL;
  v_pt record;
  v_alerts jsonb;
  v_alerts_count integer := 0;
  v_summary jsonb;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req
  FROM public.emergency_requests
  WHERE id = p_request_id AND ambulance_id = v_amb_id AND status = 'en_route_to_hospital'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  -- Sum GPS path distance for this request
  FOR v_pt IN
    SELECT latitude, longitude
    FROM public.gps_logs
    WHERE request_id = p_request_id
    ORDER BY recorded_at ASC, id ASC
  LOOP
    v_gps_count := v_gps_count + 1;
    IF v_prev_lat IS NOT NULL AND v_prev_lng IS NOT NULL THEN
      v_total_dist_m := v_total_dist_m + (6371000 * 2 * asin(sqrt(
        power(sin(radians((v_pt.latitude - v_prev_lat) / 2)), 2) +
        cos(radians(v_prev_lat)) * cos(radians(v_pt.latitude)) *
        power(sin(radians((v_pt.longitude - v_prev_lng) / 2)), 2)
      )));
    END IF;
    v_prev_lat := v_pt.latitude;
    v_prev_lng := v_pt.longitude;
  END LOOP;

  -- Clear any remaining active intersection alerts first
  UPDATE public.intersection_alerts
  SET status = 'cleared', cleared_at = v_now
  WHERE request_id = p_request_id AND status = 'active';

  -- Collect reliable intersection alert records
  SELECT
    COUNT(*),
    COALESCE(jsonb_agg(jsonb_build_object(
      'intersection_id', ia.intersection_id,
      'intersection_name', i.name,
      'device_code', i.device_code,
      'approach_direction', ia.approach_direction,
      'status', ia.status,
      'triggered_at', ia.triggered_at,
      'cleared_at', ia.cleared_at
    ) ORDER BY ia.triggered_at ASC), '[]'::jsonb)
  INTO v_alerts_count, v_alerts
  FROM public.intersection_alerts ia
  JOIN public.intersections i ON i.id = ia.intersection_id
  WHERE ia.request_id = p_request_id;

  v_summary := jsonb_build_object(
    'total_distance_m', ROUND(v_total_dist_m::numeric, 1),
    'time_to_pickup_s', CASE
      WHEN v_req.pickup_confirmed_at IS NOT NULL
      THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_req.pickup_confirmed_at - v_req.created_at))::numeric))
      ELSE NULL
    END,
    'pickup_to_hospital_s', CASE
      WHEN v_req.pickup_confirmed_at IS NOT NULL
      THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_now - v_req.pickup_confirmed_at))::numeric))
      ELSE NULL
    END,
    'total_duration_s', GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_now - v_req.created_at))::numeric)),
    'hospital_name', v_req.hospital_name,
    'gps_points_count', v_gps_count,
    'alerts_triggered_count', v_alerts_count,
    'intersections_encountered', v_alerts,
    'timestamps', jsonb_build_object(
      'created_at', v_req.created_at,
      'accepted_at', v_req.accepted_at,
      'en_route_to_pickup_at', v_req.en_route_to_pickup_at,
      'pickup_confirmed_at', v_req.pickup_confirmed_at,
      'completed_at', v_now
    )
  ) || COALESCE(p_trip_summary, '{}'::jsonb);

  UPDATE public.emergency_requests
  SET status = 'completed',
      completed_at = v_now,
      trip_summary = v_summary
  WHERE id = p_request_id;

  UPDATE public.ambulances SET status = 'online' WHERE id = v_amb_id;
  PERFORM public.dispatch_searching_requests();

  RETURN jsonb_build_object('ok', true, 'trip_summary', v_summary);
END;
$$;

-- 9. REQ-07/15/16: Segment-based trigger_intersection_alert & 120s auto-expiry
CREATE OR REPLACE FUNCTION public.trigger_intersection_alert(
  p_request_id uuid,
  p_intersection_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb public.ambulances%ROWTYPE;
  v_req public.emergency_requests%ROWTYPE;
  v_int public.intersections%ROWTYPE;
  v_dist_m double precision;
  v_amb_dist double precision;
  v_amb_prog double precision;
  v_amb_bearing double precision;
  v_int_dist double precision;
  v_int_prog double precision;
  v_int_bearing double precision;
  v_bearing_diff double precision;
  v_dir text;
BEGIN
  -- Auto-expire any stale active alerts first
  UPDATE public.intersection_alerts
  SET status = 'expired', cleared_at = now()
  WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= now();

  SELECT * INTO v_amb FROM public.ambulances WHERE driver_user_id = auth.uid() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req FROM public.emergency_requests
  WHERE id = p_request_id AND ambulance_id = v_amb.id
  FOR UPDATE;
  IF NOT FOUND OR v_req.status NOT IN ('accepted', 'en_route_to_pickup', 'en_route_to_hospital') THEN
    RETURN false;
  END IF;

  -- Reject stale or inaccurate GPS (>= 10s old or > 50m accuracy)
  IF v_amb.latitude IS NULL OR v_amb.longitude IS NULL
     OR v_amb.location_updated_at IS NULL
     OR v_amb.location_updated_at <= now() - interval '10 seconds'
     OR v_amb.location_accuracy_m IS NULL
     OR v_amb.location_accuracy_m > 50 THEN
    RETURN false;
  END IF;

  IF v_req.route_geojson IS NULL OR v_req.route_geojson->>'type' <> 'LineString' THEN
    RETURN false;
  END IF;

  SELECT * INTO v_int FROM public.intersections WHERE id = p_intersection_id;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Check <= 200m straight-line trigger radius
  v_dist_m := 6371000 * 2 * asin(sqrt(
    power(sin(radians((v_int.latitude - v_amb.latitude) / 2)), 2) +
    cos(radians(v_amb.latitude)) * cos(radians(v_int.latitude)) *
    power(sin(radians((v_int.longitude - v_amb.longitude) / 2)), 2)
  ));
  IF v_dist_m > 200 THEN RETURN false; END IF;

  -- Segment-based projection onto route
  SELECT p.distance_m, p.progress_index, p.segment_bearing
  INTO v_amb_dist, v_amb_prog, v_amb_bearing
  FROM public.project_point_onto_route(v_amb.latitude, v_amb.longitude, v_req.route_geojson) p;

  SELECT p.distance_m, p.progress_index, p.segment_bearing
  INTO v_int_dist, v_int_prog, v_int_bearing
  FROM public.project_point_onto_route(v_int.latitude, v_int.longitude, v_req.route_geojson) p;

  IF v_amb_dist IS NULL OR v_int_dist IS NULL THEN
    RETURN false;
  END IF;

  -- Intersection must lie within 35m of route corridor, ambulance within 50m, and intersection ahead
  IF v_int_dist > 35 OR v_amb_dist > 50 OR v_int_prog < v_amb_prog THEN
    RETURN false;
  END IF;

  -- Check 45-degree heading tolerance against route segment bearing
  IF v_amb.heading IS NOT NULL THEN
    v_bearing_diff := abs(v_amb.heading - v_int_bearing);
    IF v_bearing_diff > 180 THEN v_bearing_diff := 360 - v_bearing_diff; END IF;
    IF v_bearing_diff > 45 THEN RETURN false; END IF;
  END IF;

  v_dir := CASE
    WHEN v_int_bearing >= 315 OR v_int_bearing < 45 THEN 'Northbound'
    WHEN v_int_bearing >= 45 AND v_int_bearing < 135 THEN 'Eastbound'
    WHEN v_int_bearing >= 135 AND v_int_bearing < 225 THEN 'Southbound'
    ELSE 'Westbound'
  END;

  INSERT INTO public.intersection_alerts (
    request_id, ambulance_id, intersection_id, approach_direction, status, expires_at
  )
  VALUES (
    p_request_id, v_amb.id, p_intersection_id, v_dir, 'active', now() + interval '120 seconds'
  )
  ON CONFLICT (intersection_id, ambulance_id, request_id) WHERE status = 'active'
  DO UPDATE SET
    approach_direction = EXCLUDED.approach_direction,
    expires_at = now() + interval '120 seconds';

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_intersection_alert(
  p_request_id uuid,
  p_intersection_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb public.ambulances%ROWTYPE;
  v_req public.emergency_requests%ROWTYPE;
  v_int public.intersections%ROWTYPE;
  v_dist_m double precision;
  v_amb_prog double precision;
  v_int_prog double precision;
BEGIN
  SELECT * INTO v_amb FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req FROM public.emergency_requests WHERE id = p_request_id AND ambulance_id = v_amb.id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_req.status NOT IN ('accepted', 'en_route_to_pickup', 'en_route_to_hospital') THEN
    UPDATE public.intersection_alerts SET status = 'cleared', cleared_at = now()
    WHERE request_id = p_request_id AND ambulance_id = v_amb.id AND intersection_id = p_intersection_id AND status = 'active';
    RETURN FOUND;
  END IF;

  SELECT * INTO v_int FROM public.intersections WHERE id = p_intersection_id;
  IF NOT FOUND
     OR v_amb.latitude IS NULL OR v_amb.longitude IS NULL
     OR v_amb.location_updated_at IS NULL
     OR v_amb.location_updated_at <= now() - interval '10 seconds'
     OR v_amb.location_accuracy_m IS NULL
     OR v_amb.location_accuracy_m > 50 THEN
    RETURN false;
  END IF;

  v_dist_m := 6371000 * 2 * asin(sqrt(
    power(sin(radians((v_int.latitude - v_amb.latitude) / 2)), 2) +
    cos(radians(v_amb.latitude)) * cos(radians(v_int.latitude)) *
    power(sin(radians((v_int.longitude - v_amb.longitude) / 2)), 2)
  ));
  IF v_dist_m <= 30 THEN RETURN false; END IF;

  IF v_req.route_geojson IS NOT NULL AND v_req.route_geojson->>'type' = 'LineString' THEN
    SELECT p.progress_index INTO v_amb_prog FROM public.project_point_onto_route(v_amb.latitude, v_amb.longitude, v_req.route_geojson) p;
    SELECT p.progress_index INTO v_int_prog FROM public.project_point_onto_route(v_int.latitude, v_int.longitude, v_req.route_geojson) p;
    IF v_amb_prog IS NOT NULL AND v_int_prog IS NOT NULL AND v_amb_prog <= v_int_prog THEN
      RETURN false;
    END IF;
  END IF;

  UPDATE public.intersection_alerts
  SET status = 'cleared', cleared_at = now()
  WHERE request_id = p_request_id AND ambulance_id = v_amb.id
    AND intersection_id = p_intersection_id AND status = 'active';
  RETURN FOUND;
END;
$$;

-- 10. REQ-15/20: Dynamic intersection device directory (no device_user_id exposed)
CREATE OR REPLACE FUNCTION public.list_intersection_devices()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', i.id,
    'device_code', i.device_code,
    'name', i.name,
    'latitude', i.latitude,
    'longitude', i.longitude
  ) ORDER BY i.device_code ASC), '[]'::jsonb)
  FROM public.intersections i;
$$;

-- 11. REQ-13/16: Intersection device reads active alerts with ambulance label (zero patient data)
CREATE OR REPLACE FUNCTION public.get_intersection_active_alerts(p_intersection_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_owned boolean;
  v_result jsonb;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.intersections
    WHERE id = p_intersection_id AND device_user_id = auth.uid()
  ) INTO v_owned;

  IF NOT v_owned THEN
    RAISE EXCEPTION 'Unauthorized intersection device';
  END IF;

  -- Expire stale alerts automatically on read
  UPDATE public.intersection_alerts
  SET status = 'expired', cleared_at = now()
  WHERE intersection_id = p_intersection_id
    AND status = 'active'
    AND expires_at IS NOT NULL
    AND expires_at <= now();

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', ia.id,
    'ambulance_id', ia.ambulance_id,
    'vehicle_number', a.vehicle_number,
    'ambulance_category', a.category,
    'approach_direction', ia.approach_direction,
    'status', ia.status,
    'triggered_at', ia.triggered_at,
    'expires_at', ia.expires_at
  ) ORDER BY ia.triggered_at ASC), '[]'::jsonb)
  INTO v_result
  FROM public.intersection_alerts ia
  JOIN public.ambulances a ON a.id = ia.ambulance_id
  WHERE ia.intersection_id = p_intersection_id
    AND ia.status = 'active';

  RETURN v_result;
END;
$$;

-- Allow authenticated driver to cancel/clear their own ongoing trip
CREATE OR REPLACE FUNCTION public.cancel_driver_trip(p_request_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
BEGIN
  SELECT id INTO v_amb_id FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  UPDATE public.emergency_requests
  SET status = 'cancelled', dispatch_expires_at = NULL
  WHERE id = p_request_id
    AND ambulance_id = v_amb_id
    AND status NOT IN ('completed', 'cancelled', 'expired');

  UPDATE public.intersection_alerts
  SET status = 'cleared', cleared_at = now()
  WHERE request_id = p_request_id AND status = 'active';

  UPDATE public.ambulances SET status = 'online' WHERE id = v_amb_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_driver_trip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_driver_trip(uuid) TO authenticated;

-- 12. Grants
REVOKE ALL ON FUNCTION public.project_point_onto_route(double precision, double precision, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_available_ambulances(double precision, double precision, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_emergency_request(text, text, text, integer, double precision, double precision, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_request_route(uuid, jsonb, double precision, double precision) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.select_hospital(uuid, uuid, jsonb, double precision, double precision) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_custom_hospital(text, text, double precision, double precision) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_trip(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_intersection_devices() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_intersection_active_alerts(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.list_available_ambulances(double precision, double precision, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_emergency_request(text, text, text, integer, double precision, double precision, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_request_route(uuid, jsonb, double precision, double precision) TO authenticated;
GRANT EXECUTE ON FUNCTION public.select_hospital(uuid, uuid, jsonb, double precision, double precision) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_custom_hospital(text, text, double precision, double precision) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_trip(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_intersection_devices() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_intersection_active_alerts(uuid) TO authenticated;

-- Ensure table-level SELECT grants exist for authenticated roles
GRANT SELECT ON TABLE public.intersections TO authenticated;
GRANT SELECT ON TABLE public.intersection_alerts TO authenticated;
GRANT SELECT ON TABLE public.hospitals TO anon, authenticated;

-- Ensure drivers can read all active intersections (for route-aware highlighting)
-- while intersection devices remain scoped by device_user_id
DROP POLICY IF EXISTS "Drivers read all intersections" ON public.intersections;
CREATE POLICY "Drivers read all intersections"
  ON public.intersections
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.ambulances a WHERE a.driver_user_id = auth.uid())
    OR device_user_id = auth.uid()
  );

-- 13. Seed additional verified Pune hospitals so Top-5 road distance selection has >= 5 choices
INSERT INTO public.hospitals (name, address, latitude, longitude, coordinate_source)
VALUES
  ('Mai Mangeshkar Hospital', 'Warje, Pune', 18.4865, 73.8065, 'approx_map'),
  ('Sahyadri Super Speciality Hospital, Deccan', 'Plot 30-C, Erandwane, Karve Road, Pune', 18.5110, 73.8352, 'approx_map'),
  ('Bharati Hospital, Katraj', 'Dhankawadi, Pune-Satara Road, Pune', 18.4576, 73.8548, 'approx_map'),
  ('Sancheti Hospital, Shivajinagar', '16 Shivajinagar, Pune', 18.5299, 73.8529, 'approx_map'),
  ('Noble Hospital, Hadapsar', '153 Magarpatta City Road, Hadapsar, Pune', 18.5048, 73.9268, 'approx_map')
ON CONFLICT (name) DO NOTHING;

COMMIT;
