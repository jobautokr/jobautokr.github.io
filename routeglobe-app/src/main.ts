import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';

import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Capacitor } from '@capacitor/core';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

import {
  DEFAULT_SETTINGS,
  PALETTE,
  SPACE_PRESETS,
  TRANSPORTS,
  TRANSPORT_ORDER,
  uid,
  type AspectId,
  type CameraMode,
  type DistanceMode,
  type LabelMode,
  type MapStyleId,
  type MusicTrack,
  type RouteData,
  type Segment,
  type Settings,
  type Stop,
  type TransportId,
  type Trip,
  type TripStore,
  type Widget,
} from './types';
import { drawSpace, buildStyle, MAP_STYLES, getStyleDef } from './mapstyles';
import { uiSvg, transportSvg } from './icons';
import { formatNumber, flagEmoji, kmToDisplay, haversineKm } from './geo';
import { searchPlaces, reverseGeocode, preloadFlags, type PlaceResult } from './api';
import {
  buildLegs,
  buildTimeline,
  resolveRouting,
  stateAt,
  idleState,
  traveledCoords,
  cameraTargetFor,
  overviewCamera,
  type Timeline,
  type PlayState,
  type CamTarget,
} from './route';
import { drawOverlay, preloadVehicleIcons, type Projected, type OverlayEnv } from './overlay';
import {
  parseRouteText,
  parseGoogleMapsLinks,
  parseGpx,
  parseKml,
  parseGeoJson,
  extractPhotoStops,
  readFileText,
  fileToThumbDataUrl,
  type ParsedImport,
} from './importers';
import { musicEngine } from './synth';

// ---------------- DOM refs ----------------
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const stageWrap = $('#stage-wrap');
const stage = $('#stage');
const mapDiv = $('#map');
const spaceCanvas = $('#space-canvas') as HTMLCanvasElement;
const overlayCanvas = $('#overlay-canvas') as HTMLCanvasElement;
const topbar = $('#topbar');
const tripTitleInput = $('#trip-title') as HTMLInputElement;
const searchPanel = $('#search-panel');
const searchInput = $('#search-input') as HTMLInputElement;
const searchResults = $('#search-results');
const fabs = $('#fabs');
const playFab = $('#btn-play') as HTMLButtonElement;
const fsFab = $('#btn-fs') as HTMLButtonElement;
const recFab = $('#btn-record') as HTMLButtonElement;
const timelineBar = $('#timeline-bar');
const scrubber = $('#scrubber') as HTMLInputElement;
const legCaption = $('#leg-caption');
const timelineTime = $('#timeline-time');
const dock = $('#dock');
const sheet = $('#sheet');
const sheetTitle = $('#sheet-title');
const sheetBody = $('#sheet-body');
const presentBar = $('#present-bar');
const presentScrubber = $('#present-scrubber') as HTMLInputElement;
const presentTime = $('#present-time');
const recBadge = $('#rec-badge');
const recTimeEl = $('#rec-time');
const toastEl = $('#toast');
const modalRoot = $('#modal-root');
const modalCard = $('#modal-card');
const fileInput = $('#file-input') as HTMLInputElement;

// ---------------- constants ----------------
const STORAGE_KEY = 'routeglobe.trips.v1';
const TAB_TITLES: Record<string, string> = {
  route: '경로',
  style: '스타일',
  camera: '카메라 · 타이밍',
  widgets: '위젯 · 음악',
  export: '내보내기',
};

// ---------------- state ----------------
let store: TripStore;
let trip: Trip;
let data: RouteData;
let countriesGeo: any = { type: 'FeatureCollection', features: [] };

let map: maplibregl.Map;
let layersReady = false;
let currentMapStyle: MapStyleId = 'satellite';

let timeline: Timeline;
let currentState: PlayState;
let previewIdle = true;
let playing = false;
let curT = 0;
let camState: CamTarget | null = null;
let lastFrameTs = 0;
let rafId = 0;
let clockSec = 0;
let lastReachedKey = '';
let lastTrailCount = 0;

let overlayDpr = 1;
let overlayCssW = 0;
let overlayCssH = 0;
let redrawQueued = false;

let activeTab: string | null = null;
let tapMode: false | 'add' | 'draw' = false;
let pendingWidget: Partial<Widget> | null = null;
let placingStopFor: null | ((lat: number, lon: number) => void) = null;

let undoStack: string[] = [];
let saveTimer = 0;
let toastTimer = 0;

let presenting = false;
let presentBarTimer = 0;

// recording
let recording = false;
let recRafId = 0;
let recRef: any = null;
let recChunks: Blob[] = [];
let recMime = 'video/webm';
let recStart = 0;
let recOutW = 0;
let recOutH = 0;
let recOutCanvas: HTMLCanvasElement | null = null;

// search
let searchAbort: AbortController | null = null;
let searchTimer = 0;
let searchItems: PlaceResult[] = [];

// ---------------- helpers ----------------
function esc(s: string): string {
  return (s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const nextFrames = (n = 2) => new Promise<void>((res) => {
  let k = n;
  const step = () => {
    if (--k <= 0) res();
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});

function showToast(msg: string, ms = 2800): void {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  toastEl.classList.remove('show');
  void toastEl.offsetWidth;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove('show');
    setTimeout(() => (toastEl.hidden = true), 220);
  }, ms);
}

function stamp(): string {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------------- demo / store ----------------
function demoRouteData(): RouteData {
  const defs: [string, number, number, string, string][] = [
    ['서울', 37.5665, 126.978, 'KR', '대한민국'],
    ['도쿄', 35.6764, 139.65, 'JP', '일본'],
    ['홍콩', 22.3193, 114.1694, 'HK', '홍콩'],
    ['싱가포르', 1.3521, 103.8198, 'SG', '싱가포르'],
    ['두바이', 25.2048, 55.2708, 'AE', '아랍에미리트'],
    ['파리', 48.8566, 2.3522, 'FR', '프랑스'],
    ['런던', 51.5074, -0.1278, 'GB', '영국'],
    ['뉴욕', 40.7128, -74.006, 'US', '미국'],
    ['로스앤젤레스', 34.0522, -118.2437, 'US', '미국'],
    ['오클랜드', -36.8485, 174.7633, 'NZ', '뉴질랜드'],
  ];
  const stops: Stop[] = defs.map(([name, lat, lon, cc, country]) => ({
    id: uid(), name, lat, lon, country, countryCode: cc, pause: 0.9,
  }));
  const transports: TransportId[] = ['plane', 'plane', 'plane', 'plane', 'plane', 'train', 'plane', 'camper', 'plane'];
  const segments: Segment[] = transports.map((t, i) => ({ transport: t, color: PALETTE[i % PALETTE.length] }));
  return {
    stops,
    segments,
    widgets: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}

function emptyData(): RouteData {
  return { stops: [], segments: [], widgets: [], settings: { ...DEFAULT_SETTINGS } };
}

function initStore(): void {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw) as TripStore;
      if (s && Array.isArray(s.trips) && s.trips.length) store = s;
    }
  } catch {
    /* ignore */
  }
  if (!store) {
    const t: Trip = { id: uid(), name: '서울 → 오클랜드', updatedAt: Date.now(), data: demoRouteData() };
    store = { activeId: t.id, trips: [t] };
  }
  trip = store.trips.find((t) => t.id === store.activeId) || store.trips[0];
  store.activeId = trip.id;
  trip.data.settings = { ...DEFAULT_SETTINGS, ...(trip.data.settings || {}) };
  if (!Array.isArray(trip.data.segments)) trip.data.segments = [];
  if (!Array.isArray(trip.data.widgets)) trip.data.widgets = [];
  data = trip.data;
}

function saveStore(immediate = false): void {
  clearTimeout(saveTimer);
  const doSave = () => {
    try {
      trip.updatedAt = Date.now();
      trip.data = data;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      showToast('저장 공간이 부족해요 — 사진 수를 줄이거나 여행을 정리해 주세요');
    }
  };
  if (immediate) doSave();
  else saveTimer = window.setTimeout(doSave, 350);
}

// ---------------- undo ----------------
function pushUndo(): void {
  try {
    undoStack.push(JSON.stringify({ stops: data.stops, segments: data.segments, widgets: data.widgets, settings: data.settings }));
    if (undoStack.length > 30) undoStack.shift();
  } catch {
    /* ignore */
  }
  updateUndoUI();
}

function updateUndoUI(): void {
  const b = $('#btn-undo') as HTMLButtonElement;
  b.disabled = undoStack.length === 0;
}

function undo(): void {
  const raw = undoStack.pop();
  if (!raw) return;
  try {
    const prev = JSON.parse(raw);
    data.stops = prev.stops || [];
    data.segments = prev.segments || [];
    data.widgets = prev.widgets || [];
    data.settings = { ...DEFAULT_SETTINGS, ...(prev.settings || {}) };
  } catch {
    return;
  }
  afterStateSwap();
  refreshAll({ resolve: true });
  if (activeTab) renderSheet();
  updateUndoUI();
  showToast('되돌렸어요');
}

function afterStateSwap(): void {
  document.body.dataset.aspect = data.settings.aspect;
  tripTitleInput.value = trip.name;
  if (layersReady && currentMapStyle !== data.settings.mapStyle) applyMapStyle();
  redrawSpace();
}

// ---------------- map ----------------
function initMap(): void {
  currentMapStyle = data.settings.mapStyle;
  map = new maplibregl.Map({
    container: mapDiv,
    style: buildStyle(currentMapStyle),
    center: [127, 36],
    zoom: 2.1,
    pitch: 0,
    bearing: 0,
    attributionControl: false,
    fadeDuration: 0,
    maxZoom: 18,
    minZoom: 0.05,
    maxPitch: 70,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: true,
    canvasContextAttributes: {
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    } as any,
  } as any);

  map.on('style.load', () => {
    installLayers();
    if (!playing) {
      if (previewIdle) applyIdle();
      else drawOverlayNow(currentState);
    }
  });

  map.on('click', (e) => {
    if (presenting) return;
    handleMapClick(e.lngLat.lat, ((e.lngLat.lng + 540) % 360) - 180);
  });

  map.on('error', (e) => {
    // tile errors are common offline; keep console clean of our own noise
    void e;
  });
}

function addSourceIfMissing(id: string, spec: any): void {
  if (!map.getSource(id)) map.addSource(id, spec);
}

function installLayers(): void {
  if (!map.getStyle()) return;
  addSourceIfMissing('countries', { type: 'geojson', data: countriesGeo });
  addSourceIfMissing('route', { type: 'geojson', data: emptyFC() });
  addSourceIfMissing('trail', { type: 'geojson', data: emptyFC() });
  addSourceIfMissing('stops', { type: 'geojson', data: emptyFC() });

  const accent = data.settings.accent || '#3ecf8e';
  const add = (layer: any) => {
    if (!map.getLayer(layer.id)) {
      try {
        map.addLayer(layer);
      } catch {
        /* ignore */
      }
    }
  };

  add({
    id: 'country-fill', type: 'fill', source: 'countries',
    paint: { 'fill-color': accent, 'fill-opacity': 0.16 },
    filter: ['==', ['get', 'i'], '__none__'],
  });
  add({
    id: 'country-outline', type: 'line', source: 'countries',
    layout: { 'line-join': 'round' },
    paint: { 'line-color': accent, 'line-width': 1.6, 'line-opacity': 0.85 },
    filter: ['==', ['get', 'i'], '__none__'],
  });
  add({
    id: 'country-borders', type: 'line', source: 'countries',
    layout: { 'line-join': 'round', visibility: 'none' },
    paint: { 'line-color': '#ffffff', 'line-width': 0.8, 'line-opacity': 0.25 },
  });
  add({
    id: 'route-glow', type: 'line', source: 'route',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['+', ['*', ['get', 'w'], 3.2], 6],
      'line-blur': 5,
      'line-opacity': 0.55,
    },
  });
  add({
    id: 'route-line', type: 'line', source: 'route',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['get', 'w'],
      'line-opacity': 0.97,
    },
  });
  add({
    id: 'route-core', type: 'line', source: 'route',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#ffffff',
      'line-width': ['*', ['get', 'w'], 0.34],
      'line-opacity': 0.8,
      'line-blur': 0.3,
    },
  });
  add({
    id: 'trail', type: 'line', source: 'trail',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': 2.4, 'line-opacity': 0.34, 'line-blur': 3 },
  });
  add({
    id: 'stops-glow', type: 'circle', source: 'stops',
    paint: { 'circle-radius': 11, 'circle-color': '#ffffff', 'circle-opacity': 0.22, 'circle-blur': 1 },
  });
  add({
    id: 'stops-dot', type: 'circle', source: 'stops',
    paint: {
      'circle-radius': 4.2,
      'circle-color': '#ffffff',
      'circle-stroke-color': 'rgba(0,0,0,0.35)',
      'circle-stroke-width': 0.6,
    },
  });

  layersReady = true;
  applyMapStyleProps();
  updateMapData();
  updateDynamicMap(currentState);
}

function emptyFC(): any {
  return { type: 'FeatureCollection', features: [] };
}

function applyMapStyleProps(): void {
  if (!layersReady) return;
  const s = data.settings;
  try {
    map.setPaintProperty('country-fill', 'fill-color', s.accent);
    map.setPaintProperty('country-outline', 'line-color', s.accent);
    map.setLayoutProperty('country-borders', 'visibility', s.showBorders ? 'visible' : 'none');
    map.setLayoutProperty('country-fill', 'visibility', s.showHighlight ? 'visible' : 'none');
    map.setLayoutProperty('country-outline', 'visibility', s.showHighlight ? 'visible' : 'none');
  } catch {
    /* ignore */
  }
}

