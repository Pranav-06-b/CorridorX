export const EMERGENCY_TYPES = [
  { id: 'Cardiac Arrest', label: 'Cardiac Arrest', requiresALS: true },
  { id: 'Severe Trauma / Accident', label: 'Severe Trauma / Accident', requiresALS: true },
  { id: 'Unconscious / Stroke', label: 'Unconscious / Stroke', requiresALS: true },
  { id: 'Breathing Difficulty', label: 'Breathing Difficulty', requiresALS: true },
  { id: 'Minor Injury', label: 'Minor Injury', requiresALS: false },
  { id: 'Maternity / Transfer', label: 'Maternity / Transfer', requiresALS: false },
  { id: 'Other', label: 'Other', requiresALS: false }
]

export const VALID_EMERGENCY_TYPES = new Set(EMERGENCY_TYPES.map((t) => t.id))

export const DRIVER_RESPONSE_TIMEOUT_S = 30
export const ALERT_TRIGGER_DISTANCE_M = 200
export const ROUTE_CORRIDOR_TOLERANCE_M = 35
export const GPS_ALERT_FRESHNESS_S = 10
export const GPS_DISCOVERY_FRESHNESS_S = 30
export const GPS_ACCURACY_LIMIT_M = 50
export const ALERT_EXPIRY_S = 120

export const LIFECYCLE_STAGES = [
  { key: 'request_created', label: 'Request Created' },
  { key: 'searching', label: 'Searching for Ambulance' },
  { key: 'request_sent', label: 'Request Sent' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'en_route_to_pickup', label: 'En Route to Pickup' },
  { key: 'pickup_confirmed', label: 'Pickup Confirmed' },
  { key: 'hospital_selection', label: 'Hospital Selection' },
  { key: 'en_route_to_hospital', label: 'En Route to Hospital' },
  { key: 'completed', label: 'Completed' },
  { key: 'trip_summary', label: 'Trip Summary Generated' }
]

export const TERMINAL_FAILURE_STATUSES = new Set(['rejected', 'cancelled', 'expired'])

export function getLifecycleStepIndex(status, hasTripSummary = false) {
  if (status === 'completed' && hasTripSummary) {
    return LIFECYCLE_STAGES.findIndex((s) => s.key === 'trip_summary')
  }
  return LIFECYCLE_STAGES.findIndex((s) => s.key === status)
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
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

export function bearingDegrees(lat1, lng1, lat2, lng2) {
  const phi1 = (lat1 * Math.PI) / 180
  const phi2 = (lat2 * Math.PI) / 180
  const dLambda = ((lng2 - lng1) * Math.PI) / 180
  const y = Math.sin(dLambda) * Math.cos(phi2)
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda)
  const deg = (Math.atan2(y, x) * 180) / Math.PI
  return (deg + 360) % 360
}

export function headingDiffDeg(a, b) {
  let diff = Math.abs(a - b)
  if (diff > 180) diff = 360 - diff
  return diff
}

export function bearingToCardinalDirection(bearingDeg) {
  if (bearingDeg == null || !Number.isFinite(bearingDeg)) return 'Approaching'
  const b = ((bearingDeg % 360) + 360) % 360
  if (b >= 315 || b < 45) return 'Northbound'
  if (b >= 45 && b < 135) return 'Eastbound'
  if (b >= 135 && b < 225) return 'Southbound'
  return 'Westbound'
}

/**
 * Projects a lat/lng point onto the nearest segment of a GeoJSON LineString.
 * Uses local equirectangular tangent-plane projection so points between sparse
 * vertices are measured accurately rather than snapping only to vertices.
 */
export function projectPointOntoRoute(lat, lng, routeGeoJson) {
  if (
    lat == null ||
    lng == null ||
    routeGeoJson?.type !== 'LineString' ||
    !Array.isArray(routeGeoJson.coordinates) ||
    routeGeoJson.coordinates.length < 2
  ) {
    return null
  }

  const coords = routeGeoJson.coordinates
  const cosLat = Math.cos((lat * Math.PI) / 180)
  const metersPerDegLat = 111320
  const metersPerDegLng = 111320 * cosLat

  let bestDistM = Infinity
  let bestSegmentIndex = 0
  let bestT = 0
  let bestBearing = 0

  for (let i = 0; i < coords.length - 1; i++) {
    const [lngA, latA] = coords[i]
    const [lngB, latB] = coords[i + 1]

    const ax = (lngA - lng) * metersPerDegLng
    const ay = (latA - lat) * metersPerDegLat
    const bx = (lngB - lng) * metersPerDegLng
    const by = (latB - lat) * metersPerDegLat

    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy

    let t = 0
    if (lenSq > 0) {
      t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq))
    }

    const px = ax + t * dx
    const py = ay + t * dy
    const distM = Math.hypot(px, py)

    if (distM < bestDistM) {
      bestDistM = distM
      bestSegmentIndex = i
      bestT = t
      bestBearing = bearingDegrees(latA, lngA, latB, lngB)
    }
  }

  return {
    distanceM: bestDistM,
    segmentIndex: bestSegmentIndex,
    t: bestT,
    progressIndex: bestSegmentIndex + bestT,
    segmentBearing: bestBearing
  }
}

