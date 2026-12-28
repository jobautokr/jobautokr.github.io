import {
  TRANSPORTS,
  type CameraMode,
  type Segment,
  type Settings,
  type Stop,
  type TransportId,
  type TransportKind,
} from './types';
import {
  buildArc,
  haversineKm,
  pathCumKm,
  pointAlong,
  simplifyPath,
  sphericalSummary,
  unwrapLonPath,
} from './geo';
import { routeOsrm } from './api';

export interface LegRuntime {
  index: number;
  a: Stop;
  b: Stop;
  seg: Segment;
  transport: TransportId;
  kind: TransportKind;
  path: [number, number][];
  cum: number[];
  km: number;
  color: string;
  width: number;
  autoDuration: number;
  baseDuration: number;
  duration: number; // pace applied
  needsRouting?: boolean;
  fallback?: boolean;
  maxKm?: number; // distance of the original straight/great-circle (for altitude decisions)
}

interface RoutingCacheEntry {
  path: [number, number][];
  km: number;
}

const routingCache = new Map<string, RoutingCacheEntry>();

export function routingKeyFor(kind: TransportKind, a: Stop, b: Stop): string {
  return `${kind}:${a.lon.toFixed(4)},${a.lat.toFixed(4)};${b.lon.toFixed(4)},${b.lat.toFixed(4)}`;
}

export function defaultSegment(i: number, videoColor = '#35d6e8'): Segment {
  return { transport: 'plane', color: videoColor };
}

export function buildLegs(stops: Stop[], segments: Segment[], settings: Settings): LegRuntime[] {
  const legs: LegRuntime[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    const seg: Segment = segments[i] || defaultSegment(i);
    const meta = TRANSPORTS[seg.transport] || TRANSPORTS.plane;
    const kind = meta.kind;
    let path: [number, number][];
    let needsRouting = false;
    let fallback = false;
    const directKm = haversineKm(a.lat, a.lon, b.lat, b.lon);

    if (seg.customPath && seg.customPath.length >= 2) {
      path = simplifyPath(seg.customPath, Math.max(0.002, directKm / 4000));
    } else if (kind === 'car' || kind === 'bike' || kind === 'foot') {
      const key = routingKeyFor(kind, a, b);
      const hit = routingCache.get(key);
      if (hit) {
        path = hit.path;
      } else {
        path = buildArc(a.lon, a.lat, b.lon, b.lat, meta.bulge);
        needsRouting = true;
      }
    } else {
      path = buildArc(a.lon, a.lat, b.lon, b.lat, meta.bulge);
    }

    const pi = pathCumKm((path = unwrapLonPath(path)));
    const km = pi.total;
    const autoDuration = Math.max(meta.minDur, km / meta.speed);
    const baseDuration = seg.duration != null && seg.duration > 0 ? seg.duration : autoDuration;
    const duration = Math.max(0.25, baseDuration / Math.max(0.1, settings.pace));

    legs.push({
      index: i,
      a,
      b,
      seg,
      transport: seg.transport,
      kind,
      path,
      cum: pi.cum,
      km,
      color: seg.color || '#35d6e8',
      width: seg.width != null && seg.width > 0 ? seg.width : settings.lineWidth,
      autoDuration,
      baseDuration,
      duration,
      needsRouting,
      fallback,
      maxKm: directKm,
    });
  }
  return legs;
}

/** Fetches real road geometry for legs that need it. Returns true if any leg changed. */
export async function resolveRouting(legs: LegRuntime[]): Promise<boolean> {
  const pending = legs.filter((l) => l.needsRouting && !l.seg.customPath);
  if (!pending.length) return false;
  let changed = false;
  await Promise.all(
    pending.map(async (leg) => {
      if (leg.kind !== 'car' && leg.kind !== 'bike' && leg.kind !== 'foot') return;
      const key = routingKeyFor(leg.kind, leg.a, leg.b);
      const res = await routeOsrm(leg.kind, [leg.a.lon, leg.a.lat], [leg.b.lon, leg.b.lat]);
      if (res && res.path.length >= 2) {
        const tol = Math.max(0.002, leg.maxKm! / 3500);
        const path = unwrapLonPath(simplifyPath(res.path, tol));
        routingCache.set(key, { path, km: pathCumKm(path).total });
        changed = true;
      } else {
        // negative cache to avoid loops: keep arc
        routingCache.set(key, { path: leg.path, km: leg.km });
        leg.fallback = true;
      }
    }),
  );
  return changed;
}