function applyMapStyle(): void {
  currentMapStyle = data.settings.mapStyle;
  layersReady = false;
  const st = currentState;
  map.setStyle(buildStyle(currentMapStyle) as any);
  // style.load handler will re-install layers, sources & dynamic state
  setTimeout(() => {
    if (!layersReady && map.isStyleLoaded()) {
      installLayers();
      if (!playing) {
        if (previewIdle) applyIdle();
        else drawOverlayNow(st);
      }
    }
  }, 800);
}

function updateMapData(): void {
  if (!layersReady || !timeline) return;
  try {
    const routeSrc = map.getSource('route') as GeoJSONSource | undefined;
    if (routeSrc) {
      const feats = timeline.legs
        .filter((l) => l.transport !== 'invisible')
        .map((l) => ({
          type: 'Feature',
          properties: { color: l.color, w: l.width },
          geometry: { type: 'LineString', coordinates: l.path },
        }));
      routeSrc.setData({ type: 'FeatureCollection', features: feats } as any);
    }
    const stopsSrc = map.getSource('stops') as GeoJSONSource | undefined;
    if (stopsSrc) {
      stopsSrc.setData({
        type: 'FeatureCollection',
        features: data.stops.map((st) => ({
          type: 'Feature',
          properties: { idx: 0 },
          geometry: { type: 'Point', coordinates: [st.lon, st.lat] },
        })),
      } as any);
    }
    applyMapStyleProps();
  } catch {
    /* ignore */
  }
}

function updateDynamicMap(st: PlayState): void {
  if (!layersReady || !timeline) return;
  try {
    // country highlight for reached stops
    const reached = st.phase === 'idle' ? data.stops.length : st.reachedCount;
    const codes: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < Math.min(reached, data.stops.length); i++) {
      const c = (data.stops[i].countryCode || '').toUpperCase();
      if (c.length === 2 && !seen.has(c)) {
        seen.add(c);
        codes.push(c);
      }
    }
    const key = codes.join(',');
    if (key !== lastReachedKey) {
      lastReachedKey = key;
      const filter: any = codes.length ? ['in', ['get', 'i'], ['literal', codes]] : ['==', ['get', 'i'], '__none__'];
      if (map.getLayer('country-fill')) map.setFilter('country-fill', filter);
      if (map.getLayer('country-outline')) map.setFilter('country-outline', filter);
    }
    // comet trail
    const trailSrc = map.getSource('trail') as GeoJSONSource | undefined;
    if (trailSrc) {
      const coords = traveledCoords(st, timeline);
      if (coords.length >= 2) {
        trailSrc.setData({
          type: 'FeatureCollection',
          features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }],
        } as any);
        lastTrailCount = coords.length;
      } else if (lastTrailCount > 0) {
        lastTrailCount = 0;
        trailSrc.setData(emptyFC() as any);
      }
    }
  } catch {
    /* ignore */
  }
}

function isOccluded(lon: number, lat: number): boolean {
  const zoom = map.getZoom();
  if (zoom >= 3.6) return false;
  const c = map.getCenter();
  const toR = Math.PI / 180;
  const dLat = (lat - c.lat) * toR;
  const dLon = (lon - c.lng) * toR;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(c.lat * toR) * Math.cos(lat * toR) * Math.sin(dLon / 2) ** 2;
  const ang = 2 * Math.asin(Math.min(1, Math.sqrt(a))) / toR;
  const pitch = map.getPitch();
  // visible cap of the globe shrinks a bit as you zoom in and tilt
  const cap = 88 - 14 * clamp((zoom - 0.7) / 2.9, 0, 1) - pitch * 0.4;
  return ang > cap;
}

function projectPoint(lon: number, lat: number): Projected {
  const p = map.project([lon, lat]);
  return { x: p.x, y: p.y, occluded: isOccluded(lon, lat) };
}

// ---------------- route runtime / player ----------------
function refreshAll(opts: { resolve?: boolean } = {}): void {
  const legs = buildLegs(data.stops, data.segments, data.settings);
  timeline = buildTimeline(legs, data.stops, data.settings);
  if (!currentState) currentState = idleState(timeline);
  updateMapData();
  preloadFlags(data.stops.map((s) => s.countryCode), () => scheduleOverlayRedraw());
  if (data.stops.length) {
    // make sure segments array matches
    while (data.segments.length < data.stops.length - 1) {
      data.segments.push({ transport: 'plane', color: PALETTE[data.segments.length % PALETTE.length] });
    }
    if (data.segments.length > data.stops.length - 1) data.segments.length = Math.max(0, data.stops.length - 1);
  }
  if (playing) {
    curT = Math.min(curT, timeline.total);
    renderAt(curT, 0.016, true);
  } else if (previewIdle) {
    applyIdle();
  } else {
    curT = Math.min(curT, timeline.total);
    renderAt(curT, null, true);
  }
  if (opts.resolve) {
    const currentLegs = timeline.legs;
    resolveRouting(currentLegs).then((changed) => {
      if (changed) {
        const legs2 = buildLegs(data.stops, data.segments, data.settings);
        timeline = buildTimeline(legs2, data.stops, data.settings);
        updateMapData();
        if (playing) renderAt(Math.min(curT, timeline.total), 0.016, true);
        else if (previewIdle) applyIdle();
        else renderAt(Math.min(curT, timeline.total), null, true);
      }
    });
  }
}

function applyIdle(): void {
  previewIdle = true;
  currentState = idleState(timeline);
  updateDynamicMap(currentState);
  if (layersReady) {
    const W = stage.clientWidth || 1;
    const H = stage.clientHeight || 1;
    const ov = overviewCamera(data.stops, data.settings, W, H);
    camState = { lon: ov.center[0], lat: ov.center[1], zoom: ov.zoom, pitch: 0, bearing: 0 };
    try {
      map.jumpTo({ center: [camState.lon, camState.lat], zoom: camState.zoom, pitch: 0, bearing: 0 });
    } catch {
      /* ignore */
    }
  }
  drawOverlayNow(currentState);
  updateTimelineUI(currentState);
  ensureIdleTicker();
}

function updateCamera(st: PlayState, dt: number | null): void {
  const W = stage.clientWidth || 1;
  const H = stage.clientHeight || 1;
  const target = cameraTargetFor(st, timeline, data.settings, W, H);
  if (dt == null || dt <= 0 || !camState) {
    camState = { ...target };
  } else {
    const kC = 1 - Math.exp(-Math.min(0.1, dt) * 7);
    const kZ = 1 - Math.exp(-Math.min(0.1, dt) * 3.2);
    const kP = 1 - Math.exp(-Math.min(0.1, dt) * 4.0);
    const kB = 1 - Math.exp(-Math.min(0.1, dt) * 3.4);
    let dLon = target.lon - camState.lon;
    dLon = ((((dLon + 180) % 360) + 360) % 360) - 180;
    camState.lon += dLon * kC;
    camState.lat += (target.lat - camState.lat) * kC;
    camState.zoom += (target.zoom - camState.zoom) * kZ;
    camState.pitch += (target.pitch - camState.pitch) * kP;
    let dB = target.bearing - camState.bearing;
    dB = ((((dB + 180) % 360) + 360) % 360) - 180;
    camState.bearing += dB * kB;
  }
  try {
    map.jumpTo({
      center: [camState.lon, camState.lat],
      zoom: clamp(camState.zoom, 0.05, 16),
      pitch: clamp(camState.pitch, 0, 65),
      bearing: camState.bearing,
    });
  } catch {
    /* ignore */
  }
}

function renderAt(t: number, dt: number | null, driveCamera: boolean): void {
  const st = stateAt(t, timeline);
  currentState = st;
  updateDynamicMap(st);
  if (driveCamera) updateCamera(st, dt);
  drawOverlayNow(st);
  updateTimelineUI(st);
}

function updateTimelineUI(st: PlayState): void {
  const total = timeline.total || 1;
  const p = clamp(st.t / total, 0, 1);
  if (document.activeElement !== scrubber) scrubber.value = String(Math.round(p * 1000));
  if (document.activeElement !== presentScrubber) presentScrubber.value = String(Math.round(p * 1000));
  let cap = '경로 미리보기';
  if (st.phase === 'intro') cap = `인트로 · ${data.stops[0]?.name || ''}`;
  else if (st.phase === 'travel') {
    const leg = timeline.legs[st.legIndex];
    if (leg) cap = `${leg.a.name} → ${leg.b.name} · ${TRANSPORTS[leg.transport].label} ${formatNumber(kmToDisplay(leg.km, data.settings.distanceMode === 'mi' ? 'mi' : 'km'))} ${data.settings.distanceMode === 'mi' ? 'mi' : 'km'}`;
  } else if (st.phase === 'pause') {
    const s = data.stops[st.currentStop];
    cap = s ? `${s.name} 도착${s.country ? ' · ' + s.country : ''}` : '도착';
  } else if (st.phase === 'outro') {
    const unit = data.settings.distanceMode === 'mi' ? 'mi' : 'km';
    cap = `완주! ${formatNumber(kmToDisplay(st.totalKm, unit))} ${unit}`;
  } else if (st.phase === 'idle') {
    const unit = data.settings.distanceMode === 'mi' ? 'mi' : 'km';
    cap = data.stops.length
      ? `전체 경로 · ${data.stops.length}개 장소 · ${formatNumber(kmToDisplay(st.totalKm, unit))} ${unit}`
      : '장소를 추가해 경로를 만드세요';
  }
  legCaption.textContent = cap;
  const timeTxt = `${st.t.toFixed(1)}s / ${timeline.total.toFixed(1)}s`;
  timelineTime.textContent = st.phase === 'idle' ? '' : timeTxt;
  presentTime.textContent = st.phase === 'idle' ? '' : timeTxt;
}

function updatePlayUI(): void {
  playFab.innerHTML = uiSvg(playing ? 'pause' : !previewIdle && curT >= timeline.total - 0.01 ? 'replay' : 'play', 28);
  const pp = $('#present-play');
  if (pp) pp.innerHTML = uiSvg(playing ? 'pause' : 'play', 22);
  recFab.classList.toggle('recording', recording);
  recFab.innerHTML = uiSvg(recording ? 'stop' : 'record', 18);
}

function startPlay(fromStart = true): void {
  if (!timeline.legs.length) {
    showToast('장소를 2개 이상 추가해 경로를 만들어 주세요');
    return;
  }
  if (fromStart || (!previewIdle && curT >= timeline.total - 0.01)) curT = 0;
  previewIdle = false;
  playing = true;
  camState = null;
  lastFrameTs = 0;
  updatePlayUI();
  if (data.settings.musicTrack !== 'off') void musicEngine.start(data.settings.musicTrack, data.settings.musicVolume);
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(frame);
  if (presenting) {
    presentBar.classList.add('hidden-bar');
  }
}

function pausePlay(): void {
  playing = false;
  cancelAnimationFrame(rafId);
  musicEngine.stop();
  updatePlayUI();
  if (presenting) showPresentBarTemporarily();
}

function resetPlay(): void {
  playing = false;
  cancelAnimationFrame(rafId);
  musicEngine.stop();
  curT = 0;
  camState = null;
  updatePlayUI();
  applyIdle();
}

function frame(ts: number): void {
  if (!playing) return;
  const dt = lastFrameTs ? Math.min(0.1, (ts - lastFrameTs) / 1000) : 0.016;
  lastFrameTs = ts;
  curT += dt;
  if (curT >= timeline.total) {
    curT = timeline.total;
    renderAt(curT, dt, true);
    playing = false;
    musicEngine.stop();
    updatePlayUI();
    if (recording) {
      finishRecording();
    } else {
      onPlayEnd();
    }
    return;
  }
  renderAt(curT, dt, true);
  rafId = requestAnimationFrame(frame);
}

function onPlayEnd(): void {
  if (presenting) showPresentBarTemporarily();
  if (activeTab === 'export' && !sheet.hidden) renderSheet();
}

function seekTo(t: number, snap = true): void {
  curT = clamp(t, 0, timeline.total);
  previewIdle = false;
  renderAt(curT, snap ? null : 0.016, true);
}

// ---------------- overlay drawing ----------------
function makeEnv(W: number, H: number, st: PlayState): OverlayEnv {
  return {
    W,
    H,
    state: st,
    tl: timeline,
    settings: data.settings,
    widgets: data.widgets,
    project: projectPoint,
    clock: clockSec,
    flagVersion: 0,
    requestRedraw: scheduleOverlayRedraw,
  };
}

function resizeStageCanvases(): void {
  const W = Math.max(1, stage.clientWidth);
  const H = Math.max(1, stage.clientHeight);
  overlayCssW = W;
  overlayCssH = H;
  overlayDpr = Math.min(2, window.devicePixelRatio || 1);
  const sw = Math.round(W * overlayDpr);
  const sh = Math.round(H * overlayDpr);
  if (spaceCanvas.width !== sw || spaceCanvas.height !== sh) {
    spaceCanvas.width = sw;
    spaceCanvas.height = sh;
  }
  if (overlayCanvas.width !== sw || overlayCanvas.height !== sh) {
    overlayCanvas.width = sw;
    overlayCanvas.height = sh;
  }
  redrawSpace();
}

function redrawSpace(): void {
  const ctx = spaceCanvas.getContext('2d');
  if (!ctx) return;
  drawSpace(ctx, spaceCanvas.width, spaceCanvas.height, data.settings);
}

function drawOverlayNow(st: PlayState): void {
  if (!overlayCssW || !overlayCssH) resizeStageCanvases();
  const ctx = overlayCanvas.getContext('2d');
  if (!ctx) return;
  clockSec = performance.now() / 1000;
  ctx.setTransform(overlayDpr, 0, 0, overlayDpr, 0, 0);
  ctx.clearRect(0, 0, overlayCssW, overlayCssH);
  drawOverlay(ctx, makeEnv(overlayCssW, overlayCssH, st));
}

