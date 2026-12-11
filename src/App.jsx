import { useEffect, useState } from 'react'
import './App.css'
import RequesterView from './pages/RequesterView'
import DriverView from './pages/DriverView'
import IntersectionView from './pages/IntersectionView'
import RegisterView from './pages/RegisterView'
import AutoDemoView from './pages/AutoDemoView'
import { unlockAlertAudio } from './utils/alertSound'

function parseRoute(pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/'
  if (clean === '/requester') return { role: 'requester', deviceCode: null }
  if (clean === '/driver') return { role: 'driver', deviceCode: null }
  if (clean === '/register') return { role: 'register', deviceCode: null }
  if (clean === '/auto-demo') return { role: 'auto-demo', deviceCode: null }
  if (clean === '/intersection') return { role: 'intersection', deviceCode: null }
  if (clean.startsWith('/intersection/')) {
    const code = decodeURIComponent(clean.slice('/intersection/'.length))
    return { role: 'intersection', deviceCode: code || null }
  }
  return { role: null, deviceCode: null }
}

function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname))
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('corridorx_dark') === 'true')

  useEffect(() => {
    localStorage.setItem('corridorx_dark', String(darkMode))
  }, [darkMode])

  useEffect(() => {
    const handlePopState = () => {
      setRoute(parseRoute(window.location.pathname))
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  const navigate = (path) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path)
    }
    setRoute(parseRoute(path))
  }

  const roles = [
    {
      id: 'requester',
      path: '/requester',
      title: 'Victim / Requester',
      description: 'Request an ambulance using GPS and track its journey.'
    },
    {
      id: 'driver',
      path: '/driver',
      title: 'Ambulance Driver',
      description: 'Go online, accept requests, navigate, and complete trips.'
    },
    {
      id: 'intersection',
      path: '/intersection',
      title: 'Intersection Device',
      description: 'Dedicated screen for automatic approaching-ambulance alerts.'
    }
  ]

  return (
    <div className={`app ${darkMode ? 'dark-theme' : ''}`}>
      <header className="header">
        <div className="header-brand" onClick={() => navigate('/')}>
          <img src="/corridorx-logo.png" alt="CorridorX Logo" className="header-logo" />
          <div>
            <h2>CorridorX</h2>
            <span>Emergency Mobility Network</span>
          </div>
        </div>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setDarkMode((d) => !d)}
        >
          {darkMode ? '☀️ Normal Mode' : '🌙 Dark Mode'}
        </button>
      </header>

      <main className="welcome">
        {!route.role && (
          <div className="home-hero">
            <img
              src="/corridorx-logo.png"
              alt="CorridorX — Dynamic Emergency Green Corridor Network"
              className="home-logo"
            />
            <h1>Welcome to CorridorX</h1>
            <p className="home-subtitle">
              Connecting patients, ambulance drivers, and roadside intersections so help arrives
              faster and safer. Choose your role below to begin.
            </p>

            <div className="role-list">
              {roles.map((role) => (
                <button
                  key={role.id}
                  className={`role-button role-card-${role.id}`}
                  onClick={() => navigate(role.path)}
                >
                  <div className="role-card-top">
                    <span className={`badge badge-${role.id}`}>
                      {role.id === 'requester'
                        ? 'Emergency Help'
                        : role.id === 'driver'
                          ? 'Ambulance Unit'
                          : 'Roadside Screen'}
                    </span>
                  </div>
                  <h3>{role.title}</h3>
                  <p>{role.description}</p>
                </button>
              ))}
            </div>

            <div className="header-actions" style={{ justifyContent: 'center', marginTop: '1.25rem' }}>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  unlockAlertAudio()
                  navigate('/auto-demo')
                }}
              >
                ▶ Run End-to-End Auto Demo
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => navigate('/register')}
              >
                New User? Create Account
              </button>
            </div>
          </div>
        )}

        {route.role === 'requester' && (
          <RequesterView onBack={() => navigate('/')} />
        )}

        {route.role === 'driver' && (
          <DriverView onBack={() => navigate('/')} />
        )}

        {route.role === 'intersection' && (
          <IntersectionView
            deviceCode={route.deviceCode}
            onSelectDevice={(code) =>
              navigate(code ? `/intersection/${encodeURIComponent(code)}` : '/intersection')
            }
            onBack={() => navigate('/')}
          />
        )}
        {route.role === 'register' && (
          <RegisterView onBack={() => navigate('/')} onNavigate={navigate} />
        )}

        {route.role === 'auto-demo' && (
          <AutoDemoView onBack={() => navigate('/')} />
        )}
      </main>
    </div>
  )
}

export default App
