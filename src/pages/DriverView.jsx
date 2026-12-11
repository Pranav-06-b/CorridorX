import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../supabaseClient'
import {
  fetchRoute
} from '../services/osrm'
import LiveMap from '../components/LiveMap'
import TripLifecycleBar from '../components/TripLifecycleBar'
import {
  ALERT_TRIGGER_DISTANCE_M,
  GPS_ACCURACY_LIMIT_M,
  findIntersectionsAlongRoute,
  formatDistance,
  formatDuration,
  haversineMeters
} from '../utils/corridor'

const FIXED_HOSPITALS = [
  {
    name: 'Deenanath Mangeshkar Hospital',
    address: 'Erandwane, Pune',
    latitude: 18.502,
    longitude: 73.8328
  },
  {
    name: 'Mai Mangeshkar Hospital',
    address: 'Warje, Pune',
    latitude: 18.4865,
    longitude: 73.8065
  }
]

export default function DriverView({ onBack }) {
  const [user, setUser] = useState(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')

  const [ambulance, setAmbulance] = useState(null)
  const [request, setRequest] = useState(null)
  const [completedSummary, setCompletedSummary] = useState(null)
  const [intersections, setIntersections] = useState([])
  const [hospitals, setHospitals] = useState([])

  // Route & guidance
  const [routeGeoJson, setRouteGeoJson] = useState(null)
  const [routeMeta, setRouteMeta] = useState({ distanceM: null, durationS: null, steps: [] })
  const [activeAlertIds, setActiveAlertIds] = useState([])

  // GPS & connectivity (REQ-09)
  const [gps, setGps] = useState(null)
  const [gpsError, setGpsError] = useState('')
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [error, setError] = useState('')
  const [secondsLeft, setSecondsLeft] = useState(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const lastGpsSentRef = useRef(0)
  const requestRef = useRef(null)
  const intersectionsRef = useRef([])
  const gpsTrailRef = useRef([])

  useEffect(() => {
    requestRef.current = request
  }, [request])

  useEffect(() => {
    intersectionsRef.current = intersections
  }, [intersections])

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

  // Keep screen awake during active foreground trip if Wake Lock API is available
  useEffect(() => {
    if (!request || !navigator.wakeLock) return
    let sentinel = null
    navigator.wakeLock
      .request('screen')
      .then((s) => {
        sentinel = s
      })
      .catch(() => {})
    return () => {
      sentinel?.release?.().catch(() => {})
    }
  }, [request])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setUser(data.session?.user ?? null))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  const loadDriverData = useCallback(async () => {
    if (!user) return
    const { data: ambData, error: ambErr } = await supabase
      .from('ambulances')
      .select('*')
      .maybeSingle()
    if (ambErr) {
      setError(`Could not load ambulance profile: ${ambErr.message}`)
    } else if (ambData) {
      setAmbulance(ambData)
    }

    const { data: intData } = await supabase.from('intersections').select('*')
    if (intData) setIntersections(intData)

    const { data: hospData } = await supabase
      .from('hospitals')
      .select('*')
      .eq('is_active', true)
    if (hospData) {
      setHospitals(hospData)
    }
  }, [user])

  useEffect(() => {
    const t = setTimeout(() => {
      loadDriverData()
    }, 0)
    return () => clearTimeout(t)
  }, [loadDriverData])

  const pollAssignedRequest = useCallback(async () => {
    if (!user || !navigator.onLine) return
    const { data, error: rpcErr } = await supabase.rpc('get_driver_assigned_request')
    if (rpcErr) {
      setError(`Sync error: ${rpcErr.message}`)
      return
    }
    setError('')
    setRequest(data)
    if (data?.route_geojson) {
      setRouteGeoJson(data.route_geojson)
    }
    if (data?.route_distance_m != null || data?.route_duration_s != null) {
      setRouteMeta((prev) => ({
        ...prev,
        distanceM: data.route_distance_m ?? prev.distanceM,
        durationS: data.route_duration_s ?? prev.durationS
      }))
    }
    if (!data) {
      setRouteGeoJson(null)
      setRouteMeta({ distanceM: null, durationS: null, steps: [] })
      setActiveAlertIds([])
    }
  }, [user])

  useEffect(() => {
    if (!user) return
    const initial = setTimeout(() => {
      pollAssignedRequest()
    }, 0)
    const timer = setInterval(pollAssignedRequest, 3000)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
    }
  }, [user, pollAssignedRequest])

  // 30-second countdown for incoming request
  useEffect(() => {
    if (request?.status !== 'request_sent' || !request?.dispatch_expires_at) {
      return
    }
    const update = () => {
      const diff = Math.max(
        0,
        Math.ceil((new Date(request.dispatch_expires_at).getTime() - Date.now()) / 1000)
      )
      setSecondsLeft(diff)
    }
    const initial = setTimeout(update, 0)
    const timer = setInterval(update, 1000)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
    }
  }, [request])

  // Foreground GPS watchPosition -> send every ~3s (REQ-09)
  useEffect(() => {
    if (!user || !navigator.geolocation) return
    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const nextGps = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          heading: pos.coords.heading,
          accuracy: pos.coords.accuracy,
          updatedAt: Date.now()
        }
        setGps(nextGps)
        setGpsError('')

        const activeReq = requestRef.current
        if (activeReq && ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(activeReq.status)) {
          gpsTrailRef.current.push({ lat: nextGps.lat, lng: nextGps.lng })
        }

        const now = Date.now()
        if (now - lastGpsSentRef.current < 3000 || !navigator.onLine) return
        lastGpsSentRef.current = now

        const { error: locErr } = await supabase.rpc('update_driver_location', {
          p_latitude: nextGps.lat,
          p_longitude: nextGps.lng,
          p_heading: nextGps.heading,
          p_accuracy_m: nextGps.accuracy,
          p_request_id: activeReq?.id ?? null
        })
        if (locErr) {
          setError(`GPS sync reconnecting: ${locErr.message}`)
          return
        }

        // Automatic route-aware intersection alert check (REQ-07/09)
        if (
          activeReq &&
          ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(activeReq.status) &&
          nextGps.accuracy != null &&
          nextGps.accuracy <= GPS_ACCURACY_LIMIT_M
        ) {
          const nextActive = []
          for (const intItem of intersectionsRef.current) {
            const dist = haversineMeters(
              nextGps.lat,
              nextGps.lng,
              intItem.latitude,
              intItem.longitude
            )
            if (dist <= ALERT_TRIGGER_DISTANCE_M) {
              const { data: triggered, error: trigErr } = await supabase.rpc(
                'trigger_intersection_alert',
                {
                  p_request_id: activeReq.id,
                  p_intersection_id: intItem.id
                }
              )
              if (trigErr) {
                setError(`Intersection alert error: ${trigErr.message}`)
              } else if (triggered) {
                nextActive.push(intItem.id)
              }
            } else if (dist > 30) {
              await supabase.rpc('clear_intersection_alert', {
                p_request_id: activeReq.id,
                p_intersection_id: intItem.id
              })
            }
          }
          setActiveAlertIds(nextActive)
        }
      },
      (err) => {
        setGpsError(`GPS error: ${err.message}`)
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
    )
    return () => navigator.geolocation.clearWatch(watchId)
  }, [user])

  // Fetch OSRM route to pickup when accepted
  useEffect(() => {
    if (
      request?.status === 'accepted' &&
      gps &&
      request.pickup_latitude != null &&
      !routeGeoJson
    ) {
      fetchRoute(gps.lat, gps.lng, request.pickup_latitude, request.pickup_longitude)
        .then(async (r) => {
          setRouteGeoJson(r.geometry)
          setRouteMeta({ distanceM: r.distanceM, durationS: r.durationS, steps: r.steps || [] })

          let res = await supabase.rpc('set_request_route', {
            p_request_id: request.id,
            p_route_geojson: r.geometry,
            p_distance_m: r.distanceM,
            p_duration_s: r.durationS
          })
          if (res.error && (res.error.code === 'PGRST202' || res.error.message?.includes('p_distance_m'))) {
            await supabase.rpc('set_request_route', {
              p_request_id: request.id,
              p_route_geojson: r.geometry
            })
          }
          pollAssignedRequest()
        })
        .catch((err) => setError(`Routing unavailable: ${err.message}`))
    }
  }, [request, gps, routeGeoJson, pollAssignedRequest])

  // Build the 2 fixed hospitals (Deenanath & Mai Mangeshkar), matching DB IDs when present
  const selectableHospitals = useMemo(
    () =>
      FIXED_HOSPITALS.map((fixed) => {
        const dbMatch = hospitals.find(
          (h) => h.name?.toLowerCase().includes(fixed.name.split(' ')[0].toLowerCase())
        )
        return dbMatch ? { ...fixed, ...dbMatch } : fixed
      }),
    [hospitals]
  )

  const routeIntersections = useMemo(
    () => findIntersectionsAlongRoute(routeGeoJson, intersections, gps, activeAlertIds),
    [routeGeoJson, intersections, gps, activeAlertIds]
  )

  const highlightedIntersectionIds = useMemo(
    () => routeIntersections.map((i) => i.id),
    [routeIntersections]
  )

  const handleLogin = async (e) => {
    e.preventDefault()
    setAuthError('')
    const { error: signErr } = await supabase.auth.signInWithPassword({ email, password })
    if (signErr) setAuthError(signErr.message)
  }

  const handleToggleStatus = async () => {
    const next = ambulance?.status === 'online' ? 'offline' : 'online'
    const { error: rpcErr } = await supabase.rpc('set_driver_status', { p_status: next })
    if (rpcErr) {
      setError(rpcErr.message)
      return
    }
    loadDriverData()
  }

  const handleAccept = async () => {
    gpsTrailRef.current = gps ? [{ lat: gps.lat, lng: gps.lng }] : []
    setCompletedSummary(null)
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    const { data, error: rpcErr } = await supabase.rpc('accept_emergency_request', {
      p_request_id: request.id
    })
    if (rpcErr || !data) {
      setError(rpcErr?.message || 'Request expired or already reassigned.')
    }
    pollAssignedRequest()
  }

  const handleReject = async () => {
    await supabase.rpc('reject_emergency_request', { p_request_id: request.id })
    setRequest(null)
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    loadDriverData()
  }

  const handleConfirmPickup = async () => {
    await supabase.rpc('confirm_pickup', { p_request_id: request.id })
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    pollAssignedRequest()
  }

  const handleSelectHospital = async (hosp) => {
    try {
      setError('')
      let hospitalRecord = hosp

      // Ensure hospital exists in DB (e.g. Mai Mangeshkar if not yet seeded)
      if (!hospitalRecord.id) {
        const { data: regData, error: regErr } = await supabase.rpc('register_custom_hospital', {
          p_name: hosp.name,
          p_address: hosp.address || 'Pune, Maharashtra',
          p_latitude: hosp.latitude,
          p_longitude: hosp.longitude
        })
        if (regErr) {
          setError(`Could not register hospital: ${regErr.message}`)
          return
        }
        hospitalRecord = regData
        loadDriverData()
      }

      const fromLat = gps?.lat ?? request.pickup_latitude
      const fromLng = gps?.lng ?? request.pickup_longitude
      const route = await fetchRoute(
        fromLat,
        fromLng,
        hospitalRecord.latitude,
        hospitalRecord.longitude
      )
      setRouteGeoJson(route.geometry)
      setRouteMeta({
        distanceM: route.distanceM,
        durationS: route.durationS,
        steps: route.steps || []
      })

      let res = await supabase.rpc('select_hospital', {
        p_request_id: request.id,
        p_hospital_id: hospitalRecord.id,
        p_route_geojson: route.geometry,
        p_distance_m: route.distanceM,
        p_duration_s: route.durationS
      })
      if (res.error && (res.error.code === 'PGRST202' || res.error.message?.includes('p_distance_m'))) {
        res = await supabase.rpc('select_hospital', {
          p_request_id: request.id,
          p_hospital_id: hospitalRecord.id,
          p_route_geojson: route.geometry
        })
      }
      if (res.error) {
        setError(res.error.message)
        return
      }
      pollAssignedRequest()
    } catch (err) {
      setError(`Could not route to hospital: ${err.message}`)
    }
  }

  const handleCompleteTrip = async () => {
    const now = Date.now()
    const createdMs = request?.created_at ? new Date(request.created_at).getTime() : null
    const pickupMs = request?.pickup_confirmed_at
      ? new Date(request.pickup_confirmed_at).getTime()
      : null

    let clientDistM = 0
    for (let i = 1; i < gpsTrailRef.current.length; i++) {
      clientDistM += haversineMeters(
        gpsTrailRef.current[i - 1].lat,
        gpsTrailRef.current[i - 1].lng,
        gpsTrailRef.current[i].lat,
        gpsTrailRef.current[i].lng
      )
    }

    const fallbackSummary = {
      total_distance_m: Math.round(clientDistM),
      time_to_pickup_s: createdMs && pickupMs ? Math.round((pickupMs - createdMs) / 1000) : null,
      pickup_to_hospital_s: pickupMs ? Math.round((now - pickupMs) / 1000) : null,
      total_duration_s: createdMs ? Math.round((now - createdMs) / 1000) : null,
      hospital_name: request?.hospital_name || '—'
    }

    const { data, error: rpcErr } = await supabase.rpc('complete_trip', {
      p_request_id: request.id,
      p_trip_summary: fallbackSummary
    })
    if (rpcErr) {
      setError(`Could not complete trip: ${rpcErr.message}`)
      return
    }

    const serverSummary = data && typeof data === 'object' && data.trip_summary ? data.trip_summary : fallbackSummary
    setCompletedSummary({
      ...serverSummary,
      hospital_name: serverSummary.hospital_name || request?.hospital_name,
      emergency_type: request?.emergency_type,
      victim_count: request?.victim_count
    })

    setRequest(null)
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    setActiveAlertIds([])
    gpsTrailRef.current = []
    loadDriverData()
  }

  const handleClearOngoingTrip = async () => {
    if (!request?.id) return
    const { error: rpcErr } = await supabase.rpc('cancel_driver_trip', {
      p_request_id: request.id
    })
    if (rpcErr) {
      setError(`Could not clear trip: ${rpcErr.message}`)
      return
    }
    setRequest(null)
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    setActiveAlertIds([])
    gpsTrailRef.current = []
    loadDriverData()
  }

  const gpsAgeS = gps ? Math.round((nowMs - gps.updatedAt) / 1000) : null
  const isGpsLowAccuracy = gps?.accuracy != null && gps.accuracy > GPS_ACCURACY_LIMIT_M

  return (
    <section className="role-view">
      <div className="role-view-header">
        <div>
          <span className="badge badge-driver">Ambulance Driver</span>
          <h1>Driver Dispatch &amp; Navigation</h1>
        </div>
        <div className="header-actions">
          {user && (
            <button className="back-button" onClick={() => supabase.auth.signOut()}>
              Sign Out
            </button>
          )}
          <button className="back-button" onClick={onBack}>
            Switch Role
          </button>
        </div>
      </div>

      {!isOnline && (
        <div className="alert-banner alert-error">
          Internet connectivity lost. GPS and trip sync paused — reconnecting automatically when
          online.
        </div>
      )}

      {error && <div className="alert-banner alert-error">{error}</div>}
      {gpsError && <div className="alert-banner alert-error">{gpsError}</div>}

      {!user ? (
        <form className="card-form" onSubmit={handleLogin}>
          <h2>Driver Sign In</h2>
          <p className="hint-text">
            Authenticated driver account linked to a registered ambulance is required before going
            online.
          </p>
          {authError && <p className="error-text">{authError}</p>}
          <label>
            Email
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
            Sign In
          </button>
        </form>
      ) : (
        <div className="tracking-panel">
          <div className="status-card">
            <p>
              <strong>Ambulance:</strong> {ambulance?.vehicle_number || '—'} (
              {ambulance?.category || '—'}) | <strong>Status:</strong>{' '}
              {ambulance?.status?.toUpperCase() || '—'}
            </p>
            <p>
              <strong>Foreground GPS:</strong>{' '}
              {gps ? (
                <>
                  {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)} (±{Math.round(gps.accuracy || 0)}m,{' '}
                  {gpsAgeS}s ago)
                  {isGpsLowAccuracy && (
                    <span className="status-pill status-pill-warn" style={{ marginLeft: '0.5rem' }}>
                      Accuracy &gt; 50m — intersection alerts paused
                    </span>
                  )}
                </>
              ) : (
                'Waiting for GPS...'
              )}
            </p>
            <p className="hint-text">
              Keep this driver screen open in the foreground during trips. Follow all traffic rules
              and signals.
            </p>
            {ambulance?.status !== 'busy' && (
              <button
                className="btn-primary"
                style={{ marginTop: '0.6rem' }}
                onClick={handleToggleStatus}
              >
                {ambulance?.status === 'online' ? 'Go Offline' : 'Go Online'}
              </button>
            )}
          </div>

          {request && (
            <TripLifecycleBar status={request.status} hasTripSummary={false} />
          )}

          {request?.status === 'request_sent' && secondsLeft !== 0 && (
            <div className="alert-banner alert-warning">
              <h3>Incoming Emergency Request ({secondsLeft ?? '—'}s)</h3>
              <p>
                {request.emergency_type} • {request.victim_count} victim(s) •{' '}
                {request.requester_name || 'Anonymous Patient'} ({request.requester_contact})
              </p>
              <div className="header-actions" style={{ marginTop: '0.6rem' }}>
                <button className="btn-primary" onClick={handleAccept}>
                  Accept
                </button>
                <button className="btn-danger" onClick={handleReject}>
                  Reject
                </button>
              </div>
            </div>
          )}

          {request && request.status !== 'request_sent' && (
            <div className="status-card">
              <h3>Active Trip: {request.status.replace(/_/g, ' ').toUpperCase()}</h3>
              <p>
                <strong>Patient:</strong> {request.requester_name || 'Not provided'} •{' '}
                <strong>Contact:</strong> {request.requester_contact} •{' '}
                <strong>Emergency:</strong> {request.emergency_type} ({request.victim_count}{' '}
                victim(s))
              </p>
              {request.hospital_name && (
                <p>
                  <strong>Destination Hospital:</strong> {request.hospital_name}
                </p>
              )}
              {(routeMeta.distanceM != null || routeMeta.durationS != null) && (
                <p>
                  <strong>Route:</strong> {formatDistance(routeMeta.distanceM)} •{' '}
                  <strong>Estimated Time:</strong> {formatDuration(routeMeta.durationS)}
                </p>
              )}

              {routeMeta.steps.length > 0 &&
                ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(
                  request.status
                ) && (
                  <div className="guidance-box">
                    <strong>Route Guidance (Follow Traffic Rules):</strong>
                    <ol className="guidance-steps">
                      {routeMeta.steps.slice(0, 4).map((step, i) => (
                        <li key={i}>
                          {step.instruction} ({formatDistance(step.distanceM)})
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

              {['accepted', 'en_route_to_pickup'].includes(request.status) && (
                <button
                  className="btn-primary"
                  style={{ marginTop: '0.75rem' }}
                  onClick={handleConfirmPickup}
                >
                  Pickup
                </button>
              )}

              {request.status === 'hospital_selection' && (
                <div style={{ marginTop: '0.75rem' }}>
                  <h4>Select Destination Hospital</h4>
                  <div className="hospital-list">
                    {selectableHospitals.map((h) => (
                      <button
                        key={h.name}
                        className="role-button"
                        onClick={() => handleSelectHospital(h)}
                      >
                        <strong>{h.name}</strong>
                        {h.address && <div className="hint-text">{h.address}</div>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {request.status === 'en_route_to_hospital' && (
                <button
                  className="btn-primary"
                  style={{ marginTop: '0.75rem' }}
                  onClick={handleCompleteTrip}
                >
                  Complete Trip
                </button>
              )}

              <button
                type="button"
                className="btn-danger"
                style={{ marginTop: '0.75rem', marginLeft: '0.5rem' }}
                onClick={handleClearOngoingTrip}
              >
                Clear Ongoing Trip
              </button>
            </div>
          )}

          {/* REQ-05: Route-matched upcoming intersections */}
          {request &&
            ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(request.status) && (
              <div className="status-card">
                <h3>Upcoming Intersections on Route</h3>
                {routeIntersections.length === 0 ? (
                  <p className="hint-text">
                    No mapped CorridorX intersections lie along this active route.
                  </p>
                ) : (
                  <ul className="route-int-list">
                    {routeIntersections.map((intItem) => (
                      <li key={intItem.id} className={`route-int-item status-${intItem.status}`}>
                        <div>
                          <strong>{intItem.name}</strong> ({intItem.device_code}) •{' '}
                          {intItem.approachDirection}
                        </div>
                        <div>
                          {intItem.distanceFromAmbulanceM != null && (
                            <span>{formatDistance(intItem.distanceFromAmbulanceM)} • </span>
                          )}
                          <span className="status-pill">
                            {intItem.status === 'alert_active'
                              ? 'ALERT ACTIVE (<=200m)'
                              : intItem.status === 'within_200m'
                                ? 'IN 200m ZONE'
                                : intItem.status === 'passed'
                                  ? 'PASSED'
                                  : 'EXPECTED AHEAD'}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

          {/* REQ-08: Driver Operational Trip Summary */}
          {!request && completedSummary && (
            <div className="status-card summary-card">
              <div className="section-row">
                <h3>Operational Trip Summary</h3>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setCompletedSummary(null)}
                >
                  Done / Standby
                </button>
              </div>
              <div className="summary-grid">
                <div>
                  <span className="summary-label">Hospital</span>
                  <strong>{completedSummary.hospital_name || '—'}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Distance</span>
                  <strong>{formatDistance(completedSummary.total_distance_m)}</strong>
                </div>
                <div>
                  <span className="summary-label">Time to Pickup</span>
                  <strong>{formatDuration(completedSummary.time_to_pickup_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Pickup to Hospital</span>
                  <strong>{formatDuration(completedSummary.pickup_to_hospital_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Trip Duration</span>
                  <strong>{formatDuration(completedSummary.total_duration_s)}</strong>
                </div>
                <div>
                  <span className="summary-label">Alerts Triggered</span>
                  <strong>{completedSummary.alerts_triggered_count ?? '—'}</strong>
                </div>
              </div>

              {Array.isArray(completedSummary.intersections_encountered) && (
                <div style={{ marginTop: '0.75rem' }}>
                  <strong>Intersection Activity Log:</strong>
                  {completedSummary.intersections_encountered.length === 0 ? (
                    <p className="hint-text">No intersection alerts recorded during this trip.</p>
                  ) : (
                    <ul className="route-int-list" style={{ marginTop: '0.35rem' }}>
                      {completedSummary.intersections_encountered.map((ev, idx) => (
                        <li key={idx} className="route-int-item">
                          <div>
                            <strong>{ev.intersection_name}</strong> ({ev.device_code}) •{' '}
                            {ev.approach_direction}
                          </div>
                          <div>
                            Status: <strong>{ev.status}</strong> • Triggered{' '}
                            {ev.triggered_at
                              ? new Date(ev.triggered_at).toLocaleTimeString()
                              : '—'}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <p className="hint-text" style={{ marginTop: '0.5rem' }}>
                Note: CorridorX records intersection notification activity only; traffic signals
                remain under standard control.
              </p>
            </div>
          )}

          <LiveMap
            pickup={
              request?.pickup_latitude != null
                ? { lat: request.pickup_latitude, lng: request.pickup_longitude }
                : null
            }
            ambulance={gps ? { lat: gps.lat, lng: gps.lng, label: ambulance?.vehicle_number } : null}
            hospital={
              request?.hospital_latitude != null
                ? {
                    lat: request.hospital_latitude,
                    lng: request.hospital_longitude,
                    name: request.hospital_name
                  }
                : null
            }
            intersections={intersections}
            highlightedIntersectionIds={highlightedIntersectionIds}
            activeAlertIntersectionIds={activeAlertIds}
            routeGeoJson={routeGeoJson}
          />
        </div>
      )}
    </section>
  )
}
