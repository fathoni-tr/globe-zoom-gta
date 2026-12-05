// GTA-style look of the switch transition, faded in and out with `amount`:
// - split-tone grade (SVG filter, so its strength can be animated): desaturate toward luminance,
//   then map it through a ramp — cool teal → cream on the way up, shifting toward the
//   destination's color on the way down (GTA tints the descent with the character's color);
// - every cut pops: chromatic aberration (red / blue channels pulled apart), a brightness kick
//   and a blur that settle within a few hundred ms;
// - blurred edges, light animated film grain, motion blur from the camera speed. No vignette:
//   on the large, partly off-screen demo globe it reads as a black edge / black halo.
import type { RGB } from './color'

type Ramp = [RGB, RGB, RGB]

/** Way up / at altitude: teal shadows, cool mids, cream highlights. */
const COOL: Ramp = [
  [0.05, 0.14, 0.17],
  [0.42, 0.58, 0.6],
  [0.96, 0.94, 0.82],
]
const LUMA = [0.2126, 0.7152, 0.0722]

const mix = (a: number, b: number, k: number) => a + (b - a) * k

/** Ramp tinted by a color: dark shadows of it, saturated mids, pale highlights. */
function tintRamp(c: RGB): Ramp {
  return [
    [0.03 + c[0] * 0.12, 0.03 + c[1] * 0.12, 0.03 + c[2] * 0.12],
    // Mids lean warm (toward yellow), like the green-yellow wash of the GTA descent.
    [mix(0.58, c[0], 0.5), mix(0.55, c[1], 0.5), mix(0.36, c[2], 0.5)],
    [mix(0.97, c[0], 0.22), mix(0.96, c[1], 0.22), mix(0.84, c[2], 0.22)],
  ]
}

let grainUrl: Promise<string> | null = null
/**
 * Small tileable noise texture (generated once per page). Encoded with `toBlob`, off the main
 * thread: a synchronous `toDataURL` of incompressible noise blocked page load for ~50 ms.
 */
function grain(): Promise<string> {
  return (grainUrl ??= new Promise((resolve) => {
    try {
      const c = document.createElement('canvas')
      c.width = c.height = 128
      // CPU-backed canvas: a GPU one costs hundreds of ms to set up without a real GPU.
      const g = c.getContext('2d', { willReadFrequently: true })
      if (!g) return resolve('')
      const img = g.createImageData(128, 128)
      const d = img.data
      for (let i = 0; i < d.length; i += 4) {
        d[i] = d[i + 1] = d[i + 2] = Math.random() * 255
        d[i + 3] = 255
      }
      g.putImageData(img, 0, 0)
      c.toBlob((b) => resolve(b ? URL.createObjectURL(b) : ''), 'image/png')
    } catch {
      // Canvas unavailable: no grain.
      resolve('')
    }
  }))
}

let uid = 0

export interface SwitchFx {
  el: HTMLDivElement
  /**
   * `amount` 0..1 (grade, edges, grain), `flash` 0..1 (the pop of a cut), `blurPx`
   * motion blur, `tint` destination color mixed in by `tintMix` 0..1.
   * Returns the CSS `filter` for the globe/map container ('' when idle).
   */
  update(amount: number, flash: number, blurPx: number, tint: RGB, tintMix: number, animate?: boolean): string
}

