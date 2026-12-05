import createGlobe, { type Globe, type Marker as CobeMarker } from 'cobe'
import { toRgb, type RGB } from './color'
import {
  FOCUS_ZOOM_RATE,
  HANDOFF_LN,
  MAP_SAMPLES_MAX,
  MARKER_ELEVATION,
  ZOOM_IN_SPEED,
  centerOf,
  focusAngles,
  mapZoomForScale,
  projectMarker,
  shortestAngle,
} from './geo'
import { fibonacciCap } from './land'
import { createLens, type Lens, type LensMarker } from './lens'
import { createSwitchFx, type SwitchFx } from './grade'
import { releaseAudio, sfxDrone, sfxJump, sfxLand, sfxPan, unlockAudio, type SfxDrone } from './sfx'
import { injectStyles } from './styles'
import { angleBetween, planSwitch, samplePlan, segmentAt, type Cam, type SwitchPlan } from './switch'
import type { GlobeView, GlobeZoom, GlobeZoomMarker, GlobeZoomOptions } from './types'

export type * from './types'
export type { RGB, ColorInput } from './color'
export { parseColor } from './color'
export {
  MAP_SAMPLES_MAX,
  centerOf,
  focusAngles,
  mapZoomForScale,
  projectMarker,
  shortestAngle,
} from './geo'
export { fibonacciCap, landDots, type Ring } from './land'
export { CARTO_STYLE, DEFAULT_ATTRIBUTION } from './lens'

const RAD = Math.PI / 180
const THETA_MAX = 1.35
/** Size of the dots covering cobe's Antarctica (`hideSouthPole`). */
const SOUTH_POLE_DOT = 0.013
const easeInOut = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2)
const easeOut = (k: number) => 1 - (1 - k) ** 3

const THEME = {
  dark: {
    base: [0.21, 0.21, 0.2275] as RGB,
    marker: [0.04, 0.52, 1] as RGB,
    glow: [0.11, 0.11, 0.118] as RGB,
    land: [0.96, 0.96, 0.97] as RGB,
    ocean: [0.02, 0.02, 0.02] as RGB,
    stroke: '#1c1c1e',
    diffuse: 1.4,
    mapBrightness: 7,
  },
  light: {
    base: [1, 1, 1] as RGB,
    marker: [0, 0.44, 0.89] as RGB,
    glow: [1, 1, 1] as RGB,
    land: [0.37, 0.37, 0.38] as RGB,
    ocean: [1, 1, 1] as RGB,
    stroke: '#ffffff',
    diffuse: 0.5,
    mapBrightness: 1.4,
  },
}

function resolve(o: GlobeZoomOptions) {
  const dark = o.dark ?? true
  const theme = dark ? THEME.dark : THEME.light
  const scale = o.scale ?? 1
  const sw = o.switch ?? {}
  return {
    transition: o.transition ?? 'smooth',
    switchOpts: {
      steps: Math.max(1, Math.round(sw.steps ?? 3)),
      stepMs: Math.max(60, sw.stepMs ?? 520),
      shake: Math.max(0, sw.shake ?? 1),
      holdMs: Math.max(0, sw.holdMs ?? 850),
      topHoldMs: Math.max(0, sw.topHoldMs ?? 1200),
      dropHoldMs: Math.max(0, sw.dropHoldMs ?? 1600),
      landMs: Math.max(200, sw.landMs ?? 850),
      maxWaitMs: Math.max(0, sw.maxWaitMs ?? 2500),
      effects: sw.effects ?? true,
      sound: sw.sound ?? false,
      volume: Math.min(1, Math.max(0, sw.volume ?? 0.5)),
    },
    markers: o.markers ?? [],
    focusId: o.focusId ?? null,
    interactive: o.interactive ?? false,
    draggable: o.draggable ?? true,
    dark,
    speed: o.speed ?? 0.12,
    start: o.start ?? { lat: 0, lon: 0 },
    tilt: o.tilt ?? 0.18,
    markerSize: o.markerSize ?? 0.016,
    scale,
    focusScale: o.focusScale ?? 8,
    intro: o.intro,
    maxDpr: o.maxDpr ?? 1.5,
    mapSamples: Math.min(o.mapSamples ?? 16000, MAP_SAMPLES_MAX),
    land: o.land ?? [],
    landSize: o.landSize ?? 0.01,
    hideSouthPole: o.hideSouthPole ?? false,
    mask: o.mask ?? true,
    baseColor: toRgb(o.baseColor, theme.base),
    markerColor: toRgb(o.markerColor, theme.marker),
    glowColor: toRgb(o.glowColor, theme.glow),
    landColor: toRgb(o.landColor, theme.land),
    oceanColor: toRgb(o.oceanColor, theme.ocean),
    stroke: theme.stroke,
    diffuse: o.diffuse ?? theme.diffuse,
    mapBrightness: o.mapBrightness ?? theme.mapBrightness,
    map: o.map ?? {},
    label: o.label ?? 'Globe',
    onHover: o.onHover,
    onSelect: o.onSelect,
    onArrive: o.onArrive,
  }
}

