// Synthesized sound design for the switch transition (WebAudio, no audio files), tuned against
// a reference GTA V switch (dominant 45–50 Hz, pitch snapping ~95 → 45 Hz in ~60 ms, little
// energy above 250 Hz):
// - every jump: a dark sub "dumm" with a low thud and a dark whoosh;
// - ambient: a quiet low drone (45 / 49.5 Hz + low noise) only while a switch runs (zoom out,
//   pan, zoom in); it fades as soon as the camera stops (on a place or back on the globe);
// - the pan: no hit, only a low rumble and a dark swoosh under it;
// - the last drop: the biggest hit, a riser into the swoop and a sub tail under the glide.
// Everything runs through a small reverb, a compressor and a limiter with makeup gain: loud and
// dense, but the peaks stay under 0 dBFS (no clipping).
// Browsers only start audio after a user gesture; until then the calls are silent no-ops.

interface Bus {
  ac: BaseAudioContext
  /** Dry input (→ compressor). */
  dry: AudioNode
  /** Reverb send. */
  wet: AudioNode
  noise: AudioBuffer
}

// ---- Building blocks ---------------------------------------------------------------------------

function noiseBuffer(ac: BaseAudioContext, seconds = 2): AudioBuffer {
  const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * seconds), ac.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  return buf
}

/** Stereo impulse response: decaying noise, a dark mid-size hall. */
function impulse(ac: BaseAudioContext, seconds = 2.4): AudioBuffer {
  const len = Math.floor(ac.sampleRate * seconds)
  const buf = ac.createBuffer(2, len, ac.sampleRate)
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch)
    let lp = 0
    for (let i = 0; i < len; i++) {
      // One-pole low-pass on the noise: a warmer, darker tail.
      lp += 0.25 * (Math.random() * 2 - 1 - lp)
      d[i] = lp * (1 - i / len) ** 3.2
    }
  }
  return buf
}

/** Soft-clip curve (tanh), adds harmonics to the sub so it punches. */
function saturation(amount: number): Float32Array<ArrayBuffer> {
  const n = 1024
  const curve = new Float32Array(new ArrayBuffer(n * 4))
  const norm = Math.tanh(amount)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    curve[i] = Math.tanh(amount * x) / norm
  }
  return curve
}

/** Output level boost before the limiter. */
const MAKEUP = 2.2

/** Transparent below ~0.7, then bends smoothly towards `ceiling` (never reaches full scale). */
function softLimit(ceiling: number): Float32Array<ArrayBuffer> {
  const n = 2048
  const knee = 0.7 * ceiling
  const curve = new Float32Array(new ArrayBuffer(n * 4))
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    const a = Math.abs(x)
    const y = a <= knee ? a : knee + (ceiling - knee) * Math.tanh((a - knee) / (ceiling - knee))
    curve[i] = Math.sign(x) * y
  }
  return curve
}

function createBus(ac: BaseAudioContext, destination: AudioNode): Bus {
  const comp = ac.createDynamicsCompressor()
  // Gentle glue only: heavy compression smears the hits' fast decay.
  comp.threshold.value = -10
  comp.knee.value = 6
  comp.ratio.value = 3
  comp.attack.value = 0.003
  comp.release.value = 0.12
  // Makeup gain into a fast limiter, then a soft clipper as the last safety: the hits get much
  // louder (≈ +6 dB on average) while the peaks stay under 0 dBFS.
  const makeup = ac.createGain()
  makeup.gain.value = MAKEUP
  const limiter = ac.createDynamicsCompressor()
  limiter.threshold.value = -6
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.001
  limiter.release.value = 0.09
  const safety = ac.createWaveShaper()
  safety.curve = softLimit(0.97)
  safety.oversample = '4x'
  comp.connect(makeup).connect(limiter).connect(safety).connect(destination)
  const reverb = ac.createConvolver()
  reverb.buffer = impulse(ac)
  const wet = ac.createGain()
  wet.gain.value = 0.9
  wet.connect(reverb).connect(comp)
  return { ac, dry: comp, wet, noise: noiseBuffer(ac) }
}

function env(g: AudioParam, t: number, peak: number, attack: number, end: number) {
  g.setValueAtTime(0.0001, t)
  g.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack)
  g.exponentialRampToValueAtTime(0.0001, t + end)
}