export function createSwitchFx(): SwitchFx {
  const id = `gz-grade-${++uid}`
  const SVG = 'http://www.w3.org/2000/svg'
  const el = document.createElement('div')
  el.className = 'gz-fx'
  el.setAttribute('aria-hidden', 'true')

  const node = <K extends string>(name: K, attrs: Record<string, string>) => {
    const n = document.createElementNS(SVG, name)
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
    return n
  }
  const only = (ch: 0 | 1 | 2) => {
    const rows = [0, 1, 2].map((r) => (r === ch ? [0, 1, 2].map((c) => (c === ch ? 1 : 0)) : [0, 0, 0]))
    return `${rows.map((r) => `${r.join(' ')} 0 0`).join(' ')} 0 0 0 1 0`
  }

  // The filter lives in a zero-size SVG next to the layers; CSS uses it as `url(#id)`.
  const svg = node('svg', { class: 'gz-fx-svg', width: '0', height: '0' })
  const filter = node('filter', { id, 'color-interpolation-filters': 'sRGB', x: '0', y: '0', width: '100%', height: '100%' })
  // Chromatic aberration: split the channels, push red one way and blue the other, add back.
  const offR = node('feOffset', { in: 'r', dx: '0', dy: '0', result: 'ro' })
  const offB = node('feOffset', { in: 'b', dx: '0', dy: '0', result: 'bo' })
  filter.append(
    node('feColorMatrix', { in: 'SourceGraphic', type: 'matrix', values: only(0), result: 'r' }),
    offR,
    node('feColorMatrix', { in: 'SourceGraphic', type: 'matrix', values: only(1), result: 'g' }),
    node('feColorMatrix', { in: 'SourceGraphic', type: 'matrix', values: only(2), result: 'b' }),
    offB,
    node('feComposite', { in: 'ro', in2: 'g', operator: 'arithmetic', k1: '0', k2: '1', k3: '1', k4: '0', result: 'rg' }),
    node('feComposite', { in: 'rg', in2: 'bo', operator: 'arithmetic', k1: '0', k2: '1', k3: '1', k4: '0', result: 'split' }),
  )
  // Grade: desaturate, then the ramp.
  const matrix = node('feColorMatrix', { in: 'split', type: 'matrix' })
  const transfer = node('feComponentTransfer', {})
  const funcs = (['R', 'G', 'B'] as const).map((ch) => {
    const f = node(`feFunc${ch}`, { type: 'table' })
    transfer.append(f)
    return f
  })
  filter.append(matrix, transfer)
  svg.append(filter)

  const layer = (name: string) => {
    const d = document.createElement('div')
    d.className = `gz-fx-${name}`
    el.append(d)
    return d
  }
  const edges = layer('edges')
  const grainEl = layer('grain')
  const flashEl = layer('flash')
  el.append(svg)
  void grain().then((url) => {
    if (url) grainEl.style.backgroundImage = `url(${url})`
  })

  const shown = { grade: '', split: '', edges: '', grain: '', flash: '' }
  const set = (key: 'edges' | 'grain' | 'flash', n: HTMLElement, v: number) => {
    const s = v.toFixed(3)
    if (shown[key] === s) return
    shown[key] = s
    n.style.opacity = s
  }

  function grade(k: number, tint: RGB, tintMix: number) {
    const kk = Number(k.toFixed(2))
    const tm = Number(tintMix.toFixed(2))
    const key = `${kk}|${tm}|${tint.map((v) => v.toFixed(2)).join(',')}`
    if (shown.grade === key) return
    shown.grade = key
    const rows: number[] = []
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) rows.push((r === c ? 1 - kk : 0) + kk * LUMA[c])
      rows.push(0, 0)
    }
    matrix.setAttribute('values', `${rows.join(' ')} 0 0 0 1 0`)
    const warm = tintRamp(tint)
    funcs.forEach((f, ch) => {
      const values = [0, 0.5, 1].map((base, i) => {
        const target = mix(COOL[i][ch], warm[i][ch], tm)
        return mix(base, target, kk).toFixed(4)
      })
      f.setAttribute('tableValues', values.join(' '))
    })
  }

  function split(px: number) {
    const s = px.toFixed(1)
    if (shown.split === s) return
    shown.split = s
    offR.setAttribute('dx', s)
    offR.setAttribute('dy', (px * 0.25).toFixed(1))
    offB.setAttribute('dx', (-px).toFixed(1))
    offB.setAttribute('dy', (-px * 0.25).toFixed(1))
  }

  function update(
    amount: number,
    flash: number,
    blurPx: number,
    tint: RGB,
    tintMix: number,
    /** Live grain (off with reduced motion: the grain stays, still). */
    animate = true,
  ): string {
    const quiet = amount < 0.004 && flash < 0.004 && blurPx < 0.04
    grade(quiet ? 0 : amount, tint, tintMix)
    split(quiet ? 0 : 13 * flash)
    set('edges', edges, quiet ? 0 : amount)
    set('grain', grainEl, quiet ? 0 : 0.12 * amount)
    set('flash', flashEl, quiet ? 0 : 0.3 * flash)
    if (animate && !quiet && amount > 0.01) {
      // Live grain: jump the noise texture around every frame.
      grainEl.style.backgroundPosition = `${(Math.random() * 128) | 0}px ${(Math.random() * 128) | 0}px`
    }
    if (quiet) return ''
    const bright = 1 + 0.3 * flash
    const blur = blurPx + 2.2 * flash
    return `url(#${id}) brightness(${bright.toFixed(3)}) contrast(${(1 + 0.15 * amount).toFixed(3)}) blur(${blur.toFixed(2)}px)`
  }

  return { el, update }
}
