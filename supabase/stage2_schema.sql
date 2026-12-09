-- ============================================================================
-- CorridorX Stage 2 Additive Database Migration
-- ============================================================================
-- Preserves all existing tables, records, IDs, foreign keys, and Stage 1
-- test intersections (MMCOE Karvenagar Junction, Warje Bridge Junction).
--
-- DEPLOYMENT NOTE (Unattended 30s Timeout):
-- This migration creates `sweep_expired_dispatches()` for `service_role`.
-- Unattended background execution requires a separate deployment step:
--   1. Deploy the `dispatch-timeout-worker` Supabase Edge Function.
--   2. Configure `pg_cron` + `pg_net` (with Vault `CRON_SECRET`) to invoke
--      the Edge Function on a 1-minute schedule.
--   3. Schedule `cleanup_old_gps_logs()` (via `pg_cron` or Edge Function)
--      hourly to enforce 24-hour `gps_logs` retention.
--
-- ROLLBACK WARNING:
-- If stage2_rollback.sql is executed later, the following Stage 2 data will
-- be permanently lost:
--   1. All rows in `hospitals` and `gps_logs`.
--   2. Stage 2 columns added to `ambulances`, `emergency_requests`,
--      `intersections`, and `intersection_alerts`.
--   3. Stage 2 RPCs, indexes, and RLS policies.
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Preflight check: abort if any existing intersection_alerts have NULL FKs
DO $$
DECLARE
  v_null_count integer;
BEGIN
  SELECT COUNT(*) INTO v_null_count
  FROM public.intersection_alerts
  WHERE request_id IS NULL
     OR ambulance_id IS NULL
     OR intersection_id IS NULL;

  IF v_null_count > 0 THEN
    RAISE EXCEPTION 'Preflight failed: % row(s) in public.intersection_alerts have NULL request_id, ambulance_id, or intersection_id.', v_null_count;
  END IF;
END $$;

-- 2. Drop permissive Stage 1 Demo access policies
DROP POLICY IF EXISTS "Demo access ambulances" ON public.ambulances;
DROP POLICY IF EXISTS "Demo access requests" ON public.emergency_requests;
DROP POLICY IF EXISTS "Demo access alerts" ON public.intersection_alerts;
DROP POLICY IF EXISTS "Demo access intersections" ON public.intersections;

-- 3. Create hospitals table (before emergency_requests.hospital_id FK)
CREATE TABLE IF NOT EXISTS public.hospitals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  address text,
  latitude double precision NOT NULL,
  longitude double precision NOT NULL,
  coordinate_source text NOT NULL DEFAULT 'approx_map',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Extend ambulances
ALTER TABLE public.ambulances
  ADD COLUMN IF NOT EXISTS driver_user_id uuid UNIQUE REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'BLS',
  ADD COLUMN IF NOT EXISTS heading double precision,
  ADD COLUMN IF NOT EXISTS location_accuracy_m double precision;

CREATE INDEX IF NOT EXISTS idx_ambulances_dispatch
  ON public.ambulances (status, location_updated_at);

-- 5. Extend emergency_requests
ALTER TABLE public.emergency_requests
  ADD COLUMN IF NOT EXISTS requester_contact text,
  ADD COLUMN IF NOT EXISTS access_token_hash text,
  ADD COLUMN IF NOT EXISTS rejected_ambulance_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS dispatch_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS pickup_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS hospital_id uuid REFERENCES public.hospitals(id),
  ADD COLUMN IF NOT EXISTS route_geojson jsonb,
  ADD COLUMN IF NOT EXISTS trip_summary jsonb;

-- Preflight check: abort if any non-terminal emergency_requests have NULL access_token_hash
DO $$
DECLARE
  v_open_count integer;
