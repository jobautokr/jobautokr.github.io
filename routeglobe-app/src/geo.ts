export const R_EARTH = 6371.0088;

const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function initialBearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function destinationPoint(lat: number, lon: number, bearingDeg: number, distKm: number): [number, number] {
  const d = distKm / R_EARTH;
  const b = toRad(bearingDeg);
  const p1 = toRad(lat);
  const l1 = toRad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((toDeg(l2) + 540) % 360) - 180, toDeg(p2)];
}

/** great-circle interpolation (spherical linear interpolation) — returns [lon, lat] */
export function slerpLonLat(lon1: number, lat1: number, lon2: number, lat2: number, f: number): [number, number] {
  const p1 = toRad(lat1);
  const l1 = toRad(lon1);
  const p2 = toRad(lat2);
  const l2 = toRad(lon2);
  const x1 = Math.cos(p1) * Math.cos(l1);
  const y1 = Math.cos(p1) * Math.sin(l1);
  const z1 = Math.sin(p1);
  const x2 = Math.cos(p2) * Math.cos(l2);
  const y2 = Math.cos(p2) * Math.sin(l2);
  const z2 = Math.sin(p2);
  const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
  const omega = Math.acos(dot);
  let a: number;
  let b: number;
  if (omega < 1e-6) {
    a = 1 - f;
    b = f;
  } else {
    const so = Math.sin(omega);
    a = Math.sin((1 - f) * omega) / so;
    b = Math.sin(f * omega) / so;
  }
  const x = a * x1 + b * x2;
  const y = a * y1 + b * y2;
  const z = a * z1 + b * z2;
  return [toDeg(Math.atan2(y, x)), toDeg(Math.atan2(z, Math.hypot(x, y)))];
}

/** Curved arc for a leg. On the 3D globe a great circle already curves over the surface;
 * we add a lateral bulge so the arc also reads as a curve on flat/zoomed views (Mult style). */
export function buildArc(
  lonA: number,
  latA: number,
  lonB: number,
  latB: number,
  bulge = 0.18,
): [number, number][] {
  const km = haversineKm(latA, lonA, latB, lonB);
  if (km < 3) return [[lonA, latA], [lonB, latB]];
  const n = Math.max(28, Math.min(150, Math.round(km / 55)));
  const base: [number, number][] = [];
  for (let i = 0; i <= n; i++) base.push(slerpLonLat(lonA, latA, lonB, latB, i / n));
  if (bulge <= 0.001) return base;

  const angular = km / R_EARTH; // radians
  const peakKm = bulge * angular * R_EARTH * 0.62;
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const off = peakKm * Math.sin(Math.PI * f);
    if (off < 0.05) {
      out.push(base[i]);
      continue;
    }
    const p = base[i];
    const q = base[Math.min(n, i + 1)];
    const pp = base[Math.max(0, i - 1)];
    const localBearing = initialBearing(pp[1], pp[0], q[1], q[0]);
    // bow to the "left" side of the direction of travel consistently
    out.push(destinationPoint(p[1], p[0], localBearing + 90, off));
  }
  return out;
}

/** make longitudes continuous along a path (no 180° jumps across the antimeridian) */
export function unwrapLonPath(path: [number, number][]): [number, number][] {
  if (!path.length) return path;
  const out: [number, number][] = [path[0]];
  let prev = path[0][0];
  for (let i = 1; i < path.length; i++) {
    let lon = path[i][0];
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    out.push([lon, path[i][1]]);
    prev = lon;
  }
  return out;
}

export interface PathInfo {
  cum: number[]; // km at each vertex
  total: number;
}

export function pathCumKm(path: [number, number][]): PathInfo {
  const cum = [0];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += haversineKm(path[i - 1][1], path[i - 1][0], path[i][1], path[i][0]);
    cum.push(total);
  }
  return { cum, total };
}

export interface AlongPoint {
  lon: number;
  lat: number;
  index: number;
  frac: number;
  bearing: number; // bearing of travel (0 = north, clockwise)
}

export function pointAlong(path: [number, number][], cum: number[], targetKm: number): AlongPoint {
  const n = path.length;
  if (n === 0) return { lon: 0, lat: 0, index: 0, frac: 0, bearing: 0 };
  const total = cum[n - 1];
  if (targetKm <= 0) {
    const b = n > 1 ? initialBearing(path[0][1], path[0][0], path[Math.min(2, n - 1)][1], path[Math.min(2, n - 1)][0]) : 0;
    return { lon: path[0][0], lat: path[0][1], index: 0, frac: 0, bearing: b };
  }
  if (targetKm >= total) {
    const last = n - 1;
    const b = n > 1 ? initialBearing(path[Math.max(0, last - 2)][1], path[Math.max(0, last - 2)][0], path[last][1], path[last][0]) : 0;
    return { lon: path[last][0], lat: path[last][1], index: last, frac: 0, bearing: b };
  }
  // binary search
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= targetKm) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo];
  const f = seg > 1e-9 ? (targetKm - cum[lo]) / seg : 0;
  const lon = path[lo][0] + (path[hi][0] - path[lo][0]) * f;
  const lat = path[lo][1] + (path[hi][1] - path[lo][1]) * f;
  const bearing = initialBearing(path[lo][1], path[lo][0], path[hi][1], path[hi][0]);
  return { lon, lat, index: lo, frac: f, bearing };
}

