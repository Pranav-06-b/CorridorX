
import { useState } from 'react'
import './App.css'

function App() {
  const [selectedRole, setSelectedRole] = useState(null)

  const roles = [
    {
      id: 'victim',
      title: 'Victim / Requester',
      description: 'Request an ambulance and track its journey.'
    },
    {
      id: 'driver',
      title: 'Ambulance Driver',
      description: 'Manage availability and respond to emergency requests.'
    },
    {
      id: 'intersection',
      title: 'Intersection Device',
      description: 'Display automatic alerts for approaching ambulances.'
    }
  ]

  return (
    <div className="app">
      <header className="header">
        <h2>CorridorX</h2>
        <span>Emergency Mobility Network</span>
      </header>

      <main className="welcome">
        {!selectedRole ? (
          <>
            <h1>Welcome to CorridorX</h1>
            <p>Choose an interface to continue.</p>

            <div className="role-list">
              {roles.map((role) => (
                <button
                  key={role.id}
                  className="role-button"
                  onClick={() => setSelectedRole(role)}
                >
                  <h3>{role.title}</h3>
                  <p>{role.description}</p>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <h1>{selectedRole.title}</h1>
            <p>{selectedRole.description}</p>
            <p>This interface will be developed in the next stages.</p>

            <button
              className="back-button"
              onClick={() => setSelectedRole(null)}
            >
              Back to role selection
            </button>
          </>
        )}
      </main>
    </div>
  )
}

export default App