BEGIN
  SELECT COUNT(*) INTO v_open_count
  FROM public.emergency_requests
  WHERE access_token_hash IS NULL
    AND status NOT IN ('completed', 'cancelled', 'expired');

  IF v_open_count > 0 THEN
    RAISE EXCEPTION 'Preflight failed: % non-terminal row(s) in public.emergency_requests have NULL access_token_hash. Resolve or close them before running Stage 2 migration.', v_open_count;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_requests_token_hash'
  ) THEN
    ALTER TABLE public.emergency_requests
      ADD CONSTRAINT chk_requests_token_hash
      CHECK (access_token_hash IS NOT NULL OR status IN ('completed', 'cancelled', 'expired'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_requests_active_dispatch
  ON public.emergency_requests (status, dispatch_expires_at);

-- 6. Extend intersections
ALTER TABLE public.intersections
  ADD COLUMN IF NOT EXISTS device_user_id uuid UNIQUE REFERENCES auth.users(id);

-- 7. Extend intersection_alerts & enforce NULL-safe active-alert uniqueness
ALTER TABLE public.intersection_alerts
  ADD COLUMN IF NOT EXISTS approach_direction text;

ALTER TABLE public.intersection_alerts
  ALTER COLUMN request_id SET NOT NULL,
  ALTER COLUMN ambulance_id SET NOT NULL,
  ALTER COLUMN intersection_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_alert
  ON public.intersection_alerts (intersection_id, ambulance_id, request_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_alerts_intersection_active
  ON public.intersection_alerts (intersection_id, status);

-- 8. Create gps_logs table (24-hour retention)
CREATE TABLE IF NOT EXISTS public.gps_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ambulance_id uuid NOT NULL REFERENCES public.ambulances(id),
  request_id uuid REFERENCES public.emergency_requests(id),
  latitude double precision NOT NULL,
  longitude double precision NOT NULL,
  heading double precision,
  accuracy_m double precision,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gps_logs_retention
  ON public.gps_logs (recorded_at);

-- 9. Enable RLS & idempotent read-only SELECT policies
ALTER TABLE public.ambulances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emergency_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intersections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.intersection_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hospitals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gps_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Driver read own ambulance" ON public.ambulances;
CREATE POLICY "Driver read own ambulance"
  ON public.ambulances FOR SELECT TO authenticated
  USING (driver_user_id = auth.uid());

-- Emergency requests: no direct SELECT for drivers (prevents exposing access_token_hash);
-- drivers read assigned requests via get_driver_assigned_request() RPC.
DROP POLICY IF EXISTS "Driver read assigned requests" ON public.emergency_requests;

DROP POLICY IF EXISTS "Public read intersections" ON public.intersections;
CREATE POLICY "Public read intersections"
  ON public.intersections FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Device read own intersection alerts" ON public.intersection_alerts;
CREATE POLICY "Device read own intersection alerts"
  ON public.intersection_alerts FOR SELECT TO authenticated
  USING (intersection_id IN (SELECT id FROM public.intersections WHERE device_user_id = auth.uid()));

DROP POLICY IF EXISTS "Public read hospitals" ON public.hospitals;
CREATE POLICY "Public read hospitals"
  ON public.hospitals FOR SELECT TO anon, authenticated
  USING (is_active = true);

-- 10. Hardened SECURITY DEFINER RPCs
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

  IF NOT FOUND OR v_req.status IN ('accepted', 'en_route_to_pickup', 'pickup_confirmed', 'hospital_selection', 'en_route_to_hospital', 'completed', 'cancelled', 'expired') THEN
    RETURN NULL;
  END IF;

  v_prefer_als := v_req.emergency_type IN ('Cardiac Arrest', 'Severe Trauma / Accident', 'Unconscious / Stroke', 'Breathing Difficulty');

  SELECT a.id INTO v_amb_id
  FROM public.ambulances a
  WHERE a.status = 'online'
    AND a.driver_user_id IS NOT NULL
    AND a.latitude IS NOT NULL
    AND a.longitude IS NOT NULL
    AND a.location_updated_at > now() - interval '30 seconds'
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

  IF v_amb_id IS NULL THEN
    UPDATE public.emergency_requests
    SET status = 'searching', ambulance_id = NULL, dispatch_expires_at = NULL
    WHERE id = p_request_id;
    RETURN NULL;
  END IF;

  UPDATE public.ambulances SET status = 'busy' WHERE id = v_amb_id;

  UPDATE public.emergency_requests
  SET ambulance_id = v_amb_id,
      status = 'request_sent',
      dispatch_expires_at = now() + interval '30 seconds'
  WHERE id = p_request_id;

  RETURN v_amb_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.dispatch_searching_requests()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_count integer := 0;
  v_rec record;
BEGIN
  FOR v_rec IN
    SELECT id FROM public.emergency_requests
    WHERE status = 'searching'
      AND created_at > now() - interval '5 minutes'
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
  LOOP
    IF public.dispatch_next_ambulance(v_rec.id) IS NOT NULL THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_emergency_request(
  p_requester_name text,
  p_requester_contact text,
  p_emergency_type text,
  p_victim_count integer,
  p_pickup_latitude double precision,
  p_pickup_longitude double precision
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
BEGIN
  IF p_requester_name IS NULL OR length(trim(p_requester_name)) = 0 THEN
    RAISE EXCEPTION 'Valid requester_name required';
  END IF;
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
    pickup_latitude, pickup_longitude, status, access_token_hash
  ) VALUES (
    p_requester_name, p_requester_contact, p_emergency_type, COALESCE(p_victim_count, 1),
    p_pickup_latitude, p_pickup_longitude, 'searching', v_token_hash
  )
  RETURNING id INTO v_req_id;

  PERFORM public.dispatch_next_ambulance(v_req_id);
  RETURN jsonb_build_object('id', v_req_id, 'access_token', v_raw_token);
END;
$$;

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
      'heading', a.heading, 'location_updated_at', a.location_updated_at
    ) INTO v_amb FROM public.ambulances a WHERE a.id = v_req.ambulance_id;
  END IF;

  RETURN jsonb_build_object(
    'id', v_req.id, 'status', v_req.status, 'emergency_type', v_req.emergency_type,
    'victim_count', v_req.victim_count, 'pickup_latitude', v_req.pickup_latitude,
    'pickup_longitude', v_req.pickup_longitude, 'hospital_name', v_req.hospital_name,
    'hospital_latitude', v_req.hospital_latitude, 'hospital_longitude', v_req.hospital_longitude,
    'route_geojson', v_req.route_geojson, 'trip_summary', v_req.trip_summary,
    'dispatch_expires_at', v_req.dispatch_expires_at, 'created_at', v_req.created_at,
    'completed_at', v_req.completed_at, 'ambulance', v_amb
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_requester_trip(p_request_id uuid, p_token text)
RETURNS boolean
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
  IF v_req.status NOT IN ('searching', 'request_sent', 'accepted', 'en_route_to_pickup')
     OR v_req.pickup_confirmed_at IS NOT NULL THEN
    RETURN false;
  END IF;

  UPDATE public.emergency_requests SET status = 'cancelled', dispatch_expires_at = NULL WHERE id = p_request_id;
  UPDATE public.intersection_alerts SET status = 'cleared', cleared_at = now() WHERE request_id = p_request_id AND status = 'active';
  IF v_req.ambulance_id IS NOT NULL THEN
    PERFORM 1 FROM public.ambulances WHERE id = v_req.ambulance_id FOR UPDATE;
    UPDATE public.ambulances SET status = 'online' WHERE id = v_req.ambulance_id;
    PERFORM public.dispatch_searching_requests();
  END IF;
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
        ambulance_id = NULL
    WHERE id = p_request_id;
    PERFORM public.dispatch_next_ambulance(p_request_id);
  END IF;

  SELECT status INTO v_req.status FROM public.emergency_requests WHERE id = p_request_id;
  RETURN v_req.status;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_driver_status(p_status text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('online', 'offline') THEN RAISE EXCEPTION 'Invalid status'; END IF;
  UPDATE public.ambulances SET status = p_status WHERE driver_user_id = auth.uid() AND status <> 'busy' RETURNING id INTO v_amb_id;
  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized or ambulance currently busy'; END IF;
  IF p_status = 'online' THEN PERFORM public.dispatch_searching_requests(); END IF;
  RETURN p_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_driver_location(
  p_latitude double precision,
  p_longitude double precision,
  p_heading double precision DEFAULT NULL,
  p_accuracy_m double precision DEFAULT NULL,
  p_request_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_amb_id uuid;
BEGIN
  IF p_latitude IS NULL OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude IS NULL OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Invalid GPS coordinates';
  END IF;
  IF p_heading IS NOT NULL AND (p_heading < 0 OR p_heading > 360) THEN
    RAISE EXCEPTION 'Invalid heading';
  END IF;
  IF p_accuracy_m IS NOT NULL AND p_accuracy_m < 0 THEN
    RAISE EXCEPTION 'Invalid accuracy';
  END IF;

  UPDATE public.ambulances
  SET latitude = p_latitude, longitude = p_longitude, heading = p_heading,
      location_accuracy_m = p_accuracy_m, location_updated_at = now()
  WHERE driver_user_id = auth.uid()
  RETURNING id INTO v_amb_id;

  IF v_amb_id IS NULL THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  IF p_request_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.emergency_requests WHERE id = p_request_id AND ambulance_id = v_amb_id
  ) THEN
    RAISE EXCEPTION 'Request does not belong to this ambulance';
  END IF;

  INSERT INTO public.gps_logs (ambulance_id, request_id, latitude, longitude, heading, accuracy_m)
  VALUES (v_amb_id, p_request_id, p_latitude, p_longitude, p_heading, p_accuracy_m);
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

  UPDATE public.emergency_requests SET status = 'accepted', dispatch_expires_at = NULL WHERE id = p_request_id;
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
  SET rejected_ambulance_ids = array_append(rejected_ambulance_ids, v_amb_id), ambulance_id = NULL
  WHERE id = p_request_id;
  PERFORM public.dispatch_next_ambulance(p_request_id);
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_pickup(p_request_id uuid)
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
  SET status = 'hospital_selection', pickup_confirmed_at = now()
  WHERE id = p_request_id AND ambulance_id = v_amb_id AND status IN ('accepted', 'en_route_to_pickup');
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_request_route(
  p_request_id uuid,
  p_route_geojson jsonb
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
  SET route_geojson = p_route_geojson
  WHERE id = p_request_id AND ambulance_id = v_amb_id
    AND status IN ('accepted', 'en_route_to_pickup', 'en_route_to_hospital');
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.select_hospital(
  p_request_id uuid,
  p_hospital_id uuid,
  p_route_geojson jsonb DEFAULT NULL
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
  SET hospital_id = v_hosp.id, hospital_name = v_hosp.name,
      hospital_latitude = v_hosp.latitude, hospital_longitude = v_hosp.longitude,
      route_geojson = COALESCE(p_route_geojson, route_geojson),
      status = 'en_route_to_hospital'
  WHERE id = p_request_id AND ambulance_id = v_amb_id AND status = 'hospital_selection';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_trip(p_request_id uuid, p_trip_summary jsonb DEFAULT NULL)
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
  SET status = 'completed', completed_at = now(), trip_summary = p_trip_summary
  WHERE id = p_request_id AND ambulance_id = v_amb_id AND status = 'en_route_to_hospital';
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE public.intersection_alerts SET status = 'cleared', cleared_at = now() WHERE request_id = p_request_id AND status = 'active';
  UPDATE public.ambulances SET status = 'online' WHERE id = v_amb_id;
  PERFORM public.dispatch_searching_requests();
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.sweep_expired_dispatches()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_count integer := 0;
  v_rec record;
BEGIN
  -- 1. Re-dispatch expired request_sent offers
  FOR v_rec IN
    SELECT id, ambulance_id FROM public.emergency_requests
    WHERE status = 'request_sent' AND dispatch_expires_at <= now()
    FOR UPDATE SKIP LOCKED
  LOOP
    IF v_rec.ambulance_id IS NOT NULL THEN
      UPDATE public.ambulances SET status = 'online' WHERE id = v_rec.ambulance_id;
    END IF;
    UPDATE public.emergency_requests
    SET rejected_ambulance_ids = CASE
          WHEN v_rec.ambulance_id IS NOT NULL THEN array_append(rejected_ambulance_ids, v_rec.ambulance_id)
          ELSE rejected_ambulance_ids
        END,
        ambulance_id = NULL
    WHERE id = v_rec.id;
    PERFORM public.dispatch_next_ambulance(v_rec.id);
    v_count := v_count + 1;
  END LOOP;

  -- 2. Retry searching requests (< 5m) and expire stale searching requests (>= 5m)
  UPDATE public.emergency_requests
  SET status = 'expired'
  WHERE status = 'searching' AND created_at <= now() - interval '5 minutes';

  v_count := v_count + public.dispatch_searching_requests();
  RETURN v_count;
END;
$$;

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
    'id', v_req.id, 'status', v_req.status, 'requester_name', v_req.requester_name,
    'requester_contact', v_req.requester_contact, 'emergency_type', v_req.emergency_type,
    'victim_count', v_req.victim_count, 'pickup_latitude', v_req.pickup_latitude,
    'pickup_longitude', v_req.pickup_longitude, 'hospital_id', v_req.hospital_id,
    'hospital_name', v_req.hospital_name, 'hospital_latitude', v_req.hospital_latitude,
    'hospital_longitude', v_req.hospital_longitude, 'route_geojson', v_req.route_geojson,
    'dispatch_expires_at', v_req.dispatch_expires_at, 'created_at', v_req.created_at,
    'pickup_confirmed_at', v_req.pickup_confirmed_at
  );
END;
$$;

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
  v_coords jsonb;
  v_n integer;
  v_i integer;
  v_amb_idx integer := -1;
  v_int_idx integer := -1;
  v_amb_min_d double precision := 1e9;
  v_int_min_d double precision := 1e9;
  v_d double precision;
  v_lat double precision;
  v_lng double precision;
  v_seg_bearing double precision;
  v_bearing_diff double precision;
  v_dir text;
BEGIN
  SELECT * INTO v_amb FROM public.ambulances WHERE driver_user_id = auth.uid() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  -- Lock request row to prevent concurrent completion/cancellation race
  SELECT * INTO v_req FROM public.emergency_requests
  WHERE id = p_request_id AND ambulance_id = v_amb.id
  FOR UPDATE;
  IF NOT FOUND OR v_req.status NOT IN ('accepted', 'en_route_to_pickup', 'en_route_to_hospital') THEN
    RETURN false;
  END IF;

  -- GPS freshness (< 10s) and accuracy (<= 50m)
  IF v_amb.latitude IS NULL OR v_amb.longitude IS NULL
     OR v_amb.location_updated_at IS NULL
     OR v_amb.location_updated_at <= now() - interval '10 seconds'
     OR v_amb.location_accuracy_m IS NULL
     OR v_amb.location_accuracy_m > 50 THEN
    RETURN false;
  END IF;

  -- Route geometry required
  IF v_req.route_geojson IS NULL OR v_req.route_geojson->>'type' <> 'LineString'
     OR jsonb_typeof(v_req.route_geojson->'coordinates') <> 'array' THEN
    RETURN false;
  END IF;
  v_coords := v_req.route_geojson->'coordinates';
  v_n := jsonb_array_length(v_coords);
  IF v_n < 2 THEN RETURN false; END IF;

  SELECT * INTO v_int FROM public.intersections WHERE id = p_intersection_id;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Haversine distance <= 200m
  v_dist_m := 6371000 * 2 * asin(sqrt(
    power(sin(radians((v_int.latitude - v_amb.latitude) / 2)), 2) +
    cos(radians(v_amb.latitude)) * cos(radians(v_int.latitude)) *
    power(sin(radians((v_int.longitude - v_amb.longitude) / 2)), 2)
  ));
  IF v_dist_m > 200 THEN RETURN false; END IF;

  -- Project ambulance and intersection onto route vertices
  FOR v_i IN 0..(v_n - 1) LOOP
    v_lng := (v_coords->v_i->>0)::double precision;
    v_lat := (v_coords->v_i->>1)::double precision;

    v_d := 6371000 * 2 * asin(sqrt(
      power(sin(radians((v_lat - v_amb.latitude) / 2)), 2) +
      cos(radians(v_amb.latitude)) * cos(radians(v_lat)) *
      power(sin(radians((v_lng - v_amb.longitude) / 2)), 2)
    ));
    IF v_d < v_amb_min_d THEN v_amb_min_d := v_d; v_amb_idx := v_i; END IF;

    v_d := 6371000 * 2 * asin(sqrt(
      power(sin(radians((v_lat - v_int.latitude) / 2)), 2) +
      cos(radians(v_int.latitude)) * cos(radians(v_lat)) *
      power(sin(radians((v_lng - v_int.longitude) / 2)), 2)
    ));
    IF v_d < v_int_min_d THEN v_int_min_d := v_d; v_int_idx := v_i; END IF;
  END LOOP;

  -- Intersection must lie on route (<= 35m) and ahead of ambulance
  IF v_int_min_d > 35 OR v_amb_min_d > 50 OR v_int_idx < v_amb_idx THEN
    RETURN false;
  END IF;

  -- Compute route segment bearing and check 45-degree heading tolerance
  IF v_int_idx > 0 THEN
    v_seg_bearing := degrees(atan2(
      sin(radians((v_coords->v_int_idx->>0)::double precision - (v_coords->(v_int_idx - 1)->>0)::double precision)) * cos(radians((v_coords->v_int_idx->>1)::double precision)),
      cos(radians((v_coords->(v_int_idx - 1)->>1)::double precision)) * sin(radians((v_coords->v_int_idx->>1)::double precision)) -
      sin(radians((v_coords->(v_int_idx - 1)->>1)::double precision)) * cos(radians((v_coords->v_int_idx->>1)::double precision)) * cos(radians((v_coords->v_int_idx->>0)::double precision - (v_coords->(v_int_idx - 1)->>0)::double precision))
    ));
    v_seg_bearing := mod((v_seg_bearing + 360)::numeric, 360)::double precision;
    IF v_amb.heading IS NOT NULL THEN
      v_bearing_diff := abs(v_amb.heading - v_seg_bearing);
      IF v_bearing_diff > 180 THEN v_bearing_diff := 360 - v_bearing_diff; END IF;
      IF v_bearing_diff > 45 THEN RETURN false; END IF;
    END IF;
    v_dir := CASE
      WHEN v_seg_bearing >= 315 OR v_seg_bearing < 45 THEN 'Northbound'
      WHEN v_seg_bearing >= 45 AND v_seg_bearing < 135 THEN 'Eastbound'
      WHEN v_seg_bearing >= 135 AND v_seg_bearing < 225 THEN 'Southbound'
      ELSE 'Westbound'
    END;
  ELSE
    v_dir := 'Approaching';
  END IF;

  INSERT INTO public.intersection_alerts (request_id, ambulance_id, intersection_id, approach_direction, status)
  VALUES (p_request_id, v_amb.id, p_intersection_id, v_dir, 'active')
  ON CONFLICT (intersection_id, ambulance_id, request_id) WHERE status = 'active' DO NOTHING;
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
  v_coords jsonb;
  v_n integer;
  v_i integer;
  v_amb_idx integer := -1;
  v_int_idx integer := -1;
  v_amb_min_d double precision := 1e9;
  v_int_min_d double precision := 1e9;
  v_d double precision;
  v_lat double precision;
  v_lng double precision;
BEGIN
  SELECT * INTO v_amb FROM public.ambulances WHERE driver_user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized driver'; END IF;

  SELECT * INTO v_req FROM public.emergency_requests WHERE id = p_request_id AND ambulance_id = v_amb.id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- If trip is no longer active, clear immediately
  IF v_req.status NOT IN ('accepted', 'en_route_to_pickup', 'en_route_to_hospital') THEN
    UPDATE public.intersection_alerts SET status = 'cleared', cleared_at = now()
    WHERE request_id = p_request_id AND ambulance_id = v_amb.id AND intersection_id = p_intersection_id AND status = 'active';
    RETURN FOUND;
  END IF;

  -- Otherwise require fresh, accurate GPS and ambulance > 30m past intersection along route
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

  IF v_req.route_geojson IS NOT NULL AND jsonb_typeof(v_req.route_geojson->'coordinates') = 'array' THEN
    v_coords := v_req.route_geojson->'coordinates';
    v_n := jsonb_array_length(v_coords);
    FOR v_i IN 0..(v_n - 1) LOOP
      v_lng := (v_coords->v_i->>0)::double precision;
      v_lat := (v_coords->v_i->>1)::double precision;
      v_d := 6371000 * 2 * asin(sqrt(power(sin(radians((v_lat - v_amb.latitude) / 2)), 2) + cos(radians(v_amb.latitude)) * cos(radians(v_lat)) * power(sin(radians((v_lng - v_amb.longitude) / 2)), 2)));
      IF v_d < v_amb_min_d THEN v_amb_min_d := v_d; v_amb_idx := v_i; END IF;
      v_d := 6371000 * 2 * asin(sqrt(power(sin(radians((v_lat - v_int.latitude) / 2)), 2) + cos(radians(v_int.latitude)) * cos(radians(v_lat)) * power(sin(radians((v_lng - v_int.longitude) / 2)), 2)));
      IF v_d < v_int_min_d THEN v_int_min_d := v_d; v_int_idx := v_i; END IF;
    END LOOP;
    IF v_amb_idx <= v_int_idx THEN RETURN false; END IF;
  END IF;

  UPDATE public.intersection_alerts
  SET status = 'cleared', cleared_at = now()
  WHERE request_id = p_request_id AND ambulance_id = v_amb.id
    AND intersection_id = p_intersection_id AND status = 'active';
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_old_gps_logs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.gps_logs WHERE recorded_at < now() - interval '24 hours';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- Restrictive RPC execution grants
REVOKE ALL ON FUNCTION public.dispatch_next_ambulance(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dispatch_searching_requests() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_emergency_request(text, text, text, integer, double precision, double precision) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_requester_trip(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_requester_trip(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.advance_dispatch_if_expired(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_driver_status(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_driver_location(double precision, double precision, double precision, double precision, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accept_emergency_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reject_emergency_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_pickup(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_request_route(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.select_hospital(uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.complete_trip(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sweep_expired_dispatches() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_driver_assigned_request() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.trigger_intersection_alert(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clear_intersection_alert(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cleanup_old_gps_logs() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_emergency_request(text, text, text, integer, double precision, double precision) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_requester_trip(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_requester_trip(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_dispatch_if_expired(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_driver_status(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_driver_location(double precision, double precision, double precision, double precision, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accept_emergency_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reject_emergency_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_pickup(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_request_route(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.select_hospital(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_trip(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_driver_assigned_request() TO authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_intersection_alert(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clear_intersection_alert(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_expired_dispatches() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_gps_logs() TO service_role;

-- 11. Safely add tables to supabase_realtime publication if it exists
-- NOTE: Drivers poll `get_driver_assigned_request()` (every 3s) for incoming
-- requests rather than subscribing directly to `emergency_requests`, because
-- direct SELECT on `emergency_requests` is disabled to protect `access_token_hash`.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'ambulances') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.ambulances;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'emergency_requests') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.emergency_requests;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'intersection_alerts') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.intersection_alerts;
    END IF;
  END IF;
END $$;

-- 12. Seed approximate Pune hospitals (Sahyadri omitted until Deccan coordinates are confirmed)
INSERT INTO public.hospitals (name, address, latitude, longitude, coordinate_source)
VALUES
  ('Ruby Hall Clinic', '40 Sassoon Road, Pune', 18.53354, 73.87715, 'approx_map'),
  ('Jehangir Hospital', '32 Sassoon Road, Pune', 18.53038, 73.87666, 'approx_map'),
  ('KEM Hospital', '489 Rasta Peth, Pune', 18.5201, 73.8670, 'approx_map'),
  ('Deenanath Mangeshkar Hospital', 'Erandwane, Pune', 18.5020, 73.8328, 'approx_map')
ON CONFLICT (name) DO NOTHING;

COMMIT;
```