type Resolved = ReturnType<typeof resolve>

const sameRgb = (a: RGB, b: RGB) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]

function sameColor(a: GlobeZoomMarker['color'], b: GlobeZoomMarker['color']): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return sameRgb(a, b)
  return false
}

function sameMarkers(a: GlobeZoomMarker[], b: GlobeZoomMarker[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((m, i) => {
    const n = b[i]
    return (
      m.id === n.id &&
      m.lat === n.lat &&
      m.lon === n.lon &&
      m.label === n.label &&
      m.sublabel === n.sublabel &&
      sameColor(m.color, n.color)
    )
  })
}

function sameLand(a: [number, number][], b: [number, number][]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1])
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Mount a dotted globe into `container` that zooms into `focusId` and hands off to a
 * street map. Returns a handle to update options and destroy it.
 */
export function createGlobeZoom(container: HTMLElement, options: GlobeZoomOptions = {}): GlobeZoom {
  injectStyles()
  let raw: GlobeZoomOptions = { ...options }
  let o: Resolved = resolve(raw)

  // The globe still spins with reduced motion, but a gentler version (shorter & slower).
  const reduced = prefersReducedMotion()
  const calm = reduced ? 0.5 : 1

  // ---- DOM -------------------------------------------------------------------------------
  const root = document.createElement('div')
  root.setAttribute('role', 'group')
  const canvas = document.createElement('canvas')
  canvas.className = 'gz-canvas'
  canvas.setAttribute('aria-hidden', 'true')
  root.append(canvas)
  container.append(root)

  // ---- Animation state (mutated every frame, outside any framework reactivity) -----------
  const buttons = new Map<string, HTMLButtonElement>()
  let globe: Globe | null = null
  let phi = 0
  let theta = 0
  let zoom = 1
  /** Zoom when marker sizes were last computed. */
  let markerZoom = 1
  let size = 0
  let dirty = true
  let hovering = false
  let dragX: number | null = null
  let dragY = 0
  /** Resting tilt: result of the last vertical drag (starts at `tilt`). */
  let restTheta = 0
  /** Globe is rotating / zooming to the focus: dots move under the cursor, ignore hover. */
  let settling = false
  let arrivedId: string | null = null
  /** Current zoom-in speed (ln scale / second). */
  let zoomVel = 0
  /** Marker held by the street-map lens: the globe stays zoomed on it until the lens hides. */
  let holdId: string | null = null
  let lens: Lens | null = null

  const globeFocus = () => o.focusId ?? holdId

  // ---- Markers -----------------------------------------------------------------------------
  let staticDots: CobeMarker[] = []
  function buildStaticDots() {
    staticDots = []
    if (o.hideSouthPole) {
      // Fixed size (not tied to `landSize`) so the cover never shows gaps.
      for (const location of fibonacciCap(-61, 150000)) {
        staticDots.push({ location, size: SOUTH_POLE_DOT, color: o.oceanColor })
      }
    }
    for (const [lat, lon] of o.land) {
      staticDots.push({ location: [lat, lon], size: o.landSize, color: o.landColor })
    }
  }

  function cobeMarkers(): CobeMarker[] {
    // Markers keep a constant on-screen size while zooming (cobe sizes grow with the sphere).
    const shrink = o.intro ? 1 : Math.max(zoom, o.scale) / o.scale
    const focus = globeFocus()
    return staticDots.concat(
      o.markers.map((m) => ({
        location: [m.lat, m.lon] as [number, number],
        size: (m.id === focus ? o.markerSize * 1.4 : o.markerSize) / shrink,
        color: toRgb(m.color, o.markerColor),
      })),
    )
  }

  function lensMarkers(): LensMarker[] {
    return o.markers.map((m) => ({
      id: m.id,
      lat: m.lat,
      lon: m.lon,
      label: m.label,
      sublabel: m.sublabel,
      color: toRgb(m.color, o.markerColor),
    }))
  }

  function syncButtons() {
    const wanted = o.interactive ? o.markers.filter((m) => m.label) : []
    const keep = new Set(wanted.map((m) => m.id))
    for (const [id, el] of buttons) {
      if (!keep.has(id)) {
        el.remove()
        buttons.delete(id)
      }
    }
    const focus = globeFocus()
    for (const m of wanted) {
      let el = buttons.get(m.id)
      if (!el) {
        el = document.createElement('button')
        el.type = 'button'
        // Pointer only: provide a keyboard path elsewhere (e.g. a list of the same markers).
        el.tabIndex = -1
        el.className = 'gz-marker'
        const id = m.id
        el.addEventListener('click', () => o.onSelect?.(id))
        el.addEventListener('pointerenter', () => {
          if (!settling) o.onHover?.(id)
        })
        root.append(el)
        buttons.set(id, el)
      }
      el.setAttribute('aria-label', m.sublabel ? `${m.label}, ${m.sublabel}` : (m.label ?? ''))
      el.classList.toggle('gz-focus', m.id === focus)
      const tip = document.createElement('span')
      tip.className = 'gz-tip'
      tip.textContent = m.label ?? ''
      if (m.sublabel) {
        const sub = document.createElement('span')
        sub.className = 'gz-sub'
        sub.textContent = ` · ${m.sublabel}`
        tip.append(sub)
      }
      el.replaceChildren(tip)
    }
    // Keep the lens above the markers, and the switch effects above everything.
    if (lens) root.append(root.querySelector('.gz-lens')!)
    if (fx) root.append(fx.el)
    dirty = true
  }

  function applyRoot() {
    const fixed = !!globeFocus() || !!o.intro || !o.draggable || !!sw
    root.className = [
      'gz-root',
      o.dark ? 'gz-dark' : 'gz-light',
      o.mask ? 'gz-masked' : '',
      fixed ? 'gz-pan' : 'gz-drag',
      switchMode ? 'gz-switch' : '',
      sw ? 'gz-switching' : '',
    ]
      .filter(Boolean)
      .join(' ')
    root.setAttribute('aria-label', o.label)
  }

  function pushMarkers() {
    markerZoom = zoom
    globe?.update({ markers: cobeMarkers() })
    dirty = true
  }

  function place() {
    for (const m of o.markers) {
      const el = buttons.get(m.id)
      if (!el) continue
      const p = projectMarker(m.lat, m.lon, phi, theta, zoom)
      const inside = p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
      el.style.transform = `translate(${p.x * size}px, ${p.y * size}px)`
      el.style.visibility = p.front && inside ? 'visible' : 'hidden'
    }
  }

  // ---- Intro mode ----------------------------------------------------------------------------
  const intro = o.intro
  const INTRO_SPIN = 2.6 * (reduced ? 0.4 : 1)
  const INTRO_MS = (intro?.duration ?? 3200) * (reduced ? 1.4 : 1)
  const fromScale = intro?.fromScale ?? o.scale

  /** Final intro angles: `home` shifted `offsetPx` to the right of the center at `scale`. */
  function homeAngles(h: { lat: number; lon: number }) {
    const radiusPx = 0.4 * o.scale * size
    const offset = intro?.offsetPx ?? 0
    const d = radiusPx > 0 ? Math.asin(Math.min(0.9, offset / radiusPx)) : 0
    return { phi: focusAngles(h.lat, h.lon).phi + d, theta: h.lat * RAD }
  }

  // ---- Switch transition (GTA-style) -------------------------------------------------------
  const switchMode = o.transition === 'switch' && !intro
  interface Running {
    plan: SwitchPlan
    t0: number
    index: number
    /** Marker shown before the pan (where the camera rises from). */
    fromId: string | null
    /** Destination (`null` = back to the globe). */
    toId: string | null
    /** Per segment: tiles of the view it ends on are downloaded (`undefined` = nothing to wait for). */
    fetched: (boolean | undefined)[]
    /** Highest segment allowed to start (the hang before it is over). */
    passed: number
    /** Time spent waiting at the current hang (ms). */
    waited: number
    /** Plan time of the next pop (a jump's fastest point), or null. */
    popAt: number | null
  }
  let sw: Running | null = null
  /** Destination of the last switch. */
  let swTarget: string | null = null
  /** Marker the street map currently highlights. */
  let lensId: string | null = null
  const fx: SwitchFx | null = switchMode ? createSwitchFx() : null
  if (fx) root.append(fx.el)
  let mood = 0
  let flash = 0
  let blurPx = 0
  let shownFilter = ''
  /** Destination tint (like GTA's character color) and how much of it is applied. */
  let tintRgb: RGB = [0.19, 0.82, 0.35]
  let tintMix = 0

  // ---- Camera wiggle: a handheld sway that never stops (even in the pauses), plus a jolt on
  // every jump. Applied as one CSS transform to the globe canvas and the street map, so both
  // always move together.
  let shakeAmt = 0
  let jolt = 0
  let shakeTime = 0
  const shakePhase = Array.from({ length: 9 }, () => Math.random() * Math.PI * 2)
  let shownShake = ''

  function applyShake(dt: number) {
    const s = o.switchOpts
    // Reduced motion: a gentler sway and no jolts.
    const k = s.effects ? s.shake * (reduced ? 0.7 : 1) : 0
    const want = sw ? k : 0
    shakeAmt += (want - shakeAmt) * (1 - Math.exp(-dt * (want ? 4 : 2)))
    jolt *= Math.exp(-dt * 7)
    if (reduced) jolt = 0
    shakeTime += dt
    let transform = ''
    if (shakeAmt > 0.002 || jolt > 0.002) {
      const t = shakeTime
      const p = shakePhase
      const w = (f: number, i: number) => Math.sin(2 * Math.PI * f * t + p[i])
      // Slow sway: a few incommensurate sines per axis read as a hand-held camera.
      const sway = (a: number, b: number, c: number) => 0.6 * w(0.31, a) + 0.3 * w(0.77, b) + 0.1 * w(1.63, c)
      const px = size * 0.009 * shakeAmt
      // Jolt: a fast, decaying shake on each jump.
      const jx = size * 0.007 * jolt * Math.sin(2 * Math.PI * 9 * t + p[0])
      const jy = size * 0.007 * jolt * Math.sin(2 * Math.PI * 11 * t + p[1])
      const x = px * sway(0, 1, 2) + jx
      const y = px * sway(3, 4, 5) + jy
      const rot = 0.8 * shakeAmt * sway(6, 7, 8) + 0.45 * jolt * Math.sin(2 * Math.PI * 7 * t)
      // Slightly zoomed in so the moved image never shows an edge inside the mask.
      const scale = 1 + 0.035 * Math.max(shakeAmt, jolt) + 0.005 * shakeAmt * w(0.19, 2)
      transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${rot.toFixed(3)}deg) scale(${scale.toFixed(4)})`
    }
    if (transform === shownShake) return
    shownShake = transform
    canvas.style.transform = transform
    const lensEl = root.querySelector<HTMLElement>('.gz-lens')
    if (lensEl) lensEl.style.transform = transform
  }

  /** ln(scale) where a switch onto `m` ends: street level once the map is ready. */
  function endLsFor(m: GlobeZoomMarker | undefined): number {
    if (!m) return Math.log(o.scale)
    const base = Math.log(Math.max(o.focusScale, o.scale))
    if (!lens?.ready() || size <= 0) return base
    const cos = Math.max(0.05, Math.cos(m.lat * RAD))
    const s = (512 * 2 ** lens.near) / (2 * Math.PI * 0.4 * size * cos)
    return Math.max(base, Math.log(s))
  }

  function setCam(c: Cam) {
    const a = focusAngles(c.lat, c.lon)
    phi += shortestAngle(phi, a.phi)
    theta = a.theta
    zoom = Math.exp(c.ls)
  }

  function startSwitch(t: number, target: GlobeZoomMarker | undefined, endLs: number) {
    const c = centerOf(phi, theta)
    const s = o.switchOpts
    const plan = planSwitch(
      { lat: c.lat, lon: c.lon, ls: Math.log(zoom) },
      target ? { lat: target.lat, lon: target.lon } : null,
      endLs,
      Math.log(o.scale),
      // Reduced motion (e.g. Windows "Animation effects" off) keeps the same eased jumps and
      // pauses; `applyFx` / `applyShake` drop the pop, blur, grain flicker and jolts and halve
      // the sway.
      {
        steps: s.steps,
        stepMs: s.stepMs,
        holdMs: s.holdMs,
        topHoldMs: s.topHoldMs,
        dropHoldMs: s.dropHoldMs,
        landMs: s.landMs,
      },
    )
    const running: Running = {
      plan,
      t0: t,
      index: -1,
      fromId: lensId,
      toId: target?.id ?? null,
      fetched: [],
      passed: 0,
      waited: 0,
      popAt: null,
    }
    // Start downloading the street-map tiles of every hang (and the landing) right away: the
    // rise and the pan give them time, so each hang shows a finished map.
    if (lens?.ready()) {
      plan.segs.forEach((seg, i) => {
        if (seg.kind === 'pan' || Math.exp(seg.to.ls) < o.focusScale) return
        running.fetched[i] = false
        const view = {
          lat: seg.to.lat,
          lon: seg.to.lon,
          zoom: mapZoomForScale(seg.to.lat, Math.exp(seg.to.ls), size),
        }
        void lens!.prefetch([view]).then(() => {
          running.fetched[i] = true
        })
      })
    }
    sw = running
    swTarget = target?.id ?? null
    applyRoot()
  }

  /**
   * May segment `i` start? Like GTA streaming the world in during a switch, the camera keeps
   * hanging until the map it will show is ready: the current view fully drawn and the next
   * view's tiles downloaded.
   */
  function gateOpen(running: Running, i: number): boolean {
    if (!lens?.ready()) return true
    if (running.fetched[i] === false) return false
    if (zoom >= o.focusScale && !lens.tilesLoaded()) return false
    // Last drop: only once the landing view is fully drawn (standby map), so it never lands on
    // an empty street map.
    const seg = running.plan.segs[i]
    if (seg?.last && seg.kind === 'drop' && !lens.landingLoaded()) return false
    return true
  }

  function onSegment(running: Running) {
    const seg = running.plan.segs[running.index]
    if (!seg) return
    const s = o.switchOpts
    // Every jump pops (flash, chromatic aberration, blur, jolt) — at its fastest point, not at
    // its start: the jumps ease in, so the hit lands where the motion peaks.
    const peak = seg.kind === 'pan' ? 0 : seg.move * (seg.last && seg.kind === 'drop' ? 0.25 : 0.42)
    if (seg.kind !== 'pan') running.popAt = seg.t0 + peak
    if (!s.sound) return
    // (The ambient drone under the whole switch is handled by `syncAmbient`.)
    if (seg.kind === 'pan') sfxPan(seg.move, s.volume)
    // Last drop: the biggest hit, with a rising "wooP" into the swoop.
    else if (seg.kind === 'drop' && seg.last) sfxLand(s.volume, peak)
    else sfxJump(seg.kind === 'rise', seg.move, s.volume, true, peak)
  }

  /** One frame of the switch mode: start / advance a switch, effects, street map. */
  function switchFrame(t: number, dt: number, target: GlobeZoomMarker | undefined) {
    const id = target?.id ?? null
    const endLs = endLsFor(target)
    const lz = Math.log(zoom)
    const prev = centerOf(phi, theta)
    let tinting = false
    if (id !== swTarget || (!sw && Math.abs(endLs - lz) > 0.3)) startSwitch(t, target, endLs)
    if (sw) {
      let local = t - sw.t0
      const next = segmentAt(sw.plan, local)
      if (next > sw.passed) {
        if (gateOpen(sw, next) || sw.waited >= o.switchOpts.maxWaitMs) {
          sw.passed = next
          sw.waited = 0
        } else {
          // Freeze the clock at the end of the hang.
          const stop = sw.plan.segs[next].t0 - 0.5
          sw.t0 += local - stop
          sw.waited += Math.min(local - stop, 100)
          local = stop
        }
      }
      const sample = samplePlan(sw.plan, local)
      // A slow frame can skip a whole (short) cut, even the last one: still fire each, in order.
      const reached = sample.done ? sw.plan.segs.length - 1 : sample.index
      if (reached > sw.index) {
        for (let i = sw.index + 1; i <= reached; i++) {
          sw.index = i
          onSegment(sw)
        }
      }
      if (sw.popAt !== null && local >= sw.popAt) {
        sw.popAt = null
        flash = 1
        jolt = 1
      }
      // Over the destination (after the pan): tint toward its color, like GTA's character color.
      tinting = !!sw.toId && local >= sw.plan.arriveAt
      setCam(sample.cam)
      dirty = true
      if (sample.done) {
        sw = null
        applyRoot()
      } else {
        settling = true
      }
    } else if (!target) {
      spin(dt)
    } else if (Math.abs(endLs - lz) > 1e-3) {
      // Parked: follow small changes (resize) without a new switch.
      zoom = Math.exp(endLs)
      dirty = true
    }

    // Speeds for the motion blur: zoom (ln / s) and pan (half-canvas widths / s).
    const vz = dt > 0 ? Math.abs(Math.log(zoom) - lz) / dt : 0
    const now = centerOf(phi, theta)
    const vp = dt > 0 && sw ? (angleBetween(prev, now) * 0.8 * zoom) / dt : 0
    applyFx(dt, vz, vp, tinting)
    applyShake(dt)
    driveLens(t, target)
    // Ambient: only while a switch runs (zoom out, pan, zoom in); silent once the camera has
    // stopped, fully zoomed in on a place or back on the globe.
    syncAmbient(o.switchOpts.sound && !!sw)
  }

  /** The ambient drone (null = silent). */
  let ambient: SfxDrone | null = null
  function syncAmbient(on: boolean) {
    if (!on) {
      ambient?.stop()
      ambient = null
      return
    }
    if (ambient) ambient.setVolume(o.switchOpts.volume)
    else ambient = sfxDrone(o.switchOpts.volume)
  }

  function applyFx(dt: number, vz: number, vp: number, tinting: boolean) {
    if (!fx) return
    const on = o.switchOpts.effects
    // Reduced motion: keep the (static) grade, vignette and tint; no pop, blur or grain flicker.
    const moving = on && !reduced
    const want = on && sw ? 1 : 0
    mood += (want - mood) * (1 - Math.exp(-dt * (want ? 9 : 3.5)))
    // The pop of a cut is short (~0.2 s) so the hang after it reads as a still pause.
    flash *= Math.exp(-dt * 11)
    if (!moving) flash = 0
    const blur = moving ? Math.min(2.6, 0.14 * vz + 0.3 * vp) : 0
    blurPx += (blur - blurPx) * (1 - Math.exp(-dt * 30))
    if (tinting && sw?.toId) {
      const m = o.markers.find((x) => x.id === sw!.toId)
      if (m) tintRgb = toRgb(m.color, o.markerColor)
    }
    tintMix += ((tinting ? 1 : 0) - tintMix) * (1 - Math.exp(-dt * (tinting ? 2.5 : 4)))
    const filter = fx.update(mood, flash, blurPx, tintRgb, tintMix, moving)
    if (filter !== shownFilter) {
      shownFilter = filter
      root.style.filter = filter
    }
  }

  function driveLens(t: number, target: GlobeZoomMarker | undefined) {
    if (!lens || !lens.ready()) return
    const c = centerOf(phi, theta)
    const visible = zoom >= o.focusScale * 0.999
    let id: string | null = target?.id ?? null
    if (sw) {
      const before = sw.toId === null || t - sw.t0 < sw.plan.arriveAt
      id = before ? sw.fromId : sw.toId
    }
    let view: { lat: number; lon: number; zoom: number } | null = null
    if (visible) {
      view = { lat: c.lat, lon: c.lon, zoom: mapZoomForScale(c.lat, zoom, size) }
    } else {
      // Hidden: wait over the destination so its tiles are loaded when the map appears.
      const dest = sw?.toId ? o.markers.find((m) => m.id === sw!.toId) : target
      if (dest) view = { lat: dest.lat, lon: dest.lon, zoom: mapZoomForScale(dest.lat, o.focusScale, size) }
    }
    // Landing of the running switch (or the current view once parked), drawn ahead by the
    // standby map.
    let landing: { lat: number; lon: number; zoom: number } | null = null
    const end = sw ? (sw.toId ? sw.plan.end : null) : target ? { lat: c.lat, lon: c.lon, ls: Math.log(zoom) } : null
    if (end && Math.exp(end.ls) >= o.focusScale) {
      landing = { lat: end.lat, lon: end.lon, zoom: mapZoomForScale(end.lat, Math.exp(end.ls), size) }
    }
    lensId = visible ? id : null
    lens.drive({ id, visible, arrived: visible && !sw && !!target, view, landing })
  }

  // ---- Setup -------------------------------------------------------------------------------
  applyRoot()
  buildStaticDots()
  size = root.clientWidth
  if (intro) {
    phi = homeAngles(intro.home).phi - INTRO_SPIN
    theta = o.tilt
    zoom = fromScale
  } else {
    ;({ phi } = focusAngles(o.start.lat, o.start.lon))
    theta = o.tilt
    restTheta = o.tilt
    zoom = o.scale
  }
  markerZoom = zoom

  globe = createGlobe(canvas, {
    devicePixelRatio: Math.min(window.devicePixelRatio || 1, o.maxDpr),
    width: size,
    height: size,
    phi,
    theta,
    scale: zoom,
    dark: o.dark ? 1 : 0,
    diffuse: o.diffuse,
    mapSamples: o.mapSamples,
    mapBrightness: o.mapBrightness,
    baseColor: o.baseColor,
    markerColor: o.markerColor,
    markerElevation: MARKER_ELEVATION,
    glowColor: o.glowColor,
    markers: cobeMarkers(),
  })
  requestAnimationFrame(() => canvas.classList.add('gz-shown'))

  // Software WebGL (no GPU: VMs, remote desktops, lab test machines): MapLibre's setup freezes
  // the page for seconds there, so it waits for the user's first gesture instead.
  const softwareGL = (() => {
    try {
      const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null
      const ext = gl?.getExtension('WEBGL_debug_renderer_info')
      return !!ext && /swiftshader|llvmpipe|softpipe|software/i.test(String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL)))
    } catch {
      return false
    }
  })()

  if (o.map !== false && !intro) {
    lens = createLens(root, o.map, {
      dark: o.dark,
      markers: lensMarkers,
      focusId: () => o.focusId,
      arrivedId: () => arrivedId,
      view,
      size: () => size,
      focusScale: () => o.focusScale,
      baseScale: () => o.scale,
      strokeColor: () =>
        getComputedStyle(root).getPropertyValue('--_gz-s').trim() || o.stroke,
      driven: switchMode,
      lazy: softwareGL,
      hold(id) {
        if (holdId === id) return
        holdId = id
        applyRoot()
        syncButtons()
        pushMarkers()
      },
    })
  }
  syncButtons()

  const ro = new ResizeObserver(() => {
    size = root.clientWidth
    globe?.update({ width: size, height: size })
    lens?.resize()
    dirty = true
  })
  ro.observe(root)

  // ---- Frame loop --------------------------------------------------------------------------
  let raf = 0
  let last = performance.now()
  let introStart: number | null = null

  function frame(t: number) {
    raf = requestAnimationFrame(frame)
    const dt = Math.min(0.05, (t - last) / 1000)
    last = t
    const focus = globeFocus()
    const target = focus ? o.markers.find((m) => m.id === focus) : undefined
    settling = false
    if (switchMode) {
      switchFrame(t, dt, target)
    } else {
      smoothFrame(t, dt, target)
    }
    // Report once when centered & fully zoomed (the street map follows).
    const at = switchMode
      ? !sw && target
        ? target.id
        : null
      : target && !intro && Math.log(o.focusScale / zoom) < HANDOFF_LN
        ? target.id
        : null
    if (at !== arrivedId) {
      arrivedId = at
      o.onArrive?.(at)
      lens?.sync()
    }
    if (!dirty || !globe) return
    dirty = false
    if (!intro && Math.abs(zoom - markerZoom) / zoom > 0.02) pushMarkers()
    globe.update({ phi, theta, scale: zoom })
    place()
  }

  /** Free spin (no focus): auto-rotate unless dragged / hovered, ease back to the rest tilt. */
  function spin(dt: number) {
    if (dragX === null && !(o.interactive && hovering)) {
      phi += o.speed * calm * dt
      // Return to the user's last tilt after centering on a marker.
      theta += (restTheta - theta) * (1 - Math.exp(-dt * 2 * calm))
      dirty = true
    }
  }

  function smoothFrame(t: number, dt: number, target: GlobeZoomMarker | undefined) {
    if (!intro) {
      // Zoom into the focused marker, back out when the focus goes away. Interpolated in log
      // space so the zoom rate feels even (not fast at first, then crawling).
      const lg = Math.log(target ? o.focusScale : o.scale)
      const lz = Math.log(zoom)
      const gap = lg - lz
      if (Math.abs(gap) > 1e-3) {
        if (gap > 0) {
          // In: short acceleration, then constant speed (no slowdown before the handoff).
          zoomVel += (ZOOM_IN_SPEED - zoomVel) * (1 - Math.exp(-dt * 12))
          zoom = Math.exp(lz + Math.min(gap, zoomVel * dt))
        } else {
          zoomVel = 0
          zoom = Math.exp(lz + gap * (1 - Math.exp(-dt * FOCUS_ZOOM_RATE)))
        }
        settling = Math.abs(gap) > 0.05
        dirty = true
      } else {
        zoomVel = 0
      }
    }
    if (target) {
      // Rotate smoothly until the marker is exactly at the center.
      const goal = focusAngles(target.lat, target.lon)
      const dp = shortestAngle(phi, goal.phi)
      const dth = goal.theta - theta
      if (Math.abs(dp) > 1e-4 || Math.abs(dth) > 1e-4) {
        const k = 1 - Math.exp(-dt * 5)
        phi += dp * k
        theta += dth * k
        settling ||= Math.abs(dp) > 0.01
        dirty = true
      }
    } else if (intro) {
      introStart ??= t
      const elapsed = t - introStart
      const k = Math.min(1, elapsed / INTRO_MS)
      const end = homeAngles(intro.home)
      // Spin to `home` while growing; once there, sway gently (never fully still).
      const sway = k < 1 ? 0 : 0.035 * calm * Math.sin(((elapsed - INTRO_MS) / 1000) * 0.45)
      phi = end.phi - INTRO_SPIN * (1 - easeInOut(k)) + sway
      theta = o.tilt + (end.theta - o.tilt) * easeInOut(k)
      zoom = fromScale + (o.scale - fromScale) * easeOut(k)
      dirty = true
    } else {
      spin(dt)
    }
  }

  function run() {
    cancelAnimationFrame(raf)
    last = performance.now()
    raf = requestAnimationFrame(frame)
  }

  // WebGL never pauses on its own: stop the loop when off-screen or the tab is hidden.
  let onScreen = true
  const io = new IntersectionObserver(([e]) => {
    onScreen = e.isIntersecting
    if (onScreen && !document.hidden) run()
    else pause()
  })
  io.observe(root)
  function onVisibility() {
    if (document.hidden || !onScreen) pause()
    else run()
  }
  function pause() {
    cancelAnimationFrame(raf)
    // No ambient while nobody sees the globe; the next frame brings it back.
    syncAmbient(false)
  }
  document.addEventListener('visibilitychange', onVisibility)
  run()

  // ---- Pointer -----------------------------------------------------------------------------
  function onPointerDown(e: PointerEvent) {
    if (!o.draggable || globeFocus() || intro || sw || (e.target as HTMLElement).closest('.gz-marker'))
      return
    dragX = e.clientX
    dragY = e.clientY
    root.setPointerCapture(e.pointerId)
  }
  function onPointerMove(e: PointerEvent) {
    if (dragX === null || size === 0) return
    // Drag in any direction; slower when zoomed so the point stays under the cursor.
    const k = Math.PI / (size * zoom)
    phi += (e.clientX - dragX) * k
    theta = Math.max(-THETA_MAX, Math.min(THETA_MAX, theta + (e.clientY - dragY) * k))
    restTheta = theta
    dragX = e.clientX
    dragY = e.clientY
    dirty = true
  }
  function onPointerUp() {
    dragX = null
  }
  function onPointerEnter() {
    hovering = true
  }
  function onPointerLeave() {
    hovering = false
    o.onHover?.(null)
  }
  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('pointermove', onPointerMove)
  root.addEventListener('pointerup', onPointerUp)
  root.addEventListener('pointercancel', onPointerUp)
  root.addEventListener('pointerenter', onPointerEnter)
  root.addEventListener('pointerleave', onPointerLeave)

  // Sound: browsers (Safari / iOS strictly) only start audio inside a user gesture, but the
  // switch sounds play later, from animation frames. Unlock on any gesture on the page while
  // sound is on (the click that picks a place, in a list outside the globe, counts too).
  function onGesture() {
    if (switchMode && o.switchOpts.sound) unlockAudio()
  }
  const gestures = ['pointerdown', 'touchend', 'keydown'] as const
  if (switchMode) for (const g of gestures) document.addEventListener(g, onGesture, { capture: true, passive: true })

  // ---- Public API --------------------------------------------------------------------------
  function view(): GlobeView {
    return { ...centerOf(phi, theta), scale: zoom, speed: zoomVel, switching: !!sw }
  }

  function update(next: Partial<GlobeZoomOptions>) {
    const prev = o
    raw = { ...raw, ...next }
    o = resolve(raw)
    // Sound just turned on (usually from a click on a toggle, still within its activation).
    if (switchMode && o.switchOpts.sound && !prev.switchOpts.sound) unlockAudio()
    if (switchMode && !o.switchOpts.sound && prev.switchOpts.sound) releaseAudio()
    // Wrappers pass fresh arrays on every update: keep the previous ones when equal.
    if (!sameMarkers(prev.markers, o.markers)) o.markers = [...o.markers]
    else o.markers = prev.markers
    if (sameLand(prev.land, o.land)) o.land = prev.land

    const markersChanged = prev.markers !== o.markers
    const focusChanged = prev.focusId !== o.focusId
    const dotsChanged =
      prev.land !== o.land ||
      prev.landSize !== o.landSize ||
      prev.hideSouthPole !== o.hideSouthPole ||
      !sameRgb(prev.landColor, o.landColor) ||
      !sameRgb(prev.oceanColor, o.oceanColor)
    const lookChanged =
      prev.dark !== o.dark ||
      prev.diffuse !== o.diffuse ||
      prev.mapBrightness !== o.mapBrightness ||
      prev.mapSamples !== o.mapSamples ||
      prev.maxDpr !== o.maxDpr ||
      !sameRgb(prev.baseColor, o.baseColor) ||
      !sameRgb(prev.markerColor, o.markerColor) ||
      !sameRgb(prev.glowColor, o.glowColor)

    if (dotsChanged) buildStaticDots()
    if (lookChanged) {
      globe?.update({
        devicePixelRatio: Math.min(window.devicePixelRatio || 1, o.maxDpr),
        dark: o.dark ? 1 : 0,
        diffuse: o.diffuse,
        mapSamples: o.mapSamples,
        mapBrightness: o.mapBrightness,
        baseColor: o.baseColor,
        markerColor: o.markerColor,
        glowColor: o.glowColor,
      })
    }
    if (
      markersChanged ||
      focusChanged ||
      dotsChanged ||
      lookChanged ||
      prev.markerSize !== o.markerSize ||
      prev.scale !== o.scale
    ) {
      pushMarkers()
    }
    if (markersChanged || focusChanged || prev.interactive !== o.interactive) syncButtons()
    applyRoot()
    if (markersChanged || lookChanged) lens?.refresh()
    if (focusChanged || markersChanged) lens?.sync()
    dirty = true
  }

  function destroy() {
    syncAmbient(false)
    cancelAnimationFrame(raf)
    io.disconnect()
    ro.disconnect()
    document.removeEventListener('visibilitychange', onVisibility)
    for (const g of gestures) document.removeEventListener(g, onGesture, { capture: true })
    // shortcut: restores even while another sound-on widget is mounted (it re-unlocks on the next gesture), refcount if that ever bites.
    if (switchMode && o.switchOpts.sound) releaseAudio()
    lens?.destroy()
    lens = null
    globe?.destroy()
    globe = null
    buttons.clear()
    root.remove()
  }

  return { update, view, destroy }
}