interface BoomOptions {
  /** Start pitch, and the sub it snaps down to (Hz). */
  from: number
  to: number
  /** Time of the pitch snap (s): ~60 ms, a kick-like drop rather than a slow "dooww". */
  glide?: number
  /** Total decay (s). */
  decay: number
  level: number
  /** Reverb send. */
  send: number
  /** Low "thud" transient brightness (low-pass Hz). Kept dark, as in GTA. */
  thud: number
}

/**
 * The GTA "dumm", measured from the reference: a sine snapping from ~95 Hz down to ~46 Hz in
 * ~60 ms, then a sub that holds and fades (-6 dB after ~70 ms, -20 dB around 0.45 s). Dark:
 * gentle saturation only (a few harmonics so small speakers still hear it) and a low thud
 * instead of a bright click.
 */
function boom(bus: Bus, t: number, o: BoomOptions) {
  const { ac } = bus
  const glide = o.glide ?? 0.06
  const sub = ac.createOscillator()
  sub.type = 'sine'
  sub.frequency.setValueAtTime(o.from, t)
  sub.frequency.exponentialRampToValueAtTime(o.to, t + glide)
  sub.frequency.exponentialRampToValueAtTime(o.to * 0.9, t + o.decay)
  const shaper = ac.createWaveShaper()
  shaper.curve = saturation(1.3)
  shaper.oversample = '2x'
  const tone = ac.createBiquadFilter()
  tone.type = 'lowpass'
  tone.frequency.value = 220
  tone.Q.value = 0.5
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(o.level, t + 0.004)
  // Tight: -6 dB within ~60 ms (a punchy "dum"), then the sub tail.
  amp.gain.exponentialRampToValueAtTime(o.level * 0.4, t + 0.06)
  amp.gain.exponentialRampToValueAtTime(o.level * 0.1, t + o.decay * 0.5)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + o.decay)
  sub.connect(shaper).connect(tone).connect(amp)
  // Body for small speakers: laptops / phones cannot play ~45 Hz, so a hard-saturated copy
  // band-passed around 180 Hz adds its odd harmonics (~140 / 230 / 320 Hz). The ear fills in
  // the missing fundamental: the same "dumm", audible without a subwoofer.
  const drive = ac.createWaveShaper()
  drive.curve = saturation(6)
  drive.oversample = '2x'
  const body = ac.createBiquadFilter()
  body.type = 'bandpass'
  body.frequency.value = 230
  body.Q.value = 0.6
  const bodyGain = ac.createGain()
  bodyGain.gain.value = 2.4
  sub.connect(drive).connect(body).connect(bodyGain).connect(amp)
  amp.connect(bus.dry)
  const send = ac.createGain()
  send.gain.value = o.send
  amp.connect(send).connect(bus.wet)

  // Thud: a few ms of dark noise for the attack (no bright click).
  const thud = ac.createBufferSource()
  thud.buffer = bus.noise
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = o.thud
  const thudAmp = ac.createGain()
  env(thudAmp.gain, t, o.level * 0.3, 0.002, 0.04)
  thud.connect(lp).connect(thudAmp).connect(bus.dry)

  sub.start(t)
  thud.start(t, Math.random())
  sub.stop(t + o.decay + 0.05)
  thud.stop(t + 0.06)
}

/** Sub tail under the final swoop: low noise + 46 Hz swelling then fading over `dur`. */
function subTail(bus: Bus, t: number, dur: number, level: number) {
  const { ac } = bus
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(level, t + dur * 0.25)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  amp.connect(bus.dry)
  const src = ac.createBufferSource()
  src.buffer = bus.noise
  src.loop = true
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 120
  const ng = ac.createGain()
  ng.gain.value = 1.4
  src.connect(lp).connect(ng).connect(amp)
  const o = ac.createOscillator()
  o.type = 'sine'
  o.frequency.value = 46
  const og = ac.createGain()
  og.gain.value = 0.4
  o.connect(og).connect(amp)
  src.start(t, Math.random())
  o.start(t)
  src.stop(t + dur + 0.05)
  o.stop(t + dur + 0.05)
}

