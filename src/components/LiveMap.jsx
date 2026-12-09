import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

export default function LiveMap({
  pickup,
  ambulance,
  hospital,
  intersections = [],
  routeGeoJson = null,
  height = '320px'
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layerGroupRef = useRef(null)

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current).setView([18.5018, 73.829], 13)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map)
    layerGroupRef.current = L.layerGroup().addTo(map)
    mapRef.current = map

    return () => {
      map.remove()
      mapRef.current = null
      layerGroupRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const group = layerGroupRef.current
    if (!map || !group) return

    group.clearLayers()
    const bounds = []

    if (pickup?.lat != null && pickup?.lng != null) {
      L.circleMarker([pickup.lat, pickup.lng], {
        radius: 8,
        color: '#dc2626',
        fillColor: '#ef4444',
        fillOpacity: 0.9
      })
        .bindPopup('Pickup Location')
        .addTo(group)
      bounds.push([pickup.lat, pickup.lng])
    }

    if (ambulance?.lat != null && ambulance?.lng != null) {
      L.circleMarker([ambulance.lat, ambulance.lng], {
        radius: 9,
        color: '#1d4ed8',
        fillColor: '#3b82f6',
        fillOpacity: 0.95
      })
        .bindPopup(ambulance.label || 'Ambulance')
        .addTo(group)
      bounds.push([ambulance.lat, ambulance.lng])
    }

    if (hospital?.lat != null && hospital?.lng != null) {
      L.circleMarker([hospital.lat, hospital.lng], {
        radius: 8,
        color: '#15803d',
        fillColor: '#22c55e',
        fillOpacity: 0.9
      })
        .bindPopup(hospital.name || 'Hospital')
        .addTo(group)
      bounds.push([hospital.lat, hospital.lng])
    }

    intersections.forEach((intItem) => {
      if (intItem.latitude != null && intItem.longitude != null) {
        L.circleMarker([intItem.latitude, intItem.longitude], {
          radius: 6,
          color: '#b45309',
          fillColor: '#f59e0b',
          fillOpacity: 0.85
        })
          .bindPopup(`${intItem.name} (${intItem.device_code})`)
          .addTo(group)
      }
    })

    if (routeGeoJson?.type === 'LineString' && Array.isArray(routeGeoJson.coordinates)) {
      const latLngs = routeGeoJson.coordinates.map(([lng, lat]) => [lat, lng])
      if (latLngs.length >= 2) {
        L.polyline(latLngs, { color: '#2563eb', weight: 4, opacity: 0.8 }).addTo(group)
        latLngs.forEach((pt) => bounds.push(pt))
      }
    }

    if (bounds.length > 0) {
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 })
    }
  }, [pickup, ambulance, hospital, intersections, routeGeoJson])

  return <div ref={containerRef} style={{ width: '100%', height, borderRadius: '8px', border: '1px solid #d1d5db' }} />
}
