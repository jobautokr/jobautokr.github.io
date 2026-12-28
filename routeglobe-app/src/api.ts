import { koCountry } from './geo';

export interface PlaceResult {
  name: string;
  label: string;
  lat: number;
  lon: number;
  country?: string;
  countryCode?: string;
}

async function nominatimSearch(query: string, signal?: AbortSignal): Promise<PlaceResult[]> {
  const out: PlaceResult[] = [];
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=7&addressdetails=1&accept-language=ko&q=${encodeURIComponent(query)}`,
      { signal, headers: { Accept: 'application/json' } },
    );
    if (r.ok) {
      const j = await r.json();
      for (const it of j) {
        const a = it.address || {};
        const cc = (a.country_code || '').toUpperCase();
        const name = it.name || a.city || a.town || a.village || it.display_name?.split(',')[0] || query;
        out.push({
          name,
          label: it.display_name || name,
          lat: parseFloat(it.lat),
          lon: parseFloat(it.lon),
          country: cc ? koCountry(cc, a.country) : a.country,
          countryCode: cc || undefined,
        });
      }
    }
  } catch (e) {
    if ((e as any)?.name === 'AbortError') throw e;
  }
  return out;
}

async function photonSearch(query: string, signal?: AbortSignal): Promise<PlaceResult[]> {
  const out: PlaceResult[] = [];
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=7`, { signal });
    if (r.ok) {
      const j = await r.json();
      for (const f of j.features || []) {
        const p = f.properties || {};
        const name = p.name || p.city || p.state || p.country;
        if (!name) continue;
        const cc = (p.countrycode || '').toUpperCase();
        const parts = [name];
        if (p.state && p.state !== name) parts.push(p.state);
        if (p.country && p.country !== name) parts.push(p.country);
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        out.push({
          name,
          label: parts.join(', '),
          lat: coords[1],
          lon: coords[0],
          country: cc ? koCountry(cc, p.country) : p.country,
          countryCode: cc || undefined,
        });
      }
    }
  } catch (e) {
    if ((e as any)?.name === 'AbortError') throw e;
  }
  return out;
}

