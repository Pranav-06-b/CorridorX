import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

function createIconBadge(emoji, bgColor, borderColor, size = 30) {
  return L.divIcon({
    className: 'corridorx-map-icon',
    html: `<div style="
      width:${size}px;
      height:${size}px;
      border-radius:50%;
      background:${bgColor};
      border:2px solid ${borderColor};
      display:flex;
      align-items:center;
      justify-content:center;
      font-size:${Math.round(size * 0.56)}px;
      box-shadow:0 2px 6px rgba(0,0,0,0.28);
    ">${emoji}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2]
  })
}

export default function LiveMap({
  pickup,
  ambulance,
  hospital,
  intersections = [],
  highlightedIntersectionIds = [],
  activeAlertIntersectionIds = [],
  routeGeoJson = null,
  height = '320px'
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layerGroupRef = useRef(null)
  const lastBoundsKeyRef = useRef('')

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current).setView([18.5018, 73.829], 13)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map)
    layerGroupRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    lastBoundsKeyRef.current = ''

    return () => {
      map.remove()
      mapRef.current = null
      layerGroupRef.current = null
      lastBoundsKeyRef.current = ''
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const group = layerGroupRef.current
    if (!map || !group) return

    group.clearLayers()
    const bounds = []
    const highlightedSet = new Set(highlightedIntersectionIds)
    const activeAlertSet = new Set(activeAlertIntersectionIds)

    if (routeGeoJson?.type === 'LineString' && Array.isArray(routeGeoJson.coordinates)) {
      const latLngs = routeGeoJson.coordinates.map(([lng, lat]) => [lat, lng])
      if (latLngs.length >= 2) {
        L.polyline(latLngs, { color: '#2563eb', weight: 5, opacity: 0.85 }).addTo(group)
        latLngs.forEach((pt) => bounds.push(pt))
      }
    }

    intersections.forEach((intItem) => {
      if (intItem.latitude != null && intItem.longitude != null) {
        const isAlertActive = activeAlertSet.has(intItem.id)
        const isOnRoute = highlightedSet.has(intItem.id)
        const icon = isAlertActive
          ? createIconBadge('🚨', '#dc2626', '#fbbf24', 34)
          : isOnRoute
            ? createIconBadge('📟', '#0f766e', '#ffffff', 28)
            : createIconBadge('📟', '#f59e0b', '#ffffff', 24)

        const tag = isAlertActive
          ? ' — ALERT ACTIVE (<=200m)'
          : isOnRoute
            ? ' — Upcoming Digital Display on Route'
            : ''

        L.marker([intItem.latitude, intItem.longitude], { icon })
          .bindPopup(`${intItem.name} (${intItem.device_code})${tag}`)
          .addTo(group)
        bounds.push([intItem.latitude, intItem.longitude])
      }
    })

    if (pickup?.lat != null && pickup?.lng != null) {
      L.marker([pickup.lat, pickup.lng], {
        icon: createIconBadge('🆘', '#dc2626', '#ffffff', 30)
      })
        .bindPopup('Emergency Pickup Location')
        .addTo(group)
      bounds.push([pickup.lat, pickup.lng])
    }

    if (hospital?.lat != null && hospital?.lng != null) {
      L.marker([hospital.lat, hospital.lng], {
        icon: createIconBadge('🏥', '#16a34a', '#ffffff', 32)
      })
        .bindPopup(hospital.name || 'Hospital')
        .addTo(group)
      bounds.push([hospital.lat, hospital.lng])
    }

    if (ambulance?.lat != null && ambulance?.lng != null) {
      L.marker([ambulance.lat, ambulance.lng], {
        icon: createIconBadge('🚑', '#1d4ed8', '#ffffff', 34),
        zIndexOffset: 1000
      })
        .bindPopup(ambulance.label || 'Ambulance')
        .addTo(group)
      bounds.push([ambulance.lat, ambulance.lng])
    }

    const boundsKey = `${pickup?.lat ?? ''},${hospital?.name ?? ''},${routeGeoJson?.coordinates?.length ?? 0}`
    if (bounds.length > 0 && lastBoundsKeyRef.current !== boundsKey) {
      map.fitBounds(bounds, { padding: [35, 35], maxZoom: 15 })
      lastBoundsKeyRef.current = boundsKey
    }
  }, [
    pickup,
    ambulance,
    hospital,
    intersections,
    highlightedIntersectionIds,
    activeAlertIntersectionIds,
    routeGeoJson
  ])

  return (
    <div
      ref={containerRef}
      style={{ width: '100%', height, borderRadius: '10px', border: '1px solid #cbd5e1' }}
    />
  )
}