export interface Timeline {
  legs: LegRuntime[];
  stops: Stop[];
  introDur: number;
  outroDur: number;
  total: number;
  legStart: number[];
  legEnd: number[];
  pauseStart: number[];
  pauseEnd: number[];
  legKmPrefix: number[];
  outroStart: number;
  totalKm: number;
}

export function buildTimeline(legs: LegRuntime[], stops: Stop[], settings: Settings): Timeline {
  const introDur = settings.introEnabled ? Math.max(0, settings.introDuration) : 0;
  let t = introDur;
  const legStart: number[] = [];
  const legEnd: number[] = [];
  const pauseStart: number[] = [];
  const pauseEnd: number[] = [];
  const legKmPrefix: number[] = [];
  let kmSum = 0;
  for (let i = 0; i < legs.length; i++) {
    legKmPrefix.push(kmSum);
    kmSum += legs[i].km;
    legStart.push(t);
    t += legs[i].duration;
    legEnd.push(t);
    const stopIdx = i + 1;
    const pause = Math.max(0, stops[stopIdx]?.pause ?? 0.9);
    pauseStart[stopIdx] = t;
    t += pause;
    pauseEnd[stopIdx] = t;
  }
  const outroStart = t;
  const outroDur = settings.outroEnabled ? Math.max(0, settings.outroDuration) : 0;
  t += outroDur;
  return {
    legs,
    stops,
    introDur,
    outroDur,
    total: Math.max(0.001, t),
    legStart,
    legEnd,
    pauseStart,
    pauseEnd,
    legKmPrefix,
    outroStart,
    totalKm: kmSum,
  };
}

export type Phase = 'idle' | 'intro' | 'travel' | 'pause' | 'outro';

export interface PlayState {
  t: number;
  phase: Phase;
  legIndex: number;
  legProgress: number;
  currentStop: number;
  reachedCount: number;
  traveledKm: number;
  totalKm: number;
  pos: [number, number]; // [lon, lat]
  heading: number;
  globalProgress: number;
}

export function stateAt(t: number, tl: Timeline): PlayState {
  const tt = Math.max(0, Math.min(tl.total, t));
  const n = tl.stops.length;
  const totalKm = tl.totalKm;
  const first = tl.stops[0];
  if (!n) {
    return {
      t: tt, phase: 'idle', legIndex: -1, legProgress: 0, currentStop: 0, reachedCount: 0,
      traveledKm: 0, totalKm: 0, pos: [0, 0], heading: 0, globalProgress: tt / tl.total,
    };
  }
  if (!tl.legs.length) {
    return {
      t: tt,
      phase: tt < tl.introDur ? 'intro' : 'outro',
      legIndex: -1,
      legProgress: 0,
      currentStop: 0,
      reachedCount: 1,
      traveledKm: 0,
      totalKm: 0,
      pos: [first.lon, first.lat],
      heading: 0,
      globalProgress: tt / tl.total,
    };
  }
  if (tt < tl.introDur) {
    return {
      t: tt,
      phase: 'intro',
      legIndex: -1,
      legProgress: 0,
      currentStop: 0,
      reachedCount: 1,
      traveledKm: 0,
      totalKm,
      pos: [first.lon, first.lat],
      heading: 0,
      globalProgress: tt / tl.total,
    };
  }
  const last = tl.legs.length - 1;
  for (let i = 0; i < tl.legs.length; i++) {
    const leg = tl.legs[i];
    if (tt < tl.legEnd[i]) {
      const p = Math.max(0, Math.min(1, (tt - tl.legStart[i]) / Math.max(0.0001, leg.duration)));
      const pt = pointAlong(leg.path, leg.cum, p * leg.km);
      return {
        t: tt,
        phase: 'travel',
        legIndex: i,
        legProgress: p,
        currentStop: i,
        reachedCount: i + 1,
        traveledKm: tl.legKmPrefix[i] + p * leg.km,
        totalKm,
        pos: [pt.lon, pt.lat],
        heading: pt.bearing,
        globalProgress: tt / tl.total,
      };
    }
    const stopIdx = i + 1;
    if (tt < tl.pauseEnd[stopIdx]) {
      const st = tl.stops[stopIdx];
      const prev = leg.path;
      const lastPt = prev[prev.length - 1];
      const prevB = pointAlong(leg.path, leg.cum, leg.km).bearing;
      return {
        t: tt,
        phase: 'pause',
        legIndex: i,
        legProgress: 1,
        currentStop: stopIdx,
        reachedCount: stopIdx + 1,
        traveledKm: tl.legKmPrefix[i] + leg.km,
        totalKm,
        pos: [lastPt[0] || st.lon, lastPt[1] || st.lat],
        heading: prevB,
        globalProgress: tt / tl.total,
      };
    }
  }
  const endStop = tl.stops[n - 1];
  const endLeg = tl.legs[last];
  const endPt = endLeg.path[endLeg.path.length - 1];
  return {
    t: tt,
    phase: 'outro',
    legIndex: last,
    legProgress: 1,
    currentStop: n - 1,
    reachedCount: n,
    traveledKm: totalKm,
    totalKm,
    pos: [endPt[0] || endStop.lon, endPt[1] || endStop.lat],
    heading: pointAlong(endLeg.path, endLeg.cum, endLeg.km).bearing,
    globalProgress: 1,
  };
}

