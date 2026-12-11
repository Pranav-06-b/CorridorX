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
  const [gps, setGps] = useState(null)
  const [gpsError, setGpsError] = useState('')
  const [patientName, setPatientName] = useState('')
  const [requesterContact, setRequesterContact] = useState('')
  const [emergencyType, setEmergencyType] = useState(EMERGENCY_TYPES[0].id)
  const [victimChoice, setVictimChoice] = useState('1')
  const [customVictims, setCustomVictims] = useState('3')

  // REQ-01: Nearby online & fresh-GPS ambulance discovery
  const [availableAmbulances, setAvailableAmbulances] = useState([])
  const [loadingAmbulances, setLoadingAmbulances] = useState(false)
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
  const [loadingTrip, setLoadingTrip] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [demoMode, setDemoMode] = useState(false)
  const [demoTrip, setDemoTrip] = useState(null)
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
    setLoadingAmbulances(true)
    const { data, error: rpcErr } = await supabase.rpc('list_available_ambulances', {
      p_latitude: gps.lat,
      p_longitude: gps.lng,
      p_emergency_type: emergencyType
    })
    setLoadingAmbulances(false)
    if (rpcErr) {
      setDiscoveryNotice(`Ambulance discovery error: ${rpcErr.message}`)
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
    setLoadingTrip((prev) => prev || !trip)
    const { data, error: rpcErr } = await supabase.rpc('get_requester_trip', {
      p_request_id: session.id,
      p_token: session.access_token
    })
    setLoadingTrip(false)
    if (rpcErr) {
      setError(`Live tracking error: ${rpcErr.message}`)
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
  }, [session, trip])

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

  // Realtime ambulance GPS & request state updates without manual refresh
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

  const handleSubmit = async (e) => {
    e.preventDefault()
    const victimCount =
      victimChoice === 'Other' ? parseInt(customVictims, 10) : parseInt(victimChoice, 10)

    if (demoMode) {
      const lat = gps?.lat ?? 19.1334
      const lng = gps?.lng ?? 72.9133
      setDemoTrip({
        id: 'demo-req-1',
        status: 'accepted',
        emergency_type: emergencyType,
        victim_count: victimCount,
        pickup_latitude: lat,
        pickup_longitude: lng,
        hospital_name: null,
        hospital_latitude: null,
        hospital_longitude: null,
        route_distance_m: 1450,
        route_duration_s: 240,
        ambulance: {
          id: 'demo-amb-1',
          vehicle_number: 'MH12-CX-0001',
          category: 'ALS',
          driver_name: 'Demo Driver (Simulated)',
          latitude: lat + 0.006,
          longitude: lng + 0.006,
          location_updated_at: new Date().toISOString()
        },
        trip_summary: null
      })
      return
    }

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

    // Graceful fallback if Stage 3 7-arg overload isn't active yet
    if (
      result.error &&
      (result.error.code === 'PGRST202' || result.error.message?.includes('p_preferred_ambulance_id'))
    ) {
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

  const handleAdvanceDemo = () => {
    setDemoTrip((prev) => {
      if (!prev) return null
      if (prev.status === 'accepted') {
        return {
          ...prev,
          status: 'en_route_to_pickup',
          ambulance: {
            ...prev.ambulance,
            latitude: prev.pickup_latitude + 0.002,
            longitude: prev.pickup_longitude + 0.002,
            location_updated_at: new Date().toISOString()
          }
        }
      }
      if (prev.status === 'en_route_to_pickup') {
        return {
          ...prev,
          status: 'en_route_to_hospital',
          hospital_name: 'Dr. L H Hiranandani Hospital, Powai',
          hospital_latitude: 19.1205,
          hospital_longitude: 72.9163,
          route_distance_m: 2100,
          route_duration_s: 310,
          ambulance: {
            ...prev.ambulance,
            latitude: prev.pickup_latitude,
            longitude: prev.pickup_longitude,
            location_updated_at: new Date().toISOString()
          }
        }
      }
      if (prev.status === 'en_route_to_hospital') {
        return {
          ...prev,
          status: 'completed',
          completed_at: new Date().toISOString(),
          ambulance: {
            ...prev.ambulance,
            latitude: 19.1205,
            longitude: 72.9163,
            location_updated_at: new Date().toISOString()
          },
          trip_summary: {
            hospital_name: 'Dr. L H Hiranandani Hospital, Powai',
            total_distance_m: 3550,
            time_to_pickup_s: 210,
            pickup_to_hospital_s: 295,
            total_duration_s: 505,
            alerts_triggered_count: 1
          }
        }
      }
      return prev
    })
  }

  const activeTrip = demoMode ? demoTrip : trip
  const hasActiveSession = demoMode ? Boolean(demoTrip) : Boolean(session)

  const canCancel =
    activeTrip && ['searching', 'request_sent', 'accepted', 'en_route_to_pickup'].includes(activeTrip.status)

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
        <div className="header-actions">
          <button
            type="button"
            className={demoMode ? 'btn-danger' : 'btn-secondary'}
            onClick={() => {
              setDemoMode((v) => !v)
              setDemoTrip(null)
              setError('')
            }}
          >
            {demoMode ? 'Demo Mode: ON' : 'Demo Mode: OFF'}
          </button>
          <button className="back-button" onClick={onBack}>
            Switch Role
          </button>
        </div>
      </div>

      {demoMode && (
        <div className="alert-banner alert-warning">
          <strong>DEMO MODE ACTIVE (SIMULATED):</strong> Simulated requester workflow for live
          presentations. Turn Demo Mode OFF to use real Supabase dispatch.
        </div>
      )}

      {!isOnline && (
        <div className="alert-banner alert-error">
          Internet connection lost. Live tracking is temporarily unavailable and will resume
          automatically when connectivity returns.
        </div>
      )}

      {error && (
        <div className="alert-banner alert-error">
          <p>{error}</p>
          {session && (
            <button
              type="button"
              className="btn-secondary"
              style={{ marginTop: '0.5rem' }}
              onClick={handleNewRequest}
            >
              Reset Local Session &amp; Start New Request
            </button>
          )}
        </div>
      )}

      {!hasActiveSession ? (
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
                disabled={!gps || loadingAmbulances}
              >
                {loadingAmbulances ? 'Checking...' : 'Refresh List'}
              </button>
            </div>
            {discoveryNotice ? (
              <div className="alert-banner alert-warning" style={{ marginTop: '0.35rem' }}>
                <p>{discoveryNotice}</p>
              </div>
            ) : availableAmbulances.length === 0 ? (
              <p className="hint-text">
                No online ambulances with recent valid GPS found right now. Make sure the driver is
                signed in and Online, or submit to join the dispatch queue.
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
                      {amb.status && (
                        <span className={amb.status === 'online' ? 'pill-recommended' : 'pill-muted'}>
                          {amb.status.toUpperCase()}
                        </span>
                      )}
                      {amb.is_recommended && (
                        <span className="pill-recommended">Nearest Suitable</span>
                      )}
                    </div>
                    <small>
                      {amb.distance_m != null ? `${formatDistance(amb.distance_m)} away` : 'Location pending'} •{' '}
                      {amb.gps_age_seconds != null ? `GPS ${amb.gps_age_seconds}s ago` : 'No GPS yet'}
                    </small>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button type="submit" className="btn-primary" disabled={submitting || (!gps && !demoMode)}>
            {submitting ? 'Dispatching...' : 'Request Ambulance'}
          </button>
        </form>
      ) : (
        <div className="tracking-panel">
          {activeTrip && (
            <TripLifecycleBar
              status={activeTrip.status}
              hasTripSummary={Boolean(activeTrip.trip_summary)}
              lastDispatchEvent={activeTrip.last_dispatch_event}
            />
          )}

          {!demoMode && isTrackingStale && (
            <div className="alert-banner alert-warning">
              Live tracking temporarily delayed — last ambulance GPS update was {ambulanceGpsAgeS}s
              ago. Waiting for driver connectivity...
            </div>
          )}

          <div className="status-card">
            <h2>
              Status:{' '}
              {loadingTrip && !activeTrip
                ? 'LOADING TRIP...'
                : activeTrip?.status?.replace(/_/g, ' ').toUpperCase() || 'LOADING...'}
            </h2>
            {activeTrip?.ambulance && (
              <p>
                <strong>Ambulance:</strong> {activeTrip.ambulance.vehicle_number || 'Assigned'} (
                {activeTrip.ambulance.category}) — Driver: {activeTrip.ambulance.driver_name}
              </p>
            )}
            {activeTrip?.hospital_name && (
              <p>
                <strong>Destination Hospital:</strong> {activeTrip.hospital_name}
              </p>
            )}
            {(activeTrip?.route_distance_m != null || activeTrip?.route_duration_s != null) && (
              <p>
                <strong>Route Info:</strong> {formatDistance(activeTrip.route_distance_m)} •{' '}
                <strong>ETA:</strong> {formatDuration(activeTrip.route_duration_s)}
              </p>
            )}
            {!demoMode && activeTrip?.ambulance?.location_updated_at && (
              <p className="hint-text">Last GPS update: {ambulanceGpsAgeS}s ago</p>
            )}

            <div className="header-actions" style={{ marginTop: '0.75rem' }}>
              {demoMode && activeTrip && activeTrip.status !== 'completed' && (
                <button type="button" className="btn-primary" onClick={handleAdvanceDemo}>
                  Advance Demo Step
                </button>
              )}
              {!demoMode && canCancel && (
                <button className="btn-danger" onClick={handleCancel}>
                  Cancel Request
                </button>
              )}
              {(demoMode
                ? activeTrip?.status === 'completed'
                : activeTrip && ['completed', 'cancelled', 'expired'].includes(activeTrip.status)) && (
                <button
                  className="btn-primary"
                  onClick={() => (demoMode ? setDemoTrip(null) : handleNewRequest())}
                >
                  New Request
                </button>
              )}
            </div>
          </div>

          {activeTrip && (
            <LiveMap
              pickup={{ lat: activeTrip.pickup_latitude, lng: activeTrip.pickup_longitude }}
              ambulance={
                activeTrip.ambulance?.latitude != null
                  ? {
                      lat: activeTrip.ambulance.latitude,
                      lng: activeTrip.ambulance.longitude,
                      label: activeTrip.ambulance.vehicle_number || 'Ambulance'
                    }
                  : null
              }
              hospital={
                activeTrip.hospital_latitude != null
                  ? {
                      lat: activeTrip.hospital_latitude,
                      lng: activeTrip.hospital_longitude,
                      name: activeTrip.hospital_name
                    }
                  : null
              }
              routeGeoJson={activeTrip.route_geojson}
            />
          )}

          {activeTrip?.status === 'completed' && (
            <div className="status-card summary-card">
              <h3>Trip Summary</h3>
              <div className="summary-grid">
                <div>
                  <span className="summary-label">Hospital</span>
                  <strong>{activeTrip.hospital_name || activeTrip.trip_summary?.hospital_name || '—'}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Distance</span>
                  <strong>{formatDistance(activeTrip.trip_summary?.total_distance_m)}</strong>
                </div>
                <div>
                  <span className="summary-label">Time to Pickup</span>
                  <strong>{formatDuration(activeTrip.trip_summary?.time_to_pickup_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Pickup to Hospital</span>
                  <strong>{formatDuration(activeTrip.trip_summary?.pickup_to_hospital_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Duration</span>
                  <strong>{formatDuration(activeTrip.trip_summary?.total_duration_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Intersection Alerts</span>
                  <strong>
                    {activeTrip.trip_summary?.alerts_triggered_count != null
                      ? `${activeTrip.trip_summary.alerts_triggered_count} advance alert(s)`
                      : '—'}
                  </strong>
                </div>
              </div>
              <p className="hint-text" style={{ marginTop: '0.5rem' }}>
                Completed at{' '}
                {activeTrip.completed_at ? new Date(activeTrip.completed_at).toLocaleTimeString() : '—'}.
                CorridorX provides advance intersection notifications only.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
