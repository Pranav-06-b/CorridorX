-- ============================================================================
-- CorridorX: Clear Existing Records & Create Fresh Demo Accounts
-- ============================================================================
-- Run this in Supabase Dashboard -> SQL Editor (runs as postgres/service_role).
--
-- What this does:
--   1. Clears all operational records: intersection_alerts, gps_logs,
--      emergency_requests, ambulances, intersections.
--   2. Ensures only the 2 requested hospitals exist:
--      - Deenanath Mangeshkar Hospital
--      - Mai Mangeshkar Hospital
--   3. Creates fresh Auth users for:
--      - Driver 1:       driver1@corridorx.demo / CorridorX@123
--      - Intersection 1: int001@corridorx.demo  / CorridorX@123  (CX-PUNE-001)
--      - Intersection 2: int002@corridorx.demo  / CorridorX@123  (CX-PUNE-002)
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Clear operational tables
TRUNCATE TABLE public.intersection_alerts, public.gps_logs, public.emergency_requests RESTART IDENTITY CASCADE;
DELETE FROM public.ambulances;
DELETE FROM public.intersections;

-- 2. Keep only Deenanath Mangeshkar Hospital and Mai Mangeshkar Hospital
UPDATE public.hospitals SET is_active = false;

INSERT INTO public.hospitals (name, address, latitude, longitude, coordinate_source, is_active)
VALUES
  ('Deenanath Mangeshkar Hospital', 'Erandwane, Pune', 18.5020, 73.8328, 'approx_map', true),
  ('Mai Mangeshkar Hospital', 'Warje, Pune', 18.4865, 73.8065, 'approx_map', true)
ON CONFLICT (name) DO UPDATE
  SET address = EXCLUDED.address,
      latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude,
      is_active = true;

-- 3. Remove old demo auth users if they exist, then create fresh ones
DELETE FROM auth.users
WHERE email IN (
  'driver1@corridorx.demo',
  'int001@corridorx.demo',
  'int002@corridorx.demo'
);

DO $$
DECLARE
  v_driver_uid uuid := gen_random_uuid();
  v_int1_uid   uuid := gen_random_uuid();
  v_int2_uid   uuid := gen_random_uuid();
  v_pw_hash    text := crypt('CorridorX@123', gen_salt('bf'));
BEGIN
  -- Driver 1
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data
  ) VALUES (
    v_driver_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'driver1@corridorx.demo', v_pw_hash, now(), now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"driver"}'::jsonb
  );
  INSERT INTO auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  VALUES (v_driver_uid, v_driver_uid, v_driver_uid::text, jsonb_build_object('sub', v_driver_uid::text, 'email', 'driver1@corridorx.demo'), 'email', now(), now(), now());

  INSERT INTO public.ambulances (driver_name, vehicle_number, category, status, driver_user_id)
  VALUES ('Demo Driver 1', 'MH-12-CX-1001', 'ALS', 'offline', v_driver_uid);

  -- Intersection 1 (Warje Bridge Junction)
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data
  ) VALUES (
    v_int1_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'int001@corridorx.demo', v_pw_hash, now(), now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"intersection"}'::jsonb
  );
  INSERT INTO auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  VALUES (v_int1_uid, v_int1_uid, v_int1_uid::text, jsonb_build_object('sub', v_int1_uid::text, 'email', 'int001@corridorx.demo'), 'email', now(), now(), now());

  INSERT INTO public.intersections (name, device_code, latitude, longitude, device_user_id)
  VALUES ('Warje Bridge Junction', 'CX-PUNE-001', 18.4842, 73.8025, v_int1_uid);

  -- Intersection 2 (MMCOE Karvenagar Junction)
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data
  ) VALUES (
    v_int2_uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'int002@corridorx.demo', v_pw_hash, now(), now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"intersection"}'::jsonb
  );
  INSERT INTO auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  VALUES (v_int2_uid, v_int2_uid, v_int2_uid::text, jsonb_build_object('sub', v_int2_uid::text, 'email', 'int002@corridorx.demo'), 'email', now(), now(), now());

  INSERT INTO public.intersections (name, device_code, latitude, longitude, device_user_id)
  VALUES ('MMCOE Karvenagar Junction', 'CX-PUNE-002', 18.4915, 73.8118, v_int2_uid);
END $$;

COMMIT;