export function idleState(tl: Timeline): PlayState {
  const n = tl.stops.length;
  const totalKm = tl.totalKm;
  if (!n) {
    return {
      t: 0, phase: 'idle', legIndex: -1, legProgress: 0, currentStop: -1, reachedCount: 0,
      traveledKm: 0, totalKm: 0, pos: [0, 0], heading: 0, globalProgress: 1,
    };
  }
  const lastLeg = tl.legs[tl.legs.length - 1];
  const lastStop = tl.stops[n - 1];
  let heading = 0;
  if (lastLeg) heading = pointAlong(lastLeg.path, lastLeg.cum, lastLeg.km).bearing;
  return {
    t: tl.total,
    phase: 'idle',
    legIndex: tl.legs.length - 1,
    legProgress: 1,
    currentStop: n - 1,
    reachedCount: n,
    traveledKm: totalKm,
    totalKm,
    pos: [lastStop.lon, lastStop.lat],
    heading,
    globalProgress: 1,
  };
}

/** coordinates of the path travelled so far (for the comet trail) */
export function traveledCoords(state: PlayState, tl: Timeline): [number, number][] {
  if (!tl.legs.length) return [];
  const out: [number, number][] = [];
  const upto = Math.max(0, Math.min(tl.legs.length - 1, state.legIndex));
  for (let i = 0; i < upto; i++) {
    const p = tl.legs[i].path;
    for (let k = 0; k < p.length - 1; k++) out.push(p[k]);
  }
  const leg = tl.legs[upto];
  if (state.legIndex < 0 || !leg) return out;
  if (state.legProgress >= 1) {
    for (let k = 0; k < leg.path.length; k++) out.push(leg.path[k]);
    return out;
  }
  if (state.legProgress <= 0) return out;
  const km = state.legProgress * leg.km;
  const pt = pointAlong(leg.path, leg.cum, km);
  const endIdx = Math.min(leg.path.length - 1, pt.index);
  for (let k = 0; k <= endIdx; k++) out.push(leg.path[k]);
  out.push([pt.lon, pt.lat]);
  return out;
}

// ---------------- camera targets ----------------
export interface CamTarget {
  lon: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

export function overviewCamera(
  stops: Stop[],
  settings: Settings,
  stageW: number,
  stageH: number,
): { center: [number, number]; zoom: number } {
  if (!stops.length) return { center: [20, 20], zoom: 1.2 };
  const summary = sphericalSummary(stops);
  const spanDeg = Math.min(340, summary.radiusDeg * 2 * 1.18);
  // globe regime: measured — the rendered globe diameter ≈ 290 * 2^zoom px
  const desiredGlobe = Math.min(stageW * 0.55, stageH * 0.62);
  const zGlobe = Math.log2(desiredGlobe / 290);
  // regional regime: 360° across 512*2^z px
  const desiredSpan = Math.min(stageW * 0.8, stageH * 0.5);
  const zFlat = Math.log2((desiredSpan * 360) / (spanDeg * 512));
  let zoom: number;
  if (spanDeg >= 150) {
    zoom = zGlobe;
  } else if (spanDeg <= 60) {
    zoom = zFlat;
  } else {
    const f = (spanDeg - 60) / (150 - 60);
    zoom = zFlat * (1 - f) + zGlobe * f;
  }
  zoom = Math.max(0.05, Math.min(5.2, zoom));
  return { center: summary.center, zoom };
}

function easeInOutCubic(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}
function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - x, 3);
}