/** Band-passed noise sweeping through `freqs` over `dur`. */
function whoosh(bus: Bus, t: number, dur: number, freqs: number[], level: number, send = 0.3) {
  const { ac } = bus
  const src = ac.createBufferSource()
  src.buffer = bus.noise
  src.loop = true
  const band = ac.createBiquadFilter()
  band.type = 'bandpass'
  band.Q.value = 0.9
  band.frequency.setValueAtTime(freqs[0], t)
  freqs.slice(1).forEach((f, i) => {
    band.frequency.exponentialRampToValueAtTime(f, t + (dur * (i + 1)) / (freqs.length - 1))
  })
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(level, t + dur * 0.45)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  src.connect(band).connect(amp).connect(bus.dry)
  const s = ac.createGain()
  s.gain.value = send
  amp.connect(s).connect(bus.wet)
  src.start(t, Math.random())
  src.stop(t + dur + 0.05)
}

/** Low drone swelling under the pan: two detuned saws through a moving low-pass. */
function rumble(bus: Bus, t: number, dur: number, level: number) {
  const { ac } = bus
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.Q.value = 2
  lp.frequency.setValueAtTime(100, t)
  lp.frequency.exponentialRampToValueAtTime(240, t + dur * 0.5)
  lp.frequency.exponentialRampToValueAtTime(100, t + dur)
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(level, t + dur * 0.5)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  for (const f of [45, 45.5, 90.6]) {
    const o = ac.createOscillator()
    o.type = 'sawtooth'
    o.frequency.value = f
    o.connect(lp)
    o.start(t)
    o.stop(t + dur + 0.05)
  }
  lp.connect(amp).connect(bus.dry)
}

/** Peak of the ambient drone (before volume). */
const DRONE_LEVEL = 0.18

interface DroneVoice {
  /** Fade out from time `at`. */
  fade: (at: number) => void
  /** Change the level smoothly. */
  setVolume: (vol: number) => void
}

/**
 * Ambient low drone: low-passed noise plus two sub sines, breathing slowly. Held until faded.
 */
function droneVoice(bus: Bus, t: number, vol: number): DroneVoice {
  const { ac } = bus
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  // Quiet bed under the hits (≈ -9 dB below the old altitude drone).
  amp.gain.exponentialRampToValueAtTime(DRONE_LEVEL, t + 0.4)
  // Volume after the envelope, so it can follow the volume option while the drone holds.
  const level = ac.createGain()
  level.gain.value = vol
  amp.connect(level).connect(bus.dry)
  const send = ac.createGain()
  send.gain.value = 0.25
  level.connect(send).connect(bus.wet)

  const src = ac.createBufferSource()
  src.buffer = bus.noise
  src.loop = true
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 170
  lp.Q.value = 0.8
  const noiseGain = ac.createGain()
  noiseGain.gain.value = 1.6
  src.connect(lp).connect(noiseGain).connect(amp)

  // 45 / 49.5 Hz, as measured in the reference: the close pair beats slowly (a living drone).
  const subs = [45, 49.5].map((f) => {
    const o = ac.createOscillator()
    o.type = 'sine'
    o.frequency.value = f
    const g = ac.createGain()
    g.gain.value = 0.35
    o.connect(g).connect(amp)
    return o
  })
  // Slow breathing of the level.
  const lfo = ac.createOscillator()
  lfo.frequency.value = 0.4
  const depth = ac.createGain()
  depth.gain.value = DRONE_LEVEL * 0.24
  lfo.connect(depth).connect(amp.gain)

  const sources = [src, ...subs, lfo]
  src.start(t, Math.random())
  subs.forEach((o) => o.start(t))
  lfo.start(t)
  let stopped = false
  return {
    fade(at) {
      if (stopped) return
      stopped = true
      amp.gain.cancelScheduledValues(at)
      // Short fade (gone in ~0.6 s) so it ends with the camera, no lingering hum.
      amp.gain.setTargetAtTime(0, at, 0.12)
      depth.gain.setTargetAtTime(0, at, 0.08)
      sources.forEach((s) => s.stop(at + 0.8))
    },
    setVolume(v) {
      if (!stopped) level.gain.setTargetAtTime(v, ac.currentTime, 0.1)
    },
  }
}

