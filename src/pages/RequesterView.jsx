import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../supabaseClient'
import LiveMap from '../components/LiveMap'

const EMERGENCY_TYPES = [
  'Cardiac Arrest',
  'Severe Trauma / Accident',
  'Unconscious / Stroke',
  'Breathing Difficulty',
  'Minor Injury',
  'Maternity / Transfer',
  'Other'
]

const STORAGE_KEY = 'corridorx_requester_trip'

export default function RequesterView({ onBack }) {
  const [gps, setGps] = useState(null)
  const [gpsError, setGpsError] = useState('')
  const [requesterName, setRequesterName] = useState('')
  const [requesterContact, setRequesterContact] = useState('')
  const [emergencyType, setEmergencyType] = useState(EMERGENCY_TYPES[0])
  const [victimChoice, setVictimChoice] = useState('1')
  const [customVictims, setCustomVictims] = useState('3')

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

  const fetchTrip = useCallback(async () => {
    if (!session?.id || !session?.access_token) return
    const { data, error: rpcErr } = await supabase.rpc('get_requester_trip', {
      p_request_id: session.id,
      p_token: session.access_token
    })
    if (rpcErr) {
      setError(`Connection error: ${rpcErr.message}`)
      return
    }
    setError('')
    setTrip(data)

    if (
      data?.status === 'request_sent' &&
      data?.dispatch_expires_at &&
      new Date(data.dispatch_expires_at).getTime() <= Date.now()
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

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!gps) {
      setError('GPS location is required before requesting an ambulance.')
      return
    }
    const victimCount =
      victimChoice === 'Other' ? parseInt(customVictims, 10) : parseInt(victimChoice, 10)

    setSubmitting(true)
    setError('')
    const { data, error: rpcErr } = await supabase.rpc('create_emergency_request', {
      p_requester_name: requesterName.trim(),
      p_requester_contact: requesterContact.trim(),
      p_emergency_type: emergencyType,
      p_victim_count: victimCount,
      p_pickup_latitude: gps.lat,
      p_pickup_longitude: gps.lng
    })
    setSubmitting(false)

    if (rpcErr) {
      setError(rpcErr.message)
      return
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data))
    setSession(data)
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
  }

  const canCancel =
    trip && ['searching', 'request_sent', 'accepted', 'en_route_to_pickup'].includes(trip.status)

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

      {error && <div className="alert-banner alert-error">{error}</div>}

      {!session ? (
        <form className="card-form" onSubmit={handleSubmit}>
          <div className="gps-box">
            <strong>Your GPS Location:</strong>{' '}
            {gps ? (
              <span>
                {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)} (±{Math.round(gps.accuracy)}m)
              </span>
            ) : (
              <span>{gpsError || 'Detecting GPS...'}</span>
            )}
            <button type="button" className="btn-secondary" onClick={detectLocation}>
              Refresh GPS
            </button>
          </div>

          <label>
            Patient / Requester Name *
            <input
              type="text"
              required
              value={requesterName}
              onChange={(e) => setRequesterName(e.target.value)}
              placeholder="Enter name"
            />
          </label>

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
            Emergency Type *
            <select value={emergencyType} onChange={(e) => setEmergencyType(e.target.value)}>
              {EMERGENCY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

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

          <button type="submit" className="btn-primary" disabled={submitting || !gps}>
            {submitting ? 'Dispatching...' : 'Request Ambulance'}
          </button>
        </form>
      ) : (
        <div className="tracking-panel">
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
            <div className="header-actions">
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
            <div className="placeholder-card">
              <h3>Trip Summary</h3>
              <p>Completed at: {new Date(trip.completed_at).toLocaleTimeString()}</p>
              {trip.trip_summary && (
                <p>
                  Duration: {trip.trip_summary.total_duration_s ?? '—'}s | Hospital:{' '}
                  {trip.hospital_name || '—'}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