function scheduleOverlayRedraw(): void {
  if (redrawQueued) return;
  redrawQueued = true;
  requestAnimationFrame(() => {
    redrawQueued = false;
    if (!recording) drawOverlayNow(currentState || idleState(timeline));
  });
}

let idleRafId = 0;
let lastIdleDraw = 0;
function ensureIdleTicker(): void {
  cancelAnimationFrame(idleRafId);
  idleRafId = 0;
  const hasBeacon = data.widgets.some((w) => w.type === 'beacon');
  if (!hasBeacon || playing || !previewIdle) return;
  const tick = (ts: number) => {
    if (playing || !previewIdle) {
      idleRafId = 0;
      return;
    }
    if (ts - lastIdleDraw > 33) {
      lastIdleDraw = ts;
      drawOverlayNow(currentState);
    }
    idleRafId = requestAnimationFrame(tick);
  };
  idleRafId = requestAnimationFrame(tick);
}

// ---------------- mutations ----------------
function mutate(fn: () => void, opts: { resolve?: boolean; rerender?: boolean; toastMsg?: string } = {}): void {
  pushUndo();
  fn();
  saveStore();
  refreshAll({ resolve: opts.resolve ?? true });
  ensureIdleTicker();
  if (opts.rerender !== false && activeTab) renderSheet();
  if (opts.toastMsg) showToast(opts.toastMsg);
}

function addStopObject(stop: Stop, segment?: Partial<Segment>): void {
  const needSeg = data.stops.length >= 1;
  data.stops.push(stop);
  if (needSeg) {
    data.segments.push({
      transport: segment?.transport || 'plane',
      color: segment?.color || PALETTE[(data.segments.length) % PALETTE.length],
      customPath: segment?.customPath || null,
      ...segment,
    });
  }
}

function addPlaceResult(r: PlaceResult): void {
  mutate(() => {
    addStopObject({
      id: uid(),
      name: r.name,
      lat: r.lat,
      lon: r.lon,
      country: r.country || '',
      countryCode: r.countryCode,
      pause: 0.9,
    });
  }, { rerender: false });
  try {
    map.flyTo({ center: [r.lon, r.lat], zoom: Math.max(map.getZoom(), 4.2), duration: 1100, essential: true });
  } catch {
    /* ignore */
  }
  showToast(`${r.name} 추가됨`);
  if (activeTab === 'route') renderSheet();
}

// ---------------- map click: add stop / draw / widget placement ----------------
function handleMapClick(lat: number, lon: number): void {
  if (placingStopFor) {
    const cb = placingStopFor;
    placingStopFor = null;
    mapDiv.classList.remove('tapping');
    cb(lat, lon);
    return;
  }
  if (pendingWidget) {
    const pw = pendingWidget;
    pendingWidget = null;
    mapDiv.classList.remove('tapping');
    const w: Widget = {
      id: uid(),
      type: (pw.type || 'caption') as Widget['type'],
      lat,
      lon,
      text: pw.text,
      emoji: pw.emoji,
      photo: pw.photo,
      color: pw.color,
    };
    mutate(() => {
      data.widgets.push(w);
    }, { resolve: false, toastMsg: '위젯을 추가했어요' });
    return;
  }
  if (tapMode || pendingWidget === null) {
    if (!tapMode) return;
    const tempId = uid();
    mutate(() => {
      addStopObject({
        id: tempId,
        name: tapMode === 'draw' ? `지점 ${data.stops.length + 1}` : '불러오는 중…',
        lat,
        lon,
        pause: 0.9,
      });
    }, { resolve: true, rerender: false });
    if (activeTab === 'route') renderSheet();
    if (tapMode !== 'draw') {
      reverseGeocode(lat, lon).then((rv) => {
        const st = data.stops.find((s) => s.id === tempId);
        if (!st) return;
        st.name = rv.name;
        st.country = rv.country;
        st.countryCode = rv.countryCode;
        refreshAll({ resolve: true });
        if (activeTab === 'route') renderSheet();
      });
    }
  }
}

// ---------------- search panel ----------------
function openSearch(): void {
  searchPanel.hidden = false;
  setTimeout(() => searchInput.focus(), 40);
}

function closeSearch(): void {
  searchPanel.hidden = true;
  searchResults.innerHTML = '';
}

function doSearch(q: string): void {
  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  const query = q.trim();
  if (!query) {
    searchResults.innerHTML = '';
    return;
  }
  searchResults.innerHTML = `<div class="search-hint">검색 중…</div>`;
  searchPlaces(query, searchAbort.signal)
    .then((res) => {
      searchItems = res;
      if (!res.length) {
        searchResults.innerHTML = `<div class="search-hint">검색 결과가 없어요</div>`;
        return;
      }
      searchResults.innerHTML = res
        .map((r, i) => {
          const flag = r.countryCode ? `<span class="res-flag">${flagEmoji(r.countryCode)}</span>` : `<span class="res-flag">${uiSvg('pin', 15)}</span>`;
          return `<button class="search-item" data-idx="${i}">${flag}<span class="res-main"><span class="res-name">${esc(r.name)}</span><span class="res-label">${esc(r.label)}</span></span><span class="res-add">${uiSvg('plus', 18)}</span></button>`;
        })
        .join('');
    })
    .catch((e) => {
      if ((e as any)?.name === 'AbortError') return;
      searchResults.innerHTML = `<div class="search-hint">검색 실패 — 네트워크를 확인해 주세요</div>`;
    });
}

// ---------------- file picking ----------------
function pickFiles(accept: string, multiple: boolean, onFiles: (files: File[]) => void): void {
  fileInput.value = '';
  fileInput.accept = accept;
  fileInput.multiple = multiple;
  const handler = () => {
    const files = Array.from(fileInput.files || []);
    fileInput.removeEventListener('change', handler);
    if (files.length) onFiles(files);
  };
  fileInput.addEventListener('change', handler);
  fileInput.click();
}

// ---------------- imports ----------------
async function importPhotos(files: File[]): Promise<void> {
  showToast('사진에서 GPS 위치를 찾는 중…', 60000);
  const { located, skipped } = await extractPhotoStops(files, (d, t) => {
    showToast(`사진 분석 중 ${d}/${t}…`, 60000);
  });
  if (!located.length) {
    showToast('GPS 정보가 있는 사진이 없어요 (카메라 사진의 EXIF 위치 정보 필요)', 3600);
    return;
  }
  pushUndo();
  const newStopIds: { id: string; lat: number; lon: number }[] = [];
  for (const p of located) {
    const id = uid();
    addStopObject({
      id,
      name: '사진 지점',
      lat: p.lat,
      lon: p.lon,
      pause: 0.9,
      photos: p.thumb ? [p.thumb] : [],
    });
    newStopIds.push({ id, lat: p.lat, lon: p.lon });
  }
  saveStore();
  refreshAll({ resolve: true });
  if (activeTab) renderSheet();
  showToast(`사진 ${located.length}장에서 GPS 위치 추가 중…`, 60000);
  for (const ns of newStopIds) {
    try {
      const rv = await reverseGeocode(ns.lat, ns.lon);
      const st = data.stops.find((s) => s.id === ns.id);
      if (st) {
        st.name = rv.name;
        st.country = rv.country;
        st.countryCode = rv.countryCode;
      }
    } catch {
      /* ignore */
    }
  }
  saveStore();
  refreshAll({ resolve: false });
  if (activeTab) renderSheet();
  showToast(`사진 ${located.length}장에서 GPS 위치 ${located.length}곳 추가${skipped ? ` (GPS 없는 ${skipped}장 제외)` : ''}`);
}

async function importTrackFile(file: File): Promise<void> {
  const text = await readFileText(file);
  const low = file.name.toLowerCase();
  let parsed: ParsedImport | null = null;
  try {
    if (low.endsWith('.gpx') || text.includes('<gpx')) parsed = parseGpx(text);
    else if (low.endsWith('.kml') || text.includes('<kml')) parsed = parseKml(text);
    else if (low.endsWith('.geojson') || low.endsWith('.json') || text.trim().startsWith('{')) parsed = parseGeoJson(text);
    else if (text.includes('<trkpt')) parsed = parseGpx(text);
    else if (text.includes('<Placemark')) parsed = parseKml(text);
  } catch {
    parsed = null;
  }
  if (!parsed || (!parsed.waypoints.length && !parsed.tracks.length)) {
    showToast('파일에서 경로나 장소를 찾지 못했어요');
    return;
  }
  pushUndo();
  const outStops: Stop[] = [];
  const outSegs: Segment[] = [];
  let colIdx = 0;
  const pushStop = (st: Stop, seg?: Partial<Segment>) => {
    if (outStops.length) {
      outSegs.push({
        transport: seg?.transport || 'plane',
        color: seg?.color || PALETTE[colIdx++ % PALETTE.length],
        customPath: seg?.customPath || null,
      });
    }
    outStops.push(st);
  };
  for (const w of parsed.waypoints) {
    pushStop({ id: uid(), name: w.name, lat: w.lat, lon: w.lon, pause: 0.9 });
  }
  let trackCount = 0;
  for (const t of parsed.tracks) {
    const a = t.path[0];
    const b = t.path[t.path.length - 1];
    const baseName = t.name || `트랙 ${trackCount + 1}`;
    const last = outStops[outStops.length - 1];
    const startsHere = last && haversineKm(last.lat, last.lon, a[1], a[0]) < 2;
    if (!startsHere) {
      pushStop({ id: uid(), name: parsed.tracks.length > 1 ? `${baseName} 시작` : baseName, lat: a[1], lon: a[0], pause: 0.6 });
    }
    pushStop(
      { id: uid(), name: parsed.tracks.length > 1 ? `${baseName} 도착` : `${baseName} 종점`, lat: b[1], lon: b[0], pause: 0.9 },
      { transport: 'line', color: PALETTE[(colIdx++) % PALETTE.length], customPath: t.path },
    );
    trackCount++;
  }
  if (outStops.length < 2) {
    showToast('불러온 장소가 1개뿐이에요 — 장소 2개 이상 또는 트랙이 필요해요');
    undoStack.pop();
    updateUndoUI();
    return;
  }
  data.stops = outStops;
  data.segments = outSegs;
  data.widgets = [];
  data.settings.labelMode = data.settings.labelMode === 'current' ? 'visited' : data.settings.labelMode;
  saveStore();
  curT = 0;
  previewIdle = true;
  refreshAll({ resolve: false });
  if (activeTab) renderSheet();
  showToast(`${file.name}: 장소 ${outStops.length}개${trackCount ? ` · 트랙 ${trackCount}개` : ''} 불러왔어요`);
  reverseGeocodeNames(outStops.filter((s) => /지점|트랙|시작|종점/.test(s.name)));
}

async function reverseGeocodeNames(stops: Stop[]): Promise<void> {
  let changed = false;
  for (const st of stops) {
    try {
      const rv = await reverseGeocode(st.lat, st.lon);
      st.name = st.name.replace(/^지점 \d+$/, rv.name) || rv.name;
      if (/시작$|종점$|트랙 \d+/.test(st.name) && rv.name) st.name = `${rv.name}`;
      st.country = rv.country;
      st.countryCode = rv.countryCode;
      changed = true;
    } catch {
      /* ignore */
    }
  }
  if (changed) {
    saveStore();
    refreshAll({ resolve: false });
    if (activeTab) renderSheet();
  }
}

// ---------------- modals ----------------
function openModal(html: string): void {
  modalCard.innerHTML = html;
  modalRoot.hidden = false;
  requestAnimationFrame(() => modalRoot.classList.add('open'));
}

function closeModal(): void {
  modalRoot.classList.remove('open');
  setTimeout(() => {
    modalRoot.hidden = true;
    modalCard.innerHTML = '';
  }, 160);
}

function openTextRouteModal(): void {
  openModal(`
    <div class="modal-head"><h3>문장으로 경로 만들기</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
    <p class="modal-desc">여행 순서를 글로 쓰면 장소를 찾아서 자동으로 경로를 만들어요. 화살표(<b>→</b>)나 쉼표로 장소를 구분하고, 이동수단을 함께 적어 주세요.</p>
    <textarea id="text-route-input" class="ta" rows="4" placeholder="예: 서울 -> 도쿄 비행기 -> 오사카 기차 -> 교토 자동차"></textarea>
    <div class="example-chips">
      <button class="chip" data-ex="서울 -> 도쿄 비행기 -> 홍콩 비행기 -> 싱가포르 비행기">서울 → 도쿄 → 홍콩 → 싱가포르</button>
      <button class="chip" data-ex="서울에서 부산 기차, 제주 비행기, 오키나와 비행기">서울에서 부산 기차, 제주, 오키나와</button>
      <button class="chip" data-ex="Seoul -> Tokyo by plane -> Kyoto by train -> Osaka by car">Seoul → Tokyo → Kyoto → Osaka (EN)</button>
    </div>
    <div id="text-route-status" class="modal-status"></div>
    <div class="modal-actions">
      <button class="btn ghost" data-close>취소</button>
      <button class="btn primary" id="text-route-go">${uiSvg('widgets', 18)} 경로 만들기</button>
    </div>
  `);
  const input = modalCard.querySelector('#text-route-input') as HTMLTextAreaElement;
  const status = modalCard.querySelector('#text-route-status') as HTMLElement;
  modalCard.querySelectorAll('[data-ex]').forEach((b) =>
    b.addEventListener('click', () => {
      input.value = (b as HTMLElement).dataset.ex || '';
      input.focus();
    }),
  );
  modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  const go = modalCard.querySelector('#text-route-go') as HTMLButtonElement;
  go.addEventListener('click', async () => {
    const items = parseRouteText(input.value);
    if (items.length < 2) {
      status.textContent = '장소를 2개 이상 입력해 주세요. (예: 서울 -> 도쿄 비행기)';
      return;
    }
    go.disabled = true;
    const resolved: (PlaceResult & { transport?: TransportId })[] = [];
    const unknown: string[] = [];
    for (let i = 0; i < items.length; i++) {
      status.textContent = `장소 찾는 중 ${i + 1}/${items.length}: ${items[i].place}`;
      try {
        const res = await searchPlaces(items[i].place);
        if (res[0]) resolved.push({ ...res[0], name: res[0].name === items[i].place || /^[가-힣]+$/.test(items[i].place) ? items[i].place : res[0].name, transport: items[i].transport });
        else unknown.push(items[i].place);
      } catch {
        unknown.push(items[i].place);
      }
    }
    if (resolved.length < 2) {
      status.textContent = `장소를 찾지 못했어요: ${unknown.join(', ')}`;
      go.disabled = false;
      return;
    }
    pushUndo();
    data.stops = resolved.map((r) => ({
      id: uid(), name: r.name, lat: r.lat, lon: r.lon, country: r.country, countryCode: r.countryCode, pause: 0.9,
    }));
    data.segments = resolved.slice(1).map((r, i) => ({
      transport: r.transport || 'plane',
      color: PALETTE[i % PALETTE.length],
    }));
    data.widgets = [];
    trip.name = `${data.stops[0].name} → ${data.stops[data.stops.length - 1].name}`;
    tripTitleInput.value = trip.name;
    saveStore();
    closeModal();
    curT = 0;
    previewIdle = true;
    refreshAll({ resolve: true });
    if (activeTab) renderSheet();
    showToast(`경로를 만들었어요 (${data.stops.length}개 장소)${unknown.length ? ` · 못 찾음: ${unknown.join(', ')}` : ''}`, 4200);
  });
  setTimeout(() => input.focus(), 80);
}

