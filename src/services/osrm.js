const OSRM_BASE = 'https://router.project-osrm.org'

export async function fetchRoute(fromLat, fromLng, toLat, toLng) {
  const url = `${OSRM_BASE}/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`Routing service error (${res.status})`)
  }
  const data = await res.json()
  if (data.code !== 'Ok' || !data.routes?.length) {
    throw new Error('No drivable road route found')
  }
  const route = data.routes[0]
  return {
    geometry: route.geometry,
    distanceM: route.distance,
    durationS: route.duration
  }
}

export async function rankHospitalsByRoadDistance(fromLat, fromLng, hospitals) {
  if (!hospitals?.length) return []
  const coords = [`${fromLng},${fromLat}`, ...hospitals.map((h) => `${h.longitude},${h.latitude}`)].join(';')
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
    .slice(0, 5)
}
