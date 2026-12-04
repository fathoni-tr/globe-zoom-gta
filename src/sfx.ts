// Synthesized sound design for the switch transition (WebAudio, no audio files):
// - every jump: a cinematic sub-bass "dumm" (pitch-dropping sine + saturated harmonics, so it
//   also reads on laptop speakers that cannot play 40 Hz) with a click transient and a whoosh;
// - the pan: a bigger boom, a low rumble swelling under it, and a long swoosh;
// - the landing: the deepest boom with a reverb tail.
// Everything runs through a small reverb and a compressor so it sounds dense but never clips.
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

function createBus(ac: BaseAudioContext, destination: AudioNode): Bus {
  const comp = ac.createDynamicsCompressor()
  comp.threshold.value = -16
  comp.knee.value = 8
  comp.ratio.value = 4
  comp.attack.value = 0.003
  comp.release.value = 0.25
  const master = ac.createGain()
  master.gain.value = 0.9
  comp.connect(master).connect(destination)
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
  /** Start / end pitch (Hz). */
  from: number
  to: number
  /** Decay (s). */
  decay: number
  level: number
  /** Reverb send. */
  send: number
  /** Brightness of the click transient (low-pass Hz). */
  click: number
}

/** The "dumm": pitch-dropping sub + an octave above, saturated, with a click on top. */
function boom(bus: Bus, t: number, o: BoomOptions) {
  const { ac } = bus
  const sub = ac.createOscillator()
  sub.type = 'sine'
  sub.frequency.setValueAtTime(o.from, t)
  sub.frequency.exponentialRampToValueAtTime(o.to, t + o.decay * 0.55)
  const oct = ac.createOscillator()
  oct.type = 'triangle'
  oct.frequency.setValueAtTime(o.from * 2, t)
  oct.frequency.exponentialRampToValueAtTime(o.to * 2, t + o.decay * 0.4)
  const octGain = ac.createGain()
  octGain.gain.value = 0.35
  const shaper = ac.createWaveShaper()
  shaper.curve = saturation(2.4)
  shaper.oversample = '2x'
  const amp = ac.createGain()
  env(amp.gain, t, o.level, 0.006, o.decay)
  sub.connect(shaper)
  oct.connect(octGain).connect(shaper)
  shaper.connect(amp)
  amp.connect(bus.dry)
  const send = ac.createGain()
  send.gain.value = o.send
  amp.connect(send).connect(bus.wet)

  // Click: a few ms of low-passed noise, gives the hit its attack.
  const click = ac.createBufferSource()
  click.buffer = bus.noise
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = o.click
  const clickAmp = ac.createGain()
  env(clickAmp.gain, t, o.level * 0.55, 0.002, 0.05)
  click.connect(lp).connect(clickAmp).connect(bus.dry)

  sub.start(t)
  oct.start(t)
  click.start(t, Math.random())
  sub.stop(t + o.decay + 0.05)
  oct.stop(t + o.decay + 0.05)
  click.stop(t + 0.08)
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
  lp.frequency.setValueAtTime(110, t)
  lp.frequency.exponentialRampToValueAtTime(380, t + dur * 0.5)
  lp.frequency.exponentialRampToValueAtTime(110, t + dur)
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(level, t + dur * 0.5)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  for (const f of [49, 49.6, 98.4]) {
    const o = ac.createOscillator()
    o.type = 'sawtooth'
    o.frequency.value = f
    o.connect(lp)
    o.start(t)
    o.stop(t + dur + 0.05)
  }
  lp.connect(amp).connect(bus.dry)
}

/**
 * Low drone held while the camera is up high: low-passed noise plus two sub sines, breathing
 * slowly. Returns a function that fades it out from a given time.
 */
