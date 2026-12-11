import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../supabaseClient'
import { fetchRoute, rankHospitalsByRoadDistance } from '../services/osrm'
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
  const [rankedHospitals, setRankedHospitals] = useState([])
  const [loadingHospitals, setLoadingHospitals] = useState(false)
  const [hospitalRankError, setHospitalRankError] = useState('')

  // Route & guidance
  const [routeGeoJson, setRouteGeoJson] = useState(null)
  const [routeMeta, setRouteMeta] = useState({ distanceM: null, durationS: null, steps: [] })
  const [activeAlertIds, setActiveAlertIds] = useState([])

  // Real GPS & Controlled Test GPS Mode
  const [gps, setGps] = useState(null)
  const [gpsError, setGpsError] = useState('')
  const [testGpsEnabled, setTestGpsEnabled] = useState(false)
  const [testRouteStep, setTestRouteStep] = useState(0)
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [demoMode, setDemoMode] = useState(false)
  const [demoAmbStatus, setDemoAmbStatus] = useState('offline')
  const [demoReq, setDemoReq] = useState(null)
  const [demoStep, setDemoStep] = useState(0)
  const [error, setError] = useState('')
  const [secondsLeft, setSecondsLeft] = useState(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const lastGpsSentRef = useRef(0)
  const latestGpsRef = useRef(null)
  const requestRef = useRef(null)
  const intersectionsRef = useRef([])
  const gpsTrailRef = useRef([])
  const testGpsEnabledRef = useRef(false)

  useEffect(() => {
    requestRef.current = request
  }, [request])

  useEffect(() => {
    intersectionsRef.current = intersections
  }, [intersections])

  useEffect(() => {
    testGpsEnabledRef.current = testGpsEnabled
  }, [testGpsEnabled])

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
      if (!session?.user) {
        setAmbulance(null)
        setRequest(null)
        setRouteGeoJson(null)
        setRankedHospitals([])
      }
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

    const { data: intData, error: intErr } = await supabase.from('intersections').select('*')
    if (intErr) {
      setError(`Could not load intersections: ${intErr.message}`)
    } else if (intData) {
      setIntersections(intData)
    }

    const { data: hospData, error: hospErr } = await supabase
      .from('hospitals')
      .select('*')
      .eq('is_active', true)
    if (hospErr) {
      setHospitalRankError(`Could not load hospitals from database: ${hospErr.message}`)
    } else if (hospData) {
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

  const sendLocationAndEvaluateAlerts = useCallback(async (coordsObj) => {
    if (!coordsObj || !navigator.onLine) return
    const activeReq = requestRef.current

    if (
      activeReq &&
      ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(activeReq.status)
    ) {
      gpsTrailRef.current.push({ lat: coordsObj.lat, lng: coordsObj.lng })
    }

    const { error: locErr } = await supabase.rpc('update_driver_location', {
      p_latitude: coordsObj.lat,
      p_longitude: coordsObj.lng,
      p_heading: coordsObj.heading ?? null,
      p_accuracy_m: coordsObj.accuracy ?? null,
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
      coordsObj.accuracy != null &&
      coordsObj.accuracy <= GPS_ACCURACY_LIMIT_M
    ) {
      const nextActive = []
      for (const intItem of intersectionsRef.current) {
        const dist = haversineMeters(
          coordsObj.lat,
          coordsObj.lng,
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
  }, [])

  // Foreground real GPS watchPosition + stationary keep-alive heartbeat (~5s)
  useEffect(() => {
    if (!user || !navigator.geolocation) return

    const handlePosition = (pos) => {
      if (testGpsEnabledRef.current) return
      const nextGps = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
        accuracy: pos.coords.accuracy,
        updatedAt: Date.now(),
        isSimulated: false
      }
      latestGpsRef.current = nextGps
      setGps(nextGps)
      setGpsError('')

      const now = Date.now()
      if (now - lastGpsSentRef.current < 3000) return
      lastGpsSentRef.current = now
      sendLocationAndEvaluateAlerts(nextGps)
    }

    const watchId = navigator.geolocation.watchPosition(
      handlePosition,
      (err) => {
        if (!testGpsEnabledRef.current) setGpsError(`GPS error: ${err.message}`)
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
    )

    // Keep stationary online devices fresh in DB so dispatch & requester discovery work reliably
    const heartbeat = setInterval(() => {
      if (testGpsEnabledRef.current || !navigator.onLine) return
      const now = Date.now()
      if (now - lastGpsSentRef.current >= 5000 && latestGpsRef.current) {
        lastGpsSentRef.current = now
        sendLocationAndEvaluateAlerts({ ...latestGpsRef.current, updatedAt: now })
      }
    }, 5000)

    return () => {
      navigator.geolocation.clearWatch(watchId)
      clearInterval(heartbeat)
    }
  }, [user, sendLocationAndEvaluateAlerts])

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

  // Rank 5 nearest hospitals from Supabase via OSRM road distance (REQ-05 / REQ-14)
  const computeNearestHospitals = useCallback(() => {
    if (request?.status !== 'hospital_selection') return
    if (hospitals.length === 0) {
      setRankedHospitals([])
      return
    }
    setLoadingHospitals(true)
    setHospitalRankError('')
    const fromLat = gps?.lat ?? request.pickup_latitude
    const fromLng = gps?.lng ?? request.pickup_longitude

    rankHospitalsByRoadDistance(fromLat, fromLng, hospitals)
      .then((ranked) => {
        setRankedHospitals(ranked)
        setLoadingHospitals(false)
      })
      .catch((err) => {
        setRankedHospitals([])
        setLoadingHospitals(false)
        setHospitalRankError(`Road distance routing unavailable: ${err.message}`)
      })
  }, [request, hospitals, gps])

  useEffect(() => {
    const t = setTimeout(() => {
      computeNearestHospitals()
    }, 0)
    return () => clearTimeout(t)
  }, [computeNearestHospitals])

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
    if (next === 'online' && latestGpsRef.current) {
      await sendLocationAndEvaluateAlerts(latestGpsRef.current)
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
    const { error: rpcErr } = await supabase.rpc('confirm_pickup', { p_request_id: request.id })
    if (rpcErr) {
      setError(`Could not confirm pickup: ${rpcErr.message}`)
      return
    }
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    pollAssignedRequest()
  }

  const handleSelectHospital = async (hosp) => {
    try {
      setError('')
      const fromLat = gps?.lat ?? request.pickup_latitude
      const fromLng = gps?.lng ?? request.pickup_longitude
      const route = await fetchRoute(fromLat, fromLng, hosp.latitude, hosp.longitude)
      setRouteGeoJson(route.geometry)
      setRouteMeta({
        distanceM: route.distanceM,
        durationS: route.durationS,
        steps: route.steps || []
      })

      let res = await supabase.rpc('select_hospital', {
        p_request_id: request.id,
        p_hospital_id: hosp.id,
        p_route_geojson: route.geometry,
        p_distance_m: route.distanceM,
        p_duration_s: route.durationS
      })
      if (res.error && (res.error.code === 'PGRST202' || res.error.message?.includes('p_distance_m'))) {
        res = await supabase.rpc('select_hospital', {
          p_request_id: request.id,
          p_hospital_id: hosp.id,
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

    const serverSummary =
      data && typeof data === 'object' && data.trip_summary ? data.trip_summary : fallbackSummary
    setCompletedSummary({
      ...serverSummary,
      hospital_name: serverSummary.hospital_name || request?.hospital_name,
      emergency_type: request?.emergency_type,
      victim_count: request?.victim_count
    })

    setRequest(null)
    setRouteGeoJson(null)
    setRouteMeta({ distanceM: null, durationS: null, steps: [] })
    setRankedHospitals([])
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
    setRankedHospitals([])
    setActiveAlertIds([])
    gpsTrailRef.current = []
    await loadDriverData()
    await pollAssignedRequest()
  }

  // Controlled Test GPS Mode: step along active route or jump near an intersection (clearly labeled simulated)
  const handleStepAlongRoute = async () => {
    const coords = routeGeoJson?.coordinates
    if (!coords || coords.length < 2) return
    const nextIdx = Math.min(coords.length - 1, testRouteStep + Math.max(1, Math.floor(coords.length / 8)))
    setTestRouteStep(nextIdx)
    const [lng, lat] = coords[nextIdx]
    const simGps = {
      lat,
      lng,
      heading: 90,
      accuracy: 10,
      updatedAt: Date.now(),
      isSimulated: true
    }
    setGps(simGps)
    await sendLocationAndEvaluateAlerts(simGps)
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
          <button
            type="button"
            className={demoMode ? 'btn-danger' : 'btn-secondary'}
            onClick={() => {
              setDemoMode((v) => !v)
              setDemoAmbStatus('offline')
              setDemoReq(null)
              setDemoStep(0)
              setError('')
            }}
          >
            {demoMode ? 'Demo Mode: ON' : 'Demo Mode: OFF'}
          </button>
          {!demoMode && user && (
            <button className="back-button" onClick={() => supabase.auth.signOut()}>
              Sign Out
            </button>
          )}
          <button className="back-button" onClick={onBack}>
            Switch Role
          </button>
        </div>
      </div>

      {demoMode && (
        <div className="alert-banner alert-warning">
          <strong>DEMO MODE ACTIVE (SIMULATED):</strong> Interactive simulated driver dispatch &amp;
          navigation flow. Turn Demo Mode OFF to use real Supabase authentication &amp; dispatch.
        </div>
      )}

      {!isOnline && (
        <div className="alert-banner alert-error">
          Internet connectivity lost. GPS and trip sync paused — reconnecting automatically when
          online.
        </div>
      )}

      {error && <div className="alert-banner alert-error">{error}</div>}
      {gpsError && <div className="alert-banner alert-error">{gpsError}</div>}

      {demoMode ? (
        <div className="tracking-panel">
          <div className="status-card">
            <p>
              <strong>Ambulance:</strong> MH12-CX-0001 (ALS — Demo) | <strong>Status:</strong>{' '}
              {demoAmbStatus.toUpperCase()}
            </p>
            <p>
              <strong>Simulated GPS:</strong> 19.13340, 72.91330 (±10m)
            </p>
            <div className="header-actions" style={{ marginTop: '0.6rem' }}>
              {demoAmbStatus !== 'busy' && (
                <button
                  className="btn-primary"
                  onClick={() =>
                    setDemoAmbStatus((s) => (s === 'online' ? 'offline' : 'online'))
                  }
                >
                  {demoAmbStatus === 'online' ? 'Go Offline' : 'Go Online'}
                </button>
              )}
              {demoAmbStatus === 'online' && !demoReq && (
                <button
                  className="btn-secondary"
                  onClick={() => {
                    setDemoReq({
                      id: 'demo-req-driver',
                      status: 'request_sent',
                      emergency_type: 'Cardiac Arrest',
                      victim_count: 1,
                      requester_name: 'Demo Patient',
                      requester_contact: '9876543210',
                      pickup_latitude: 19.1334,
                      pickup_longitude: 72.9133
                    })
                    setDemoStep(1)
                  }}
                >
                  Simulate Incoming Request
                </button>
              )}
            </div>
          </div>

          {demoReq && (
            <TripLifecycleBar
              status={demoReq.status}
              hasTripSummary={demoReq.status === 'completed'}
            />
          )}

          {demoReq?.status === 'request_sent' && (
            <div className="alert-banner alert-warning">
              <h3>Incoming Emergency Request (Demo)</h3>
              <p>
                {demoReq.emergency_type} • {demoReq.victim_count} victim(s) •{' '}
                {demoReq.requester_name} ({demoReq.requester_contact})
              </p>
              <div className="header-actions" style={{ marginTop: '0.6rem' }}>
                <button
                  className="btn-primary"
                  onClick={() => {
                    setDemoAmbStatus('busy')
                    setDemoReq((r) => ({ ...r, status: 'en_route_to_pickup' }))
                    setDemoStep(2)
                  }}
                >
                  Accept
                </button>
                <button
                  className="btn-danger"
                  onClick={() => {
                    setDemoReq(null)
                    setDemoStep(0)
                  }}
                >
                  Reject
                </button>
              </div>
            </div>
          )}

          {demoReq && demoReq.status !== 'request_sent' && demoReq.status !== 'completed' && (
            <div className="status-card">
              <h3>Active Trip (Demo Step {demoStep}): {demoReq.status.replace(/_/g, ' ').toUpperCase()}</h3>
              {demoReq.hospital_name && (
                <p>
                  <strong>Destination Hospital:</strong> {demoReq.hospital_name}
                </p>
              )}
              {demoReq.status === 'en_route_to_pickup' && (
                <button
                  className="btn-primary"
                  style={{ marginTop: '0.6rem' }}
                  onClick={() => {
                    setDemoReq((r) => ({ ...r, status: 'hospital_selection' }))
                    setDemoStep(3)
                  }}
                >
                  Pickup
                </button>
              )}
              {demoReq.status === 'hospital_selection' && (
                <div className="hospital-list" style={{ marginTop: '0.6rem' }}>
                  {[
                    {
                      name: 'IIT Bombay Hospital, Powai',
                      address: 'IIT Bombay Campus, Powai, Mumbai',
                      latitude: 19.1325,
                      longitude: 72.9154,
                      dist: '0.65 km'
                    },
                    {
                      name: 'Dr. L H Hiranandani Hospital, Powai',
                      address: 'Hill Side Avenue, Powai, Mumbai',
                      latitude: 19.1205,
                      longitude: 72.9163,
                      dist: '1.85 km'
                    },
                    {
                      name: 'Deenanath Mangeshkar Hospital',
                      address: 'Erandwane, Pune',
                      latitude: 18.502,
                      longitude: 73.8328,
                      dist: '—'
                    },
                    {
                      name: 'Mai Mangeshkar Hospital',
                      address: 'Warje, Pune',
                      latitude: 18.4865,
                      longitude: 73.8065,
                      dist: '—'
                    }
                  ].map((h) => (
                    <button
                      key={h.name}
                      className="role-button"
                      onClick={() => {
                        setDemoReq((r) => ({
                          ...r,
                          status: 'en_route_to_hospital',
                          hospital_name: h.name,
                          hospital_latitude: h.latitude,
                          hospital_longitude: h.longitude
                        }))
                        setDemoStep(4)
                      }}
                    >
                      <strong>{h.name}</strong> ({h.dist})
                      <div className="hint-text">{h.address}</div>
                    </button>
                  ))}
                </div>
              )}
              {demoReq.status === 'en_route_to_hospital' && (
                <button
                  className="btn-primary"
                  style={{ marginTop: '0.6rem' }}
                  onClick={() => {
                    setDemoAmbStatus('online')
                    setDemoReq((r) => ({ ...r, status: 'completed' }))
                    setDemoStep(5)
                  }}
                >
                  Complete Trip
                </button>
              )}
            </div>
          )}

          {demoReq?.status === 'completed' && (
            <div className="status-card summary-card">
              <div className="section-row">
                <h3>Operational Trip Summary (Demo)</h3>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setDemoReq(null)
                    setDemoStep(0)
                  }}
                >
                  Done / Standby
                </button>
              </div>
              <div className="summary-grid">
                <div>
                  <span className="summary-label">Hospital</span>
                  <strong>{demoReq.hospital_name}</strong>
                </div>
                <div>
                  <span className="summary-label">Total Distance</span>
                  <strong>2.45 km</strong>
                </div>
                <div>
                  <span className="summary-label">Time to Pickup</span>
                  <strong>3m 10s</strong>
                </div>
                <div>
                  <span className="summary-label">Pickup to Hospital</span>
                  <strong>4m 20s</strong>
                </div>
                <div>
                  <span className="summary-label">Total Duration</span>
                  <strong>7m 30s</strong>
                </div>
                <div>
                  <span className="summary-label">Alerts Triggered</span>
                  <strong>1 advance alert</strong>
                </div>
              </div>
            </div>
          )}

          <LiveMap
            pickup={
              demoReq?.pickup_latitude != null
                ? { lat: demoReq.pickup_latitude, lng: demoReq.pickup_longitude }
                : null
            }
            ambulance={{ lat: 19.1334, lng: 72.9133, label: 'MH12-CX-0001 (Demo)' }}
            hospital={
              demoReq?.hospital_latitude != null
                ? {
                    lat: demoReq.hospital_latitude,
                    lng: demoReq.hospital_longitude,
                    name: demoReq.hospital_name
                  }
                : null
            }
          />
        </div>
      ) : !user ? (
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
              <strong>{gps?.isSimulated ? 'Simulated Test GPS:' : 'Foreground GPS:'}</strong>{' '}
              {gps ? (
                <>
                  {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)} (±{Math.round(gps.accuracy || 0)}m,{' '}
                  {gpsAgeS}s ago)
                  {isGpsLowAccuracy && !gps.isSimulated && (
                    <span className="status-pill status-pill-warn" style={{ marginLeft: '0.5rem' }}>
                      Accuracy &gt; 50m — 200m intersection alerts paused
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
            <div className="header-actions" style={{ marginTop: '0.6rem' }}>
              {ambulance?.status !== 'busy' && (
                <button className="btn-primary" onClick={handleToggleStatus}>
                  {ambulance?.status === 'online' ? 'Go Offline' : 'Go Online'}
                </button>
              )}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setTestGpsEnabled((v) => !v)}
              >
                {testGpsEnabled ? 'Exit Controlled Test GPS Mode' : 'Test GPS Mode (Simulated)'}
              </button>
            </div>

            {testGpsEnabled && (
              <div className="alert-banner alert-warning" style={{ marginTop: '0.75rem', marginBottom: 0 }}>
                <p>
                  <strong>CONTROLLED TEST GPS MODE ACTIVE</strong> (Simulated movement only — not
                  real device GPS). Feeds coordinates through backend GPS &amp; intersection alert
                  RPCs.
                </p>
                {routeGeoJson?.coordinates?.length > 1 && (
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ marginTop: '0.45rem' }}
                    onClick={handleStepAlongRoute}
                  >
                    Simulate Step Along Active Route
                  </button>
                )}
              </div>
            )}
          </div>

          {request && <TripLifecycleBar status={request.status} hasTripSummary={false} />}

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
                  <div className="section-row">
                    <h4>5 Nearest Hospitals (OSRM Road Distance)</h4>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        loadDriverData()
                        computeNearestHospitals()
                      }}
                    >
                      Refresh Hospitals
                    </button>
                  </div>

                  {hospitalRankError ? (
                    <div className="alert-banner alert-error" style={{ marginTop: '0.5rem' }}>
                      <p>{hospitalRankError}</p>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          loadDriverData()
                          computeNearestHospitals()
                        }}
                      >
                        Retry
                      </button>
                    </div>
                  ) : loadingHospitals || rankedHospitals.length === 0 ? (
                    <div className="alert-banner alert-warning" style={{ marginTop: '0.5rem' }}>
                      <p>
                        {hospitals.length === 0
                          ? 'No active hospitals returned from Supabase.'
                          : 'Computing road distances via OSRM...'}
                      </p>
                    </div>
                  ) : (
                    <div className="hospital-list">
                      {rankedHospitals.map((h) => (
                        <button
                          key={h.id}
                          className="role-button"
                          onClick={() => handleSelectHospital(h)}
                        >
                          <strong>{h.name}</strong> — {formatDistance(h.roadDistanceM)} (
                          {formatDuration(h.roadDurationS)})
                          {h.address && <div className="hint-text">{h.address}</div>}
                        </button>
                      ))}
                    </div>
                  )}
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
