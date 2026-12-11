import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabaseClient'
import { playAlertBeep, unlockAlertAudio } from '../utils/alertSound'

const FALLBACK_DEVICES = [
  { device_code: 'CX-MUM-001', name: 'IIT Bombay Main Gate Junction (Powai)' },
  { device_code: 'CX-PUNE-001', name: 'Warje Bridge Junction' },
  { device_code: 'CX-PUNE-002', name: 'MMCOE Karvenagar Junction' }
]

export default function IntersectionView({ deviceCode, onSelectDevice, onBack }) {
  const [user, setUser] = useState(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')

  const [devices, setDevices] = useState(FALLBACK_DEVICES)
  const [intersection, setIntersection] = useState(null)
  const [alerts, setAlerts] = useState([])
  const [connStatus, setConnStatus] = useState('connecting')
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [manualDemoAlert, setManualDemoAlert] = useState(false)
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [error, setError] = useState('')

  useEffect(() => {
    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 2000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // REQ-15 / REQ-20: Dynamically discover mapped intersection devices from backend
  useEffect(() => {
    supabase.rpc('list_intersection_devices').then(({ data, error: rpcErr }) => {
      if (!rpcErr && Array.isArray(data) && data.length > 0) {
        const merged = [...data]
        for (const fb of FALLBACK_DEVICES) {
          if (!merged.some((d) => d.device_code === fb.device_code)) {
            merged.push(fb)
          }
        }
        setDevices(merged)
      }
    })
  }, [])

  const loadIntersection = useCallback(async () => {
    if (!user || !deviceCode) return
    const { data, error: dbErr } = await supabase
      .from('intersections')
      .select('id, name, device_code, latitude, longitude, device_user_id')
      .eq('device_code', deviceCode)
      .maybeSingle()
    if (dbErr) {
      setError(dbErr.message)
      return
    }
    if (!data) {
      setError(
        `This signed-in account is not assigned to device ${deviceCode}. Sign in with the assigned intersection device account.`
      )
      setIntersection(null)
      return
    }
    if (data.device_user_id && data.device_user_id !== user.id) {
      setError(
        `Unauthorized for ${deviceCode}: this account (${user.email}) is not assigned as device_user_id for ${deviceCode}.`
      )
      setIntersection(null)
      return
    }
    setError('')
    setIntersection(data)
  }, [user, deviceCode])

  useEffect(() => {
    const t = setTimeout(() => {
      loadIntersection()
    }, 0)
    return () => clearTimeout(t)
  }, [loadIntersection])

  const intersectionId = intersection?.id

  const fetchActiveAlerts = useCallback(async () => {
    if (!user || !intersectionId || !navigator.onLine) return

    const { data: rpcData, error: rpcErr } = await supabase.rpc('get_intersection_active_alerts', {
      p_intersection_id: intersectionId
    })

    if (rpcErr) {
      setError(`Alert authorization/sync error: ${rpcErr.message}`)
      setConnStatus('error')
      setAlerts([])
      return
    }

    setError('')
    setAlerts(Array.isArray(rpcData) ? rpcData : [])
  }, [user, intersectionId])

  useEffect(() => {
    if (!user || !intersectionId) return
    const initial = setTimeout(() => {
      fetchActiveAlerts()
    }, 0)

    const channel = supabase
      .channel(`intersection-alerts-${intersectionId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'intersection_alerts',
          filter: `intersection_id=eq.${intersectionId}`
        },
        () => {
          fetchActiveAlerts()
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') setConnStatus('realtime')
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setConnStatus('polling')
      })

    const timer = setInterval(fetchActiveAlerts, 3000)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
      supabase.removeChannel(channel)
    }
  }, [user, intersectionId, fetchActiveAlerts])

  const handleLogin = async (e) => {
    e.preventDefault()
    setAuthError('')
    const { error: signErr } = await supabase.auth.signInWithPassword({ email, password })
    if (signErr) setAuthError(signErr.message)
  }

  // Filter out expired alerts immediately in UI as well as backend
  const visibleAlerts = useMemo(
    () =>
      alerts.filter((a) => {
        if (!a.expires_at) return true
        return new Date(a.expires_at).getTime() > nowMs
      }),
    [alerts, nowMs]
  )

  const isEmergency = manualDemoAlert || visibleAlerts.length > 0

  useEffect(() => {
    if (!soundEnabled || !isEmergency) return
    playAlertBeep()
    const timer = setInterval(() => {
      playAlertBeep()
    }, 1800)
    return () => clearInterval(timer)
  }, [soundEnabled, isEmergency])

  if (!deviceCode) {
    return (
      <section className="role-view">
        <div className="role-view-header">
          <div>
            <span className="badge badge-intersection">Intersection Device</span>
            <h1>Select Intersection Screen</h1>
          </div>
          <button className="back-button" onClick={onBack}>
            Switch Role
          </button>
        </div>

        <p className="subtitle">
          Open each intersection on its own dedicated device or browser tab for independent
          automatic alerts. No manual trigger is present on intersection displays.
        </p>

        <div className="role-list">
          {devices.map((device) => (
            <button
              key={device.device_code}
              className="role-button"
              onClick={() => onSelectDevice(device.device_code)}
            >
              <h3>{device.name}</h3>
              <p>Device ID: {device.device_code}</p>
            </button>
          ))}
        </div>
      </section>
    )
  }

  const junctionName =
    intersection?.name || devices.find((d) => d.device_code === deviceCode)?.name || deviceCode

  if (!user && !manualDemoAlert) {
    return (
      <section className="role-view">
        <div className="role-view-header">
          <div>
            <span className="badge badge-intersection">Intersection Device • {deviceCode}</span>
            <h1>{junctionName}</h1>
          </div>
          <div className="header-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setManualDemoAlert(true)}
            >
              Demo Mode: OFF
            </button>
            <button className="back-button" onClick={() => onSelectDevice(null)}>
              Change Device
            </button>
            <button className="back-button" onClick={onBack}>
              Switch Role
            </button>
          </div>
        </div>

        {error && <div className="alert-banner alert-error">{error}</div>}

        <form className="card-form" onSubmit={handleLogin}>
          <h2>Device Sign In ({deviceCode})</h2>
          {authError && <p className="error-text">{authError}</p>}
          <label>
            Device Email
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Password
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <button type="submit" className="btn-primary">
            Connect Device
          </button>
        </form>
      </section>
    )
  }

  const effectiveConnStatus = !isOnline ? 'error' : connStatus

  return (
    <section className={`roadside-screen ${isEmergency ? 'roadside-emergency' : 'roadside-normal'}`}>
      <div className="roadside-topbar">
        <div>
          <span className="badge badge-intersection">{deviceCode}</span>
          <strong>{junctionName}</strong>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className={soundEnabled ? 'btn-secondary' : 'btn-danger'}
            onClick={() => {
              unlockAlertAudio()
              setSoundEnabled((s) => !s)
            }}
          >
            {soundEnabled ? '🔊 Sound: ON' : '🔇 Sound: OFF'}
          </button>
          <button
            type="button"
            className={manualDemoAlert ? 'btn-danger' : 'btn-secondary'}
            onClick={() => {
              unlockAlertAudio()
              setManualDemoAlert((v) => !v)
            }}
          >
            {manualDemoAlert ? 'Demo Mode: ON (Alert Active)' : 'Demo Mode: OFF'}
          </button>
          <span className={`conn-pill conn-${effectiveConnStatus}`}>
            {manualDemoAlert && !user
              ? 'DEMO MODE'
              : !isOnline
                ? 'OFFLINE / RECONNECTING'
                : effectiveConnStatus === 'realtime'
                  ? 'LIVE REALTIME'
                  : effectiveConnStatus === 'polling'
                    ? 'POLLING FALLBACK'
                    : effectiveConnStatus === 'error'
                      ? 'SYNC ERROR'
                      : 'CONNECTING'}
          </span>
          {user && (
            <button className="back-button" onClick={() => supabase.auth.signOut()}>
              Sign Out
            </button>
          )}
          <button className="back-button" onClick={() => onSelectDevice(null)}>
            Change Device
          </button>
        </div>
      </div>

      {!isOnline && (
        <div className="alert-banner alert-error" style={{ marginTop: '0.75rem' }}>
          Internet connection lost. Waiting to reconnect to CorridorX alert service...
        </div>
      )}

      {error && (
        <div className="alert-banner alert-error" style={{ marginTop: '0.75rem' }}>
          {error}
        </div>
      )}

      {isEmergency ? (
        <div className="roadside-body">
          <div className="emergency-flash-box">
            <p className="emergency-kicker">CORRIDORX ADVANCE WARNING</p>
            <h1 className="emergency-title">AMBULANCE APPROACHING</h1>
            <p className="emergency-junction">{junctionName}</p>

            {/* REQ-16: Isolate each ambulance's alert card so multiple ambulances never mix */}
            <div className="multi-alert-stack">
              {manualDemoAlert && visibleAlerts.length === 0 && (
                <div className="emergency-details">
                  <p>
                    <strong>Manual Demo Mode Active</strong>
                  </p>
                  <p>
                    <strong>Approach Direction:</strong> Eastbound (Simulated Demo)
                  </p>
                  <p>
                    <strong>Alert Triggered:</strong> {new Date().toLocaleTimeString()}
                  </p>
                </div>
              )}
              {visibleAlerts.map((a, idx) => (
                <div key={a.id} className="emergency-details">
                  <p>
                    <strong>
                      Ambulance {visibleAlerts.length > 1 ? `#${idx + 1}: ` : ''}
                      {a.vehicle_number || `Unit ${String(a.ambulance_id).slice(0, 6)}`}
                    </strong>
                    {a.ambulance_category ? ` (${a.ambulance_category})` : ''}
                  </p>
                  <p>
                    <strong>Approach Direction:</strong> {a.approach_direction || 'Approaching'}
                  </p>
                  <p>
                    <strong>Alert Triggered:</strong>{' '}
                    {a.triggered_at ? new Date(a.triggered_at).toLocaleTimeString() : '—'}
                  </p>
                </div>
              ))}
            </div>

            <p className="emergency-advisory">
              Prepare to give way safely. Follow all traffic signals and road rules.
            </p>
          </div>
        </div>
      ) : (
        <div className="roadside-body">
          <div className="normal-standby-box">
            <p className="standby-kicker">CORRIDORX ROADSIDE DISPLAY (SIMULATED)</p>
            <h1>NORMAL — STANDBY</h1>
            <p>
              Monitoring route-aware emergency alerts for <strong>{junctionName}</strong> (
              {deviceCode}).
            </p>
          </div>
        </div>
      )}
    </section>
  )
}
