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
  /** Next stop of the switch: drawn in advance by the back map, which then takes over. */
  next?: { lat: number; lon: number; zoom: number } | null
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
  /** `view` is fully drawn by one of the maps, ready to be shown at once. */
  isDrawn(view: LensView): boolean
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
          urls.push(
            templates[(x + y) % templates.length]
              .replace(/{prefix}/g, (x % 16).toString(16) + (y % 16).toString(16))
              .replace(/{z}/g, String(z))
              .replace(/{x}/g, String(x))
              .replace(/{y}/g, String(ty))
              .replace(/{ratio}/g, ratio > 1 ? '@2x' : ''),
          )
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

  // ---- Driven mode: two maps, ping-pong ----------------------------------------------------
  // MapLibre only parses and draws a view's tiles once the camera is there: jumping 4 zoom
  // levels out at once shows an empty (dark) map until they arrive. So a second, "back" map
  // always waits, fully drawn, at the next stop of the switch, and takes over:
  // - zooming out: as soon as the front runs out of drawn area (0.3 level beyond the view it
  //   last finished drawing). The back, drawn at the wider view ahead, covers every view on
  //   the way (vector tiles overzoom without gaps);
  // - zooming in or panning: on arrival, when both show the same view.
  // The back map sits behind the front (and is nearly transparent) rather than hidden, so the
  // browser keeps presenting its canvas and the takeover never shows a blank frame.
  let standby: MapLibreMap | null = null
  let standbyReady = false
  /** View each map was last moved to. */
  const viewOf = new WeakMap<MapLibreMap, LensView>()
  /** View each map last finished drawing (its last `idle`). */
  const idleOf = new WeakMap<MapLibreMap, LensView>()

  const normLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180
  const keyOf = (v: LensView) => `${v.lat.toFixed(5)},${normLon(v.lon).toFixed(5)},${v.zoom.toFixed(3)}`

  function jump(m: MapLibreMap, v: LensView) {
    const at = viewOf.get(m)
    if (at && keyOf(at) === keyOf(v)) return
    viewOf.set(m, { ...v })
    m.jumpTo({ center: [normLon(v.lon), v.lat], zoom: Math.max(0, v.zoom) })
  }

  /** `m` has finished drawing the view it is at. */
  function drawn(m: MapLibreMap): boolean {
    const at = viewOf.get(m)
    const idle = idleOf.get(m)
    return !!at && !!idle && keyOf(at) === keyOf(idle)
  }

  function swap() {
    if (!map || !standby) return
    const next = standby
    standby = map
    map = next
    map.getContainer().classList.remove('gz-standby')
    standby.getContainer().classList.add('gz-standby')
    map.triggerRepaint()
  }

  /** Is `v` fully drawn by one of the maps (ready to be shown at once)? */
  function isDrawn(v: LensView): boolean {
    if (!standby || !standbyReady || !map) return true
    const k = keyOf(v)
    return [map, standby].some((m) => drawn(m) && keyOf(viewOf.get(m)!) === k)
  }

  function drive(s: LensDrive) {
    if (!ready || !map) return
    if (s.id !== currentId) setCurrent(s.id)
    const cur = s.view
    if (cur && standby && standbyReady && drawn(standby)) {
      const back = viewOf.get(standby)!
      const front = idleOf.get(map)
      const span = 360 / 2 ** cur.zoom
      const near = Math.abs(back.lat - cur.lat) < span * 0.25 && Math.abs(normLon(back.lon - cur.lon)) < span * 0.25
      const arrived = keyOf(back) === keyOf(cur)
      const outOfFront = !front || cur.zoom < front.zoom - 0.3
      if (arrived || (near && outOfFront && back.zoom <= cur.zoom + 0.05)) swap()
    }
    if (cur) jump(map, cur)
    if (s.next && standby && standbyReady) jump(standby, s.next)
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
        // Second ("back") map for the switch stops (created once the first one is up).
        container.classList.add('gz-front')
        const target = document.createElement('div')
        target.className = 'gz-lens-map gz-standby'
        container.after(target)
        const s = create(target)
        standby = s
        // Remember the view each map has fully drawn.
        const onIdle = (which: MapLibreMap) => () => {
          const at = viewOf.get(which)
          if (at) idleOf.set(which, at)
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
  const delayTimer = window.setTimeout(() => {
    due = true
    void start()
  }, options.delay ?? 400)

  return {
    ready: () => ready && !!map,
    tilesLoaded: () => !!map && map.areTilesLoaded(),
    isDrawn,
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
      clearTimeout(timer)
      map?.remove()
      map = null
      standby?.remove()
      standby = null
      el.remove()
    },
  }
}
