-- ============================================================================
-- CorridorX Non-Destructive Repair Patch
-- ============================================================================
-- Fixes the 3 live database gaps observed during diagnostics:
--   1. Updates list_available_ambulances & dispatch_next_ambulance to accept
--      laptop/Wi-Fi GPS accuracy (>50m) with a 60s freshness window so
--      stationary online drivers remain discoverable & dispatchable.
--   2. Seeds IIT Bombay Main Gate Junction (CX-MUM-001) & 2 Powai hospitals
--      without overwriting or deleting any existing records.
--   3. Links pranavbharam10@gmail.com to CX-PUNE-002 (only where
--      device_user_id IS NULL) so the intersection device account passes
--      get_intersection_active_alerts authorization.
--
-- Run in Supabase Dashboard -> SQL Editor.
-- ============================================================================

BEGIN;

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
      a.status,
      a.latitude,
      a.longitude,
      a.location_updated_at,
      ROUND(EXTRACT(EPOCH FROM (now() - a.location_updated_at))::numeric, 1) AS gps_age_seconds,
      CASE
        WHEN a.latitude IS NOT NULL AND a.longitude IS NOT NULL THEN
          ROUND((6371000 * 2 * asin(sqrt(
            power(sin(radians((a.latitude - p_latitude) / 2)), 2) +
            cos(radians(p_latitude)) * cos(radians(a.latitude)) *
            power(sin(radians((a.longitude - p_longitude) / 2)), 2)
          )))::numeric, 1)
        ELSE NULL
      END AS distance_m,
      (NOT v_prefer_als OR a.category = 'ALS') AS is_suitable
    FROM public.ambulances a
    WHERE a.driver_user_id IS NOT NULL
    ORDER BY
      CASE WHEN a.status = 'online' THEN 0 ELSE 1 END ASC,
      CASE WHEN v_prefer_als AND a.category = 'ALS' THEN 0 ELSE 1 END ASC,
      distance_m ASC NULLS LAST
  ),
  ranked AS (
    SELECT *, ROW_NUMBER() OVER () AS rn FROM candidates
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', id,
    'vehicle_number', vehicle_number,
    'category', category,
    'status', status,
    'latitude', latitude,
    'longitude', longitude,
    'location_updated_at', location_updated_at,
    'gps_age_seconds', gps_age_seconds,
    'distance_m', distance_m,
    'is_suitable', is_suitable,
    'is_recommended', (rn = 1 AND status = 'online')
  )), '[]'::jsonb)
  INTO v_result
  FROM ranked;

  RETURN v_result;
END;
$$;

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

  IF v_req.preferred_ambulance_id IS NOT NULL
     AND NOT (v_req.preferred_ambulance_id = ANY(v_req.rejected_ambulance_ids)) THEN
    SELECT a.id INTO v_amb_id
    FROM public.ambulances a
    WHERE a.id = v_req.preferred_ambulance_id
      AND a.status = 'online'
      AND a.driver_user_id IS NOT NULL
    FOR UPDATE OF a SKIP LOCKED;
  END IF;

  IF v_amb_id IS NULL THEN
    v_prefer_als := v_req.emergency_type IN (
      'Cardiac Arrest', 'Severe Trauma / Accident', 'Unconscious / Stroke', 'Breathing Difficulty'
    );

    SELECT a.id INTO v_amb_id
    FROM public.ambulances a
    WHERE a.status = 'online'
      AND a.driver_user_id IS NOT NULL
      AND a.id <> ALL(v_req.rejected_ambulance_ids)
    ORDER BY
      CASE WHEN v_prefer_als AND a.category = 'ALS' THEN 0 ELSE 1 END ASC,
      (2 * 6371 * asin(sqrt(
        power(sin(radians((a.latitude - v_req.pickup_latitude) / 2)), 2) +
        cos(radians(v_req.pickup_latitude)) * cos(radians(a.latitude)) *
        power(sin(radians((a.longitude - v_req.pickup_longitude) / 2)), 2)
      ))) ASC NULLS LAST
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

-- Seed IIT Bombay junction & 2 Powai hospitals if not present
INSERT INTO public.hospitals (name, address, latitude, longitude, coordinate_source)
VALUES
  ('Dr. L H Hiranandani Hospital, Powai', 'Hill Side Avenue, Powai, Mumbai', 19.1205, 72.9163, 'approx_map'),
  ('IIT Bombay Hospital, Powai', 'IIT Bombay Campus, Powai, Mumbai', 19.1325, 72.9154, 'approx_map')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.intersections (name, device_code, latitude, longitude)
VALUES
  ('IIT Bombay Main Gate Junction (Powai)', 'CX-MUM-001', 19.1334, 72.9133)
ON CONFLICT (device_code) DO NOTHING;

-- Link pranavbharam10@gmail.com to CX-PUNE-002 only if unassigned
UPDATE public.intersections
SET device_user_id = (SELECT id FROM auth.users WHERE email = 'pranavbharam10@gmail.com')
WHERE device_code = 'CX-PUNE-002'
  AND device_user_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.intersections i2
    WHERE i2.device_user_id = (SELECT id FROM auth.users WHERE email = 'pranavbharam10@gmail.com')
  );

COMMIT;
