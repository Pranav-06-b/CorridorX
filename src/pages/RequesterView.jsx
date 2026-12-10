import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabaseClient'
import LiveMap from '../components/LiveMap'
import TripLifecycleBar from '../components/TripLifecycleBar'
import {
  EMERGENCY_TYPES,
  formatDistance,
  formatDuration,
  validateRequestInput
} from '../utils/corridor'

const STORAGE_KEY = 'corridorx_requester_trip'

export default function RequesterView({ onBack }) {
  // REQ-10: Explicit Login / Guest policy
  const [user, setUser] = useState(null)
  const [showAuthPanel, setShowAuthPanel] = useState(false)
  const [authEmail, setAuthEmail] = useState('')
  const [authPassword, setAuthPassword] = useState('')
  const [authError, setAuthError] = useState('')

  const [gps, setGps] = useState(null)
  const [gpsError, setGpsError] = useState('')
  const [patientName, setPatientName] = useState('')
  const [requesterContact, setRequesterContact] = useState('')
  const [emergencyType, setEmergencyType] = useState(EMERGENCY_TYPES[0].id)
  const [victimChoice, setVictimChoice] = useState('1')
  const [customVictims, setCustomVictims] = useState('3')

  // REQ-01: Nearby online & fresh-GPS ambulance discovery
  const [availableAmbulances, setAvailableAmbulances] = useState([])
  const [discoveryNotice, setDiscoveryNotice] = useState('')
  const [selectedAmbulanceId, setSelectedAmbulanceId] = useState(null)

  const [session, setSession] = useState(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY)
      return saved ? JSON.parse(saved) : null
    } catch {
      return null
    }
  })
  const [trip, setTrip] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [nowMs, setNowMs] = useState(() => Date.now())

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
    const timer = setInterval(() => setNowMs(Date.now()), 2000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const u = data.session?.user ?? null
      setUser(u)
      if (u) {
        const autoPhone = u.phone || u.user_metadata?.phone || ''
        if (autoPhone) setRequesterContact((prev) => prev || autoPhone)
      }
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, authSession) => {
      const u = authSession?.user ?? null
      setUser(u)
      if (u) {
        const autoPhone = u.phone || u.user_metadata?.phone || ''
        if (autoPhone) setRequesterContact((prev) => prev || autoPhone)
        setShowAuthPanel(false)
      }
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  const detectLocation = useCallback(() => {
    setGpsError('')
    if (!navigator.geolocation) {
      setGpsError('Browser geolocation is not supported on this device.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        })
      },
      (err) => {
        setGpsError(`Location unavailable (${err.message}). Please allow GPS access.`)
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }, [])

  useEffect(() => {
    if (!session) {
      const t = setTimeout(() => {
        detectLocation()
      }, 0)
      return () => clearTimeout(t)
    }
  }, [session, detectLocation])

  const loadAvailableAmbulances = useCallback(async () => {
    if (!gps || session) return
    const { data, error: rpcErr } = await supabase.rpc('list_available_ambulances', {
      p_latitude: gps.lat,
      p_longitude: gps.lng,
      p_emergency_type: emergencyType
    })
    if (rpcErr) {
      if (rpcErr.code === 'PGRST202' || rpcErr.message?.includes('list_available_ambulances')) {
        setDiscoveryNotice(
          'Automatic matching will assign the nearest suitable online ambulance upon submit.'
        )
      } else {
        setDiscoveryNotice(`Ambulance discovery unavailable: ${rpcErr.message}`)
      }
      setAvailableAmbulances([])
      return
    }
    setDiscoveryNotice('')
    const list = Array.isArray(data) ? data : []
    setAvailableAmbulances(list)
    setSelectedAmbulanceId((prev) => (prev && list.some((a) => a.id === prev) ? prev : null))
  }, [gps, emergencyType, session])

  useEffect(() => {
    if (!gps || session) return
    const initial = setTimeout(() => loadAvailableAmbulances(), 0)
    const timer = setInterval(loadAvailableAmbulances, 5000)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
    }
  }, [gps, session, loadAvailableAmbulances])

  const fetchTrip = useCallback(async () => {
    if (!session?.id || !session?.access_token) return
    if (!navigator.onLine) return
    const { data, error: rpcErr } = await supabase.rpc('get_requester_trip', {
      p_request_id: session.id,
      p_token: session.access_token
    })
    if (rpcErr) {
      setError(`Live tracking reconnecting: ${rpcErr.message}`)
      return
    }
    setError('')
    setTrip(data)

    if (
      (data?.status === 'request_sent' &&
        data?.dispatch_expires_at &&
        new Date(data.dispatch_expires_at).getTime() <= Date.now()) ||
      (data?.status === 'searching' &&
        data?.created_at &&
        Date.now() - new Date(data.created_at).getTime() >= 5 * 60 * 1000)
    ) {
      await supabase.rpc('advance_dispatch_if_expired', {
        p_request_id: session.id,
        p_token: session.access_token
      })
    }
  }, [session])

  useEffect(() => {
    if (!session) return
    const initial = setTimeout(() => {
      fetchTrip()
    }, 0)
    const timer = setInterval(fetchTrip, 3000)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
    }
  }, [session, fetchTrip])

  // Realtime ambulance GPS updates without manual refresh
  const assignedAmbulanceId = trip?.ambulance?.id
  useEffect(() => {
    if (!assignedAmbulanceId) return
    const channel = supabase
      .channel(`requester-amb-${assignedAmbulanceId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'ambulances',
          filter: `id=eq.${assignedAmbulanceId}`
        },
        () => {
          fetchTrip()
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [assignedAmbulanceId, fetchTrip])

  const handleSignIn = async (e) => {
    e.preventDefault()
    setAuthError('')
    const { error: signErr } = await supabase.auth.signInWithPassword({
      email: authEmail,
      password: authPassword
    })
    if (signErr) setAuthError(signErr.message)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    const victimCount =
      victimChoice === 'Other' ? parseInt(customVictims, 10) : parseInt(victimChoice, 10)

    const validationError = validateRequestInput({
      requesterName: patientName,
      contact: requesterContact,
      emergencyType,
      victimCount,
      lat: gps?.lat,
      lng: gps?.lng
    })
    if (validationError) {
      setError(validationError)
      return
    }

    setSubmitting(true)
    setError('')

    let result = await supabase.rpc('create_emergency_request', {
      p_requester_name: patientName.trim() || null,
      p_requester_contact: requesterContact.trim(),
      p_emergency_type: emergencyType,
      p_victim_count: victimCount,
      p_pickup_latitude: gps.lat,
      p_pickup_longitude: gps.lng,
      p_preferred_ambulance_id: selectedAmbulanceId
    })

    // Graceful fallback if Stage 3 migration hasn't been applied yet
    if (result.error && (result.error.code === 'PGRST202' || result.error.message?.includes('p_preferred_ambulance_id'))) {
      result = await supabase.rpc('create_emergency_request', {
        p_requester_name: patientName.trim() || 'Guest',
        p_requester_contact: requesterContact.trim(),
        p_emergency_type: emergencyType,
        p_victim_count: victimCount,
        p_pickup_latitude: gps.lat,
        p_pickup_longitude: gps.lng
      })
    }

    setSubmitting(false)

    if (result.error) {
      setError(result.error.message)
      return
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(result.data))
    setSession(result.data)
  }

  const handleCancel = async () => {
    if (!session) return
    const { error: rpcErr } = await supabase.rpc('cancel_requester_trip', {
      p_request_id: session.id,
      p_token: session.access_token
    })
    if (rpcErr) {
      setError(rpcErr.message)
      return
    }
    fetchTrip()
  }

  const handleNewRequest = () => {
    sessionStorage.removeItem(STORAGE_KEY)
    setSession(null)
    setTrip(null)
    setError('')
    setSelectedAmbulanceId(null)
  }

  const canCancel =
    trip && ['searching', 'request_sent', 'accepted', 'en_route_to_pickup'].includes(trip.status)

  const ambulanceGpsAgeS = useMemo(() => {
    const updated = trip?.ambulance?.location_updated_at
    if (!updated) return null
    return Math.max(0, Math.round((nowMs - new Date(updated).getTime()) / 1000))
  }, [trip?.ambulance?.location_updated_at, nowMs])

  const isTripActive =
    trip && ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(trip.status)
  const isTrackingStale = isTripActive && ambulanceGpsAgeS != null && ambulanceGpsAgeS > 15

  return (
    <section className="role-view">
      <div className="role-view-header">
        <div>
          <span className="badge badge-requester">Victim / Requester</span>
          <h1>Emergency Request &amp; Live Tracking</h1>
        </div>
        <button className="back-button" onClick={onBack}>
          Switch Role
        </button>
      </div>

      {/* REQ-10: Explicit Guest / Auth Policy */}
      <div className="policy-bar">
        {user ? (
          <>
            <span>
              Signed in as <strong>{user.email || user.phone}</strong> (contact auto-fill enabled)
            </span>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => supabase.auth.signOut()}
            >
              Sign Out
            </button>
          </>
        ) : (
          <>
            <span>
              <strong>Access Mode: Guest Emergency Access</strong> (no login required to request help;
              sign in optional to auto-fill contact)
            </span>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setShowAuthPanel((v) => !v)}
            >
              {showAuthPanel ? 'Close Sign In' : 'Sign In (Optional)'}
            </button>
          </>
        )}
      </div>

      {showAuthPanel && !user && (
        <form className="card-form" style={{ marginBottom: '1rem' }} onSubmit={handleSignIn}>
          <h3>Requester Sign In (Optional)</h3>
          {authError && <p className="error-text">{authError}</p>}
          <label>
            Email
            <input
              type="email"
              required
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              required
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
            />
          </label>
          <button type="submit" className="btn-primary">
            Sign In
          </button>
        </form>
      )}

      {!isOnline && (
        <div className="alert-banner alert-error">
          Internet connection lost. Live tracking is temporarily unavailable and will resume
          automatically when connectivity returns.
        </div>
      )}

      {error && <div className="alert-banner alert-error">{error}</div>}

      {!session ? (
        <form className="card-form" onSubmit={handleSubmit}>
          <div className="gps-box">
            <div>
              <strong>Your GPS Location:</strong>{' '}
              {gps ? (
                <span>
                  {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)} (±{Math.round(gps.accuracy)}m)
                </span>
              ) : (
                <span>{gpsError || 'Detecting GPS...'}</span>
              )}
            </div>
            <button type="button" className="btn-secondary" onClick={detectLocation}>
              Refresh GPS
            </button>
          </div>

          <label>
            Contact Number *
            <input
              type="tel"
              required
              minLength={5}
              value={requesterContact}
              onChange={(e) => setRequesterContact(e.target.value)}
              placeholder="Enter phone number"
            />
          </label>

          <label>
            Patient Name (Optional)
            <input
              type="text"
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="Optional — leave blank if unknown"
            />
          </label>

          <div className="field-group">
            <span>Emergency Type *</span>
            <div className="choice-grid">
              {EMERGENCY_TYPES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={emergencyType === t.id ? 'choice-btn active' : 'choice-btn'}
                  onClick={() => setEmergencyType(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span>Number of Victims *</span>
            <div className="choice-row">
              {['1', '2', 'Other'].map((c) => (
                <button
                  key={c}
                  type="button"
                  className={victimChoice === c ? 'choice-btn active' : 'choice-btn'}
                  onClick={() => setVictimChoice(c)}
                >
                  {c}
                </button>
              ))}
            </div>
            {victimChoice === 'Other' && (
              <input
                type="number"
                min={1}
                max={50}
                value={customVictims}
                onChange={(e) => setCustomVictims(e.target.value)}
              />
            )}
          </div>

          {/* REQ-01: Nearby online ambulances with fresh GPS */}
          <div className="field-group">
            <div className="section-row">
              <span>Available Nearby Ambulances (Fresh GPS)</span>
              <button
                type="button"
                className="btn-secondary"
                onClick={loadAvailableAmbulances}
                disabled={!gps}
              >
                Refresh List
              </button>
            </div>
            {discoveryNotice ? (
              <p className="hint-text">{discoveryNotice}</p>
            ) : availableAmbulances.length === 0 ? (
              <p className="hint-text">
                No online ambulances with recent valid GPS (&lt;30s) found right now. Submitting
                will place your request in the automatic dispatch queue.
              </p>
            ) : (
              <div className="ambulance-list">
                <button
                  type="button"
                  className={selectedAmbulanceId === null ? 'amb-option active' : 'amb-option'}
                  onClick={() => setSelectedAmbulanceId(null)}
                >
                  <div>
                    <strong>Auto-Assign Nearest Suitable Ambulance</strong>
                    <span className="pill-recommended">Recommended</span>
                  </div>
                  <small>Automatically dispatches closest suitable online unit</small>
                </button>

                {availableAmbulances.map((amb) => (
                  <button
                    key={amb.id}
                    type="button"
                    className={selectedAmbulanceId === amb.id ? 'amb-option active' : 'amb-option'}
                    onClick={() => setSelectedAmbulanceId(amb.id)}
                  >
                    <div>
                      <strong>{amb.vehicle_number}</strong> ({amb.category})
                      {amb.is_recommended && (
                        <span className="pill-recommended">Nearest Suitable</span>
                      )}
                      {!amb.is_suitable && (
                        <span className="pill-muted">Basic unit</span>
                      )}
                    </div>
                    <small>
                      {formatDistance(amb.distance_m)} away • GPS {amb.gps_age_seconds}s ago
                    </small>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button type="submit" className="btn-primary" disabled={submitting || !gps}>
            {submitting ? 'Dispatching...' : 'Request Ambulance'}
          </button>
        </form>
      ) : (
        <div className="tracking-panel">
          {trip && (
            <TripLifecycleBar
              status={trip.status}
              hasTripSummary={Boolean(trip.trip_summary)}
              lastDispatchEvent={trip.last_dispatch_event}
            />
          )}

          {isTrackingStale && (
            <div className="alert-banner alert-warning">
              Live tracking temporarily delayed — last ambulance GPS update was {ambulanceGpsAgeS}s
              ago. Waiting for driver connectivity...
            </div>
          )}

          <div className="status-card">
            <h2>Status: {trip?.status?.replace(/_/g, ' ').toUpperCase() || 'LOADING...'}</h2>
            {trip?.ambulance && (
              <p>
                <strong>Ambulance:</strong> {trip.ambulance.vehicle_number || 'Assigned'} (
                {trip.ambulance.category}) — Driver: {trip.ambulance.driver_name}
              </p>
            )}
            {trip?.hospital_name && (
              <p>
                <strong>Destination Hospital:</strong> {trip.hospital_name}
              </p>
            )}
            {(trip?.route_distance_m != null || trip?.route_duration_s != null) && (
              <p>
                <strong>Route Info:</strong> {formatDistance(trip.route_distance_m)} •{' '}
                <strong>ETA:</strong> {formatDuration(trip.route_duration_s)}
              </p>
            )}
            {trip?.ambulance?.location_updated_at && (
              <p className="hint-text">
                Last GPS update: {ambulanceGpsAgeS}s ago
              </p>
            )}

            <div className="header-actions" style={{ marginTop: '0.75rem' }}>
              {canCancel && (
                <button className="btn-danger" onClick={handleCancel}>
                  Cancel Request
                </button>
              )}
              {trip && ['completed', 'cancelled', 'expired'].includes(trip.status) && (
                <button className="btn-primary" onClick={handleNewRequest}>
                  New Request
                </button>
              )}
            </div>
          </div>

          {trip && (
            <LiveMap
              pickup={{ lat: trip.pickup_latitude, lng: trip.pickup_longitude }}
              ambulance={
                trip.ambulance?.latitude != null
                  ? {
                      lat: trip.ambulance.latitude,
                      lng: trip.ambulance.longitude,
                      label: trip.ambulance.vehicle_number || 'Ambulance'
                    }
                  : null
              }
              hospital={
                trip.hospital_latitude != null
                  ? {
                      lat: trip.hospital_latitude,
                      lng: trip.hospital_longitude,
                      name: trip.hospital_name
                    }
                  : null
              }
              routeGeoJson={trip.route_geojson}
            />
          )}

          {trip?.status === 'completed' && (
            <div className="status-card summary-card">
              <h3>Trip Summary</h3>
              <div className="summary-grid">
                <div>
                  <span className="summary-label">Hospital</span>
                  <strong>{trip.hospital_name || trip.trip_summary?.hospital_name || '—'}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Distance</span>
                  <strong>{formatDistance(trip.trip_summary?.total_distance_m)}</strong>
                </div>
                <div>
                  <span className="summary-label">Time to Pickup</span>
                  <strong>{formatDuration(trip.trip_summary?.time_to_pickup_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Pickup to Hospital</span>
                  <strong>{formatDuration(trip.trip_summary?.pickup_to_hospital_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Duration</span>
                  <strong>{formatDuration(trip.trip_summary?.total_duration_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Intersection Alerts</span>
                  <strong>
                    {trip.trip_summary?.alerts_triggered_count != null
                      ? `${trip.trip_summary.alerts_triggered_count} advance alert(s)`
                      : '—'}
                  </strong>
                </div>
              </div>
              <p className="hint-text" style={{ marginTop: '0.5rem' }}>
                Completed at{' '}
                {trip.completed_at ? new Date(trip.completed_at).toLocaleTimeString() : '—'}.
                CorridorX provides advance intersection notifications only.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
