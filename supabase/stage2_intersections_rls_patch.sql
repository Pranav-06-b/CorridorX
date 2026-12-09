-- ============================================================================
-- CorridorX Stage 2 Patch: Intersection Device SELECT Privileges & RLS
-- ============================================================================
-- Fixes `permission denied for table intersections` (42501) for authenticated
-- intersection devices while restricting each device to its own row.
-- Run manually in Supabase Dashboard -> SQL Editor.
-- ============================================================================

BEGIN;

-- 1. Restrict table-level privileges to authenticated SELECT only
REVOKE ALL ON TABLE public.intersections FROM anon, PUBLIC;
GRANT SELECT ON TABLE public.intersections TO authenticated;

-- 2. Replace broad USING (true) policy with device-scoped SELECT policy
DROP POLICY IF EXISTS "Public read intersections" ON public.intersections;
DROP POLICY IF EXISTS "Device read own intersection" ON public.intersections;

CREATE POLICY "Device read own intersection"
  ON public.intersections
  FOR SELECT
  TO authenticated
  USING (device_user_id = auth.uid());

COMMIT;
