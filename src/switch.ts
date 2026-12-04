// GTA V–style "character switch" transition: the camera jumps up in a few quick steps
// (each one a whoosh followed by a short hang), pans across the globe at altitude, then drops
// down onto the new place in the same rhythm.
//
// The camera is a single value — center lat/lon + ln(cobe scale) — that drives both the globe
// (below the handoff scale) and the street map (above it), so a switch can start from any
// state, including the middle of another switch.

const RAD = Math.PI / 180

export interface Cam {
  lat: number
  lon: number
  /** ln(cobe scale). */
  ls: number
}

export type SegKind = 'rise' | 'drop' | 'pan'

interface Seg {
  kind: SegKind
  t0: number
  /** Motion time (ms). */
  move: number
  /** Hang after the motion (ms, 0 for the final step). */
  hold: number
  from: Cam
  to: Cam
  /** Last segment: lands exactly, with a small settle. */
  last: boolean
  /** Share of the step that drifts through the hang. */
  drift: number
}

export interface SwitchPlan {
  segs: Seg[]
  total: number
  /** Time when the pan ends (the camera is over the destination from here on). */
  arriveAt: number
  /** Camera at the end. */
  end: Cam
}

export interface SwitchTiming {
  /** Jumps per leg (up / down). */
  steps: number
  /** One jump: a near-cut (ms). */
  stepMs: number
  /** Hang after each jump up, and after the pan (ms). */
  holdMs: number
  /** Long hang at the top, after the last jump up and before the pan (ms). */
  topHoldMs: number
  /** Hang after each jump down: longer, the world "streams in" (ms). */
  dropHoldMs: number
  /** Final swoop down onto the place (ms). */
  landMs: number
  /** Slow push during hangs (share of a step). Default `DRIFT`; 0 = perfectly still. */
  drift?: number
}

/** A leg shorter than this (ln scale) is a single jump, e.g. when a switch is interrupted. */
const FULL_LEG_LN = 2
/**
 * Always climb at least this high above the destination (ln scale, ≈ 6.5 map zoom levels), so
 * even a hop across town goes up and down in full, separate jumps.
 */
const MIN_DROP_LN = 4.5

// ---- Easing ----------------------------------------------------------------------------------

/** CSS-like cubic-bezier(x1, y1, x2, y2) easing. */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 6; i++) {
      const d = dx(t)
      if (Math.abs(d) < 1e-6) break
      t -= (sx(t) - x) / d
    }
    t = Math.min(1, Math.max(0, t))
    return ((ay * t + by) * t + cy) * t
  }
}

/** A jump: eases in, rushes through the middle, eases out into the pause. */
const jump = bezier(0.65, 0, 0.3, 1)
/** Final swoop: a smooth glide down that settles with a hint of overshoot. */
const land = bezier(0.32, 0, 0.12, 1.04)
const easeInOut = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2)

/**
 * Share of a step that drifts through the hang: a barely visible push that starts and ends
 * softly, so the hang reads as a real pause (still) without looking frozen.
 */
const DRIFT = 0.012

function stepProgress(seg: Seg, t: number): number {
  if (seg.last && seg.kind === 'drop') return land(Math.min(1, t / seg.move))
  if (seg.last) return jump(Math.min(1, t / seg.move))
  const drift = seg.hold > 0 ? easeInOut(Math.min(1, Math.max(0, t - seg.move) / seg.hold)) : 1
  return (1 - seg.drift) * jump(Math.min(1, t / seg.move)) + seg.drift * drift
}

// ---- Sphere math -----------------------------------------------------------------------------

function vec(lat: number, lon: number): [number, number, number] {
  const a = lat * RAD
  const b = lon * RAD
  return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)]
}

/** Great-circle angle between two points (radians). */
export function angleBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const p = vec(a.lat, a.lon)
  const q = vec(b.lat, b.lon)
  const dot = p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
  return Math.acos(Math.min(1, Math.max(-1, dot)))
}

/** Longitude difference `b - a` the short way round, in (-180, 180]. */
function lonDelta(a: number, b: number): number {
  const d = ((((b - a + 180) % 360) + 360) % 360) - 180
  return d === -180 ? 180 : d
}

/**
 * Point at fraction `k` of the pan from `a` to `b`, moving latitude and longitude separately
 * (longitude the short way round). Unlike the great circle, this never goes higher than the
 * two places: between near-antipodal places (Jakarta → New York) the great circle runs over the
 * pole, where the globe camera (phi / theta) spins 180° at once. This path sweeps across the
 * map instead, like the GTA switch camera.
 */
function pathPoint(a: Cam, b: Cam, k: number): { lat: number; lon: number } {
  return { lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + lonDelta(a.lon, b.lon) * k }
}

/** Angular length of that path (radians), for the pan duration and the mid-pan pull back. */
export function pathAngle(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const midLat = ((a.lat + b.lat) / 2) * RAD
  const dLat = (b.lat - a.lat) * RAD
  const dLon = lonDelta(a.lon, b.lon) * RAD * Math.cos(midLat)
  return Math.hypot(dLat, dLon)
}