function openGmapModal(): void {
  openModal(`
    <div class="modal-head"><h3>구글 지도 링크로 장소 추가</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
    <p class="modal-desc">구글 지도 앱/웹에서 장소를 연 뒤 주소창의 긴 주소(또는 공유 링크)를 붙여넣으세요. 여러 개를 줄바꿈으로 넣으면 한 번에 추가돼요.</p>
    <textarea id="gmap-input" class="ta" rows="4" placeholder="https://www.google.com/maps/place/도쿄역/@35.6812,139.7671,17z&#10;https://www.google.com/maps/@34.6937,135.5023,15z"></textarea>
    <div id="gmap-status" class="modal-status"></div>
    <div class="modal-actions">
      <button class="btn ghost" data-close>취소</button>
      <button class="btn primary" id="gmap-go">${uiSvg('link', 18)} 장소 추가</button>
    </div>
  `);
  const input = modalCard.querySelector('#gmap-input') as HTMLTextAreaElement;
  const status = modalCard.querySelector('#gmap-status') as HTMLElement;
  modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  const go = modalCard.querySelector('#gmap-go') as HTMLButtonElement;
  go.addEventListener('click', async () => {
    const links = parseGoogleMapsLinks(input.value);
    const short = links.filter((l) => l.shortLink);
    const valid = links.filter((l) => !l.shortLink);
    if (!valid.length) {
      status.textContent = short.length
        ? '짧은 링크(goo.gl/maps.app)는 펼칠 수 없어요. 구글 지도에서 "공유 → 링크 복사"의 긴 주소를 붙여넣어 주세요.'
        : '구글 지도 링크를 찾지 못했어요.';
      return;
    }
    go.disabled = true;
    const results: { name: string; lat: number; lon: number; country?: string; countryCode?: string }[] = [];
    for (let i = 0; i < valid.length; i++) {
      const l = valid[i];
      status.textContent = `장소 확인 중 ${i + 1}/${valid.length}…`;
      try {
        if (l.lat != null && l.lon != null) {
          const rv = await reverseGeocode(l.lat, l.lon);
          results.push({ name: l.name || rv.name, lat: l.lat, lon: l.lon, country: rv.country, countryCode: rv.countryCode });
        } else if (l.name) {
          const r = await searchPlaces(l.name);
          if (r[0]) results.push({ name: r[0].name, lat: r[0].lat, lon: r[0].lon, country: r[0].country, countryCode: r[0].countryCode });
        }
      } catch {
        /* ignore */
      }
    }
    if (!results.length) {
      status.textContent = '장소를 확인하지 못했어요.';
      go.disabled = false;
      return;
    }
    pushUndo();
    for (const r of results) {
      addStopObject({ id: uid(), name: r.name, lat: r.lat, lon: r.lon, country: r.country, countryCode: r.countryCode, pause: 0.9 });
    }
    saveStore();
    closeModal();
    refreshAll({ resolve: true });
    if (activeTab) renderSheet();
    showToast(`구글 지도에서 장소 ${results.length}개 추가${short.length ? ` (짧은 링크 ${short.length}개는 건너뜀)` : ''}`, 3600);
  });
  setTimeout(() => input.focus(), 80);
}

function openTripsModal(): void {
  const fmtDate = (ts: number) => new Date(ts).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  openModal(`
    <div class="modal-head"><h3>내 여행</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
    <p class="modal-desc">여행은 이 기기에 자동 저장돼요. 여러 여행을 만들어 두고 언제든 다시 열 수 있어요.</p>
    <div class="trips-list">
      ${store.trips
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((t) => {
          const active = t.id === trip.id;
          return `<div class="trip-item ${active ? 'active' : ''}">
            <button class="trip-load" data-load="${t.id}">
              <span class="trip-name">${esc(t.name)}${active ? ' <span class="trip-now">지금</span>' : ''}</span>
              <span class="trip-meta">${t.data.stops?.length || 0}개 장소 · ${fmtDate(t.updatedAt)}</span>
            </button>
            <button class="icon-btn small danger" data-deltrip="${t.id}" ${store.trips.length <= 1 ? 'disabled' : ''}>${uiSvg('trash', 16)}</button>
          </div>`;
        })
        .join('')}
    </div>
    <div class="modal-actions">
      <button class="btn ghost" data-close>닫기</button>
      <button class="btn primary" id="trip-new">${uiSvg('plus', 18)} 새 여행</button>
    </div>
  `);
  modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  modalCard.querySelectorAll('[data-load]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = (b as HTMLElement).dataset.load;
      if (id) loadTrip(id);
    }),
  );
  modalCard.querySelectorAll('[data-deltrip]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = (b as HTMLElement).dataset.deltrip;
      if (!id || store.trips.length <= 1) return;
      store.trips = store.trips.filter((t) => t.id !== id);
      if (trip.id === id) {
        trip = store.trips[0];
        store.activeId = trip.id;
        data = trip.data;
        data.settings = { ...DEFAULT_SETTINGS, ...data.settings };
        afterStateSwap();
        refreshAll({ resolve: true });
        if (activeTab) renderSheet();
      }
      saveStore(true);
      openTripsModal();
      showToast('여행을 삭제했어요');
    }),
  );
  const nb = modalCard.querySelector('#trip-new');
  nb?.addEventListener('click', () => {
    saveStore(true);
    const t: Trip = { id: uid(), name: '새 여행', updatedAt: Date.now(), data: emptyData() };
    store.trips.push(t);
    trip = t;
    store.activeId = t.id;
    data = t.data;
    undoStack = [];
    updateUndoUI();
    tripTitleInput.value = trip.name;
    afterStateSwap();
    closeModal();
    curT = 0;
    previewIdle = true;
    refreshAll({ resolve: false });
    if (activeTab) renderSheet();
    showToast('새 여행을 만들었어요');
  });
}

function loadTrip(id: string): void {
  const t = store.trips.find((x) => x.id === id);
  if (!t) return;
  saveStore(true);
  trip = t;
  store.activeId = t.id;
  data = t.data;
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  if (!Array.isArray(data.segments)) data.segments = [];
  if (!Array.isArray(data.widgets)) data.widgets = [];
  undoStack = [];
  updateUndoUI();
  afterStateSwap();
  closeModal();
  curT = 0;
  previewIdle = true;
  refreshAll({ resolve: true });
  if (activeTab) renderSheet();
  showToast(`'${trip.name}' 불러왔어요`);
}

// ---------------- segment modal ----------------
function openSegmentModal(i: number): void {
  const a = data.stops[i];
  const b = data.stops[i + 1];
  if (!a || !b) return;
  const cur = data.segments[i] || { transport: 'plane', color: PALETTE[i % PALETTE.length] };
  const local: Segment = { ...cur, customPath: cur.customPath || null };
  openModal(`
    <div class="modal-head"><h3>${esc(a.name)} → ${esc(b.name)} 구간</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
    <div class="seg-edit">
      <div class="field-label">이동수단</div>
      <div class="tr-grid">
        ${TRANSPORT_ORDER.map((t) => `<button class="tr-btn ${local.transport === t ? 'active' : ''}" data-tr="${t}">${transportSvg(t, 22)}<span>${TRANSPORTS[t].label}</span></button>`).join('')}
      </div>
      <div class="field-label">선 색상</div>
      <div class="swatches">
        ${PALETTE.map((c) => `<button class="swatch ${local.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}" style="--c:${c}" data-col="${c}"></button>`).join('')}
        <label class="swatch custom" title="직접 선택"><input type="color" id="seg-col-custom" value="${local.color}"/></label>
      </div>
      <div class="two-col">
        <label class="field"><span>선 두께 <b id="seg-width-val">${(local.width ?? data.settings.lineWidth).toFixed(1)}</b></span>
          <input type="range" id="seg-width" min="0.5" max="6" step="0.1" value="${local.width ?? data.settings.lineWidth}"/>
        </label>
        <label class="field"><span>구간 시간(초) <small>비우면 자동</small></span>
          <input type="number" id="seg-dur" min="0" max="60" step="0.1" placeholder="자동" value="${local.duration ?? ''}"/>
        </label>
        <label class="field"><span>구간 줌 <small>비우면 자동</small></span>
          <input type="number" id="seg-zoom" min="0.8" max="12" step="0.1" placeholder="자동" value="${local.zoom ?? ''}"/>
        </label>
        <label class="field"><span>구간 기울기(Pitch) <small>비우면 자동</small></span>
          <input type="number" id="seg-pitch" min="0" max="60" step="1" placeholder="자동" value="${local.pitch ?? ''}"/>
        </label>
      </div>
      <div class="field-label">이 구간 카메라 모드</div>
      <div class="seg-mode segmented" id="seg-mode">
        <button data-cam="" class="${!local.cameraMode ? 'active' : ''}">자동</button>
        <button data-cam="follow" class="${local.cameraMode === 'follow' ? 'active' : ''}">Follow</button>
        <button data-cam="look" class="${local.cameraMode === 'look' ? 'active' : ''}">Look</button>
        <button data-cam="swing" class="${local.cameraMode === 'swing' ? 'active' : ''}">Swing</button>
      </div>
      <p class="hint-text">Follow: 이동수단을 따라가요 · Look: 전체 경로 고정 · Swing: 진행 방향으로 카메라 회전</p>
    </div>
    <div class="modal-actions">
      <button class="btn ghost" id="seg-reset">초기화</button>
      <button class="btn ghost" data-close>취소</button>
      <button class="btn primary" id="seg-apply">적용</button>
    </div>
  `);
  modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  modalCard.querySelectorAll('[data-tr]').forEach((b) =>
    b.addEventListener('click', () => {
      local.transport = (b as HTMLElement).dataset.tr as TransportId;
      modalCard.querySelectorAll('[data-tr]').forEach((x) => x.classList.toggle('active', x === b));
    }),
  );
  modalCard.querySelectorAll('[data-col]').forEach((b) =>
    b.addEventListener('click', () => {
      local.color = (b as HTMLElement).dataset.col || local.color;
      modalCard.querySelectorAll('[data-col]').forEach((x) => x.classList.toggle('active', x === b));
      (modalCard.querySelector('#seg-col-custom') as HTMLInputElement).value = local.color;
    }),
  );
  const colCustom = modalCard.querySelector('#seg-col-custom') as HTMLInputElement;
  colCustom.addEventListener('input', () => {
    local.color = colCustom.value;
    modalCard.querySelectorAll('[data-col]').forEach((x) => x.classList.remove('active'));
  });
  const widthEl = modalCard.querySelector('#seg-width') as HTMLInputElement;
  const widthVal = modalCard.querySelector('#seg-width-val') as HTMLElement;
  widthEl.addEventListener('input', () => {
    local.width = parseFloat(widthEl.value);
    widthVal.textContent = local.width.toFixed(1);
  });
  modalCard.querySelectorAll('#seg-mode button').forEach((b) =>
    b.addEventListener('click', () => {
      const cam = (b as HTMLElement).dataset.cam || null;
      local.cameraMode = (cam as CameraMode | null) || null;
      modalCard.querySelectorAll('#seg-mode button').forEach((x) => x.classList.toggle('active', x === b));
    }),
  );
  (modalCard.querySelector('#seg-reset') as HTMLElement).addEventListener('click', () => {
    delete local.width;
    delete local.duration;
    delete local.zoom;
    delete local.pitch;
    local.cameraMode = null;
    pushUndo();
    data.segments[i] = { transport: local.transport, color: local.color, customPath: local.customPath || null };
    saveStore();
    closeModal();
    refreshAll({ resolve: true });
    renderSheet();
    showToast('구간 설정을 초기화했어요');
  });
  (modalCard.querySelector('#seg-apply') as HTMLElement).addEventListener('click', () => {
    const dur = parseFloat((modalCard.querySelector('#seg-dur') as HTMLInputElement).value);
    const zm = parseFloat((modalCard.querySelector('#seg-zoom') as HTMLInputElement).value);
    const pt = parseFloat((modalCard.querySelector('#seg-pitch') as HTMLInputElement).value);
    local.duration = isFinite(dur) && dur > 0 ? dur : null;
    local.zoom = isFinite(zm) && zm > 0 ? zm : null;
    local.pitch = (modalCard.querySelector('#seg-pitch') as HTMLInputElement).value === '' || !isFinite(pt) ? null : pt;
    pushUndo();
    data.segments[i] = { ...local };
    saveStore();
    closeModal();
    refreshAll({ resolve: true });
    renderSheet();
    showToast('구간을 업데이트했어요');
  });
}

