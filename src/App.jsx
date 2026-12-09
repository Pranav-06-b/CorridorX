import { useEffect, useState } from 'react'
import './App.css'
import RequesterView from './pages/RequesterView'
import DriverView from './pages/DriverView'
import IntersectionView from './pages/IntersectionView'

function parseRoute(pathname) {
  const clean = pathname.replace(/\/+$/, '') || '/'
  if (clean === '/requester') return { role: 'requester', deviceCode: null }
  if (clean === '/driver') return { role: 'driver', deviceCode: null }
  if (clean === '/intersection') return { role: 'intersection', deviceCode: null }
  if (clean.startsWith('/intersection/')) {
    const code = decodeURIComponent(clean.slice('/intersection/'.length))
    return { role: 'intersection', deviceCode: code || null }
  }
  return { role: null, deviceCode: null }
}

function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname))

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
    <div className="app">
      <header className="header">
        <h2>CorridorX</h2>
        <span>Emergency Mobility Network</span>
      </header>

      <main className="welcome">
        {!route.role && (
          <>
            <h1>Welcome to CorridorX</h1>
            <p>Choose an interface to continue.</p>

            <div className="role-list">
              {roles.map((role) => (
                <button
                  key={role.id}
                  className="role-button"
                  onClick={() => navigate(role.path)}
                >
                  <h3>{role.title}</h3>
                  <p>{role.description}</p>
                </button>
              ))}
            </div>
          </>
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
      </main>
    </div>
  )
}

export default App
