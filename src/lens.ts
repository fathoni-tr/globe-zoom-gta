// Street-map lens on top of the globe, one continuous zoom with no pause:
// in  — the globe zooms toward the marker; when it is almost done (`arrivedId`) the map
//       appears at the globe's current view and keeps zooming at the same initial speed;
// out — the map zooms out to the globe's scale and arrives at the same speed the globe
//       starts zooming out with, then hands off (`hold(null)`) while fading.
import type { GeoJSONSource, Map as MapLibreMap, StyleSpecification } from 'maplibre-gl'
import { toCss, type RGB } from './color'
import { FOCUS_ZOOM_RATE, mapZoomForScale } from './geo'
import type { GlobeView, GlobeZoomMapOptions, MapLibreModule } from './types'

export const CARTO_STYLE = {
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
}

export const DEFAULT_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors' +
  ' · © <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>'

const FADE_MS = 250
const IN_MS = 1700
const OUT_MS = 1100

export interface LensMarker {
  id: string
  lat: number
  lon: number
  label?: string
  sublabel?: string
  color: RGB
}

export interface LensContext {
  dark: boolean
  markers(): LensMarker[]
  /** Desired marker (hover / selected). */
  focusId(): string | null
  /** Marker the globe has fully zoomed into. */
  arrivedId(): string | null
  view(): GlobeView
  size(): number
  focusScale(): number
  baseScale(): number
  strokeColor(): string
  /** Marker currently shown by the lens: the globe must stay centered on it. */
  hold(id: string | null): void
  /**
   * The camera is driven from outside, frame by frame, through `drive()` (switch transition):
   * the lens does not run its own zoom choreography.
   */
  driven?: boolean
  /** Load MapLibre on the first user gesture instead of right after page load. */
  lazy?: boolean
}

export interface LensDrive {
  /** Marker highlighted on the map. */
  id: string | null
  /** Map shown over the globe. */
  visible: boolean
  /** Landed on `id`: show its label. */
  arrived: boolean
  /** Map camera (also used while hidden, to preload tiles). */
  view: { lat: number; lon: number; zoom: number } | null
  /** Where the camera will land: drawn in advance by a hidden standby map. */
  landing?: { lat: number; lon: number; zoom: number } | null
}

export interface LensView {
  lat: number
  lon: number
  zoom: number
}

export interface Lens {
  /** MapLibre and the style are loaded. */
  ready(): boolean
  /** Every tile of the current view is loaded and drawn. */
  tilesLoaded(): boolean
  /** The landing view (`drive({ landing })`) is fully drawn, ready to take over. */
  landingLoaded(): boolean
  /**
   * Download the tiles of upcoming views into the HTTP cache, so they draw at once when the
   * camera gets there. Resolves when all of them are done (or failed).
   */
  prefetch(views: LensView[]): Promise<void>
  /** Street-level zoom the lens flies to. */
  near: number
  /** Set the camera and visibility directly (driven mode). */
  drive(state: LensDrive): void
  /** Focus / arrival changed. */
  sync(): void
  /** Marker data changed. */
  refresh(): void
  /** Container may have become visible. */
  resize(): void
  destroy(): void
}

type GeoJSONSourceData = Parameters<GeoJSONSource['setData']>[0]