// ---------------- widget modals ----------------
function startWidgetPlacement(pw: Partial<Widget>): void {
  pendingWidget = pw;
  closeModal();
  closeSheet();
  mapDiv.classList.add('tapping');
  showToast('지도를 탭해서 위치를 정하세요');
}

function openWidgetModal(type: string): void {
  if (type === 'ruler') {
    if (data.stops.length < 2) {
      showToast('거리 자는 장소가 2개 이상 필요해요');
      return;
    }
    const opts = data.stops.map((s, i) => `<option value="${i}">${i + 1}. ${esc(s.name)}</option>`).join('');
    openModal(`
      <div class="modal-head"><h3>거리 자 추가</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
      <p class="modal-desc">두 장소 사이의 직선 거리를 지도 위에 표시해요.</p>
      <div class="two-col">
        <label class="field"><span>시작</span><select id="ruler-a" class="input">${opts}</select></label>
        <label class="field"><span>도착</span><select id="ruler-b" class="input">${opts}</select></label>
      </div>
      <div class="field-label">색상</div>
      <div class="swatches">${['#ffffff', '#3ecf8e', '#35d6e8', '#ff5fa8', '#ffb347'].map((c) => `<button class="swatch" style="--c:${c}" data-rcol="${c}"></button>`).join('')}</div>
      <div class="modal-actions">
        <button class="btn ghost" data-close>취소</button>
        <button class="btn primary" id="ruler-add">추가</button>
      </div>
    `);
    let col = '#ffffff';
    const bSel = modalCard.querySelector('#ruler-b') as HTMLSelectElement;
    if (bSel && data.stops.length > 1) bSel.value = '1';
    modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    modalCard.querySelectorAll('[data-rcol]').forEach((b) =>
      b.addEventListener('click', () => {
        col = (b as HTMLElement).dataset.rcol || '#ffffff';
        modalCard.querySelectorAll('[data-rcol]').forEach((x) => x.classList.toggle('active', x === b));
      }),
    );
    (modalCard.querySelector('#ruler-add') as HTMLElement).addEventListener('click', () => {
      const sa = parseInt((modalCard.querySelector('#ruler-a') as HTMLSelectElement).value);
      const sb = parseInt((modalCard.querySelector('#ruler-b') as HTMLSelectElement).value);
      if (sa === sb) {
        showToast('서로 다른 두 장소를 골라 주세요');
        return;
      }
      mutate(() => {
        data.widgets.push({ id: uid(), type: 'ruler', startStop: sa, endStop: sb, color: col });
      }, { resolve: false, toastMsg: '거리 자를 추가했어요' });
      closeModal();
    });
    return;
  }
  if (type === 'caption') {
    openModal(`
      <div class="modal-head"><h3>고정 캡션 추가</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
      <p class="modal-desc">지도에 글귀를 띄워요. 다음 단계에서 지도를 탭해 위치를 정합니다.</p>
      <input id="cap-text" class="input" type="text" maxlength="40" placeholder="예: 드디어 꿈의 여행!"/>
      <div class="modal-actions">
        <button class="btn ghost" data-close>취소</button>
        <button class="btn primary" id="cap-go">${uiSvg('pin', 18)} 위치 선택</button>
      </div>
    `);
    const inp = modalCard.querySelector('#cap-text') as HTMLInputElement;
    modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    (modalCard.querySelector('#cap-go') as HTMLElement).addEventListener('click', () => {
      const text = inp.value.trim();
      if (!text) {
        showToast('캡션 내용을 입력해 주세요');
        return;
      }
      startWidgetPlacement({ type: 'caption', text, color: data.settings.accent });
    });
    setTimeout(() => inp.focus(), 60);
    return;
  }
  if (type === 'sticker') {
    const presets = ['✈️', '🌴', '🗼', '🍜', '📸', '❤️', '⭐', '🎉', '🏝️', '🚗', '🌏', '😍'];
    openModal(`
      <div class="modal-head"><h3>이모지 스티커 추가</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
      <p class="modal-desc">이모지를 고르거나 직접 입력하세요.</p>
      <div class="emoji-grid">${presets.map((e) => `<button class="emoji-btn" data-em="${e}">${e}</button>`).join('')}</div>
      <input id="em-input" class="input" type="text" maxlength="8" placeholder="이모지 직접 입력"/>
      <div class="modal-actions">
        <button class="btn ghost" data-close>취소</button>
        <button class="btn primary" id="em-go">${uiSvg('pin', 18)} 위치 선택</button>
      </div>
    `);
    const inp = modalCard.querySelector('#em-input') as HTMLInputElement;
    modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    modalCard.querySelectorAll('[data-em]').forEach((b) =>
      b.addEventListener('click', () => {
        inp.value = (b as HTMLElement).dataset.em || '';
        modalCard.querySelectorAll('.emoji-btn').forEach((x) => x.classList.toggle('active', x === b));
      }),
    );
    (modalCard.querySelector('#em-go') as HTMLElement).addEventListener('click', () => {
      const emoji = inp.value.trim() || '✨';
      startWidgetPlacement({ type: 'sticker', emoji });
    });
    return;
  }
  if (type === 'photo') {
    openModal(`
      <div class="modal-head"><h3>사진 카드 추가</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
      <p class="modal-desc">사진을 고르면 폴라로이드 카드로 지도에 표시돼요.</p>
      <button class="btn primary wide" id="wphoto-pick">${uiSvg('photo', 18)} 사진 선택</button>
      <input id="wphoto-cap" class="input" type="text" maxlength="18" placeholder="사진 캡션 (선택)"/>
      <div class="modal-actions">
        <button class="btn ghost" data-close>취소</button>
        <button class="btn primary" id="wphoto-go" disabled>${uiSvg('pin', 18)} 위치 선택</button>
      </div>
    `);
    let photoData = '';
    modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    (modalCard.querySelector('#wphoto-pick') as HTMLElement).addEventListener('click', () => {
      pickFiles('image/*', false, async (files) => {
        if (!files.length) return;
        photoData = await fileToThumbDataUrl(files[0], 520, 0.8);
        showToast('사진을 준비했어요');
        (modalCard.querySelector('#wphoto-go') as HTMLButtonElement).disabled = false;
      });
    });
    (modalCard.querySelector('#wphoto-go') as HTMLElement).addEventListener('click', () => {
      if (!photoData) {
        showToast('먼저 사진을 선택해 주세요');
        return;
      }
      const cap = (modalCard.querySelector('#wphoto-cap') as HTMLInputElement).value.trim();
      startWidgetPlacement({ type: 'photo', photo: photoData, text: cap });
    });
    return;
  }
  if (type === 'beacon') {
    openModal(`
      <div class="modal-head"><h3>비콘 추가</h3><button class="icon-btn small" data-close>${uiSvg('close', 18)}</button></div>
      <p class="modal-desc">물결이 퍼지는 신호 마커를 지도에 놓아요.</p>
      <div class="field-label">색상</div>
      <div class="swatches">${['#3ecf8e', '#35d6e8', '#ff5fa8', '#ffb347', '#ff6b6b', '#ffffff'].map((c) => `<button class="swatch" style="--c:${c}" data-bcol="${c}"></button>`).join('')}</div>
      <div class="modal-actions">
        <button class="btn ghost" data-close>취소</button>
        <button class="btn primary" id="bec-go">${uiSvg('pin', 18)} 위치 선택</button>
      </div>
    `);
    let col = '#3ecf8e';
    modalCard.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    modalCard.querySelectorAll('[data-bcol]').forEach((b) =>
      b.addEventListener('click', () => {
        col = (b as HTMLElement).dataset.bcol || '#3ecf8e';
      }),
    );
    (modalCard.querySelector('#bec-go') as HTMLElement).addEventListener('click', () => startWidgetPlacement({ type: 'beacon', color: col }));
  }
}

// ---------------- recording / export ----------------
function drawComposite(octx: CanvasRenderingContext2D, outW: number, outH: number): void {
  const W = stage.clientWidth || 1;
  const H = stage.clientHeight || 1;
  octx.setTransform(1, 0, 0, 1, 0, 0);
  drawSpace(octx, outW, outH, data.settings);
  try {
    octx.drawImage(map.getCanvas(), 0, 0, outW, outH);
  } catch {
    /* ignore */
  }
  octx.save();
  const s = outW / W;
  octx.setTransform(s, 0, 0, s, 0, 0);
  clockSec = performance.now() / 1000;
  drawOverlay(octx, makeEnv(W, H, currentState));
  octx.restore();
}

async function blobToBase64(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const res = String(fr.result || '');
      resolve(res.includes(',') ? res.split(',')[1] : res);
    };
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

async function deliverBlob(blob: Blob, filename: string, kind: 'video' | 'image'): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    try {
      const b64 = await blobToBase64(blob);
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const res = await Filesystem.writeFile({ path: filename, data: b64, directory: Directory.Cache });
      await Share.share({
        title: filename,
        text: kind === 'video' ? 'RouteGlobe 여행 영상' : 'RouteGlobe 스냅샷',
        files: [res.uri],
        dialogTitle: '저장하거나 공유하기',
      });
      showToast(`파일 준비 완료: ${filename}`, 3600);
      return;
    } catch (e) {
      showToast('저장 실패: ' + ((e as any)?.message || '알 수 없는 오류'));
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  showToast(`저장됨: ${filename}`, 3600);
}

async function startRecording(): Promise<void> {
  if (recording) {
    finishRecording();
    return;
  }
  if (!timeline.legs.length) {
    showToast('장소를 2개 이상 추가해 경로를 만들어 주세요');
    return;
  }
  const MR: any = (window as any).MediaRecorder;
  const canCapture = typeof (HTMLCanvasElement.prototype as any).captureStream === 'function';
  if (!MR || !canCapture) {
    showToast('이 환경은 동영상 녹화가 안 돼요. 전체 화면 미리보기로 재생한 뒤 폰 화면 녹화를 이용해 주세요.', 4200);
    return;
  }
  const mimes = ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mime = mimes.find((m) => MR.isTypeSupported && MR.isTypeSupported(m)) || '';
  if (!presenting) {
    presenting = true;
    document.body.classList.add('presenting');
    presentBar.hidden = false;
  }
  closeSheet();
  closeSearch();
  await nextFrames(3);
  map.resize();
  resizeStageCanvases();
  await nextFrames(2);
  map.resize();

  const W = Math.max(2, stage.clientWidth);
  const H = Math.max(2, stage.clientHeight);
  const shortSide = data.settings.resolution === 1080 ? 1080 : 720;
  const scale = shortSide / Math.min(W, H);
  let outW = Math.max(2, Math.round(W * scale));
  let outH = Math.max(2, Math.round(H * scale));
  if (outW % 2) outW++;
  if (outH % 2) outH++;
  recOutW = outW;
  recOutH = outH;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  recOutCanvas = outCanvas;
  const octx = outCanvas.getContext('2d')!;
  let stream: MediaStream;
  try {
    stream = (outCanvas as any).captureStream(data.settings.fps);
  } catch {
    showToast('녹화 스트림을 만들지 못했어요');
    return;
  }
  if (data.settings.musicTrack !== 'off') {
    await musicEngine.start(data.settings.musicTrack, data.settings.musicVolume);
    for (const tr of musicEngine.getAudioTracks()) {
      try {
        stream.addTrack(tr);
      } catch {
        /* ignore */
      }
    }
  }
  let rec: any;
  try {
    rec = new MR(stream, {
      mimeType: mime || undefined,
      videoBitsPerSecond: data.settings.resolution === 1080 ? 8_000_000 : 4_500_000,
    });
  } catch {
    try {
      rec = new MR(stream);
    } catch {
      showToast('MediaRecorder를 시작하지 못했어요');
      return;
    }
  }
  recRef = rec;
  recChunks = [];
  recMime = mime || 'video/webm';
  rec.ondataavailable = (e: any) => {
    if (e.data && e.data.size) recChunks.push(e.data);
  };
  rec.onstop = async () => {
    const blob = new Blob(recChunks, { type: recMime.split(';')[0] || 'video/webm' });
    recChunks = [];
    document.body.classList.remove('recording');
    recBadge.hidden = true;
    recording = false;
    recRef = null;
    const ext = recMime.includes('mp4') ? 'mp4' : 'webm';
    await deliverBlob(blob, `RouteGlobe_${stamp()}.${ext}`, 'video');
    if (presenting) {
      showPresentBarTemporarily();
    }
  };

  recording = true;
  recStart = performance.now();
  document.body.classList.add('recording');
  recBadge.hidden = false;
  recTimeEl.textContent = '0:00';
  rec.start(250);

  // composite loop
  const comp = () => {
    if (!recording) return;
    drawComposite(octx, recOutW, recOutH);
    const el = Math.floor((performance.now() - recStart) / 1000);
    recTimeEl.textContent = `${Math.floor(el / 60)}:${String(el % 60).padStart(2, '0')}`;
    recRafId = requestAnimationFrame(comp);
  };
  recRafId = requestAnimationFrame(comp);

  // playback from start
  curT = 0;
  previewIdle = false;
  camState = null;
  lastFrameTs = 0;
  playing = true;
  presentBar.classList.add('hidden-bar');
  updatePlayUI();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(frame);
  showToast('녹화 중… 끝나면 자동으로 저장돼요', 2400);
}

function finishRecording(): void {
  if (!recording) return;
  recording = false;
  cancelAnimationFrame(recRafId);
  try {
    recRef?.stop();
  } catch {
    /* ignore */
  }
}

