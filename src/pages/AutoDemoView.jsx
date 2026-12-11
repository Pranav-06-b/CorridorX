import { useEffect, useState } from 'react'
import LiveMap from '../components/LiveMap'
import TripLifecycleBar from '../components/TripLifecycleBar'
import { formatDistance, formatDuration } from '../utils/corridor'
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
    latitude: 19.1292,
    longitude: 72.9142
  },
  {
    id: 'cx-mum-003',
    name: 'Hiranandani Gardens / Hospital Approach',
    device_code: 'CX-MUM-003',
    latitude: 19.1215,
    longitude: 72.9162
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
    [72.9138, 19.1312],
    [72.9142, 19.1292],
    [72.9152, 19.1255],
    [72.9162, 19.1215],
    [72.917, 19.1175]
  ]
}

const DEMO_STEPS = [
  {
    step: 1,
    durationMs: 6000,
    status: 'request_created',
    title: '1. Customer Submits Emergency Request',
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
    durationMs: 6000,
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
    durationMs: 6000,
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
    durationMs: 6000,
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
    durationMs: 8000,
    status: 'en_route_to_pickup',
    title: '5. PICKUP ALERT (8s) — Intersection #1 (CX-MUM-001) Within 200m!',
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
    durationMs: 6000,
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
    durationMs: 6000,
    status: 'hospital_selection',
    title: '7. Hospital Selected & Heading Toward Powai Link',
    activeIntersectionId: null,
    intersectionDistStartM: 520,
    intersectionDistEndM: 240,
    approachDir: 'Southbound',
    ambStart: [19.1334, 72.9133],
    ambEnd: [19.1312, 72.9138],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1175,
      lng: 72.917
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 8,
    durationMs: 8000,
    status: 'en_route_to_hospital',
    title: '8. EN ROUTE TO HOSPITAL ALERT #1 (8s) — CX-MUM-002 Within 200m!',
    activeIntersectionId: 'cx-mum-002',
    intersectionDistStartM: 190,
    intersectionDistEndM: 40,
    approachDir: 'Southbound',
    ambStart: [19.1308, 72.9139],
    ambEnd: [19.1288, 72.9143],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1175,
      lng: 72.917
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 9,
    durationMs: 6000,
    status: 'en_route_to_hospital',
    title: '9. Cleared CX-MUM-002 — Continuing Toward Hiranandani Gardens',
    activeIntersectionId: null,
    intersectionDistStartM: 480,
    intersectionDistEndM: 250,
    approachDir: 'Southbound',
    ambStart: [19.1282, 72.9145],
    ambEnd: [19.1238, 72.9156],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1175,
      lng: 72.917
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 10,
    durationMs: 8000,
    status: 'en_route_to_hospital',
    title: '10. EN ROUTE TO HOSPITAL ALERT #2 (8s) — CX-MUM-003 Within 200m!',
    activeIntersectionId: 'cx-mum-003',
    intersectionDistStartM: 185,
    intersectionDistEndM: 35,
    approachDir: 'Southbound',
    ambStart: [19.1231, 72.9158],
    ambEnd: [19.1211, 72.9163],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1175,
      lng: 72.917
    },
    routeGeoJson: HOSPITAL_ROUTE
  },
  {
    step: 11,
    durationMs: 6000,
    status: 'completed',
    title: '11. Hospital Reached — Customer Trip Summary Generated',
    activeIntersectionId: null,
    intersectionDistStartM: 0,
    intersectionDistEndM: 0,
    approachDir: null,
    ambStart: [19.1205, 72.9164],
    ambEnd: [19.1175, 72.917],
    hospital: {
      name: 'Dr. L H Hiranandani Hospital, Powai',
      lat: 19.1175,
      lng: 72.917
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

      {/* Customer Trip Summary at Step 11 */}
      {isCompleted && (
        <div className="status-card summary-card" style={{ marginTop: '1rem' }}>
          <h3>Customer Trip Summary</h3>
          <p className="hint-text" style={{ marginTop: '0.25rem' }}>
            Summary for Customer / Requester (Emergency ID: CX-DEMO-2026) — Cardiac Arrest (1
            Victim)
          </p>
          <div className="summary-grid">
            <div>
              <span className="summary-label">Hospital Reached</span>
              <strong>Dr. L H Hiranandani Hospital, Powai</strong>
            </div>
            <div>
              <span className="summary-label">Time Taken to Travel</span>
              <strong>{formatDuration(475)}</strong>
            </div>
            <div>
              <span className="summary-label">Pickup / Hospital Split</span>
              <strong>
                {formatDuration(165)} / {formatDuration(310)}
              </strong>
            </div>
            <div>
              <span className="summary-label">Total Distance</span>
              <strong>{formatDistance(2980)}</strong>
            </div>
            <div>
              <span className="summary-label">Total Signals Neutralised</span>
              <strong>3 Junctions Crossed</strong>
            </div>
            <div>
              <span className="summary-label">Approx CorridorX Usage Cost</span>
              <strong>₹240 (₹180 base + 3 × ₹20)</strong>
            </div>
          </div>

          <div className="alert-banner alert-warning" style={{ marginTop: '0.85rem', marginBottom: 0 }}>
            <strong>Billing Note:</strong> ₹240 is the approximate cost for CorridorX network usage
            only (base ₹180 + ₹20 per junction crossed). Additional ambulance service charges apply
            separately.
          </div>

          <div style={{ marginTop: '0.85rem' }}>
            <strong>Intersection Activity Log:</strong>
            <ul className="route-int-list" style={{ marginTop: '0.35rem' }}>
              <li className="route-int-item">
                <div>
                  <strong>IIT Bombay Main Gate Junction (CX-MUM-001)</strong> • Eastbound
                </div>
                <div>
                  <span className="status-pill">DELIVERED &amp; CLEARED</span> (Pickup Phase)
                </div>
              </li>
              <li className="route-int-item">
                <div>
                  <strong>Powai Lake / Hiranandani Link Junction (CX-MUM-002)</strong> • Southbound
                </div>
                <div>
                  <span className="status-pill">DELIVERED &amp; CLEARED</span> (Hospital Phase #1)
                </div>
              </li>
              <li className="route-int-item">
                <div>
                  <strong>Hiranandani Gardens / Hospital Approach (CX-MUM-003)</strong> • Southbound
                </div>
                <div>
                  <span className="status-pill">DELIVERED &amp; CLEARED</span> (Hospital Phase #2)
                </div>
              </li>
            </ul>
          </div>
          <p className="hint-text" style={{ marginTop: '0.6rem' }}>
            CorridorX provided advance intersection notifications only; traffic signals remained
            under standard control.
          </p>
        </div>
      )}

      {/* Digital Intersection Displays Panel */}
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
          activeAlertIntersectionIds={
            current.activeIntersectionId ? [current.activeIntersectionId] : []
          }
          routeGeoJson={current.routeGeoJson}
          height="330px"
        />
      </div>
    </section>
  )
}
