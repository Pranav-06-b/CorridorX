import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../supabaseClient'

const DEMO_DEVICES = [
  { code: 'CX-PUNE-001', label: 'Warje Bridge Junction' },
  { code: 'CX-PUNE-002', label: 'MMCOE Karvenagar Junction' }
]

export default function IntersectionView({ deviceCode, onSelectDevice, onBack }) {
  const [user, setUser] = useState(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')

  const [intersection, setIntersection] = useState(null)
  const [alerts, setAlerts] = useState([])
  const [connStatus, setConnStatus] = useState('connecting')
  const [error, setError] = useState('')

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
    })
    return () => sub.subscription.unsubscribe()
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
    if (!user || !intersectionId) return
    const { data, error: dbErr } = await supabase
      .from('intersection_alerts')
      .select('id, approach_direction, status, triggered_at, ambulance_id')
      .eq('intersection_id', intersectionId)
      .eq('status', 'active')
      .order('triggered_at', { ascending: false })

    if (dbErr) {
      setError(`Alert sync error: ${dbErr.message}`)
      setConnStatus('error')
      return
    }
    setError('')
    setAlerts(data || [])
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
          automatic alerts.
        </p>

        <div className="role-list">
          {DEMO_DEVICES.map((device) => (
            <button
              key={device.code}
              className="role-button"
              onClick={() => onSelectDevice(device.code)}
            >
              <h3>{device.label}</h3>
              <p>Device ID: {device.code}</p>
            </button>
          ))}
        </div>
      </section>
    )
  }

  const junctionName =
    intersection?.name || DEMO_DEVICES.find((d) => d.code === deviceCode)?.label || deviceCode

  if (!user) {
    return (
      <section className="role-view">
        <div className="role-view-header">
          <div>
            <span className="badge badge-intersection">Intersection Device • {deviceCode}</span>
            <h1>{junctionName}</h1>
          </div>
          <div className="header-actions">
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

  const isEmergency = alerts.length > 0

  return (
    <section className={`roadside-screen ${isEmergency ? 'roadside-emergency' : 'roadside-normal'}`}>
      <div className="roadside-topbar">
        <div>
          <span className="badge badge-intersection">{deviceCode}</span>
          <strong>{junctionName}</strong>
        </div>
        <div className="header-actions">
          <span className={`conn-pill conn-${connStatus}`}>
            {connStatus === 'realtime'
              ? 'LIVE REALTIME'
              : connStatus === 'polling'
                ? 'POLLING FALLBACK'
                : connStatus === 'error'
                  ? 'SYNC ERROR'
                  : 'CONNECTING'}
          </span>
          <button className="back-button" onClick={() => supabase.auth.signOut()}>
            Sign Out
          </button>
          <button className="back-button" onClick={() => onSelectDevice(null)}>
            Change Device
          </button>
        </div>
      </div>

      {error && <div className="alert-banner alert-error">{error}</div>}

      {isEmergency ? (
        <div className="roadside-body">
          <div className="emergency-flash-box">
            <p className="emergency-kicker">CORRIDORX ADVANCE WARNING</p>
            <h1 className="emergency-title">AMBULANCE APPROACHING</h1>
            <p className="emergency-junction">{junctionName}</p>
            {alerts.map((a) => (
              <div key={a.id} className="emergency-details">
                <p>
                  <strong>Direction:</strong> {a.approach_direction || 'Approaching'}
                </p>
                <p>
                  <strong>Activated:</strong>{' '}
                  {a.triggered_at ? new Date(a.triggered_at).toLocaleTimeString() : '—'}
                </p>
              </div>
            ))}
            <p className="emergency-advisory">
              Prepare to give way. Follow all traffic rules and signals.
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
