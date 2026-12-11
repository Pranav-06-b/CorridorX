import { useEffect, useState } from 'react'
import LiveMap from '../components/LiveMap'
import TripLifecycleBar from '../components/TripLifecycleBar'
import { playAlertBeep, unlockAlertAudio } from '../utils/alertSound'

const DEMO_INTERSECTIONS = [
  {
    id: 'cx-mum-001',
    name: 'IIT Bombay Main Gate Junction (Powai)',
    device_code: 'CX-MUM-001',
    latitude: 19.1342,
    longitude: 72.9116
  },
  {
    id: 'cx-mum-002',
    name: 'Powai Lake / Hiranandani Link Junction',
    device_code: 'CX-MUM-002',
    latitude: 19.1285,
    longitude: 72.9145
  },
  {
    id: 'cx-mum-003',
    name: 'Hiranandani Gardens / Hospital Approach',
    device_code: 'CX-MUM-003',
    latitude: 19.1235,
    longitude: 72.9156
  }
]

const PICKUP_ROUTE = {
  type: 'LineString',
  coordinates: [
    [72.9078, 19.1362],
    [72.9098, 19.1352],
    [72.9116, 19.1342],
    [72.9133, 19.1334]
  ]
}

const HOSPITAL_ROUTE = {
  type: 'LineString',
  coordinates: [
    [72.9133, 19.1334],
    [72.914, 19.1308],
    [72.9145, 19.1285],
    [72.9151, 19.126],
    [72.9156, 19.1235],
    [72.9163, 19.1205]
  ]
}

const DEMO_STEPS = [
  {
    step: 1,
    durationMs: 5000,
    status: 'request_created',
    title: '1. Trauma Emergency Request Submitted',
    activeIntersectionId: null,
    intersectionDistStartM: 640,
    intersectionDistEndM: 640,
    approachDir: null,
    ambStart: [19.1362, 72.9078],
    ambEnd: [19.1362, 72.9078],
    hospital: null,
    routeGeoJson: null
  },
  {
    step: 2,
    durationMs: 5000,
    status: 'searching',
    title: '2. Backend Matches Nearest Suitable ALS Ambulance',
    activeIntersectionId: null,
    intersectionDistStartM: 640,
    intersectionDistEndM: 640,
    approachDir: null,
    ambStart: [19.1362, 72.9078],
    ambEnd: [19.1362, 72.9078],
    hospital: null,
    routeGeoJson: null
  },
  {
    step: 3,
    durationMs: 5000,
    status: 'request_sent',
    title: '3. Dispatch Offer Sent to Driver',
    activeIntersectionId: null,
    intersectionDistStartM: 640,
    intersectionDistEndM: 640,
    approachDir: null,
    ambStart: [19.1362, 72.9078],
    ambEnd: [19.1362, 72.9078],
    hospital: null,
    routeGeoJson: null
  },
  {
    step: 4,
    durationMs: 5000,
    status: 'accepted',
    title: '4. Driver Accepts & Begins Moving to Pickup',
    activeIntersectionId: null,
    intersectionDistStartM: 440,
    intersectionDistEndM: 220,
    approachDir: 'Eastbound',
    ambStart: [19.1362, 72.9078],
    ambEnd: [19.1351, 72.9099],
    hospital: null,
    routeGeoJson: PICKUP_ROUTE
  },
  {
    step: 5,
    durationMs: 7000,
    status: 'en_route_to_pickup',
    title: '5. PICKUP ALERT (7s) — Intersection #1 (CX-MUM-001) Within 200m!',
    activeIntersectionId: 'cx-mum-001',
    intersectionDistStartM: 195,
    intersectionDistEndM: 45,
    approachDir: 'Eastbound',
    ambStart: [19.1351, 72.9099],
    ambEnd: [19.1338, 72.9125],
    hospital: null,
    routeGeoJson: PICKUP_ROUTE
  },
  {
    step: 6,
    durationMs: 5000,
    status: 'pickup_confirmed',
    title: '6. Pickup Confirmed — Intersection #1 Auto-Cleared',
    activeIntersectionId: null,
    intersectionDistStartM: 0,
    intersectionDistEndM: 0,
    approachDir: null,
    ambStart: [19.1338, 72.9125],
    ambEnd: [19.1334, 72.9133],
    hospital: null,
    routeGeoJson: null
  },
  {
    step: 7,
    durationMs: 5000,
    status: 'hospital_selection',
    title: '7. Hospital Selected & Heading Toward Powai Link',
    activeIntersectionId: null,
    intersectionDistStartM: 520,
    intersectionDistEndM: 240,
    approachDir: 'Southbound',
    ambStart: [19.1334, 72.9133],
    ambEnd: [19.1306, 72.9141],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1205,
      lng: 72.9163
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 8,
    durationMs: 7000,
    status: 'en_route_to_hospital',
    title: '8. EN ROUTE TO HOSPITAL ALERT #1 (7s) — CX-MUM-002 Within 200m!',
    activeIntersectionId: 'cx-mum-002',
    intersectionDistStartM: 190,
    intersectionDistEndM: 35,
    approachDir: 'Southbound',
    ambStart: [19.1306, 72.9141],
    ambEnd: [19.1274, 72.9148],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1205,
      lng: 72.9163
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 9,
    durationMs: 7000,
    status: 'en_route_to_hospital',
    title: '9. EN ROUTE TO HOSPITAL ALERT #2 (7s) — CX-MUM-003 Within 200m!',
    activeIntersectionId: 'cx-mum-003',
    intersectionDistStartM: 185,
    intersectionDistEndM: 35,
    approachDir: 'Southbound',
    ambStart: [19.1255, 72.9152],
    ambEnd: [19.1225, 72.9158],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1205,
      lng: 72.9163
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 10,
    durationMs: 5000,
    status: 'completed',
    title: '10. Hospital Reached — All Alerts Cleared & Trip Completed',
    activeIntersectionId: null,
    intersectionDistStartM: 0,
    intersectionDistEndM: 0,
    approachDir: null,
    ambStart: [19.1225, 72.9158],
    ambEnd: [19.1205, 72.9163],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1205,
      lng: 72.9163
    },
    routeGeoJson: HOSPITAL_ROUTE
  }
]