function droneVoice(bus: Bus, t: number, vol: number): (at: number) => void {
  const { ac } = bus
  const amp = ac.createGain()
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(0.5 * vol, t + 0.4)
  amp.connect(bus.dry)
  const send = ac.createGain()
  send.gain.value = 0.25
  amp.connect(send).connect(bus.wet)

  const src = ac.createBufferSource()
  src.buffer = bus.noise
  src.loop = true
  const lp = ac.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.value = 150
  lp.Q.value = 0.8
  const noiseGain = ac.createGain()
  noiseGain.gain.value = 1.6
  src.connect(lp).connect(noiseGain).connect(amp)

  const subs = [41, 55.3].map((f) => {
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
  depth.gain.value = 0.12 * vol
  lfo.connect(depth).connect(amp.gain)

  const sources = [src, ...subs, lfo]
  src.start(t, Math.random())
  subs.forEach((o) => o.start(t))
  lfo.start(t)
  let stopped = false
  return (at: number) => {
    if (stopped) return
    stopped = true
    amp.gain.cancelScheduledValues(at)
    amp.gain.setTargetAtTime(0, at, 0.35)
    depth.gain.setTargetAtTime(0, at, 0.2)
    sources.forEach((s) => s.stop(at + 2))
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

/** One zoom step: "dumm" + whoosh up (rising camera) or down (dropping camera). */
function jumpVoice(bus: Bus, t: number, up: boolean, dur: number, vol: number, withBoom: boolean, withWhoosh = true) {
  if (withWhoosh) whoosh(bus, t, Math.max(0.35, dur), up ? [300, 2600] : [2600, 260], 0.32 * vol)
  if (withBoom) {
    boom(bus, t, {
      from: up ? 95 : 120,
      to: up ? 46 : 40,
      decay: 0.85,
      level: 0.95 * vol,
      send: 0.22,
      click: 1400,
    })
  }
}

/** Moving to the new place: a bigger boom, a rumble under the pan and a long swoosh. */
function panVoice(bus: Bus, t: number, dur: number, vol: number) {
  boom(bus, t, { from: 85, to: 31, decay: 1.4, level: 1.0 * vol, send: 0.32, click: 900 })
  rumble(bus, t, dur, 0.22 * vol)
  whoosh(bus, t + 0.05, dur, [240, 1300, 320], 0.2 * vol, 0.4)
}

/** Last cut down: the deepest hit, brighter click, longer tail, and a riser into the swoop. */
function landVoice(bus: Bus, t: number, vol: number) {
  riser(bus, t + 0.04, 0.6, 0.16 * vol)
  whoosh(bus, t, 0.8, [2400, 220], 0.22 * vol)
  boom(bus, t, { from: 105, to: 30, decay: 1.7, level: 1.45 * vol, send: 0.4, click: 2600 })
  // Sub layer an octave down for weight on good speakers / headphones.
  boom(bus, t, { from: 55, to: 28, decay: 1.4, level: 0.6 * vol, send: 0, click: 200 })
}

// ---- Live playback -----------------------------------------------------------------------------

let live: Bus | null = null

function play(fn: (bus: Bus, t: number) => void, delayMs = 0) {
  if (typeof AudioContext === 'undefined') return
  try {
    if (!live) {
      const ac = new AudioContext()
      live = createBus(ac, ac.destination)
    }
    const bus = live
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
    whoosh(bus, t, Math.max(0.35, ms / 1000), up ? [300, 2600] : [2600, 260], 0.32 * volume)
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

/** Start the altitude drone; call the returned function to fade it out. */
export function sfxDrone(volume = 0.5): () => void {
  let fade: ((at: number) => void) | null = null
  let stopped = false
  play((bus, t) => {
    if (!stopped) fade = droneVoice(bus, t, volume)
  })
  return () => {
    stopped = true
    if (fade && live) fade(live.ac.currentTime)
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
    const fade = droneVoice(bus, t, volume)
    for (let i = 0; i < 3; i++) {
      whoosh(bus, t + hit - 0.18, Math.max(0.35, step), [300, 2600], 0.32 * volume)
      jumpVoice(bus, t + hit, true, step, volume, true, false)
      t += step + (i === 2 ? topHold : hold)
    }
    panVoice(bus, t, 1.4, volume)
    t += 1.4 + hold
    fade(t)
    for (let i = 0; i < 2; i++) {
      whoosh(bus, t + hit - 0.18, Math.max(0.35, step), [2600, 260], 0.32 * volume)
      jumpVoice(bus, t + hit, false, step, volume, true, false)
      t += step + dropHold
    }
    landVoice(bus, t + 0.85 * 0.25, volume)
  }
  return ac.startRendering()
}
