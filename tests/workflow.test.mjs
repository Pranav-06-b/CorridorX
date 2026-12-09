import test from 'node:test'
import assert from 'node:assert/strict'

const VALID_EMERGENCY_TYPES = new Set([
  'Cardiac Arrest',
  'Severe Trauma / Accident',
  'Unconscious / Stroke',
  'Breathing Difficulty',
  'Minor Injury',
  'Maternity / Transfer',
  'Other'
])

function validateRequestInput({ name, contact, emergencyType, victimCount, lat, lng }) {
  if (!name || !name.trim()) return 'Invalid requester_name'
  if (!contact || contact.trim().length < 5) return 'Invalid requester_contact'
  if (!VALID_EMERGENCY_TYPES.has(emergencyType)) return 'Invalid emergency_type'
  if (!Number.isInteger(victimCount) || victimCount < 1 || victimCount > 50) return 'Invalid victim_count'
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return 'Invalid coordinates'
  return null
}

function isGpsValidForAlert({ ageSeconds, accuracyM }) {
  return ageSeconds < 10 && accuracyM != null && accuracyM <= 50
}

function isAmbulanceEligible({ status, driverUserId, ageSeconds, rejectedIds, id }) {
  return (
    status === 'online' &&
    Boolean(driverUserId) &&
    ageSeconds < 30 &&
    !rejectedIds.includes(id)
  )
}

function headingDiffDeg(a, b) {
  let diff = Math.abs(a - b)
  if (diff > 180) diff = 360 - diff
  return diff
}

test('Request creation validation rejects invalid inputs and accepts valid ones', () => {
  assert.equal(
    validateRequestInput({
      name: '  ',
      contact: '9876543210',
      emergencyType: 'Cardiac Arrest',
      victimCount: 1,
      lat: 18.49,
      lng: 73.81
    }),
    'Invalid requester_name'
  )
  assert.equal(
    validateRequestInput({
      name: 'Test User',
      contact: '9876543210',
      emergencyType: 'Unknown',
      victimCount: 1,
      lat: 18.49,
      lng: 73.81
    }),
    'Invalid emergency_type'
  )
  assert.equal(
    validateRequestInput({
      name: 'Test User',
      contact: '9876543210',
      emergencyType: 'Cardiac Arrest',
      victimCount: 0,
      lat: 18.49,
      lng: 73.81
    }),
    'Invalid victim_count'
  )
  assert.equal(
    validateRequestInput({
      name: 'Test User',
      contact: '9876543210',
      emergencyType: 'Cardiac Arrest',
      victimCount: 1,
      lat: 18.49,
      lng: 73.81
    }),
    null
  )
})

test('Dispatch eligibility requires online status, linked driver, fresh GPS, and non-rejected ID', () => {
  assert.equal(
    isAmbulanceEligible({
      id: 'amb-1',
      status: 'online',
      driverUserId: null,
      ageSeconds: 5,
      rejectedIds: []
    }),
    false
  )
  assert.equal(
    isAmbulanceEligible({
      id: 'amb-1',
      status: 'online',
      driverUserId: 'drv-1',
      ageSeconds: 35,
      rejectedIds: []
    }),
    false
  )
  assert.equal(
    isAmbulanceEligible({
      id: 'amb-1',
      status: 'online',
      driverUserId: 'drv-1',
      ageSeconds: 5,
      rejectedIds: ['amb-1']
    }),
    false
  )
  assert.equal(
    isAmbulanceEligible({
      id: 'amb-1',
      status: 'online',
      driverUserId: 'drv-1',
      ageSeconds: 5,
      rejectedIds: []
    }),
    true
  )
})

test('GPS freshness (<10s) and accuracy (<=50m) validation', () => {
  assert.equal(isGpsValidForAlert({ ageSeconds: 9, accuracyM: 15 }), true)
  assert.equal(isGpsValidForAlert({ ageSeconds: 10, accuracyM: 15 }), false)
  assert.equal(isGpsValidForAlert({ ageSeconds: 5, accuracyM: null }), false)
  assert.equal(isGpsValidForAlert({ ageSeconds: 5, accuracyM: 51 }), false)
})

test('Heading tolerance check within 45 degrees', () => {
  assert.equal(headingDiffDeg(10, 350) <= 45, true)
  assert.equal(headingDiffDeg(10, 100) <= 45, false)
})
