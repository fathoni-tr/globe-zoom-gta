// Tiny synthesized sound effects for the switch transition (no audio files): a filtered-noise
// whoosh per jump and a low thump on landing. Browsers only start audio after a user gesture;
// until then the calls are silent no-ops.

let ctx: AudioContext | null = null
let noise: AudioBuffer | null = null

function audio(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null
  try {
    ctx ??= new AudioContext()
    if (!noise) {
      noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
      const data = noise.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
    }
    return ctx
  } catch {
    return null
  }
}

function play(fn: (ac: AudioContext, noise: AudioBuffer) => void) {
  const ac = audio()
  if (!ac || !noise) return
  const buf = noise
  if (ac.state === 'running') fn(ac, buf)
  else
    ac.resume()
      .then(() => ac.state === 'running' && fn(ac, buf))
      .catch(() => {})
}

/** Whoosh: noise swept up (rising camera) or down (dropping camera). */
export function whoosh(up: boolean, ms: number, volume = 0.5): void {
  play((ac, buf) => {
    const t = ac.currentTime
    const dur = Math.max(0.15, ms / 1000)
    const src = ac.createBufferSource()
    src.buffer = buf
    const band = ac.createBiquadFilter()
    band.type = 'bandpass'
    band.Q.value = 0.8
    band.frequency.setValueAtTime(up ? 380 : 2600, t)
    band.frequency.exponentialRampToValueAtTime(up ? 2600 : 320, t + dur)
    const gain = ac.createGain()
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.6 * volume, t + dur * 0.3)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(band).connect(gain).connect(ac.destination)
    src.start(t)
    src.stop(t + dur + 0.05)
  })
}

/** Landing thump: a short pitched-down sine. */
export function thump(volume = 0.5): void {
  play((ac) => {
    const t = ac.currentTime
    const osc = ac.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(150, t)
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.28)
    const gain = ac.createGain()
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.9 * volume, t + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.32)
    osc.connect(gain).connect(ac.destination)
    osc.start(t)
    osc.stop(t + 0.35)
  })
}
