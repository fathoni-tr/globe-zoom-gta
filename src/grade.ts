// GTA-style look of the switch transition, faded in and out with `amount`:
// - split-tone grade: shadows go dark teal, highlights pale cream (SVG filter, so its strength
//   can be animated: desaturate toward luminance, then map it through a teal → cream ramp);
// - heavy dark vignette, blurred edges, animated film grain;
// - a white flash on every jump, and motion blur from the camera speed.

/** Teal → cream ramp (sRGB 0..1): shadow, mid, highlight. */
const RAMP: [number, number, number][] = [
  [0.05, 0.14, 0.17],
  [0.42, 0.58, 0.6],
  [0.96, 0.94, 0.82],
]
const LUMA = [0.2126, 0.7152, 0.0722]

let grainUrl: string | null = null
/** Small tileable noise texture (generated once per page). */
function grain(): string {
  if (grainUrl !== null) return grainUrl
  grainUrl = ''
  try {
    const c = document.createElement('canvas')
    c.width = c.height = 128
    const g = c.getContext('2d')
    if (!g) return grainUrl
    const img = g.createImageData(128, 128)
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v
      img.data[i + 3] = 255
    }
    g.putImageData(img, 0, 0)
    grainUrl = c.toDataURL('image/png')
  } catch {
    // Canvas unavailable: no grain.
  }
  return grainUrl
}

let uid = 0

export interface SwitchFx {
  el: HTMLDivElement
  /**
   * `amount` 0..1 (grade, vignette, edges, grain), `flash` 0..1, `blurPx` motion blur.
   * Returns the CSS `filter` for the globe/map container ('' when idle).
   */
  update(amount: number, flash: number, blurPx: number): string
}

export function createSwitchFx(): SwitchFx {
  const id = `gz-grade-${++uid}`
  const SVG = 'http://www.w3.org/2000/svg'
  const el = document.createElement('div')
  el.className = 'gz-fx'
  el.setAttribute('aria-hidden', 'true')

  // The filter lives in a zero-size SVG next to the layers; CSS uses it as `url(#id)`.
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', 'gz-fx-svg')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  const filter = document.createElementNS(SVG, 'filter')
  filter.setAttribute('id', id)
  filter.setAttribute('color-interpolation-filters', 'sRGB')
  const matrix = document.createElementNS(SVG, 'feColorMatrix')
  matrix.setAttribute('type', 'matrix')
  const transfer = document.createElementNS(SVG, 'feComponentTransfer')
  const funcs = (['R', 'G', 'B'] as const).map((ch) => {
    const f = document.createElementNS(SVG, `feFunc${ch}`)
    f.setAttribute('type', 'table')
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
  const vignette = layer('vignette')
  const flashEl = layer('flash')
  el.append(svg)
  const url = grain()
  if (url) grainEl.style.backgroundImage = `url(${url})`

  const shown = { k: '', edges: '', grain: '', vignette: '', flash: '' }
  const set = (key: 'edges' | 'grain' | 'vignette' | 'flash', node: HTMLElement, v: number) => {
    const s = v.toFixed(3)
    if (shown[key] === s) return
    shown[key] = s
    node.style.opacity = s
  }

  function grade(k: number) {
    const key = k.toFixed(2)
    if (shown.k === key) return
    shown.k = key
    const kk = Number(key)
    // Desaturate toward luminance by `kk`.
    const rows: number[] = []
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) rows.push((r === c ? 1 - kk : 0) + kk * LUMA[c])
      rows.push(0, 0)
    }
    matrix.setAttribute('values', `${rows.join(' ')} 0 0 0 1 0`)
    // Identity ramp (0, .5, 1) blended toward the teal → cream ramp.
    funcs.forEach((f, ch) => {
      const values = [0, 0.5, 1].map((base, i) => (base + (RAMP[i][ch] - base) * kk).toFixed(4))
      f.setAttribute('tableValues', values.join(' '))
    })
  }

  function update(amount: number, flash: number, blurPx: number): string {
    const quiet = amount < 0.004 && flash < 0.004 && blurPx < 0.04
    grade(quiet ? 0 : amount)
    set('edges', edges, quiet ? 0 : amount)
    set('grain', grainEl, quiet ? 0 : 0.22 * amount)
    set('vignette', vignette, quiet ? 0 : amount)
    set('flash', flashEl, quiet ? 0 : 0.42 * flash)
    if (!quiet && amount > 0.01) {
      // Live grain: jump the noise texture around every frame.
      grainEl.style.backgroundPosition = `${(Math.random() * 128) | 0}px ${(Math.random() * 128) | 0}px`
    }
    if (quiet) return ''
    return `url(#${id}) contrast(${(1 + 0.15 * amount).toFixed(3)}) blur(${blurPx.toFixed(2)}px)`
  }

  return { el, update }
}