async function exportPng(): Promise<void> {
  const W = Math.max(2, stage.clientWidth);
  const H = Math.max(2, stage.clientHeight);
  const scale = Math.min(2, 1920 / Math.max(W, H));
  const outW = Math.round(W * scale);
  const outH = Math.round(H * scale);
  const cv = document.createElement('canvas');
  cv.width = outW;
  cv.height = outH;
  const ctx = cv.getContext('2d')!;
  // make sure we draw the current (possibly idle) frame
  drawComposite(ctx, outW, outH);
  cv.toBlob(async (blob) => {
    if (blob) await deliverBlob(blob, `RouteGlobe_${stamp()}.png`, 'image');
  }, 'image/png');
}

// ---------------- presentation mode ----------------
function showPresentBarTemporarily(): void {
  if (!presenting) return;
  presentBar.classList.remove('hidden-bar');
  clearTimeout(presentBarTimer);
  presentBarTimer = window.setTimeout(() => {
    if (playing) presentBar.classList.add('hidden-bar');
  }, 2600);
}

function enterPresent(autoPlay = true): void {
  presenting = true;
  document.body.classList.add('presenting');
  presentBar.hidden = false;
  closeSheet();
  closeSearch();
  requestAnimationFrame(() => {
    map.resize();
    resizeStageCanvases();
    if (autoPlay) {
      startPlay(true);
    } else {
      applyIdle();
      showPresentBarTemporarily();
    }
  });
  scheduleHidePresentBar();
}

function scheduleHidePresentBar(): void {
  presentBar.classList.remove('hidden-bar');
  clearTimeout(presentBarTimer);
  presentBarTimer = window.setTimeout(() => {
    if (playing) presentBar.classList.add('hidden-bar');
  }, 2600);
}

function exitPresent(): void {
  presenting = false;
  document.body.classList.remove('presenting');
  presentBar.hidden = true;
  pausePlay();
  cancelAnimationFrame(rafId);
  requestAnimationFrame(() => {
    map.resize();
    resizeStageCanvases();
    applyIdle();
  });
}

// ---------------- sheet rendering ----------------
function applyDockState(): void {
  dock.querySelectorAll('.dock-btn').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tab === activeTab));
}

function openSheet(tab: string): void {
  if (activeTab === tab) {
    closeSheet();
    return;
  }
  activeTab = tab;
  sheet.hidden = false;
  document.body.classList.add('sheet-open');
  sheetTitle.textContent = TAB_TITLES[tab] || '';
  renderSheet();
  applyDockState();
}

function closeSheet(): void {
  activeTab = null;
  sheet.hidden = true;
  document.body.classList.remove('sheet-open');
  applyDockState();
}

function renderSheet(): void {
  if (!activeTab) return;
  sheetTitle.textContent = TAB_TITLES[activeTab] || '';
  if (activeTab === 'route') renderRouteTab();
  else if (activeTab === 'style') renderStyleTab();
  else if (activeTab === 'camera') renderCameraTab();
  else if (activeTab === 'widgets') renderWidgetsTab();
  else if (activeTab === 'export') renderExportTab();
}

function segMetaText(seg: Segment, i: number): string {
  const leg = timeline.legs[i];
  const parts: string[] = [];
  if (leg) {
    const mode = data.settings.distanceMode === 'mi' ? 'mi' : 'km';
    parts.push(`${formatNumber(kmToDisplay(leg.km, mode))} ${mode}`);
  }
  if (seg.cameraMode) parts.push(seg.cameraMode);
  if (seg.duration) parts.push(`${seg.duration}s`);
  if (seg.zoom) parts.push(`줌 ${seg.zoom}`);
  if (seg.customPath) parts.push('트랙');
  return parts.join(' · ');
}

function renderRouteTab(): void {
  const stops = data.stops;
  const html: string[] = [];
  html.push(`
    <div class="quick-grid">
      <button data-act="search">${uiSvg('search', 18)}<span>장소 검색</span></button>
      <button data-act="tap" class="${tapMode === 'add' ? 'active' : ''}">${uiSvg('pin', 18)}<span>지도 탭 추가</span></button>
      <button data-act="draw" class="${tapMode === 'draw' ? 'active' : ''}">${uiSvg('draw', 18)}<span>직접 그리기</span></button>
      <button data-act="text">${uiSvg('text', 18)}<span>문장으로 경로</span></button>
      <button data-act="gmap">${uiSvg('link', 18)}<span>구글 지도 링크</span></button>
      <button data-act="photo">${uiSvg('photoAdd', 18)}<span>사진 GPS</span></button>
      <button data-act="files">${uiSvg('gpx', 18)}<span>GPX·KML·GeoJSON</span></button>
      <button data-act="demo">${uiSvg('globe', 18)}<span>데모 경로</span></button>
      <button data-act="clear" class="danger-soft">${uiSvg('trash', 18)}<span>비우기</span></button>
    </div>
  `);
  if (tapMode) {
    html.push(`<div class="tap-hint">${uiSvg('pin', 16)} 지도를 탭해서 장소를 추가하세요 · <b>끄려면 버튼을 한 번 더 누르세요</b></div>`);
  }
  if (pendingWidget) {
    html.push(`<div class="tap-hint">${uiSvg('widgets', 16)} 위젯을 놓을 위치를 지도에서 탭하세요</div>`);
  }
  if (!stops.length) {
    html.push(`<div class="empty-state">아직 장소가 없어요.<br/>위 버튼으로 장소를 추가하거나 <b>데모 경로</b>를 불러와 보세요.</div>`);
  } else {
    html.push(`<div class="stops-list">`);
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const flag = s.countryCode ? flagEmoji(s.countryCode) : '📍';
      html.push(`
        <div class="stop-row" data-i="${i}">
          <div class="stop-marker ${i === 0 ? 'first' : ''}">${i + 1}</div>
          <div class="stop-main">
            <div class="stop-name"><span class="stop-flag">${flag}</span> ${esc(s.name)}</div>
            <div class="stop-sub">${esc(s.country || '')}${s.country ? ' · ' : ''}${s.lat.toFixed(2)}, ${s.lon.toFixed(2)}</div>
            ${
              s.photos && s.photos.length
                ? `<div class="stop-photos">${s.photos
                    .map(
                      (ph, pi) =>
                        `<span class="stop-photo"><img src="${ph}" alt=""/><button data-act="delphoto" data-i="${i}" data-pi="${pi}">${uiSvg('close', 12)}</button></span>`,
                    )
                    .join('')}</div>`
                : ''
            }
          </div>
          <div class="stop-actions">
            <label class="pause-wrap" title="이 장소에서 멈추는 시간(초)"><span>⏸</span><input class="pause-input" type="number" data-i="${i}" min="0" max="10" step="0.1" value="${s.pause}"/></label>
            <button data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="위로">${uiSvg('up', 16)}</button>
            <button data-act="down" data-i="${i}" ${i === stops.length - 1 ? 'disabled' : ''} title="아래로">${uiSvg('down', 16)}</button>
            <button data-act="rename" data-i="${i}" title="이름 변경">${uiSvg('edit', 16)}</button>
            <button data-act="del" data-i="${i}" title="삭제" class="danger">${uiSvg('trash', 16)}</button>
          </div>
        </div>
      `);
      if (i < stops.length - 1) {
        const seg = data.segments[i] || { transport: 'plane', color: PALETTE[i % PALETTE.length] };
        html.push(`
          <button class="seg-row" data-act="seg" data-i="${i}">
            <span class="seg-line" style="background:${seg.color}"></span>
            <span class="seg-ico" style="color:${seg.color}">${transportSvg(seg.transport, 18)}</span>
            <span class="seg-label">${TRANSPORTS[seg.transport]?.label || seg.transport}</span>
            <span class="seg-meta">${segMetaText(seg, i)}</span>
            <span class="seg-chev">${uiSvg('chevron', 16)}</span>
          </button>
        `);
      }
    }
    html.push(`</div>`);
    html.push(`<button class="add-stop-btn" data-act="search">${uiSvg('plus', 18)} 장소 추가</button>`);
  }
  sheetBody.innerHTML = html.join('');
}

function renderStyleTab(): void {
  const s = data.settings;
  const activePreset = SPACE_PRESETS.find((p) => p.top.toLowerCase() === s.spaceTop.toLowerCase() && p.bottom.toLowerCase() === s.spaceBottom.toLowerCase() && p.aurora === s.aurora);
  sheetBody.innerHTML = `
    <div class="set-section">
      <div class="set-title">지도 스타일</div>
      <div class="style-grid">
        ${MAP_STYLES.map(
          (m) => `<button class="style-card ${s.mapStyle === m.id ? 'active' : ''}" data-style="${m.id}">
            <span class="style-swatch" style="background:${m.swatch}"></span>
            <span class="style-name">${m.label}</span>
            <span class="style-desc">${m.desc}</span>
            ${s.mapStyle === m.id ? `<span class="style-check">${uiSvg('check', 14)}</span>` : ''}
          </button>`,
        ).join('')}
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">우주 배경</div>
      <div class="chip-row">
        ${SPACE_PRESETS.map((p) => `<button class="chip ${activePreset?.id === p.id ? 'active' : ''}" data-space="${p.id}">${p.label}</button>`).join('')}
      </div>
      <div class="two-col compact">
        <label class="field"><span>위쪽 색</span><input type="color" class="color-input" id="space-top" value="${s.spaceTop}"/></label>
        <label class="field"><span>아래쪽 색</span><input type="color" class="color-input" id="space-bottom" value="${s.spaceBottom}"/></label>
      </div>
      <div class="toggle-row">
        <label class="switch-label"><span>별</span><input type="checkbox" class="switch" id="t-stars" ${s.stars ? 'checked' : ''}/></label>
        <label class="switch-label"><span>오로라</span><input type="checkbox" class="switch" id="t-aurora" ${s.aurora ? 'checked' : ''}/></label>
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">강조 색상 (국가 배지 · 하이라이트)</div>
      <div class="swatches">
        ${['#3ecf8e', '#35d6e8', '#ff5fa8', '#ffb347', '#b07bff', '#ff6b6b', '#ffffff'].map((c) => `<button class="swatch ${s.accent.toLowerCase() === c ? 'active' : ''}" style="--c:${c}" data-accent="${c}"></button>`).join('')}
        <label class="swatch custom" title="직접 선택"><input type="color" id="accent-custom" value="${s.accent}"/></label>
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">경로 표시</div>
      <label class="field"><span>선 두께 <b id="lw-val">${s.lineWidth.toFixed(1)}</b></span>
        <input type="range" id="line-width" min="1" max="6" step="0.1" value="${s.lineWidth}"/>
      </label>
      <div class="toggle-row">
        <label class="switch-label"><span>방문 국가 강조</span><input type="checkbox" class="switch" id="t-highlight" ${s.showHighlight ? 'checked' : ''}/></label>
        <label class="switch-label"><span>국가 국경선</span><input type="checkbox" class="switch" id="t-borders" ${s.showBorders ? 'checked' : ''}/></label>
      </div>
    </div>
  `;
}

function renderCameraTab(): void {
  const s = data.settings;
  sheetBody.innerHTML = `
    <div class="set-section">
      <div class="set-title">카메라 모드 (기본값)</div>
      <div class="segmented wide" id="cam-mode">
        <button data-cam-mode="follow" class="${s.cameraMode === 'follow' ? 'active' : ''}">Follow<br/><small>따라가기</small></button>
        <button data-cam-mode="look" class="${s.cameraMode === 'look' ? 'active' : ''}">Look<br/><small>전체 고정</small></button>
        <button data-cam-mode="swing" class="${s.cameraMode === 'swing' ? 'active' : ''}">Swing<br/><small>방향 회전</small></button>
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">줌 · 시점</div>
      <label class="field"><span>시작 줌 (인트로 줌인 목표) <b id="sz-val">${s.startZoom.toFixed(1)}</b></span>
        <input type="range" id="start-zoom" min="1.5" max="7" step="0.1" value="${s.startZoom}"/>
      </label>
      <label class="field"><span>끝 줌 (아웃트로 줌아웃 · 작을수록 넓게) <b id="ez-val">${s.endZoom.toFixed(1)}</b></span>
        <input type="range" id="end-zoom" min="0.8" max="6" step="0.1" value="${s.endZoom}"/>
      </label>
      <label class="field"><span>기울기 (Pitch) <b id="pt-val">${Math.round(s.pitch)}°</b></span>
        <input type="range" id="pitch" min="0" max="60" step="1" value="${s.pitch}"/>
      </label>
      <div class="toggle-row">
        <label class="switch-label"><span>동적 고도<br/><small>긴 항공편은 멀리, 짧은 구간은 가까이</small></span><input type="checkbox" class="switch" id="t-dynamic" ${s.dynamicAltitude ? 'checked' : ''}/></label>
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">속도</div>
      <label class="field"><span>전체 속도 <b id="pace-val">${s.pace.toFixed(2)}×</b></span>
        <input type="range" id="pace" min="0.25" max="4" step="0.05" value="${s.pace}"/>
      </label>
    </div>
    <div class="set-section">
      <div class="set-title">장소 라벨</div>
      <div class="segmented" id="label-mode">
        <button data-label-mode="current" class="${s.labelMode === 'current' ? 'active' : ''}">Current</button>
        <button data-label-mode="visited" class="${s.labelMode === 'visited' ? 'active' : ''}">Visited</button>
        <button data-label-mode="always" class="${s.labelMode === 'always' ? 'active' : ''}">Always</button>
      </div>
      <div class="toggle-row wrap">
        <label class="switch-label"><span>국가 배지 (국기+이름)</span><input type="checkbox" class="switch" id="t-country" ${s.showCountryLabels ? 'checked' : ''}/></label>
        <label class="switch-label"><span>도시 이름</span><input type="checkbox" class="switch" id="t-city" ${s.showCityLabels ? 'checked' : ''}/></label>
        <label class="switch-label"><span>라벨 겹침 최적화</span><input type="checkbox" class="switch" id="t-collision" ${s.labelCollision ? 'checked' : ''}/></label>
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">거리 표시</div>
      <div class="segmented" id="distance-mode">
        <button data-distance="km" class="${s.distanceMode === 'km' ? 'active' : ''}">km</button>
        <button data-distance="mi" class="${s.distanceMode === 'mi' ? 'active' : ''}">mi</button>
        <button data-distance="off" class="${s.distanceMode === 'off' ? 'active' : ''}">숨김</button>
      </div>
    </div>
  `;
}

