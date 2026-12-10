-- ============================================================================
-- CorridorX Stage 2 Patch: Hospitals Table SELECT Grant
-- ============================================================================
-- Fixes `401 Unauthorized / permission denied for table hospitals` when
-- authenticated drivers or anon users read active hospitals.
-- Run manually in Supabase Dashboard -> SQL Editor.
-- ============================================================================

BEGIN;

GRANT SELECT ON TABLE public.hospitals TO anon, authenticated;

COMMIT;
