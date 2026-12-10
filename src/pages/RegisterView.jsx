import { useState } from 'react'
import { supabase } from '../supabaseClient'

export default function RegisterView({ onBack, onNavigate }) {
  const [role, setRole] = useState('driver')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [phone, setPhone] = useState('')
  const [vehicleNumber, setVehicleNumber] = useState('')
  const [category, setCategory] = useState('ALS')
  const [deviceCode, setDeviceCode] = useState('CX-PUNE-001')
  const [junctionName, setJunctionName] = useState('Warje Bridge Junction')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSuccessMsg('')
    setSubmitting(true)

    const metadata =
      role === 'driver'
        ? {
            role: 'driver',
            driver_name: fullName.trim(),
            vehicle_number: vehicleNumber.trim().toUpperCase(),
            category
          }
        : role === 'intersection'
          ? {
              role: 'intersection',
              device_code: deviceCode.trim().toUpperCase(),
              junction_name: junctionName.trim()
            }
          : {
              role: 'requester',
              full_name: fullName.trim(),
              phone: phone.trim()
            }

    const { data, error: signUpErr } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { data: metadata }
    })

    setSubmitting(false)

    if (signUpErr) {
      setError(signUpErr.message)
      return
    }

    if (data?.session) {
      setSuccessMsg(
        `Account created and signed in as ${data.user?.email}. You can now open the ${role} interface.`
      )
    } else {
      setSuccessMsg(
        `Account created for ${email.trim()}. If email confirmation is enabled in Supabase, please verify your email before signing in.`
      )
    }
  }

  return (
    <section className="role-view">
      <div className="role-view-header">
        <div>
          <span className="badge badge-driver">Account Setup</span>
          <h1>New User Sign Up</h1>
        </div>
        <button className="back-button" onClick={onBack}>
          Back to Home
        </button>
      </div>

      {error && <div className="alert-banner alert-error">{error}</div>}
      {successMsg && (
        <div className="alert-banner alert-warning">
          <p>{successMsg}</p>
          <div className="header-actions" style={{ marginTop: '0.6rem' }}>
            {role === 'driver' && (
              <button className="btn-primary" onClick={() => onNavigate('/driver')}>
                Go to Driver Sign In
              </button>
            )}
            {role === 'intersection' && (
              <button
                className="btn-primary"
                onClick={() => onNavigate(`/intersection/${encodeURIComponent(deviceCode.trim())}`)}
              >
                Go to Intersection Screen
              </button>
            )}
            {role === 'requester' && (
              <button className="btn-primary" onClick={() => onNavigate('/requester')}>
                Go to Requester
              </button>
            )}
          </div>
        </div>
      )}

      <form className="card-form" onSubmit={handleSubmit}>
        <div className="field-group">
          <span>Select Account Role *</span>
          <div className="choice-row">
            {[
              { id: 'driver', label: 'Ambulance Driver' },
              { id: 'intersection', label: 'Intersection Device' },
              { id: 'requester', label: 'Requester' }
            ].map((r) => (
              <button
                key={r.id}
                type="button"
                className={role === r.id ? 'choice-btn active' : 'choice-btn'}
                onClick={() => setRole(r.id)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <label>
          Email *
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
          />
        </label>

        <label>
          Password * (min 6 characters)
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Create a password"
          />
        </label>

        {role === 'driver' && (
          <>
            <label>
              Driver Full Name *
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Rajesh Sharma"
              />
            </label>
            <label>
              Ambulance Vehicle Number *
              <input
                type="text"
                required
                value={vehicleNumber}
                onChange={(e) => setVehicleNumber(e.target.value)}
                placeholder="e.g. MH-12-CX-1001"
              />
            </label>
            <label>
              Ambulance Category *
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="ALS">ALS (Advanced Life Support)</option>
                <option value="BLS">BLS (Basic Life Support)</option>
              </select>
            </label>
          </>
        )}

        {role === 'intersection' && (
          <>
            <label>
              Junction Name *
              <input
                type="text"
                required
                value={junctionName}
                onChange={(e) => setJunctionName(e.target.value)}
                placeholder="e.g. Warje Bridge Junction"
              />
            </label>
            <label>
              Device Code *
              <input
                type="text"
                required
                value={deviceCode}
                onChange={(e) => setDeviceCode(e.target.value)}
                placeholder="e.g. CX-PUNE-001"
              />
            </label>
          </>
        )}

        {role === 'requester' && (
          <>
            <label>
              Full Name (Optional)
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label>
              Phone Number *
              <input
                type="tel"
                required
                minLength={5}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="For auto-filling emergency requests"
              />
            </label>
          </>
        )}

        <button type="submit" className="btn-primary" disabled={submitting}>
          {submitting ? 'Creating Account...' : 'Create Account'}
        </button>
      </form>
    </section>
  )
}