export function cameraTargetFor(
  state: PlayState,
  tl: Timeline,
  settings: Settings,
  stageW: number,
  stageH: number,
  modeOverride?: CameraMode,
): CamTarget {
  const overview = overviewCamera(tl.stops, settings, stageW, stageH);
  if (state.phase === 'idle') {
    return { lon: overview.center[0], lat: overview.center[1], zoom: overview.zoom, pitch: 0, bearing: 0 };
  }
  if (!tl.legs.length) {
    return { lon: state.pos[0], lat: state.pos[1], zoom: settings.startZoom, pitch: settings.pitch, bearing: 0 };
  }
  const leg = state.legIndex >= 0 ? tl.legs[Math.min(state.legIndex, tl.legs.length - 1)] : null;
  const mode: CameraMode = leg?.seg.cameraMode || modeOverride || settings.cameraMode;

  if (state.phase === 'intro') {
    const p = tl.introDur > 0 ? Math.min(1, state.t / tl.introDur) : 1;
    const z0 = Math.max(0.15, settings.startZoom - 1.75);
    const zoom = z0 + (settings.startZoom - z0) * easeOutCubic(p);
    const st = tl.stops[0];
    return { lon: st.lon, lat: st.lat, zoom, pitch: settings.pitch, bearing: 0 };
  }

  if (state.phase === 'outro') {
    // zoom out to frame the full route
    const finalZoom = Math.min(overview.zoom === 0 ? overview.zoom : overview.zoom + 0.25, settings.endZoom);
    const local = tl.outroDur > 0 ? Math.min(1, (state.t - tl.outroStart) / Math.max(0.3, tl.outroDur * 0.6)) : 1;
    const e = easeInOutCubic(local);
    return {
      lon: overview.center[0],
      lat: overview.center[1],
      zoom: finalZoom,
      pitch: settings.pitch * (1 - e * 0.7),
      bearing: 0,
    };
  }

  // travel / pause
  const globalP = easeInOutCubic(Math.min(1, Math.max(0, state.t / tl.total)));
  // cruise zoom progressively zooms out from startZoom toward endZoom
  let zoom = settings.startZoom + (settings.endZoom - settings.startZoom) * globalP;
  if (leg) {
    const directKm = leg.maxKm ?? leg.km;
    const curLeg = tl.legs[state.legIndex] || leg;
    if (curLeg.seg.zoom != null && curLeg.seg.zoom > 0) {
      zoom = curLeg.seg.zoom;
    } else if (settings.dynamicAltitude) {
      // climb higher for long flights, drop lower for short hops
      const climb = Math.max(0, Math.min(1, (directKm - 500) / 6500)); // 0 short → 1 long
      const delta = 0.95 - climb * 1.9; // short hop +0.95, long flight -0.95
      const mid = state.phase === 'travel' ? Math.sin(Math.PI * state.legProgress) * -0.35 * climb : 0;
      zoom = zoom + delta * (state.phase === 'travel' ? 0.7 + 0.3 * Math.sin(Math.PI * state.legProgress) : 0.6) + mid;
    }
    if (state.phase === 'pause') {
      zoom += 0.35;
    }
  }
  zoom = Math.max(0.1, Math.min(11, zoom));
  const pitch = leg?.seg.pitch != null ? leg.seg.pitch : settings.pitch;

  if (mode === 'look') {
    // static overview centred on the route
    return { lon: overview.center[0], lat: overview.center[1], zoom: overview.zoom, pitch: 0, bearing: 0 };
  }
  if (mode === 'swing') {
    // chase camera — heading up, camera swings around the to travel direction
    const bearing = -state.heading;
    return { lon: state.pos[0], lat: state.pos[1], zoom: zoom, pitch: pitch + 12, bearing };
  }
  return { lon: state.pos[0], lat: state.pos[1], zoom, pitch, bearing: 0 };
}