/** Rising tonal "wooP" into the final swoop: detuned saws sweeping up through a band-pass. */
function riser(bus: Bus, t: number, dur: number, level: number) {
  const { ac } = bus
  const band = ac.createBiquadFilter()
  band.type = 'bandpass'
  band.Q.value = 1.2
  band.frequency.setValueAtTime(350, t)
  band.frequency.exponentialRampToValueAtTime(2600, t + dur)
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(level, t + dur * 0.6)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  for (const k of [1, 1.5, 2.01]) {
    const o = ac.createOscillator()
    o.type = 'sawtooth'
    o.frequency.setValueAtTime(150 * k, t)
    o.frequency.exponentialRampToValueAtTime(680 * k, t + dur)
    o.connect(band)
    o.start(t)
    o.stop(t + dur + 0.05)
  }
  band.connect(amp).connect(bus.dry)
  const s = ac.createGain()
  s.gain.value = 0.45
  amp.connect(s).connect(bus.wet)
}

// ---- Voices ------------------------------------------------------------------------------------

/** Dark air movement of a jump (the reference has almost nothing above ~600 Hz). */
function jumpWhoosh(bus: Bus, t: number, dur: number, up: boolean, vol: number) {
  whoosh(bus, t, Math.max(0.35, dur), up ? [220, 1400] : [1400, 200], 0.3 * vol, 0.2)
}

/** One zoom step: the sub "dumm" (+ a dark whoosh). */
function jumpVoice(bus: Bus, t: number, up: boolean, dur: number, vol: number, withBoom: boolean, withWhoosh = true) {
  if (withWhoosh) jumpWhoosh(bus, t, dur, up, vol)
  if (withBoom) {
    boom(bus, t, { from: up ? 85 : 95, to: 46, decay: 0.75, level: 1.0 * vol, send: 0.12, thud: 700 })
  }
}

/** Moving to the new place: no hit, only a low rumble under the pan and a dark swoosh. */
function panVoice(bus: Bus, t: number, dur: number, vol: number) {
  rumble(bus, t, dur, 0.18 * vol)
  whoosh(bus, t + 0.05, dur, [200, 1000, 240], 0.22 * vol, 0.3)
}

/** Last drop: the biggest sub hit, a riser into the swoop, and a sub tail under the glide. */
function landVoice(bus: Bus, t: number, vol: number) {
  riser(bus, t + 0.04, 0.6, 0.12 * vol)
  jumpWhoosh(bus, t, 0.8, false, vol)
  boom(bus, t, { from: 95, to: 45, decay: 1.0, level: 1.3 * vol, send: 0.2, thud: 900 })
  // Ends with the swoop (~0.85 s): no hum left once the camera has landed.
  subTail(bus, t + 0.05, 0.9, 0.32 * vol)
}

// ---- Live playback -----------------------------------------------------------------------------

let live: Bus | null = null

function liveBus(): Bus | null {
  const Ctx: typeof AudioContext | undefined =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return null
  if (!live) {
    const ac = new Ctx()
    live = createBus(ac, ac.destination)
  }
  return live
}

/**
 * Unlock audio. Call it from inside a user gesture (click / touch / key): Safari and iOS only
 * let an AudioContext start there, so a context first created later (in an animation frame)
 * stays suspended and silent. Also plays one silent sample, which older iOS needs.
 */
let prevSession: string | null = null
const audioSession = () => (navigator as unknown as { audioSession?: { type: string } }).audioSession

export function unlockAudio(): void {
  try {
    // iOS mutes Web Audio while the ring / silent switch is on, unless the page asks for a
    // "playback" audio session like video does (Safari 16.4+).
    const session = audioSession()
    if (session && session.type !== 'playback') {
      prevSession ??= session.type
      session.type = 'playback'
    }
    const bus = liveBus()
    if (!bus) return
    const ac = bus.ac as AudioContext
    if (ac.state !== 'running') void ac.resume().catch(() => {})
    const src = ac.createBufferSource()
    src.buffer = ac.createBuffer(1, 1, ac.sampleRate)
    src.connect(ac.destination)
    src.start(0)
  } catch {
    // Audio unavailable: stay silent.
  }
}

/** Give the page its audio session back (sound off / widget destroyed), so iOS honors the silent switch again. */
export function releaseAudio(): void {
  try {
    const session = audioSession()
    if (session && prevSession !== null) session.type = prevSession
  } catch {
    // Audio unavailable.
  }
  prevSession = null
}