function renderWidgetsTab(): void {
  const s = data.settings;
  const wList = data.widgets
    .map((w, i) => {
      const iconMap: Record<string, string> = { caption: 'text', sticker: 'sticker', photo: 'photo', beacon: 'beacon', ruler: 'ruler' };
      let label = '';
      if (w.type === 'caption') label = `캡션 · ${w.text || ''}`;
      else if (w.type === 'sticker') label = `스티커 · ${w.emoji || ''}`;
      else if (w.type === 'photo') label = `사진 카드${w.text ? ' · ' + w.text : ''}`;
      else if (w.type === 'beacon') label = '비콘';
      else if (w.type === 'ruler') label = `거리 자 · ${data.stops[w.startStop ?? 0]?.name || '?'} ↔ ${data.stops[w.endStop ?? 1]?.name || '?'}`;
      return `<div class="widget-row"><span class="w-ico">${uiSvg(iconMap[w.type] || 'widgets', 16)}</span><span class="w-label">${esc(label)}</span><button class="icon-btn small danger" data-act="delwidget" data-i="${i}">${uiSvg('trash', 15)}</button></div>`;
    })
    .join('');
  const tracks: { id: MusicTrack; label: string }[] = [
    { id: 'off', label: '없음' },
    { id: 'skyline', label: 'Skyline' },
    { id: 'horizon', label: 'Horizon' },
    { id: 'drift', label: 'Drift' },
    { id: 'custom', label: '내 파일' },
  ];
  sheetBody.innerHTML = `
    <div class="set-section">
      <div class="set-title">인트로 타이틀 카드</div>
      <div class="toggle-row">
        <label class="switch-label"><span>인트로 사용</span><input type="checkbox" class="switch" id="t-intro" ${s.introEnabled ? 'checked' : ''}/></label>
      </div>
      <label class="field"><span>제목</span><input class="input" id="in-title" type="text" maxlength="34" value="${esc(s.title)}"/></label>
      <label class="field"><span>부제목</span><input class="input" id="in-sub" type="text" maxlength="44" value="${esc(s.subtitle)}"/></label>
      <label class="field"><span>표시 시간 <b id="in-dur-val">${s.introDuration.toFixed(1)}s</b></span>
        <input type="range" id="intro-dur" min="0.6" max="5" step="0.1" value="${s.introDuration}"/>
      </label>
    </div>
    <div class="set-section">
      <div class="set-title">아웃트로 타이틀 카드</div>
      <div class="toggle-row">
        <label class="switch-label"><span>아웃트로 사용</span><input type="checkbox" class="switch" id="t-outro" ${s.outroEnabled ? 'checked' : ''}/></label>
      </div>
      <label class="field"><span>제목</span><input class="input" id="out-title" type="text" maxlength="34" value="${esc(s.outroTitle)}"/></label>
      <label class="field"><span>부제목 <small>비우면 자동 통계</small></span><input class="input" id="out-sub" type="text" maxlength="60" value="${esc(s.outroSubtitle)}" placeholder="자동: 장소·국가·총 거리"/></label>
      <label class="field"><span>표시 시간 <b id="out-dur-val">${s.outroDuration.toFixed(1)}s</b></span>
        <input type="range" id="outro-dur" min="0.6" max="6" step="0.1" value="${s.outroDuration}"/>
      </label>
    </div>
    <div class="set-section">
      <div class="set-title">지도 위젯</div>
      <div class="widget-btns">
        <button data-act="addwidget" data-w="caption">${uiSvg('text', 18)}<span>고정 캡션</span></button>
        <button data-act="addwidget" data-w="sticker">${uiSvg('sticker', 18)}<span>이모지 스티커</span></button>
        <button data-act="addwidget" data-w="photo">${uiSvg('photo', 18)}<span>사진 카드</span></button>
        <button data-act="addwidget" data-w="beacon">${uiSvg('beacon', 18)}<span>비콘</span></button>
        <button data-act="addwidget" data-w="ruler">${uiSvg('ruler', 18)}<span>거리 자</span></button>
      </div>
      ${wList || `<div class="hint-text">아직 추가한 위젯이 없어요.</div>`}
      ${pendingWidget ? `<div class="tap-hint">${uiSvg('widgets', 16)} 지도를 탭해서 위젯 위치를 정하세요</div>` : ''}
    </div>
    <div class="set-section">
      <div class="set-title">배경 음악</div>
      <div class="chip-row">
        ${tracks.map((t) => `<button class="chip ${s.musicTrack === t.id ? 'active' : ''}" data-music="${t.id}">${t.label}</button>`).join('')}
      </div>
      <button class="btn ghost wide small" id="music-pick">${uiSvg('music', 16)} ${musicEngine.getCustomName() || '음악 파일 선택 (mp3/wav)'}</button>
      <label class="field"><span>볼륨 <b id="vol-val">${Math.round(s.musicVolume * 100)}%</b></span>
        <input type="range" id="music-vol" min="0" max="1" step="0.01" value="${s.musicVolume}"/>
      </label>
      <p class="hint-text">내장 트랙(Skyline · Horizon · Drift)은 WebAudio로 실시간 합성되는 무료 음악이에요. 재생·녹화할 때 함께 들어가요.</p>
    </div>
  `;
}

function renderExportTab(): void {
  const s = data.settings;
  const unit = s.distanceMode === 'mi' ? 'mi' : 'km';
  const totalKm = timeline ? timeline.totalKm : 0;
  const dur = timeline ? timeline.total : 0;
  sheetBody.innerHTML = `
    <div class="set-section">
      <div class="set-title">화면 비율</div>
      <div class="segmented" id="aspect-seg">
        <button data-aspect="full" class="${s.aspect === 'full' ? 'active' : ''}">Full</button>
        <button data-aspect="9:16" class="${s.aspect === '9:16' ? 'active' : ''}">9:16 릴스</button>
        <button data-aspect="16:9" class="${s.aspect === '16:9' ? 'active' : ''}">16:9 유튜브</button>
      </div>
    </div>
    <div class="set-section">
      <div class="set-title">동영상 품질</div>
      <div class="two-col">
        <div><div class="field-label">해상도</div>
          <div class="segmented" id="res-seg">
            <button data-res="720" class="${s.resolution === 720 ? 'active' : ''}">720p</button>
            <button data-res="1080" class="${s.resolution === 1080 ? 'active' : ''}">1080p</button>
          </div>
        </div>
        <div><div class="field-label">FPS</div>
          <div class="segmented" id="fps-seg">
            <button data-fps="30" class="${s.fps === 30 ? 'active' : ''}">30</button>
            <button data-fps="60" class="${s.fps === 60 ? 'active' : ''}">60</button>
          </div>
        </div>
      </div>
    </div>
    <div class="set-section">
      <div class="export-stats">
        <div><span>장소</span><b>${data.stops.length}곳</b></div>
        <div><span>거리</span><b>${formatNumber(kmToDisplay(totalKm, unit))} ${unit}</b></div>
        <div><span>예상 길이</span><b>${dur.toFixed(1)}초</b></div>
      </div>
      <div class="export-actions">
        <button class="btn primary wide" id="ex-record">${uiSvg('record', 18)} ${recording ? '녹화 중지' : '동영상 녹화 · 저장'}</button>
        <button class="btn ghost wide" id="ex-present">${uiSvg('fullscreen', 18)} 전체 화면 미리보기 (깨끗한 재생)</button>
        <button class="btn ghost wide" id="ex-png">${uiSvg('photo', 18)} 현재 화면 PNG 스냅샷</button>
      </div>
      <p class="hint-text">녹화는 처음부터 끝까지 자동 재생되며 WebM(또는 지원 시 MP4) 파일로 저장돼요. 앱(Android WebView)에서 저장이 막히면 공유 시트가 열려 갤러리·파일로 내보낼 수 있어요.</p>
      <p class="hint-text">폰 화면 녹화를 원하면 <b>전체 화면 미리보기</b>를 누르고 재생한 뒤, 기기의 화면 녹화를 사용하세요. 컨트롤은 잠시 후 자동으로 숨겨져요.</p>
    </div>
  `;
}

