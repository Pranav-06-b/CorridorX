import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../supabaseClient'
import { fetchRoute, rankHospitalsByRoadDistance } from '../services/osrm'
import LiveMap from '../components/LiveMap'

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export default function DriverView({ onBack }) {
  const [user, setUser] = useState(null)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')

  const [ambulance, setAmbulance] = useState(null)
  const [request, setRequest] = useState(null)
  const [intersections, setIntersections] = useState([])
  const [hospitals, setHospitals] = useState([])
  const [rankedHospitals, setRankedHospitals] = useState([])
  const [routeGeoJson, setRouteGeoJson] = useState(null)

  const [gps, setGps] = useState(null)
  const [gpsError, setGpsError] = useState('')
  const [error, setError] = useState('')
  const [secondsLeft, setSecondsLeft] = useState(null)
  const lastGpsSentRef = useRef(0)
  const requestRef = useRef(null)
  useEffect(() => {
    requestRef.current = request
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
    const { data: ambData } = await supabase.from('ambulances').select('*').maybeSingle()
    if (ambData) setAmbulance(ambData)

    const { data: intData } = await supabase.from('intersections').select('*')
    if (intData) setIntersections(intData)

    const { data: hospData } = await supabase.from('hospitals').select('*')
    if (hospData) setHospitals(hospData)
  }, [user])

  useEffect(() => {
    const t = setTimeout(() => {
      loadDriverData()
    }, 0)
    return () => clearTimeout(t)
  }, [loadDriverData])

  // Poll get_driver_assigned_request every 3s
  const pollAssignedRequest = useCallback(async () => {
    if (!user) return
    const { data, error: rpcErr } = await supabase.rpc('get_driver_assigned_request')
    if (rpcErr) {
      setError(rpcErr.message)
      return
    }
    setError('')
    setRequest(data)
    if (data?.route_geojson) {
      setRouteGeoJson(data.route_geojson)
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

  // Foreground GPS watchPosition -> send every ~3s
  useEffect(() => {
    if (!user || !navigator.geolocation) return
    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const nextGps = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          heading: pos.coords.heading,
          accuracy: pos.coords.accuracy
        }
        setGps(nextGps)
        setGpsError('')

        const now = Date.now()
        if (now - lastGpsSentRef.current < 3000) return
        lastGpsSentRef.current = now

        const activeReq = requestRef.current
        await supabase.rpc('update_driver_location', {
          p_latitude: nextGps.lat,
          p_longitude: nextGps.lng,
          p_heading: nextGps.heading,
          p_accuracy_m: nextGps.accuracy,
          p_request_id: activeReq?.id ?? null
        })

        // Automatic route-aware intersection alert check
        if (
          activeReq &&
          ['accepted', 'en_route_to_pickup', 'en_route_to_hospital'].includes(activeReq.status)
        ) {
          for (const intItem of intersections) {
            const dist = haversineMeters(
              nextGps.lat,
              nextGps.lng,
              intItem.latitude,
              intItem.longitude
            )
            if (dist <= 200) {
              await supabase.rpc('trigger_intersection_alert', {
                p_request_id: activeReq.id,
                p_intersection_id: intItem.id
              })
            } else if (dist > 30) {
              await supabase.rpc('clear_intersection_alert', {
                p_request_id: activeReq.id,
                p_intersection_id: intItem.id
              })
            }
          }
        }
      },
      (err) => {
        setGpsError(`GPS error: ${err.message}`)
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
    )
    return () => navigator.geolocation.clearWatch(watchId)
  }, [user, intersections])

  // Fetch OSRM route to pickup when accepted
  useEffect(() => {
    if (
      request?.status === 'accepted' &&
      gps &&
      request.pickup_latitude != null &&
      !routeGeoJson
    ) {
      fetchRoute(gps.lat, gps.lng, request.pickup_latitude, request.pickup_longitude)
        .then((r) => {
          setRouteGeoJson(r.geometry)
          supabase.rpc('set_request_route', {
            p_request_id: request.id,
            p_route_geojson: r.geometry
          })
        })
        .catch((err) => setError(`Routing unavailable: ${err.message}`))
    }
  }, [request, gps, routeGeoJson])

  // Rank 5 nearest hospitals by road distance when in hospital_selection
  useEffect(() => {
    if (request?.status === 'hospital_selection' && hospitals.length > 0) {
      const fromLat = gps?.lat ?? request.pickup_latitude
      const fromLng = gps?.lng ?? request.pickup_longitude
      rankHospitalsByRoadDistance(fromLat, fromLng, hospitals)
        .then(setRankedHospitals)
        .catch((err) => setError(`Hospital routing unavailable: ${err.message}`))
    }
  }, [request, hospitals, gps])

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
    loadDriverData()
  }

  const handleConfirmPickup = async () => {
    await supabase.rpc('confirm_pickup', { p_request_id: request.id })
    pollAssignedRequest()
  }

  const handleSelectHospital = async (hosp) => {
    try {
      const fromLat = gps?.lat ?? request.pickup_latitude
      const fromLng = gps?.lng ?? request.pickup_longitude
      const route = await fetchRoute(fromLat, fromLng, hosp.latitude, hosp.longitude)
      setRouteGeoJson(route.geometry)
      await supabase.rpc('select_hospital', {
        p_request_id: request.id,
        p_hospital_id: hosp.id,
        p_route_geojson: route.geometry
      })
      pollAssignedRequest()
    } catch (err) {
      setError(`Could not route to hospital: ${err.message}`)
    }
  }

  const handleCompleteTrip = async () => {
    const totalDurationS = request?.created_at
      ? Math.round((Date.now() - new Date(request.created_at).getTime()) / 1000)
      : null
    await supabase.rpc('complete_trip', {
      p_request_id: request.id,
      p_trip_summary: { total_duration_s: totalDurationS }
    })
    setRequest(null)
    setRouteGeoJson(null)
    setRankedHospitals([])
    loadDriverData()
  }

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

      {error && <div className="alert-banner alert-error">{error}</div>}
      {gpsError && <div className="alert-banner alert-error">{gpsError}</div>}

      {!user ? (
        <form className="card-form" onSubmit={handleLogin}>
          <h2>Driver Sign In</h2>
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
              <strong>Ambulance:</strong> {ambulance?.vehicle_number || '—'} ({ambulance?.category}) |{' '}
              <strong>Status:</strong> {ambulance?.status?.toUpperCase() || '—'}
            </p>
            <p>
              <strong>Foreground GPS:</strong>{' '}
              {gps ? `${gps.lat.toFixed(5)}, ${gps.lng.toFixed(5)}` : 'Waiting for GPS...'}
            </p>
            {ambulance?.status !== 'busy' && (
              <button className="btn-primary" onClick={handleToggleStatus}>
                {ambulance?.status === 'online' ? 'Go Offline' : 'Go Online'}
              </button>
            )}
          </div>

          {request?.status === 'request_sent' && (
            <div className="alert-banner alert-warning">
              <h3>Incoming Emergency Request ({secondsLeft ?? '—'}s)</h3>
              <p>
                {request.emergency_type} • {request.victim_count} victim(s) •{' '}
                {request.requester_name} ({request.requester_contact})
              </p>
              <div className="header-actions">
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
              {['accepted', 'en_route_to_pickup'].includes(request.status) && (
                <button className="btn-primary" onClick={handleConfirmPickup}>
                  Confirm Pickup
                </button>
              )}
              {request.status === 'hospital_selection' && (
                <div>
                  <h4>Select Nearest Hospital (Road Distance)</h4>
                  {rankedHospitals.map((h) => (
                    <button
                      key={h.id}
                      className="role-button"
                      onClick={() => handleSelectHospital(h)}
                    >
                      <strong>{h.name}</strong> — {(h.roadDistanceM / 1000).toFixed(2)} km
                    </button>
                  ))}
                </div>
              )}
              {request.status === 'en_route_to_hospital' && (
                <button className="btn-primary" onClick={handleCompleteTrip}>
                  Complete Trip
                </button>
              )}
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
            routeGeoJson={routeGeoJson}
          />
        </div>
      )}
    </section>
  )
}
