// Pure traffic control shared by the city driver and the regression harness.
// Metres, north = -Z, east = +X, yaw = atan2(vx, vz).
import { sampleRoute } from './RoadPathfinder.js'
import { roadPolyline, DRIVABLE } from './worldData.js'
import { roadWidthFor } from './roadStyle.js'

export const wrapProgress = (s, length) => length > 0 ? ((s % length) + length) % length : 0
export const angleDelta = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b))

// Right in geographic space (northbound traffic uses the east side).
export const sampleLane = (route, s, length, offset, out) => {
  sampleRoute(route, wrapProgress(s, length), out)
  out.x -= Math.cos(out.yaw) * offset
  out.z += Math.sin(out.yaw) * offset
  return out
}

// Exact projection onto the lane, looking at the nearest lap alias and
// preferring the current travel direction where out/back routes overlap.
// Return UNWRAPPED progress so the caller can detect a real forward lap.
export const projectTrafficProgress = (route, x, z, guess, length, yaw, offset, window = 14) => {
  if (!(length > 0)) return 0
  let best = guess
  let score = Infinity
  let acc = 0
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i], b = route[i + 1]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const len = Math.hypot(dx, dz)
    if (len < 1e-6) continue
    const ux = dx / len, uz = dz / len
    const ax = a[0] - uz * offset, az = a[1] + ux * offset
    const alias = Math.round((guess - acc - len / 2) / length) * length
    for (let k = -1; k <= 1; k++) {
      const start = acc + alias + k * length
      const lo = Math.max(0, guess - window - start)
      const hi = Math.min(len, guess + window - start)
      if (lo > hi) continue
      const along = Math.max(lo, Math.min(hi, (x - ax) * ux + (z - az) * uz))
      const px = ax + ux * along, pz = az + uz * along
      const progress = start + along
      const alignment = 1 - (Math.sin(yaw) * ux + Math.cos(yaw) * uz)
      const candidate = (px - x) ** 2 + (pz - z) ** 2 + alignment * 4 + Math.abs(progress - guess) * 0.015
      if (candidate < score) { score = candidate; best = progress }
    }
    acc += len
  }
  return best
}

// Spawn along a genuine road segment, away from junction mouths, player
// start and other cars. Spread the fleet rather than stacking at graph nodes.
export const planTrafficSpawns = (routes, player, onRoad, offset = 1.25) => {
  const starts = []
  const out = []
  for (const route of routes) {
    let best = null, score = -Infinity, acc = 0
    for (let i = 0; i < route.length - 1; i++) {
      const a = route[i], b = route[i + 1]
      const dx = b[0] - a[0], dz = b[1] - a[1]
      const len = Math.hypot(dx, dz)
      if (len >= 9) {
        const ux = dx / len, uz = dz / len
        for (let t = 4.5; t <= len - 4.5; t += 4) {
          const x = a[0] + ux * t - uz * offset, z = a[1] + uz * t + ux * offset
          if (!onRoad(x, z) || !onRoad(x + ux * 2.7, z + uz * 2.7) || !onRoad(x - ux * 2.7, z - uz * 2.7)) continue
          const pd = Math.hypot(x - player[0], z - player[1])
          let separation = 35
          for (const p of starts) separation = Math.min(separation, Math.hypot(x - p.x, z - p.z))
          if (pd < 12 || separation < 8) continue
          const value = separation * 2 - Math.min(250, pd) * 0.09 - (acc + t) * 0.005
          if (value > score) { score = value; best = { x, z, yaw: Math.atan2(dx, dz), progress: acc + t, route } }
        }
      }
      acc += len
    }
    if (best) { starts.push(best); out.push(best) }
  }
  return out
}

// Braking distance plus a time headway. A stationary obstacle has speed 0.
// Only things in the travel corridor count; cars in the opposite lane and
// pedestrians on the sidewalk must not freeze the whole street.
export const obstacleSpeed = (x, z, yaw, speed, ox, oz, otherSpeed = 0, lateral = 1.9, clearance = 5.7) => {
  if (!Number.isFinite(ox) || !Number.isFinite(oz)) return Infinity
  const dx = ox - x, dz = oz - z
  const sin = Math.sin(yaw), cos = Math.cos(yaw)
  const ahead = dx * sin + dz * cos
  const side = Math.abs(dx * cos - dz * sin)
  if (ahead <= 0 || ahead > 35 || side > lateral) return Infinity
  const gap = ahead - clearance
  if (gap <= 0) return 0
  const lead = Math.max(0, otherSpeed)
  const safe = Math.sqrt(lead * lead + 2 * 4.5 * gap)
  return Math.min(safe, lead + gap / 1.45)
}

// Predict whether two forward paths cross at an intersection. The car
// already inside the crossing has priority; otherwise stable index order
// resolves ties without both cars yielding forever.
export const crossingSpeed = (x, z, yaw, speed, index, other, otherIndex) => {
  if (!other || !Number.isFinite(other.yaw) || !Number.isFinite(other.x) || !Number.isFinite(other.z)) return Infinity
  const ax = Math.sin(yaw), az = Math.cos(yaw)
  const bx = Math.sin(other.yaw), bz = Math.cos(other.yaw)
  const det = ax * bz - az * bx
  if (Math.abs(det) < 0.5) return Infinity
  const dx = other.x - x, dz = other.z - z
  const a = (dx * bz - dz * bx) / det
  const b = (dx * az - dz * ax) / det
  if (a < 0 || b < -2 || a > 20 || b > 20) return Infinity
  if (a < 3 && b > 3) return Infinity
  if (a >= 3 && b <= 3 || index > otherIndex &&
      Math.abs(a / Math.max(3, speed) - Math.max(0, b) / Math.max(3, other.speed || 0)) < 2.0) {
    return Math.sqrt(2 * 4 * Math.max(0, a - 5))
  }
  return Infinity
}

// Build once per map. Reject invented graph stitches for spawning and check
// the actual painted ribbon footprint (not the player-car 5 m grip buffer).
export const makeRoadSurfaceTest = (data) => {
  const segments = []
  for (const road of data.roads || []) {
    if (!DRIVABLE.has(road.type)) continue
    const points = roadPolyline(road)
    const w = roadWidthFor(road.type) / 2
    for (let i = 1; i < points.length; i++) {
      const [x, z] = points[i - 1]
      const dx = points[i][0] - x, dz = points[i][1] - z
      const len = Math.hypot(dx, dz)
      if (len > 0.01) segments.push({ x, z, ux: dx / len, uz: dz / len, len, w })
    }
  }
  return (x, z) => {
    for (const s of segments) {
      const dx = x - s.x, dz = z - s.z
      const along = dx * s.ux + dz * s.uz
      if (along >= 0 && along <= s.len && Math.abs(dx * s.uz - dz * s.ux) <= s.w) return true
    }
    return false
  }
}