async function openMeteoSearch(query: string, signal?: AbortSignal): Promise<PlaceResult[]> {
  const out: PlaceResult[] = [];
  try {
    const r = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=ko&format=json`,
      { signal },
    );
    if (r.ok) {
      const j = await r.json();
      for (const it of j.results || []) {
        const cc = (it.country_code || '').toUpperCase();
        const parts = [it.name];
        if (it.admin1 && it.admin1 !== it.name) parts.push(it.admin1);
        if (it.country) parts.push(it.country);
        out.push({
          name: it.name,
          label: parts.join(', '),
          lat: it.latitude,
          lon: it.longitude,
          country: cc ? koCountry(cc, it.country) : it.country,
          countryCode: cc || undefined,
        });
      }
    }
  } catch (e) {
    if ((e as any)?.name === 'AbortError') throw e;
  }
  return out;
}

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<PlaceResult[]> {
  const query = q.trim();
  if (!query) return [];
  // 1) Nominatim (best relevance for Korean city names & landmarks; browser sends Referer + UA)
  let out = await nominatimSearch(query, signal);
  // 2) Photon (komoot) free fallback
  if (!out.length) out = await photonSearch(query, signal);
  // 3) Open-Meteo geocoding (city names, Korean)
  if (!out.length) out = await openMeteoSearch(query, signal);
  // dedupe close results
  const seen = new Set<string>();
  const dedup: PlaceResult[] = [];
  for (const r of out) {
    const key = `${r.name.toLowerCase()}|${r.lat.toFixed(2)}|${r.lon.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(r);
  }
  return dedup.slice(0, 8);
}

export async function geocodeOne(q: string): Promise<PlaceResult | null> {
  const res = await searchPlaces(q);
  return res[0] || null;
}
export interface ReverseResult {
  name: string;
  country?: string;
  countryCode?: string;
}

export async function reverseGeocode(lat: number, lon: number): Promise<ReverseResult> {
  // 1) BigDataCloud free client API (localized)
  try {
    const r = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=ko`,
    );
    if (r.ok) {
      const j = await r.json();
      const cc = (j.countryCode || '').toUpperCase();
      const name =
        j.city || j.locality || j.principalSubdivision || j.countryName || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      return { name, country: cc ? koCountry(cc, j.countryName) : j.countryName, countryCode: cc || undefined };
    }
  } catch {
    /* ignore */
  }
  // 2) Nominatim reverse fallback
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=ko`,
    );
    if (r.ok) {
      const j = await r.json();
      const a = j.address || {};
      const cc = (a.country_code || '').toUpperCase();
      const name = j.name || a.city || a.town || a.village || a.county || a.state || j.display_name?.split(',')[0];
      return { name: name || `${lat.toFixed(2)}, ${lon.toFixed(2)}`, country: cc ? koCountry(cc, a.country) : a.country, countryCode: cc || undefined };
    }
  } catch {
    /* ignore */
  }
  return { name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` };
}

export interface OsrmResult {
  path: [number, number][];
  km: number;
  seconds: number;
}

const OSRM_BASES: Record<string, string[]> = {
  car: [
    'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
    'https://router.project-osrm.org/route/v1/driving/',
  ],
  bike: [
    'https://routing.openstreetmap.de/routed-bike/route/v1/driving/',
    'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
  ],
  foot: [
    'https://routing.openstreetmap.de/routed-foot/route/v1/driving/',
    'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
  ],
};

export async function routeOsrm(
  kind: 'car' | 'bike' | 'foot',
  a: [number, number], // [lon,lat]
  b: [number, number],
): Promise<OsrmResult | null> {
  const bases = OSRM_BASES[kind] || OSRM_BASES.car;
  const coords = `${a[0].toFixed(5)},${a[1].toFixed(5)};${b[0].toFixed(5)},${b[1].toFixed(5)}`;
  for (const base of bases) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 9000);
      const r = await fetch(`${base}${coords}?overview=full&geometries=geojson&alternatives=false&steps=false`, {
        signal: ctrl.signal,
      });
      clearTimeout(to);
      if (!r.ok) continue;
      const j = await r.json();
      if (j.code !== 'Ok' || !j.routes?.length) continue;
      const route = j.routes[0];
      const path = route.geometry?.coordinates as [number, number][];
      if (!path || path.length < 2) continue;
      return { path, km: route.distance / 1000, seconds: route.duration || 0 };
    } catch {
      /* try next */
    }
  }
  return null;
}

// ---------- flag images (for canvas badges) ----------
const flagCache = new Map<string, HTMLImageElement | 'failed' | 'loading'>();
const flagWaiters = new Map<string, ((img: HTMLImageElement | null) => void)[]>();

export function getFlagImage(code?: string): HTMLImageElement | null {
  if (!code || code.length !== 2) return null;
  const cc = code.toLowerCase();
  const cur = flagCache.get(cc);
  if (cur === 'failed') return null;
  if (cur && cur !== 'loading') return cur;
  if (!cur) {
    flagCache.set(cc, 'loading');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      flagCache.set(cc, img);
      (flagWaiters.get(cc) || []).forEach((w) => w(img));
      flagWaiters.delete(cc);
    };
    img.onerror = () => {
      flagCache.set(cc, 'failed');
      (flagWaiters.get(cc) || []).forEach((w) => w(null));
      flagWaiters.delete(cc);
    };
    img.src = `https://flagcdn.com/w80/${cc}.png`;
  }
  return null;
}

export function preloadFlags(codes: (string | undefined)[], onLoaded: () => void): void {
  let pending = 0;
  for (const code of codes) {
    if (!code || code.length !== 2) continue;
    const cc = code.toLowerCase();
    if (flagCache.get(cc) && flagCache.get(cc) !== 'loading' && flagCache.get(cc) !== 'failed') continue;
    if (flagCache.get(cc) === 'failed') continue;
    pending++;
    const done = () => {
      pending--;
      if (pending <= 0) onLoaded();
    };
    if (!flagWaiters.has(cc)) flagWaiters.set(cc, []);
    flagWaiters.get(cc)!.push(done);
    getFlagImage(code);
  }
  if (pending === 0) onLoaded();
}

// ---------- image cache for photos (data URLs) ----------
const photoCache = new Map<string, HTMLImageElement | 'loading'>();
export function getPhotoImage(src?: string, onLoad?: () => void): HTMLImageElement | null {
  if (!src) return null;
  const cur = photoCache.get(src);
  if (cur && cur !== 'loading') return cur;
  if (cur === 'loading') return null;
  photoCache.set(src, 'loading');
  const img = new Image();
  img.onload = () => {
    photoCache.set(src, img);
    onLoad?.();
  };
  img.onerror = () => photoCache.delete(src);
  img.src = src;
  return null;
}