/** Ramer–Douglas–Peucker simplification in lon/lat space */
export function simplifyPath(path: [number, number][], tolDeg = 0.01): [number, number][] {
  if (path.length <= 2) return path.slice();
  const keep = new Uint8Array(path.length);
  keep[0] = 1;
  keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  const sqTol = tolDeg * tolDeg;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = path[a];
    const [bx, by] = path[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = -1;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = path[i];
      let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      const d = (px - cx) ** 2 + (py - cy) ** 2;
      if (d > maxD) {
        maxD = d;
        maxI = i;
      }
    }
    if (maxD > sqTol && maxI > 0) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < path.length; i++) if (keep[i]) out.push(path[i]);
  return out;
}

export function formatNumber(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** format like Mult: "+3668 km" (no thousands commas) */
export function formatDistance(km: number, mode: 'km' | 'mi'): { value: string; unit: string } {
  if (mode === 'mi') return { value: Math.round(km * 0.621371).toString(), unit: 'mi' };
  return { value: Math.max(0, Math.round(km)).toString(), unit: 'km' };
}

export function kmToDisplay(km: number, mode: 'km' | 'mi'): number {
  return mode === 'mi' ? km * 0.621371 : km;
}

// ---------- country helpers ----------
let regionNames: Intl.DisplayNames | null = null;
try {
  regionNames = new Intl.DisplayNames(['ko'], { type: 'region' });
} catch {
  regionNames = null;
}

const FALLBACK_KO: Record<string, string> = {
  KR: '대한민국', JP: '일본', CN: '중국', HK: '홍콩', TW: '대만', SG: '싱가포르', TH: '태국', VN: '베트남',
  MY: '말레이시아', ID: '인도네시아', PH: '필리핀', AE: '아랍에미리트', FR: '프랑스', GB: '영국', DE: '독일',
  IT: '이탈리아', ES: '스페인', NL: '네덜란드', CH: '스위스', AT: '오스트리아', TR: '튀르키예', US: '미국',
  CA: '캐나다', MX: '멕시코', BR: '브라질', AR: '아르헨티나', AU: '오스트레일리아', NZ: '뉴질랜드',
  IN: '인도', EG: '이집트', GR: '그리스', PT: '포르투갈', SE: '스웨덴', NO: '노르웨이', FI: '핀란드',
  DK: '덴마크', PL: '폴란드', RU: '러시아', ZA: '남아프리카공화국', QA: '카타르', SA: '사우디아라비아',
};

export function koCountry(code?: string, fallback?: string): string {
  if (!code) return fallback || '';
  const c = code.toUpperCase();
  if (FALLBACK_KO[c]) return FALLBACK_KO[c];
  try {
    const n = regionNames?.of(c);
    if (n && n !== c) return n;
  } catch {
    /* ignore */
  }
  return fallback || c;
}

export function flagEmoji(code?: string): string {
  if (!code || code.length !== 2) return '🌐';
  const cc = code.toUpperCase();
  return String.fromCodePoint(...[...cc].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

/** spherical centroid + max angular radius of a set of points (antimeridian-safe) */
export function sphericalSummary(points: { lat: number; lon: number }[]): {
  center: [number, number];
  radiusDeg: number;
} {
  if (!points.length) return { center: [0, 20], radiusDeg: 90 };
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    const la = toRad(p.lat);
    const lo = toRad(p.lon);
    x += Math.cos(la) * Math.cos(lo);
    y += Math.cos(la) * Math.sin(lo);
    z += Math.sin(la);
  }
  const n = Math.hypot(x, y, z) || 1;
  const clat = toDeg(Math.asin(z / n));
  const clon = toDeg(Math.atan2(y, x));
  let maxAng = 0;
  for (const p of points) {
    const d = haversineKm(clat, clon, p.lat, p.lon) / R_EARTH; // radians
    if (d > maxAng) maxAng = d;
  }
  return { center: [clon, clat], radiusDeg: Math.min(170, Math.max(1.5, toDeg(maxAng))) };
}
