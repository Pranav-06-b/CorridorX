import test from 'node:test'
import assert from 'node:assert/strict'
import {
  findIntersectionsAlongRoute,
  formatDistance,
  formatDuration,
  getLifecycleStepIndex,
  headingDiffDeg,
  isAmbulanceEligible,
  isGpsValidForAlert,
  projectPointOntoRoute,
  validateRequestInput
} from '../src/utils/corridor.js'

test('REQ-03: Request validation allows optional patient name and enforces mandatory fields', () => {
  // Optional patient name should pass when omitted
  assert.equal(
    validateRequestInput({
      requesterName: '',
      contact: '9876543210',
      emergencyType: 'Cardiac Arrest',
      victimCount: 1,
      lat: 18.49,
      lng: 73.81
    }),
    null
  )

  // Missing contact rejected
  assert.notEqual(
    validateRequestInput({
      requesterName: 'Test User',
      contact: '123',
      emergencyType: 'Cardiac Arrest',
      victimCount: 1,
      lat: 18.49,
      lng: 73.81
    }),
    null
  )

  // Invalid emergency type rejected
  assert.notEqual(
    validateRequestInput({
      requesterName: 'Test User',
      contact: '9876543210',
      emergencyType: 'Unknown',
      victimCount: 1,
      lat: 18.49,
      lng: 73.81
    }),
    null
  )

  // Invalid victim count rejected
  assert.notEqual(
    validateRequestInput({
      requesterName: 'Test User',
      contact: '9876543210',
      emergencyType: 'Cardiac Arrest',
      victimCount: 0,
      lat: 18.49,
      lng: 73.81
    }),
    null
  )
})

test('REQ-01/REQ-04: Dispatch eligibility requires online status, linked driver, fresh GPS, and non-rejected ID', () => {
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
      status: 'busy',
      driverUserId: 'drv-1',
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
      ageSeconds: 5,
      rejectedIds: []
    }),
    true
  )
})

test('REQ-09: GPS freshness (<10s) and accuracy (<=50m) validation', () => {
  assert.equal(isGpsValidForAlert({ ageSeconds: 9, accuracyM: 15 }), true)
  assert.equal(isGpsValidForAlert({ ageSeconds: 10, accuracyM: 15 }), false)
  assert.equal(isGpsValidForAlert({ ageSeconds: 5, accuracyM: null }), false)
  assert.equal(isGpsValidForAlert({ ageSeconds: 5, accuracyM: 51 }), false)
})

test('REQ-07: Heading tolerance check within 45 degrees', () => {
  assert.equal(headingDiffDeg(10, 350) <= 45, true)
  assert.equal(headingDiffDeg(10, 100) <= 45, false)
})

test('REQ-07/REQ-15: Segment-based route projection matches intersection on straight segment and rejects parallel road', () => {
  // Eastbound straight route along lat 18.5000 from lng 73.8000 to lng 73.8100 (~1.05 km)
  const route = {
    type: 'LineString',
    coordinates: [
      [73.8, 18.5],
      [73.81, 18.5]
    ]
  }

  // Intersection sitting right in the middle of the sparse segment (500m from either vertex)
  const onRouteProj = projectPointOntoRoute(18.50005, 73.805, route)
  assert.ok(onRouteProj)
  assert.ok(onRouteProj.distanceM < 10, `Expected <10m offset, got ${onRouteProj.distanceM}`)
  assert.ok(onRouteProj.progressIndex > 0.45 && onRouteProj.progressIndex < 0.55)

  // Parallel road 80m north should NOT match within 35m corridor
  const parallelProj = projectPointOntoRoute(18.50075, 73.805, route)
  assert.ok(parallelProj.distanceM > 35)

  const intersections = [
    { id: 'int-on-route', name: 'Main Jn', device_code: 'CX-1', latitude: 18.5, longitude: 73.805 },
    { id: 'int-parallel', name: 'Parallel Jn', device_code: 'CX-2', latitude: 18.5008, longitude: 73.805 }
  ]

  // Ambulance ~150m west of Main Jn heading east
  const matched = findIntersectionsAlongRoute(
    route,
    intersections,
    { lat: 18.5, lng: 73.8036 },
    []
  )
  assert.equal(matched.length, 1)
  assert.equal(matched[0].id, 'int-on-route')
  assert.equal(matched[0].approachDirection, 'Eastbound')
  assert.equal(matched[0].status, 'within_200m')
})

test('REQ-11 & REQ-08: Lifecycle step mapping and distance/duration formatting', () => {
  assert.equal(getLifecycleStepIndex('request_created'), 0)
  assert.equal(getLifecycleStepIndex('en_route_to_hospital'), 7)
  assert.equal(getLifecycleStepIndex('completed', false), 8)
  assert.equal(getLifecycleStepIndex('completed', true), 9)

  assert.equal(formatDistance(185), '185 m')
  assert.equal(formatDistance(2450), '2.45 km')
  assert.equal(formatDuration(45), '45s')
  assert.equal(formatDuration(135), '2m 15s')
})