export function createLens(root: HTMLElement, options: GlobeZoomMapOptions, ctx: LensContext): Lens {
  const NEAR = options.zoom ?? 14
  const el = document.createElement('div')
  el.className = 'gz-lens'
  el.setAttribute('aria-hidden', 'true')
  const container = document.createElement('div')
  container.className = 'gz-lens-map'
  const tip = document.createElement('p')
  tip.className = 'gz-tip'
  tip.hidden = true
  el.append(container, tip)
  if (options.attribution !== false) {
    const attrib = document.createElement('p')
    attrib.className = 'gz-attrib'
    attrib.innerHTML = options.attribution ?? DEFAULT_ATTRIBUTION
    // The lens is aria-hidden: its links stay clickable but must not take keyboard focus.
    for (const a of attrib.querySelectorAll('a')) a.tabIndex = -1
    el.append(attrib)
  }
  root.append(el)

  let map: MapLibreMap | null = null
  let ready = false
  let shown = false
  let arrived = false
  let currentId: string | null = null
  let leaving = false
  let prefetchedId: string | null = null
  let timer = 0
  let started = false
  let disposed = false

  const find = (id: string | null) => (id ? ctx.markers().find((m) => m.id === id) : undefined)

  function render() {
    el.classList.toggle('gz-shown', shown)
    const current = find(currentId)
    if (current && arrived && current.label) {
      tip.hidden = false
      tip.textContent = current.label
      if (current.sublabel) {
        const sub = document.createElement('span')
        sub.className = 'gz-sub'
        sub.textContent = ` · ${current.sublabel}`
        tip.append(sub)
      }
    } else {
      tip.hidden = true
    }
  }

  const globeZoom = (lat: number, scale = ctx.focusScale()) =>
    mapZoomForScale(lat, scale, container.clientWidth || ctx.size() || 800)

  function geojson(): GeoJSONSourceData {
    return {
      type: 'FeatureCollection',
      features: ctx.markers().map((m) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
        properties: { color: toCss(m.color), focus: m.id === currentId ? 1 : 0 },
      })),
    }
  }

  function refresh() {
    if (ready) (map?.getSource('markers') as GeoJSONSource | undefined)?.setData(geojson())
    if (standbyReady) (standby?.getSource('markers') as GeoJSONSource | undefined)?.setData(geojson())
    render()
  }

  function addLayers(m: MapLibreMap) {
    if (m.getSource('markers')) return
    m.addSource('markers', { type: 'geojson', data: geojson() })
    m.addLayer({
      id: 'markers',
      type: 'circle',
      source: 'markers',
      paint: {
        'circle-color': ['get', 'color'],
        'circle-radius': ['case', ['==', ['get', 'focus'], 1], 9, 6],
        'circle-stroke-color': ctx.strokeColor(),
        'circle-stroke-width': 2,
      },
    })
  }

  function setCurrent(id: string | null) {
    currentId = id
    refresh()
  }

  function flyIn(id: string) {
    const t = find(id)
    if (!map || !t) return
    setCurrent(id)
    ctx.hold(id)
    arrived = false
    render()
    map.flyTo({ center: [t.lon, t.lat], zoom: NEAR, duration: 1600, curve: 1.4, essential: true })
  }

  /** Globe zoom speed (map zoom levels / second) at a remaining distance of `lnGap`. */
  const globeSpeed = (lnGap: number) => (FOCUS_ZOOM_RATE * lnGap) / Math.LN2

  function enter(id: string) {
    const t = find(id)
    const v = ctx.view()
    if (!map || !t) return
    leaving = false
    clearTimeout(timer)
    // Appear exactly at the globe's current view (center & scale) and keep zooming.
    const z0 = globeZoom(v.lat, v.scale)
    map.jumpTo({ center: [v.lon, v.lat], zoom: z0 })
    setCurrent(id)
    ctx.hold(id)
    shown = true
    arrived = false
    render()
    // Hermite: start with slope = globe speed, stop smoothly at NEAR.
    const s0 = Math.min(2.5, ((v.speed / Math.LN2) * IN_MS) / 1000 / (NEAR - z0))
    map.easeTo({
      center: [t.lon, t.lat],
      zoom: NEAR,
      duration: IN_MS,
      easing: (x) => s0 * x + (3 - 2 * s0) * x * x + (s0 - 2) * x ** 3,
      essential: true,
    })
  }

  function leave() {
    const t = find(currentId)
    if (!map || !t || leaving) return
    leaving = true
    arrived = false
    render()
    clearTimeout(timer)
    map.stop()
    const ratio = Math.log(ctx.focusScale() / ctx.baseScale())
    // Reach the globe's scale with the globe's initial zoom-out speed, then hand off.
    const z1 = globeZoom(t.lat)
    const dz = Math.max(0.5, map.getZoom() - z1)
    const s1 = Math.min(2.5, (globeSpeed(ratio) * OUT_MS) / 1000 / dz)
    map.easeTo({
      center: [t.lon, t.lat],
      zoom: z1,
      duration: OUT_MS,
      easing: (x) => (3 - s1) * x * x + (s1 - 2) * x ** 3,
      essential: true,
    })
    map.once('moveend', () => {
      if (!leaving || !map) return
      leaving = false
      shown = false
      render()
      ctx.hold(null)
      // While fading, keep zooming out along the globe's curve instead of freezing.
      const k = (FOCUS_ZOOM_RATE * FADE_MS) / 1000
      const drop = (ratio / Math.LN2) * (1 - Math.exp(-k))
      map.easeTo({
        zoom: map.getZoom() - drop,
        duration: FADE_MS,
        easing: (x) => (1 - Math.exp(-k * x)) / (1 - Math.exp(-k)),
        essential: true,
      })
      timer = window.setTimeout(() => setCurrent(null), FADE_MS)
    })
  }

  // ---- Tile prefetch -------------------------------------------------------------------------
  /** Tile URL → download (kept so a tile is fetched once). */
  const fetched = new Map<string, Promise<void>>()

  interface TileSourceInfo {
    tiles?: string[]
    tileSize?: number
    minzoom?: number
    maxzoom?: number
    scheme?: string
  }

  /** URLs of every tile the map will request for `v`, built exactly like MapLibre does. */
  function tileUrls(v: LensView): string[] {
    if (!map) return []
    const urls: string[] = []
    const side = container.clientWidth || ctx.size() || 800
    const ratio = map.getPixelRatio()
    for (const [id, spec] of Object.entries(map.getStyle()?.sources ?? {})) {
      if (spec.type !== 'vector' && spec.type !== 'raster') continue
      const src = map.getSource(id) as unknown as TileSourceInfo | undefined
      const templates = src?.tiles ?? ('tiles' in spec ? spec.tiles : undefined)
      if (!templates?.length) continue
      const tileSize = src?.tileSize ?? 512
      const minz = src?.minzoom ?? 0
      const maxz = src?.maxzoom ?? 22
      // Same covering zoom as MapLibre: floor(zoom + log2(512 / tileSize)), clamped to the source.
      const z = Math.max(minz, Math.min(maxz, Math.floor(v.zoom + Math.log2(512 / tileSize))))
      const n = 2 ** z
      const lat = Math.max(-85.05, Math.min(85.05, v.lat)) * (Math.PI / 180)
      const fx = ((v.lon + 180) / 360) * n
      const fy = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n
      // On-screen size of one tile, then how many tiles half the view spans.
      const tilePx = (512 * 2 ** v.zoom) / n
      const half = side / 2 / tilePx
      for (let y = Math.floor(fy - half); y <= Math.floor(fy + half); y++) {
        if (y < 0 || y >= n) continue
        for (let xx = Math.floor(fx - half); xx <= Math.floor(fx + half); xx++) {
          const x = ((xx % n) + n) % n
          const ty = src?.scheme === 'tms' ? n - y - 1 : y
          const url = templates[(x + y) % templates.length]
            .replace(/{prefix}/g, (x % 16).toString(16) + (y % 16).toString(16))
            .replace(/{z}/g, String(z))
            .replace(/{x}/g, String(x))
            .replace(/{y}/g, String(ty))
            .replace(/{ratio}/g, ratio > 1 ? '@2x' : '')
          // Unsupported token (e.g. {quadkey}): skip rather than request a broken URL.
          if (!/\{[a-z-]+\}/i.test(url)) urls.push(url)
        }
      }
    }
    return urls
  }

  function prefetch(views: LensView[]): Promise<void> {
    if (!ready || !map || typeof fetch === 'undefined') return Promise.resolve()
    if (fetched.size > 1500) fetched.clear()
    const jobs: Promise<void>[] = []
    for (const v of views) {
      for (const url of tileUrls(v)) {
        let job = fetched.get(url)
        if (!job) {
          // Read the body so the response is stored; errors are fine (MapLibre retries itself).
          job = fetch(url, { credentials: 'same-origin' })
            .then((r) => r.arrayBuffer())
            .then(
              () => {},
              () => {},
            )
          fetched.set(url, job)
        }
        jobs.push(job)
      }
    }
    return Promise.all(jobs).then(() => {})
  }

  // ---- Driven mode: a visible map + a hidden standby map waiting at the landing ------------
  // MapLibre only starts parsing and drawing the tiles of a view once the camera is there, so
  // a fast drop lands on an empty map. The standby map sits at the landing view in advance,
  // fully drawn, and becomes the visible map the moment the camera lands on that same view.
  let standby: MapLibreMap | null = null
  let standbyReady = false
  /** View each map was last moved to. */
  const viewKey = new WeakMap<MapLibreMap, string>()
  /** View the standby map finished drawing (its last `idle`). */
  let standbyIdleKey = ''
  let landingKey = ''
  /** Landing the maps were already swapped for. */
  let swappedKey = ''

  const normLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180
  const keyOf = (v: LensView) => `${v.lat.toFixed(5)},${normLon(v.lon).toFixed(5)},${v.zoom.toFixed(3)}`

  function jump(m: MapLibreMap, v: LensView) {
    const key = keyOf(v)
    if (viewKey.get(m) === key) return
    viewKey.set(m, key)
    m.jumpTo({ center: [normLon(v.lon), v.lat], zoom: Math.max(0, v.zoom) })
  }

  function swap() {
    if (!map || !standby) return
    const next = standby
    standby = map
    map = next
    map.getContainer().classList.remove('gz-standby')
    standby.getContainer().classList.add('gz-standby')
    standbyIdleKey = ''
  }

  function landingLoaded(): boolean {
    if (!standby || !standbyReady) return true
    return landingKey !== '' && standbyIdleKey === landingKey
  }

  function drive(s: LensDrive) {
    if (!ready || !map) return
    if (s.id !== currentId) setCurrent(s.id)
    if (standby && standbyReady) {
      const next = s.landing ? keyOf(s.landing) : ''
      // Leaving a place we landed on with a swap: the other map came down through the
      // zoomed-out views of this place and still has those tiles, while the visible one only
      // ever drew street level. Both show the same view, so hand back unnoticed before rising.
      if (
        next !== landingKey &&
        landingKey !== '' &&
        landingKey === swappedKey &&
        viewKey.get(standby) === viewKey.get(map)
      ) {
        swap()
        swappedKey = ''
      }
    }
    if (s.view) jump(map, s.view)
    if (standby && standbyReady) {
      landingKey = s.landing ? keyOf(s.landing) : ''
      if (s.landing) jump(standby, s.landing)
      // Landed on the view the standby map has already drawn: show that one instead.
      if (
        s.view &&
        landingKey &&
        landingKey !== swappedKey &&
        keyOf(s.view) === landingKey &&
        standbyIdleKey === landingKey
      ) {
        swappedKey = landingKey
        swap()
      }
    }
    if (s.visible !== shown || s.arrived !== arrived) {
      shown = s.visible
      arrived = s.arrived
      render()
    }
  }

  function sync() {
    if (!ready || !map || ctx.driven) return
    const want = ctx.focusId()
    const globeAt = ctx.arrivedId()
    if (want && shown) {
      // Already visible (or leaving): go straight to the new marker without the globe.
      if (want !== currentId || leaving) {
        leaving = false
        clearTimeout(timer)
        flyIn(want)
      }
    } else if (want && globeAt === want) {
      enter(want)
    } else if (want && want !== prefetchedId) {
      // While the globe is still zooming: point the hidden map at the marker to preload tiles.
      const t = find(want)
      if (t) map.jumpTo({ center: [t.lon, t.lat], zoom: globeZoom(t.lat) })
      prefetchedId = want
    }
    if (!want) {
      prefetchedId = null
      if (shown) leave()
    }
  }

  async function start() {
    if (started || disposed || container.clientWidth === 0) return
    started = true
    try {
      const lib: MapLibreModule = await (options.load ?? (() => import('maplibre-gl')))()
      if (disposed) return
      if (options.workerUrl) lib.setWorkerUrl(options.workerUrl)
      const carto = ctx.dark ? CARTO_STYLE.dark : CARTO_STYLE.light
      const style: string | StyleSpecification =
        options.style ??
        (options.cartoKey ? `${carto}?key=${encodeURIComponent(options.cartoKey)}` : carto)
      const create = (target: HTMLElement) => {
        const n = new lib.Map({
          container: target,
          style,
          center: [0, 0],
          zoom: 2,
          interactive: false,
          attributionControl: false,
          renderWorldCopies: false,
        })
        n.on('style.load', () => addLayers(n))
        return n
      }
      const m = create(container)
      map = m
      m.on('moveend', () => {
        if (ctx.driven) return
        arrived = shown && !leaving && currentId !== null
        render()
      })
      m.once('load', () => {
        ready = true
        refresh()
        sync()
        if (!ctx.driven || disposed) return
        // Second, hidden map for the switch landings (created once the first one is up).
        const target = document.createElement('div')
        target.className = 'gz-lens-map gz-standby'
        container.after(target)
        const s = create(target)
        standby = s
        const onIdle = (which: MapLibreMap) => () => {
          if (which === standby) standbyIdleKey = viewKey.get(which) ?? ''
        }
        s.on('idle', onIdle(s))
        m.on('idle', onIdle(m))
        s.once('load', () => {
          standbyReady = true
          refresh()
        })
      })
    } catch {
      // Offline / blocked: no lens, the globe keeps working.
      started = false
    }
  }

  // Loaded once the page settles so the first hover does not wait for the download.
  let due = false
  const gestures = ['pointerdown', 'keydown', 'wheel'] as const
  const begin = () => {
    for (const g of gestures) document.removeEventListener(g, begin, { capture: true })
    due = true
    void start()
  }
  const delayTimer = ctx.lazy ? 0 : window.setTimeout(begin, options.delay ?? 400)
  if (ctx.lazy) for (const g of gestures) document.addEventListener(g, begin, { capture: true, passive: true })

  return {
    ready: () => ready && !!map,
    tilesLoaded: () => !!map && map.areTilesLoaded(),
    landingLoaded,
    prefetch,
    near: NEAR,
    drive,
    sync,
    refresh,
    resize() {
      // Hidden at first (e.g. `display: none` on small screens): load once it shows up.
      if (due && !started) void start()
    },
    destroy() {
      disposed = true
      clearTimeout(delayTimer)
      for (const g of gestures) document.removeEventListener(g, begin, { capture: true })
      clearTimeout(timer)
      map?.remove()
      map = null
      standby?.remove()
      standby = null
      el.remove()
    },
  }
}
