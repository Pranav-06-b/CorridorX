const OSRM_BASE = 'https://router.project-osrm.org'
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org'

function formatManeuver(step) {
  const type = step.maneuver?.type || 'continue'
  const modifier = step.maneuver?.modifier ? `${step.maneuver.modifier} ` : ''
  const road = step.name ? `onto ${step.name}` : ''
  if (type === 'depart') return `Start ${modifier}${road}`.trim()
  if (type === 'arrive') return 'Arrive at destination'
  if (type === 'roundabout' || type === 'rotary') {
    const exit = step.maneuver?.exit ? ` (take exit ${step.maneuver.exit})` : ''
    return `Enter roundabout${exit} ${road}`.trim()
  }
  const verb = type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ')
  return `${verb} ${modifier}${road}`.trim()
}

export async function fetchRoute(fromLat, fromLng, toLat, toLng) {
  const url = `${OSRM_BASE}/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson&steps=true`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Routing service error (${res.status})`)
  }
  const data = await res.json()
  if (data.code !== 'Ok' || !data.routes?.length) {
    throw new Error('No drivable road route found')
  }
  const route = data.routes[0]
  const steps = (route.legs || []).flatMap((leg) =>
    (leg.steps || []).map((s) => ({
      instruction: formatManeuver(s),
      distanceM: s.distance,
      durationS: s.duration,
      name: s.name || ''
    }))
  )

  return {
    geometry: route.geometry,
    distanceM: route.distance,
    durationS: route.duration,
    steps
  }
}

export async function computeHospitalRoadDistances(fromLat, fromLng, hospitals) {
  if (!hospitals?.length) return []
  const coords = [
    `${fromLng},${fromLat}`,
    ...hospitals.map((h) => `${h.longitude},${h.latitude}`)
  ].join(';')
  const url = `${OSRM_BASE}/table/v1/driving/${coords}?sources=0&annotations=distance,duration`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Hospital routing service error (${res.status})`)
  }
  const data = await res.json()
  if (data.code !== 'Ok' || !data.distances?.[0]) {
    throw new Error('Could not compute road distances to hospitals')
  }
  const distances = data.distances[0].slice(1)
  const durations = data.durations?.[0]?.slice(1) || []

  return hospitals
    .map((h, idx) => ({
      ...h,
      roadDistanceM: distances[idx],
      roadDurationS: durations[idx] ?? null
    }))
    .filter((h) => typeof h.roadDistanceM === 'number' && Number.isFinite(h.roadDistanceM))
    .sort((a, b) => a.roadDistanceM - b.roadDistanceM)
}

export async function rankHospitalsByRoadDistance(fromLat, fromLng, hospitals) {
  const ranked = await computeHospitalRoadDistances(fromLat, fromLng, hospitals)
  return ranked.slice(0, 5)
}

/**
 * Search for Pune hospitals via OpenStreetMap Nominatim when the driver
 * uses the Custom hospital search option for a hospital not yet in the DB.
 */
export async function searchPuneHospitalsNominatim(query) {
  const trimmed = query.trim()
  if (trimmed.length < 2) return []
  const params = new URLSearchParams({
    q: `${trimmed} hospital Pune`,
    format: 'json',
    limit: '5',
    viewbox: '73.65,18.70,74.05,18.35',
    bounded: '1'
  })
  const res = await fetch(`${NOMINATIM_BASE}/search?${params.toString()}`, {
    headers: { Accept: 'application/json' }
  })
  if (!res.ok) {
    throw new Error(`Hospital search unavailable (${res.status})`)
  }
  const results = await res.json()
  return (results || [])
    .map((r) => ({
      externalId: String(r.place_id),
      name: (r.display_name || '').split(',')[0].trim() || trimmed,
      address: r.display_name || 'Pune, Maharashtra',
      latitude: parseFloat(r.lat),
      longitude: parseFloat(r.lon),
      isExternal: true
    }))
    .filter((h) => Number.isFinite(h.latitude) && Number.isFinite(h.longitude))
}
