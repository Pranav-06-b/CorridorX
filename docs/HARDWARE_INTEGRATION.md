# CorridorX – Stage 7: Physical Hardware Integration Readiness

> **Note:** The current browser intersection screen (`/intersection/CX-PUNE-001`, `/intersection/CX-PUNE-002`) is a **software simulation** of future roadside hardware. No physical LED displays or audio/visual controllers are connected in Prototype 1.

## 1. Backend-to-Controller Communication
- **Primary Channel:** Supabase Realtime (`postgres_changes` on `public.intersection_alerts`, filtered by `intersection_id=eq.<UUID>`).
- **Fallback Channel:** HTTPS REST polling (`SELECT id, approach_direction, status, triggered_at, ambulance_id FROM public.intersection_alerts WHERE intersection_id = <UUID> AND status = 'active'`) every 3 seconds if Realtime is unavailable.

## 2. Device Authentication
- Each physical controller authenticates as a dedicated Supabase Auth user (`device_user_id` linked in `public.intersections`).
- RLS policy `"Device read own intersection"` and `"Device read own intersection alerts"` enforce that a controller can only read its own intersection record and alerts.

## 3. Alert Payload & State Commands
- **Activation (`status = 'active'`):** Backend `trigger_intersection_alert()` inserts an active alert row. Controller switches from **NORMAL** to **EMERGENCY** mode, displaying `AMBULANCE APPROACHING`, `approach_direction`, and `triggered_at`.
- **Clearing (`status = 'cleared'`):** Backend `clear_intersection_alert()` (or `complete_trip()` / `cancel_requester_trip()`) updates `status = 'cleared'`. Controller automatically returns to **NORMAL** standby mode.

## 4. Heartbeat, Offline Behaviour & False-Alert Prevention
- **Connection Status:** Controller tracks Realtime channel state (`SUBSCRIBED` → `LIVE REALTIME`, `CHANNEL_ERROR`/`TIMED_OUT` → `POLLING FALLBACK`, network/query failure → `SYNC ERROR`).
- **Connectivity Loss:** On disconnect, the controller surfaces a `SYNC ERROR` state and retries polling; once reconnected, it syncs the latest `active` alerts.
- **False-Alert Prevention:** Controllers have **read-only** (`SELECT`) access and cannot insert or modify alerts. All alerts require server-side validation of GPS freshness (`< 10s`), accuracy (`<= 50m`), route-corridor projection (`<= 35m`), `45°` heading tolerance, `200m` approach threshold, and `> 30m` passing hysteresis.