// ---------------- sheet event handling ----------------
function bindSheetEvents(): void {
  sheetBody.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest('[data-act], [data-style], [data-space], [data-accent], [data-cam-mode], [data-label-mode], [data-distance], [data-music], [data-aspect], [data-res], [data-fps], [data-w]') as HTMLElement | null;
    if (!el) return;
    // route actions
    const act = el.dataset.act;
    if (act) {
      const i = parseInt(el.dataset.i || '-1');
      switch (act) {
        case 'search':
          openSearch();
          return;
        case 'tap':
          tapMode = tapMode === 'add' ? false : 'add';
          pendingWidget = null;
          mapDiv.classList.toggle('tapping', !!tapMode);
          if (tapMode) {
            closeSheet();
            showToast('지도를 탭해서 장소를 추가하세요 (끄려면 경로 탭에서 다시 누르기)');
          } else renderSheet();
          return;
        case 'draw':
          tapMode = tapMode === 'draw' ? false : 'draw';
          pendingWidget = null;
          mapDiv.classList.toggle('tapping', !!tapMode);
          if (tapMode) {
            closeSheet();
            showToast('지도를 탭해서 경유지를 그려 넣으세요 (끄려면 경로 탭에서 다시 누르기)');
          } else renderSheet();
          return;
        case 'text':
          openTextRouteModal();
          return;
        case 'gmap':
          openGmapModal();
          return;
        case 'photo':
          pickFiles('image/*', true, (files) => void importPhotos(files));
          return;
        case 'files':
          pickFiles('.gpx,.kml,.geojson,.json,application/gpx+xml,application/vnd.google-earth.kml+xml,application/geo+json', false, (files) => {
            if (files[0]) void importTrackFile(files[0]);
          });
          return;
        case 'demo':
          mutate(() => {
            const d = demoRouteData();
            data.stops = d.stops;
            data.segments = d.segments;
            data.widgets = d.widgets;
            data.settings = { ...data.settings, title: d.settings.title, subtitle: d.settings.subtitle };
            trip.name = '서울 → 오클랜드';
            tripTitleInput.value = trip.name;
            curT = 0;
            previewIdle = true;
          }, { resolve: true, toastMsg: '데모 경로를 불러왔어요' });
          return;
        case 'clear':
          if (!data.stops.length) return;
          mutate(() => {
            data.stops = [];
            data.segments = [];
            data.widgets = [];
            curT = 0;
            previewIdle = true;
          }, { resolve: false, toastMsg: '경로를 비웠어요 (실행 취소 가능)' });
          return;
        case 'up':
          if (i > 0) moveStop(i, i - 1);
          return;
        case 'down':
          if (i < data.stops.length - 1) moveStop(i, i + 1);
          return;
        case 'rename': {
          const s = data.stops[i];
          if (!s) return;
          const name = window.prompt('장소 이름', s.name);
          if (name && name.trim()) {
            mutate(() => {
              data.stops[i].name = name.trim();
            }, { resolve: false });
          }
          return;
        }
        case 'del':
          if (i >= 0 && i < data.stops.length) {
            mutate(() => {
              data.stops.splice(i, 1);
              if (i === 0) data.segments.shift();
              else data.segments.splice(i - 1, 1);
              data.widgets = data.widgets.filter((w) => w.type !== 'ruler');
              if (curT > timeline.total) curT = 0;
            }, { resolve: true, toastMsg: '장소를 삭제했어요' });
          }
          return;
        case 'delphoto': {
          const pi = parseInt(el.dataset.pi || '-1');
          if (data.stops[i]?.photos) {
            mutate(() => {
              data.stops[i].photos!.splice(pi, 1);
              if (!data.stops[i].photos!.length) delete data.stops[i].photos;
            }, { resolve: false });
          }
          return;
        }
        case 'seg':
          openSegmentModal(i);
          return;
        case 'delwidget':
          mutate(() => {
            data.widgets.splice(i, 1);
          }, { resolve: false, toastMsg: '위젯을 삭제했어요' });
          return;
        case 'addwidget':
          openWidgetModal(el.dataset.w || 'caption');
          return;
      }
    }
    // style / camera / widgets / export controls
    if (el.dataset.style) {
      const id = el.dataset.style as MapStyleId;
      if (data.settings.mapStyle !== id) {
        pushUndo();
        data.settings.mapStyle = id;
        saveStore();
        applyMapStyle();
        renderSheet();
        showToast(`${getStyleDef(id).label} 스타일 적용`);
      }
      return;
    }
    if (el.dataset.space) {
      const p = SPACE_PRESETS.find((x) => x.id === el.dataset.space);
      if (p) {
        pushUndo();
        data.settings.spaceTop = p.top;
        data.settings.spaceBottom = p.bottom;
        data.settings.stars = p.stars;
        data.settings.aurora = p.aurora;
        saveStore();
        redrawSpace();
        drawOverlayNow(currentState);
        renderSheet();
      }
      return;
    }
    if (el.dataset.accent) {
      pushUndo();
      data.settings.accent = el.dataset.accent;
      saveStore();
      applyMapStyleProps();
      drawOverlayNow(currentState);
      renderSheet();
      return;
    }
    if (el.dataset.camMode) {
      pushUndo();
      data.settings.cameraMode = el.dataset.camMode as CameraMode;
      saveStore();
      refreshAll({ resolve: false });
      renderSheet();
      return;
    }
    if (el.dataset.labelMode) {
      pushUndo();
      data.settings.labelMode = el.dataset.labelMode as LabelMode;
      saveStore();
      drawOverlayNow(currentState);
      renderSheet();
      return;
    }
    if (el.dataset.distance) {
      pushUndo();
      data.settings.distanceMode = el.dataset.distance as DistanceMode;
      saveStore();
      updateTimelineUI(currentState);
      drawOverlayNow(currentState);
      renderSheet();
      return;
    }
    if (el.dataset.music) {
      const t = el.dataset.music as MusicTrack;
      pushUndo();
      data.settings.musicTrack = t;
      saveStore();
      if (playing) {
        if (t === 'off') musicEngine.stop();
        else void musicEngine.start(t, data.settings.musicVolume);
      }
      renderSheet();
      showToast(t === 'off' ? '음악을 껐어요' : '재생을 누르면 음악이 함께 나와요');
      return;
    }
    if (el.dataset.aspect) {
      pushUndo();
      data.settings.aspect = el.dataset.aspect as AspectId;
      saveStore();
      applyAspect();
      renderSheet();
      return;
    }
    if (el.dataset.res) {
      pushUndo();
      data.settings.resolution = parseInt(el.dataset.res) === 1080 ? 1080 : 720;
      saveStore();
      renderSheet();
      return;
    }
    if (el.dataset.fps) {
      pushUndo();
      data.settings.fps = parseInt(el.dataset.fps) === 60 ? 60 : 30;
      saveStore();
      renderSheet();
      return;
    }
  });

  sheetBody.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.classList.contains('pause-input')) {
      const i = parseInt(t.dataset.i || '-1');
      const v = clamp(parseFloat(t.value) || 0, 0, 10);
      if (data.stops[i] && data.stops[i].pause !== v) {
        data.stops[i].pause = v;
        saveStore();
        refreshAll({ resolve: false });
      }
      return;
    }
    if (t.id === 'space-top' || t.id === 'space-bottom') {
      pushUndo();
      if (t.id === 'space-top') data.settings.spaceTop = t.value;
      else data.settings.spaceBottom = t.value;
      saveStore();
      redrawSpace();
      drawOverlayNow(currentState);
      renderSheet();
      return;
    }
    if (t.id === 'accent-custom') {
      pushUndo();
      data.settings.accent = t.value;
      saveStore();
      applyMapStyleProps();
      drawOverlayNow(currentState);
      renderSheet();
      return;
    }
    if (t.type === 'checkbox') {
      const map: Record<string, [keyof Settings, 'visual' | 'timeline' | 'mapData' | 'none']> = {
        't-stars': ['stars', 'visual'],
        't-aurora': ['aurora', 'visual'],
        't-highlight': ['showHighlight', 'visual'],
        't-borders': ['showBorders', 'visual'],
        't-dynamic': ['dynamicAltitude', 'timeline'],
        't-country': ['showCountryLabels', 'visual'],
        't-city': ['showCityLabels', 'visual'],
        't-collision': ['labelCollision', 'visual'],
        't-intro': ['introEnabled', 'timeline'],
        't-outro': ['outroEnabled', 'timeline'],
      };
      const m = map[t.id];
      if (m) {
        pushUndo();
        (data.settings as any)[m[0]] = t.checked;
        saveStore();
        if (m[1] === 'visual') {
          redrawSpace();
          applyMapStyleProps();
          drawOverlayNow(currentState);
        } else if (m[1] === 'timeline') {
          refreshAll({ resolve: false });
        }
      }
      return;
    }
    if (t.id === 'in-title' || t.id === 'in-sub' || t.id === 'out-title' || t.id === 'out-sub') {
      pushUndo();
      const val = t.value;
      if (t.id === 'in-title') data.settings.title = val;
      else if (t.id === 'in-sub') data.settings.subtitle = val;
      else if (t.id === 'out-title') data.settings.outroTitle = val;
      else data.settings.outroSubtitle = val;
      saveStore();
      refreshAll({ resolve: false });
      return;
    }
  });

  sheetBody.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.type !== 'range') return;
    const val = parseFloat(t.value);
    switch (t.id) {
      case 'line-width': {
        data.settings.lineWidth = val;
        const lb = $('#lw-val');
        if (lb) lb.textContent = val.toFixed(1);
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'start-zoom': {
        data.settings.startZoom = val;
        const lb = $('#sz-val');
        if (lb) lb.textContent = val.toFixed(1);
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'end-zoom': {
        data.settings.endZoom = val;
        const lb = $('#ez-val');
        if (lb) lb.textContent = val.toFixed(1);
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'pitch': {
        data.settings.pitch = val;
        const lb = $('#pt-val');
        if (lb) lb.textContent = `${Math.round(val)}°`;
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'pace': {
        data.settings.pace = val;
        const lb = $('#pace-val');
        if (lb) lb.textContent = `${val.toFixed(2)}×`;
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'intro-dur': {
        data.settings.introDuration = val;
        const lb = $('#in-dur-val');
        if (lb) lb.textContent = `${val.toFixed(1)}s`;
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'outro-dur': {
        data.settings.outroDuration = val;
        const lb = $('#out-dur-val');
        if (lb) lb.textContent = `${val.toFixed(1)}s`;
        saveStore();
        refreshAll({ resolve: false });
        return;
      }
      case 'music-vol': {
        data.settings.musicVolume = val;
        const lb = $('#vol-val');
        if (lb) lb.textContent = `${Math.round(val * 100)}%`;
        musicEngine.setVolume(val);
        saveStore();
        return;
      }
    }
  });
}

// extra buttons inside tabs that are easier to bind through delegation on sheetBody click
function bindExtraSheetButtons(): void {
  sheetBody.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('#ex-record')) {
      closeSheet();
      void startRecording();
      return;
    }
    if (t.closest('#ex-present')) {
      closeSheet();
      enterPresent(true);
      return;
    }
    if (t.closest('#ex-png')) {
      void exportPng();
      return;
    }
    if (t.closest('#music-pick')) {
      pickFiles('audio/*', false, (files) => {
        if (!files.length) return;
        const name = musicEngine.setCustomFile(files[0]);
        pushUndo();
        data.settings.musicTrack = 'custom';
        saveStore();
        if (activeTab === 'widgets') renderSheet();
        showToast(`음악 파일: ${name}`);
      });
      return;
    }
  });
}

function moveStop(from: number, to: number): void {
  mutate(() => {
    const stops = data.stops;
    // move stop and its attached segment: rebuild segments by keeping colors aligned to gaps
    const segsBefore = data.segments.slice();
    const [st] = stops.splice(from, 1);
    stops.splice(to, 0, st);
    // after reorder the leg segments keep their original index meaning; if from<to shift like array splice
    const segs = segsBefore.slice();
    if (from < to) {
      // stop moved down: its outgoing segment moves with it? Simpler: rotate affected segments
      const [sg] = segs.splice(from, 1);
      segs.splice(to - 1 < 0 ? 0 : to - 1, 0, sg);
    } else {
      const [sg] = segs.splice(from - 1, 1);
      segs.splice(to, 0, sg);
    }
    data.segments = segs;
    data.widgets = data.widgets.filter((w) => w.type !== 'ruler');
  }, { resolve: true, toastMsg: '순서를 바꿨어요' });
}

// ---------------- aspect ----------------
function applyAspect(): void {
  document.body.dataset.aspect = data.settings.aspect;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      map.resize();
      resizeStageCanvases();
      if (playing) {
        renderAt(curT, 0.016, true);
      } else if (previewIdle) {
        applyIdle();
      } else {
        renderAt(curT, null, true);
      }
    });
  });
}

// ---------------- bindings ----------------
function bindEvents(): void {
  // brand + icons
  $('#brand-logo').innerHTML = uiSvg('globe', 20);
  $('#btn-undo').innerHTML = uiSvg('undo', 20);
  $('#btn-trips').innerHTML = uiSvg('folder', 20);
  $('#btn-search').innerHTML = uiSvg('search', 20);
  $('#search-ico').innerHTML = uiSvg('search', 18);
  $('#search-close').innerHTML = uiSvg('close', 16);
  $('#sheet-close').innerHTML = uiSvg('close', 18);
  fsFab.innerHTML = uiSvg('fullscreen', 20);
  recFab.innerHTML = uiSvg('record', 18);
  $('#present-exit').innerHTML = uiSvg('close', 20);
  $('#present-play').innerHTML = uiSvg('play', 22);
  dock.querySelectorAll('.dock-ico').forEach((el) => {
    el.innerHTML = uiSvg((el as HTMLElement).dataset.ico || 'route', 20);
  });
  updatePlayUI();

  // top bar
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-trips').addEventListener('click', openTripsModal);
  $('#btn-search').addEventListener('click', () => {
    if (searchPanel.hidden) openSearch();
    else closeSearch();
  });
  tripTitleInput.addEventListener('change', () => {
    const v = tripTitleInput.value.trim() || '이름 없는 여행';
    trip.name = v;
    tripTitleInput.value = v;
    saveStore();
  });

  // search
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => doSearch(searchInput.value), 340);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(searchTimer);
      doSearch(searchInput.value);
    } else if (e.key === 'Escape') closeSearch();
  });
  $('#search-close').addEventListener('click', closeSearch);
  searchResults.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('.search-item') as HTMLElement | null;
    if (!b) return;
    const idx = parseInt(b.dataset.idx || '-1');
    const r = searchItems[idx];
    if (r) {
      addPlaceResult(r);
      closeSearch();
    }
  });
  document.addEventListener('click', (e) => {
    if (searchPanel.hidden) return;
    const t = e.target as HTMLElement;
    if (t.closest('#search-panel') || t.closest('#btn-search')) return;
    closeSearch();
  });

  // dock
  dock.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('.dock-btn') as HTMLElement | null;
    if (!b) return;
    openSheet(b.dataset.tab || 'route');
  });
  $('#sheet-close').addEventListener('click', closeSheet);

  // fabs
  playFab.addEventListener('click', () => {
    if (playing) pausePlay();
    else startPlay(previewIdle || curT >= timeline.total - 0.01);
  });
  fsFab.addEventListener('click', () => enterPresent(true));
  recFab.addEventListener('click', () => {
    if (recording) finishRecording();
    else void startRecording();
  });

  // scrubber
  scrubber.addEventListener('input', () => {
    if (playing) pausePlay();
    const f = parseInt(scrubber.value) / 1000;
    seekTo(f * timeline.total, true);
  });
  presentScrubber.addEventListener('input', () => {
    if (playing) pausePlay();
    presentScrubber.closest('#present-bar')?.classList.remove('hidden-bar');
    const f = parseInt(presentScrubber.value) / 1000;
    seekTo(f * timeline.total, true);
  });

  // present bar
  $('#present-exit').addEventListener('click', (e) => {
    e.stopPropagation();
    exitPresent();
  });
  $('#present-play').addEventListener('click', (e) => {
    e.stopPropagation();
    if (playing) pausePlay();
    else startPlay(previewIdle || curT >= timeline.total - 0.01);
  });
  presentBar.addEventListener('click', (e) => e.stopPropagation());
  stageWrap.addEventListener('click', () => {
    if (!presenting) return;
    if (presentBar.classList.contains('hidden-bar')) showPresentBarTemporarily();
    else presentBar.classList.toggle('hidden-bar');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (presenting) exitPresent();
      else if (!modalRoot.hidden) closeModal();
      else if (!searchPanel.hidden) closeSearch();
      else if (activeTab) closeSheet();
    } else if (e.key === ' ' && !presenting && !(document.activeElement as HTMLElement)?.matches('input,textarea,select')) {
      e.preventDefault();
      if (playing) pausePlay();
      else startPlay(previewIdle || curT >= timeline.total - 0.01);
    }
  });

  // modal backdrop
  modalRoot.addEventListener('click', (e) => {
    if (e.target === modalRoot) closeModal();
  });

  bindSheetEvents();
  bindExtraSheetButtons();
  updateUndoUI();

  // resize
  const ro = new ResizeObserver(() => {
    if (!map) return;
    map.resize();
    resizeStageCanvases();
    if (playing || !timeline) return;
    if (previewIdle) applyIdle();
    else drawOverlayNow(currentState);
  });
  ro.observe(stage);

  // global callback for async icon/flag loads
  (globalThis as any).__requestOverlayRedraw__ = scheduleOverlayRedraw;
}

async function boot(): Promise<void> {
  initStore();
  document.body.dataset.aspect = data.settings.aspect;
  tripTitleInput.value = trip.name;
  // initial timeline so map install has data ready
  const legs0 = buildLegs(data.stops, data.segments, data.settings);
  timeline = buildTimeline(legs0, data.stops, data.settings);
  currentState = idleState(timeline);

  try {
    const r = await fetch(`${import.meta.env.BASE_URL}data/countries.json`);
    countriesGeo = await r.json();
  } catch {
    countriesGeo = { type: 'FeatureCollection', features: [] };
  }

  initMap();
  bindEvents();
  preloadVehicleIcons();
  resizeStageCanvases();

  // once the map loaded the first style (style.load -> installLayers) we apply idle
  map.once('load', () => {
    if (!layersReady) installLayers();
    resizeStageCanvases();
    map.resize();
    refreshAll({ resolve: true });
  });
  // fallback in case load already fired
  setTimeout(() => {
    if (layersReady && !currentState) refreshAll({ resolve: true });
  }, 2500);
  requestAnimationFrame(() => resizeStageCanvases());
}

void boot();