function play(fn: (bus: Bus, t: number) => void, delayMs = 0) {
  try {
    const bus = liveBus()
    if (!bus) return
    const ac = bus.ac as AudioContext
    const go = () => fn(bus, ac.currentTime + 0.01 + Math.max(0, delayMs) / 1000)
    if (ac.state === 'running') go()
    else
      ac.resume()
        .then(() => ac.state === 'running' && go())
        .catch(() => {})
  } catch {
    // Audio unavailable: stay silent.
  }
}

/**
 * A zoom step. `withBoom: false` keeps only the whoosh. `delayMs` places the hit later (at the
 * fastest point of an eased jump); the whoosh starts a little earlier to lead into it.
 */
export function sfxJump(up: boolean, ms: number, volume = 0.5, withBoom = true, delayMs = 0): void {
  const lead = Math.min(delayMs, 180)
  play((bus, t) => {
    jumpWhoosh(bus, t, ms / 1000, up, volume)
    if (withBoom) jumpVoice(bus, t + lead / 1000, up, Math.max(0.2, ms / 1000), volume, true, false)
  }, delayMs - lead)
}

/** The pan to the new place. */
export function sfxPan(ms: number, volume = 0.5): void {
  play((bus, t) => panVoice(bus, t, Math.max(0.4, ms / 1000), volume))
}

/** The last drop: biggest hit + riser (`delayMs`: at the swoop's fastest point). */
export function sfxLand(volume = 0.5, delayMs = 0): void {
  play((bus, t) => landVoice(bus, t, volume), delayMs)
}

export interface SfxDrone {
  /** Fade the drone out (it cannot be restarted; start a new one). */
  stop: () => void
  /** Follow a new volume without restarting. */
  setVolume: (volume: number) => void
}

/** Start the ambient drone; it holds until `stop()`. */
export function sfxDrone(volume = 0.5): SfxDrone {
  let voice: DroneVoice | null = null
  let stopped = false
  let vol = volume
  play((bus, t) => {
    if (!stopped) voice = droneVoice(bus, t, vol)
  })
  return {
    stop() {
      stopped = true
      if (voice && live) voice.fade(live.ac.currentTime)
    },
    setVolume(v) {
      vol = v
      voice?.setVolume(v)
    },
  }
}

// ---- Offline preview (tests / listening outside a browser session) -----------------------------

export type SfxPreview = 'jump-up' | 'jump-down' | 'pan' | 'land' | 'switch'

/**
 * Render a sound (or a whole switch: 3 jumps up, pan, 3 jumps down + landing, with the default
 * timings) into an AudioBuffer with an OfflineAudioContext.
 */
export function renderSfx(kind: SfxPreview, volume = 0.5, sampleRate = 44100): Promise<AudioBuffer> {
  const seconds = kind === 'switch' ? 14 : 3
  const ac = new OfflineAudioContext(2, Math.floor(sampleRate * seconds), sampleRate)
  const bus = createBus(ac, ac.destination)
  // Default timings (see GlobeZoomSwitchOptions); hits at each jump's fastest point.
  const step = 0.52
  const hit = step * 0.42
  const hold = 0.85
  const topHold = 1.2
  const dropHold = 1.6
  const t0 = 0.05
  if (kind === 'jump-up') jumpVoice(bus, t0, true, step, volume, true)
  if (kind === 'jump-down') jumpVoice(bus, t0, false, step, volume, true)
  if (kind === 'pan') panVoice(bus, t0, 1.4, volume)
  if (kind === 'land') landVoice(bus, t0, volume)
  if (kind === 'switch') {
    let t = t0
    // Ambient drone under the whole switch only; it stops once the camera has landed.
    const drone = droneVoice(bus, t, volume)
    for (let i = 0; i < 3; i++) {
      jumpWhoosh(bus, t + hit - 0.18, step, true, volume)
      jumpVoice(bus, t + hit, true, step, volume, true, false)
      t += step + (i === 2 ? topHold : hold)
    }
    panVoice(bus, t, 1.4, volume)
    t += 1.4 + hold
    for (let i = 0; i < 2; i++) {
      jumpWhoosh(bus, t + hit - 0.18, step, false, volume)
      jumpVoice(bus, t + hit, false, step, volume, true, false)
      t += step + dropHold
    }
    landVoice(bus, t + 0.85 * 0.25, volume)
    drone.fade(t + 0.85)
  }
  return ac.startRendering()
}
