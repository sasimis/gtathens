// Verify the production traffic controller against the real map and synthetic
// intersections. Run with node scripts/traffic-control-repro.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { getRoadPathfinder } from '../src/lib/RoadPathfinder.js'
import { planCoverageRoutes } from '../src/lib/trafficRoutes.js'
import { makeRoadSurfaceTest, planTrafficSpawns, sampleLane, projectTrafficProgress, obstacleSpeed, crossingSpeed } from '../src/lib/trafficControl.js'

const data = JSON.parse(fs.readFileSync(new URL('../public/map_data.json', import.meta.url)))
const pf = getRoadPathfinder(data, 'drivable')
const routes = planCoverageRoutes(pf, 16)
const onRoad = makeRoadSurfaceTest(data)
const starts = planTrafficSpawns(routes, [0, 0], onRoad)
assert.equal(starts.length, 16)
for (const [i, s] of starts.entries()) {
  assert(onRoad(s.x, s.z), 'car starts on the painted road')
  assert(Math.hypot(s.x, s.z) >= 12, 'player has room')
  for (const o of starts.slice(0, i)) assert(Math.hypot(s.x - o.x, s.z - o.z) >= 8, 'fleet spacing')
}
assert.deepEqual(starts, planTrafficSpawns(routes, [0, 0], onRoad), 'deterministic starts')
console.log('PASS: all 16 cars spawn on the actual road network, spaced apart')

const rect = [[0, 0], [0, -20], [20, -20], [20, 0], [0, 0]]
const out = {}
sampleLane(rect, 1, 80, 1.25, out)
assert(out.x > 0, 'northbound cars keep right (east)')
sampleLane(rect, 40 + 1, 80, 1.25, out)
assert(out.x < 20, 'southbound cars keep right (west)')
sampleLane(rect, 0.5, 80, 1.25, out)
assert(projectTrafficProgress(rect, out.x, out.z, 79.7, 80, out.yaw, 1.25) > 80, 'forward seam triggers a lap')
assert(obstacleSpeed(0, 0, 0, 9, 0, 10, 3) < 9, 'slower leader brakes follower')
assert.equal(obstacleSpeed(0, 0, 0, 9, 0, 5), 0, 'close stationary vehicle causes stop')
assert.equal(obstacleSpeed(0, 0, 0, 9, 3, 10), Infinity, 'adjacent lane not blocked')
assert.equal(obstacleSpeed(0, 0, 0, 9, 0, -5), Infinity, 'rear car not an obstacle')
const crossing = { x: -7, z: 7, yaw: Math.PI / 2, speed: 6 }
assert(crossingSpeed(0, 0, 0, 6, 2, crossing, 1) < 6, 'lower-priority car yields')
assert.equal(crossingSpeed(0, 0, 0, 6, 1, crossing, 2), Infinity, 'higher-priority car can proceed')
console.log('PASS: right-hand lanes, lap completion, following distance, stop and intersection priority')