// ---- Planning --------------------------------------------------------------------------------

/**
 * Plan a switch from the current camera to `to` (null = back out to the globe at `endLs`).
 * `baseLs` is the globe's resting scale (the highest the camera ever goes).
 */
export function planSwitch(
  from: Cam,
  to: { lat: number; lon: number } | null,
  endLs: number,
  baseLs: number,
  timing: SwitchTiming,
): SwitchPlan {
  const segs: Seg[] = []
  let t = 0
  let cam = from

  const legs = (target: Cam, last: boolean, topHold = false) => {
    const delta = target.ls - cam.ls
    if (Math.abs(delta) < 0.05) {
      cam = { ...target }
      return
    }
    const n = Math.abs(delta) < FULL_LEG_LN ? 1 : Math.max(1, timing.steps)
    for (let i = 1; i <= n; i++) {
      const next: Cam = { lat: target.lat, lon: target.lon, ls: i === n ? target.ls : cam.ls + delta / n }
      const isLast = last && i === n
      const kind: SegKind = delta < 0 ? 'rise' : 'drop'
      const seg: Seg = {
        kind,
        t0: t,
        // Jumps are near-cuts; the very last drop is a smooth swoop onto the place.
        move: isLast && kind === 'drop' ? timing.landMs : timing.stepMs,
        hold: isLast
          ? 0
          : kind === 'drop'
            ? timing.dropHoldMs
            : topHold && i === n
              ? timing.topHoldMs
              : timing.holdMs,
        from: cam,
        to: next,
        last: isLast,
        drift: timing.drift ?? DRIFT,
      }
      segs.push(seg)
      t += seg.move + seg.hold
      cam = next
    }
  }

  if (!to) {
    legs({ lat: cam.lat, lon: cam.lon, ls: endLs }, true)
    return { segs, total: t, arriveAt: 0, end: cam }
  }

  // Altitude of the pan: high enough to see both places, never above the resting globe, and
  // at least one jump above the destination.
  const d = angleBetween(cam, to)
  const fit = d < Math.PI / 2 ? Math.log(0.6 / (0.8 * Math.max(Math.sin(d), 1e-6))) : baseLs
  const topLs = Math.max(baseLs, Math.min(cam.ls, fit, endLs - MIN_DROP_LN))

  // Up, then the long hang at the top before moving over.
  legs({ lat: cam.lat, lon: cam.lon, ls: topLs }, false, true)

  if (d > 1e-5) {
    // On-screen travel (in half-canvas units) along the pan path sets its duration.
    const travel = 0.8 * Math.exp(topLs) * Math.min(pathAngle(cam, to), Math.PI)
    const move = Math.min(2000, Math.max(650, 520 + 480 * travel))
    const seg: Seg = {
      kind: 'pan',
      t0: t,
      move,
      hold: timing.holdMs,
      from: cam,
      to: { lat: to.lat, lon: to.lon, ls: topLs },
      last: false,
      drift: 0,
    }
    segs.push(seg)
    t += seg.move + seg.hold
    cam = seg.to
  }
  const arriveAt = t

  legs({ lat: to.lat, lon: to.lon, ls: endLs }, true)
  return { segs, total: t, arriveAt, end: cam }
}

/** Index of the segment running at `t` ms (the last one that has started). */
export function segmentAt(plan: SwitchPlan, t: number): number {
  let i = plan.segs.length - 1
  while (i > 0 && plan.segs[i].t0 > t) i--
  return i
}

export interface SwitchSample {
  cam: Cam
  /** Index of the active segment (-1 once finished). */
  index: number
  kind: SegKind | null
  done: boolean
}

/** Camera at `t` ms into the plan. */
export function samplePlan(plan: SwitchPlan, t: number): SwitchSample {
  const segs = plan.segs
  if (segs.length === 0 || t >= plan.total) {
    return { cam: { ...plan.end }, index: -1, kind: null, done: true }
  }
  const i = segmentAt(plan, t)
  const seg = segs[i]
  const local = t - seg.t0
  if (seg.kind === 'pan') {
    const k = easeInOut(Math.min(1, local / seg.move))
    const c = pathPoint(seg.from, seg.to, k)
    // Pull back a little mid-pan on long hops, like a camera gaining altitude.
    const dip = 0.18 * Math.min(1, pathAngle(seg.from, seg.to)) * Math.sin(Math.PI * k)
    return { cam: { ...c, ls: seg.from.ls - dip }, index: i, kind: 'pan', done: false }
  }
  const k = stepProgress(seg, local)
  return {
    cam: { lat: seg.to.lat, lon: seg.to.lon, ls: seg.from.ls + (seg.to.ls - seg.from.ls) * k },
    index: i,
    kind: seg.kind,
    done: false,
  }
}