const TICKS_PER_STEP = 10

export default function AutoDemoView({ onBack }) {
  const [simState, setSimState] = useState({ stepIdx: 0, tick: 0 })
  const [playing, setPlaying] = useState(true)
  const [soundEnabled, setSoundEnabled] = useState(true)

  const current = DEMO_STEPS[simState.stepIdx]
  const tickIntervalMs = current.durationMs / TICKS_PER_STEP

  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => {
      setSimState((prev) => {
        if (prev.tick < TICKS_PER_STEP - 1) {
          return { stepIdx: prev.stepIdx, tick: prev.tick + 1 }
        }
        if (prev.stepIdx < DEMO_STEPS.length - 1) {
          return { stepIdx: prev.stepIdx + 1, tick: 0 }
        }
        return prev
      })
    }, tickIntervalMs)
    return () => clearInterval(timer)
  }, [playing, tickIntervalMs])

  const isCompleted = current.status === 'completed'
  const progress = Math.min(1, simState.tick / (TICKS_PER_STEP - 1))
  const ambLat = current.ambStart[0] + (current.ambEnd[0] - current.ambStart[0]) * progress
  const ambLng = current.ambStart[1] + (current.ambEnd[1] - current.ambStart[1]) * progress
  const liveDistM = Math.round(
    current.intersectionDistStartM +
      (current.intersectionDistEndM - current.intersectionDistStartM) * progress
  )
  const secondsLeftInStep = Math.max(
    1,
    Math.ceil(((TICKS_PER_STEP - simState.tick) * tickIntervalMs) / 1000)
  )

  const alertingIntersection = DEMO_INTERSECTIONS.find(
    (i) => i.id === current.activeIntersectionId
  )
  const isRedAlertScreen = Boolean(alertingIntersection)
  const isFinished = simState.stepIdx >= DEMO_STEPS.length - 1 && simState.tick >= TICKS_PER_STEP - 1

  useEffect(() => {
    if (!soundEnabled || !isRedAlertScreen) return
    playAlertBeep()
    const beepTimer = setInterval(() => {
      playAlertBeep()
    }, 1800)
    return () => clearInterval(beepTimer)
  }, [soundEnabled, isRedAlertScreen, current.activeIntersectionId])

  return (
    <section className={`auto-demo-view ${isRedAlertScreen ? 'auto-demo-screen-red' : ''}`}>
      <div className="role-view-header">
        <div>
          <span className="badge badge-driver">
            End-to-End Live Workflow • {current.durationMs / 1000}s Step
          </span>
          <h1>CorridorX Connected Demonstration</h1>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className={soundEnabled ? 'btn-secondary' : 'btn-danger'}
            onClick={() => {
              unlockAlertAudio()
              setSoundEnabled((s) => !s)
            }}
          >
            {soundEnabled ? '🔊 Sound: ON' : '🔇 Sound: OFF'}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              unlockAlertAudio()
              setPlaying((p) => !p)
            }}
          >
            {playing && !isFinished ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              unlockAlertAudio()
              setSimState({ stepIdx: 0, tick: 0 })
              setPlaying(true)
            }}
          >
            Restart
          </button>
          <button className="back-button" onClick={onBack}>
            Home
          </button>
        </div>
      </div>

      <div className={`demo-step-banner ${isRedAlertScreen ? 'demo-step-banner-red' : ''}`}>
        <strong>{current.title}</strong>
        <span>
          Step {simState.stepIdx + 1}/{DEMO_STEPS.length}
          {playing && !isFinished ? ` • Next in ${secondsLeftInStep}s` : ''}
        </span>
      </div>

      {/* Full-Attention Flashing Red Digital Intersection Alert */}
      {alertingIntersection && (
        <div className="emergency-flash-box demo-full-red-alert">
          <p className="emergency-kicker">
            📟 ROADSIDE DIGITAL DISPLAY • {alertingIntersection.device_code}
          </p>
          <h2 className="emergency-title">
            🚨 AMBULANCE IN VICINITY OF 200m — PLEASE CLEAR THE TRAFFIC
          </h2>
          <p className="emergency-junction">{alertingIntersection.name}</p>
          <p style={{ fontSize: '1.05rem', fontWeight: 600 }}>
            Approach Direction: {current.approachDir} • Live Distance: {liveDistM} m
          </p>
          <p className="emergency-advisory" style={{ marginTop: '0.4rem' }}>
            Automatically triggered by route &amp; direction match. Clears automatically once
            ambulance passes.
          </p>
        </div>
      )}

      <TripLifecycleBar status={current.status} hasTripSummary={isCompleted} />

      {/* Digital Intersection Displays Panel (1 on Pickup + 2 En Route to Hospital) */}
      <div style={{ marginTop: '1rem' }}>
        <div
          className={`status-card demo-role-card ${
            isRedAlertScreen ? 'demo-int-emergency' : 'demo-int-normal'
          }`}
        >
          <div className="demo-role-head">
            <span className="demo-icon">📟</span>
            <div>
              <span className="badge badge-intersection">Digital Intersection Displays (3)</span>
              <h3>
                {alertingIntersection
                  ? `ALERT: ${alertingIntersection.name}`
                  : 'ALL DISPLAYS: NORMAL STANDBY'}
              </h3>
            </div>
          </div>
          <div className="demo-int-pills">
            {DEMO_INTERSECTIONS.map((intItem) => {
              const active = current.activeIntersectionId === intItem.id
              return (
                <div key={intItem.id} className={`demo-int-row ${active ? 'active' : ''}`}>
                  <span>
                    📟 {intItem.device_code} — {intItem.name}
                  </span>
                  <strong>{active ? `🚨 ${liveDistM}m` : 'NORMAL'}</strong>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <div style={{ marginTop: '1rem' }}>
        <LiveMap
          pickup={{ lat: 19.1334, lng: 72.9133 }}
          ambulance={{ lat: ambLat, lng: ambLng, label: '🚑 MH12-CX-0001 (Moving)' }}
          hospital={current.hospital}
          intersections={DEMO_INTERSECTIONS}
          highlightedIntersectionIds={DEMO_INTERSECTIONS.map((i) => i.id)}
          activeAlertIntersectionIds={current.activeIntersectionId ? [current.activeIntersectionId] : []}
          routeGeoJson={current.routeGeoJson}
          height="330px"
        />
      </div>
    </section>
  )
}