export function computeRouteDistanceAlongSegment(routeGeoJson, fromProgress, toProgress) {
  const coords = routeGeoJson?.coordinates
  if (!Array.isArray(coords) || coords.length < 2 || toProgress <= fromProgress) {
    return 0
  }

  const startIdx = Math.floor(fromProgress)
  const startT = fromProgress - startIdx
  const endIdx = Math.min(coords.length - 2, Math.floor(toProgress))
  const endT = toProgress - endIdx

  const interpolate = (idx, t) => {
    const [lngA, latA] = coords[idx]
    const [lngB, latB] = coords[idx + 1]
    return [latA + t * (latB - latA), lngA + t * (lngB - lngA)]
  }

  if (startIdx === endIdx) {
    const [lat1, lng1] = interpolate(startIdx, startT)
    const [lat2, lng2] = interpolate(endIdx, endT)
    return haversineMeters(lat1, lng1, lat2, lng2)
  }

  let total = 0
  const [sLat, sLng] = interpolate(startIdx, startT)
  const [nextLng, nextLat] = coords[startIdx + 1]
  total += haversineMeters(sLat, sLng, nextLat, nextLng)

  for (let i = startIdx + 1; i < endIdx; i++) {
    const [lng1, lat1] = coords[i]
    const [lng2, lat2] = coords[i + 1]
    total += haversineMeters(lat1, lng1, lat2, lng2)
  }

  const [eStartLng, eStartLat] = coords[endIdx]
  const [eLat, eLng] = interpolate(endIdx, endT)
  total += haversineMeters(eStartLat, eStartLng, eLat, eLng)

  return total
}

export function findIntersectionsAlongRoute(
  routeGeoJson,
  intersections = [],
  ambulanceGps = null,
  activeAlertIntersectionIds = []
) {
  if (!routeGeoJson || !Array.isArray(intersections) || intersections.length === 0) {
    return []
  }

  const ambProj =
    ambulanceGps?.lat != null && ambulanceGps?.lng != null
      ? projectPointOntoRoute(ambulanceGps.lat, ambulanceGps.lng, routeGeoJson)
      : null

  const activeSet = new Set(activeAlertIntersectionIds)

  return intersections
    .map((intItem) => {
      const proj = projectPointOntoRoute(intItem.latitude, intItem.longitude, routeGeoJson)
      if (!proj || proj.distanceM > ROUTE_CORRIDOR_TOLERANCE_M) {
        return null
      }

      const distFromAmbM =
        ambulanceGps?.lat != null && ambulanceGps?.lng != null
          ? haversineMeters(
              ambulanceGps.lat,
              ambulanceGps.lng,
              intItem.latitude,
              intItem.longitude
            )
          : null

      const isAhead = ambProj ? proj.progressIndex >= ambProj.progressIndex : true
      const routeAheadM =
        ambProj && isAhead
          ? computeRouteDistanceAlongSegment(routeGeoJson, ambProj.progressIndex, proj.progressIndex)
          : null

      let status = 'upcoming'
      if (activeSet.has(intItem.id)) {
        status = 'alert_active'
      } else if (!isAhead && distFromAmbM != null && distFromAmbM > 30) {
        status = 'passed'
      } else if (isAhead && distFromAmbM != null && distFromAmbM <= ALERT_TRIGGER_DISTANCE_M) {
        status = 'within_200m'
      }

      return {
        ...intItem,
        routeOffsetM: proj.distanceM,
        progressIndex: proj.progressIndex,
        approachDirection: bearingToCardinalDirection(proj.segmentBearing),
        distanceFromAmbulanceM: distFromAmbM,
        routeDistanceAheadM: routeAheadM,
        isAhead,
        status
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.progressIndex - b.progressIndex)
}

export function validateRequestInput({
  requesterName = '',
  contact = '',
  emergencyType = '',
  victimCount,
  lat,
  lng
}) {
  // REQ-03: Patient name is optional; contact, emergency type, victim count, and GPS are mandatory.
  if (requesterName != null && typeof requesterName !== 'string') {
    return 'Invalid requester_name'
  }
  if (!contact || contact.trim().length < 5) {
    return 'Valid contact number required (at least 5 characters)'
  }
  if (!VALID_EMERGENCY_TYPES.has(emergencyType)) {
    return 'Please select a valid emergency type'
  }
  if (!Number.isInteger(victimCount) || victimCount < 1 || victimCount > 50) {
    return 'Number of victims must be between 1 and 50'
  }
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return 'Valid GPS coordinates are required'
  }
  return null
}

export function isGpsValidForAlert({ ageSeconds, accuracyM }) {
  return (
    typeof ageSeconds === 'number' &&
    ageSeconds >= 0 &&
    ageSeconds < GPS_ALERT_FRESHNESS_S &&
    accuracyM != null &&
    accuracyM <= GPS_ACCURACY_LIMIT_M
  )
}

export function isAmbulanceEligible({ status, driverUserId, ageSeconds, rejectedIds = [], id }) {
  return (
    status === 'online' &&
    Boolean(driverUserId) &&
    typeof ageSeconds === 'number' &&
    ageSeconds < GPS_DISCOVERY_FRESHNESS_S &&
    !rejectedIds.includes(id)
  )
}

export function formatDistance(meters) {
  if (meters == null || !Number.isFinite(meters)) return '—'
  if (meters < 1000) return `${Math.round(meters)} m`
  return `${(meters / 1000).toFixed(2)} km`
}

export function formatDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const totalSec = Math.max(0, Math.round(seconds))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins === 0) return `${secs}s`
  if (mins < 60) return `${mins}m ${secs}s`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return `${hrs}h ${remMins}m`
}
