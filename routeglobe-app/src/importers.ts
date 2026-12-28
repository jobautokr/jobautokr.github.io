import type { TransportId } from './types';

// ---------------- natural-language route parser ----------------
const TRANSPORT_WORDS: { id: TransportId; words: string[] }[] = [
  { id: 'paperplane', words: ['종이비행기', '종이 비행기', 'paper plane', 'paperplane'] },
  { id: 'helicopter', words: ['헬리콥터', '헬기', 'helicopter', 'heli'] },
  { id: 'motorcycle', words: ['오토바이', '바이크', '모터사이클', 'motorcycle', 'motorbike'] },
  { id: 'camper', words: ['캠핑카', '캠퍼', '카라반', 'camper', 'campervan', 'rv'] },
  { id: 'balloon', words: ['열기구', '풍선', 'hot air balloon', 'balloon'] },
  { id: 'bicycle', words: ['자전거', 'bicycle', 'bike', 'cycle'] },
  { id: 'walking', words: ['도보', '걷기', '걸어서', 'walking', 'walk', 'foot'] },
  { id: 'plane', words: ['비행기', '항공편', '항공', '비행', '플레인', 'airplane', 'plane', 'flight', 'fly'] },
  { id: 'train', words: ['기차', '열차', 'ktx', 'sr', 'train', 'rail'] },
  { id: 'ship', words: ['크루즈', '페리', '배편', '배', 'cruise', 'ferry', 'ship', 'boat'] },
  { id: 'rocket', words: ['로켓', 'rocket'] },
  { id: 'car', words: ['자동차', '드라이브', '렌트카', '차', 'drive', 'car'] },
  { id: 'bus', words: ['버스', 'bus'] },
  { id: 'invisible', words: ['안보이기', 'invisible', 'hidden'] },
  { id: 'line', words: ['직선', '선만', 'line only', 'line'] },
];

// sorted by word length desc so "종이비행기" matches before "비행기"
const WORD_TABLE: { word: string; id: TransportId }[] = [];
for (const t of TRANSPORT_WORDS) for (const w of t.words) WORD_TABLE.push({ word: w.toLowerCase(), id: t.id });
WORD_TABLE.sort((a, b) => b.word.length - a.word.length);

function findTransportInChunk(chunk: string): { transport?: TransportId; rest: string } {
  const low = chunk.toLowerCase();
  for (const { word, id } of WORD_TABLE) {
    const idx = low.indexOf(word);
    if (idx >= 0) {
      // avoid matching 'car' inside another latin word
      if (/^[a-z]+$/.test(word)) {
        const before = idx > 0 ? low[idx - 1] : ' ';
        const after = idx + word.length < low.length ? low[idx + word.length] : ' ';
        if (/[a-z]/.test(before) || /[a-z]/.test(after)) continue;
      }
      const rest = (chunk.slice(0, idx) + ' ' + chunk.slice(idx + word.length)).trim();
      return { transport: id, rest };
    }
  }
  return { rest: chunk };
}

function cleanPlaceName(s: string): string {
  return s
    .replace(/\b(by|via|with|on|using|to|from|then|and)\b/gi, ' ')
    .replace(/(으로|로|에서|까지|편|타고|이용해서?|거쳐서?|다음에?)\s*$/g, '')
    .replace(/^[\s,·:;~-]+|[\s,·:;~-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ParsedRouteItem {
  place: string;
  transport?: TransportId;
}

/** Parses "서울 -> 도쿄 비행기 -> 교토 기차" / "Seoul -> Tokyo by plane -> Kyoto by train" etc. */
export function parseRouteText(text: string): ParsedRouteItem[] {
  let s = text.trim();
  if (!s) return [];
  // "서울에서 도쿄" → "서울 -> 도쿄"
  s = s.replace(/([가-힣A-Za-z0-9]+)에서\s+/g, '$1 -> ');
  // "에서" without space e.g. "서울에서도쿄"
  s = s.replace(/([가-힣]{2,})에서(?=\S)/g, '$1 -> ');
  // arrows
  s = s.replace(/(?:->|=>|→|➡|⟶|—>|–>|\bto\b)/gi, '|');
  let chunks = s.split(/[|,\n，、]/).map((c) => c.trim()).filter(Boolean);
  if (chunks.length === 1) {
    // no separators — try splitting on transport words: "서울 도쿄 비행기 교토 기차"
    const low = chunks[0].toLowerCase();
    let hasTransport = WORD_TABLE.some((w) => low.includes(w.word));
    if (!hasTransport) {
      // space separated places
      chunks = chunks[0].split(/\s+/).filter(Boolean);
    }
  }
  const items: ParsedRouteItem[] = [];
  for (const chunk of chunks) {
    const { transport, rest } = findTransportInChunk(chunk);
    if (transport && !rest.trim()) {
      // transport-only chunk (e.g., "서울 | 비행기 | 도쿄" style) → attach to previous item's outgoing leg? we attach to previous item
      if (items.length) items[items.length - 1].transport = transport;
      continue;
    }
    // if chunk contains multiple transport words (e.g. "도쿄 비행기 교토 기차"), split around them
    let remaining = rest;
    const places: { place: string; transport?: TransportId }[] = [];
    let current = '';
    const lowRem = remaining.toLowerCase();
    // find all transport occurrences in order
    const matches: { idx: number; len: number; id: TransportId }[] = [];
    for (const { word, id } of WORD_TABLE) {
      let from = 0;
      while (true) {
        const i = lowRem.indexOf(word, from);
        if (i < 0) break;
        matches.push({ idx: i, len: word.length, id });
        from = i + word.length;
      }
    }
    matches.sort((a, b) => a.idx - b.idx);
    let cursor = 0;
    let pendingTransport: TransportId | undefined = transport;
    for (const m of matches) {
      if (m.idx < cursor) continue;
      const between = remaining.slice(cursor, m.idx).trim();
      if (between) {
        const first = pendingTransport;
        pendingTransport = undefined;
        const cleaned1 = cleanPlaceName(between);
        if (cleaned1) places.push({ place: cleaned1, transport: first });
      }
      pendingTransport = m.id;
      cursor = m.idx + m.len;
    }
    const tail = remaining.slice(cursor).trim();
    if (tail) {
      const cleaned = cleanPlaceName(tail);
      if (cleaned) places.push({ place: cleaned, transport: pendingTransport });
    }
    if (places.length) {
      items.push(...places);
    } else {
      const cleaned = cleanPlaceName(chunk);
      if (cleaned) items.push({ place: cleaned, transport: transport });
    }
  }
  return items;
}

// ---------------- Google Maps link parser ----------------
export interface MapsLinkItem {
  lat?: number;
  lon?: number;
  name?: string;
  shortLink?: boolean;
  raw: string;
}

export function parseGoogleMapsLinks(text: string): MapsLinkItem[] {
  const urls = text.match(/https?:\/\/[^\s<>"']+/g) || [];
  const items: MapsLinkItem[] = [];
  for (const raw of urls) {
    let url = raw;
    try {
      url = decodeURIComponent(raw);
    } catch {
      /* keep */
    }
    const low = url.toLowerCase();
    if (low.includes('goo.gl') || low.includes('maps.app')) {
      items.push({ shortLink: true, raw });
      continue;
    }
    const item: MapsLinkItem = { raw };
    // !3d<lat>!4d<lon> pin coordinate
    let m = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    if (m) {
      item.lat = parseFloat(m[1]);
      item.lon = parseFloat(m[2]);
    }
    if (item.lat == null) {
      // @<lat>,<lon>,<zoom>
      m = url.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
      if (m) {
        item.lat = parseFloat(m[1]);
        item.lon = parseFloat(m[2]);
      }
    }
    if (item.lat == null) {
      // ?q=lat,lon  / ?ll= / ?query=
      m = url.match(/[?&](?:q|query|ll|center|destination|sll)=(-?\d+(?:\.\d+)?)(?:,|%2C|\s+)(-?\d+(?:\.\d+)?)/i);
      if (m) {
        item.lat = parseFloat(m[1]);
        item.lon = parseFloat(m[2]);
      }
    }
    // place / search name
    m = url.match(/\/maps\/place\/([^/@?]+)/);
    if (m) {
      item.name = m[1].replace(/\+/g, ' ').trim();
    } else {
      m = url.match(/\/maps\/search\/([^/@?]+)/);
      if (m) item.name = m[1].replace(/\+/g, ' ').trim();
      else {
        const qm = url.match(/[?&]q=([^&]+)/);
        if (qm && !/^-?\d+(\.\d+)?(,|%2C)/.test(qm[1])) item.name = qm[1].replace(/\+/g, ' ').trim();
      }
    }
    if (item.lat != null || item.name) items.push(item);
  }
  return items;
}

// ---------------- GPX / KML / GeoJSON ----------------
export interface ParsedImport {
  waypoints: { name: string; lat: number; lon: number }[];
  tracks: { name?: string; path: [number, number][] }[];
}

export function parseGpx(text: string): ParsedImport {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const out: ParsedImport = { waypoints: [], tracks: [] };
  const wpts = Array.from(doc.getElementsByTagName('wpt'));
  for (const w of wpts) {
    const lat = parseFloat(w.getAttribute('lat') || '');
    const lon = parseFloat(w.getAttribute('lon') || '');
    if (!isFinite(lat) || !isFinite(lon)) continue;
    const name = w.getElementsByTagName('name')[0]?.textContent?.trim() || `지점 ${out.waypoints.length + 1}`;
    out.waypoints.push({ name, lat, lon });
  }
  const trks = Array.from(doc.getElementsByTagName('trk'));
  for (const trk of trks) {
    const name = trk.getElementsByTagName('name')[0]?.textContent?.trim();
    const segs = Array.from(trk.getElementsByTagName('trkseg'));
    for (const seg of segs) {
      const pts: [number, number][] = [];
      for (const p of Array.from(seg.getElementsByTagName('trkpt'))) {
        const lat = parseFloat(p.getAttribute('lat') || '');
        const lon = parseFloat(p.getAttribute('lon') || '');
        if (isFinite(lat) && isFinite(lon)) pts.push([lon, lat]);
      }
      if (pts.length >= 2) out.tracks.push({ name, path: pts });
    }
  }
  if (!out.tracks.length) {
    const rtes = Array.from(doc.getElementsByTagName('rte'));
    for (const rte of rtes) {
      const name = rte.getElementsByTagName('name')[0]?.textContent?.trim();
      const pts: [number, number][] = [];
      for (const p of Array.from(rte.getElementsByTagName('rtept'))) {
        const lat = parseFloat(p.getAttribute('lat') || '');
        const lon = parseFloat(p.getAttribute('lon') || '');
        if (isFinite(lat) && isFinite(lon)) pts.push([lon, lat]);
      }
      if (pts.length >= 2) out.tracks.push({ name, path: pts });
    }
  }
  return out;
}

export function parseKml(text: string): ParsedImport {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const out: ParsedImport = { waypoints: [], tracks: [] };
  const placemarks = Array.from(doc.getElementsByTagName('Placemark'));
  for (const pm of placemarks) {
    const name = pm.getElementsByTagName('name')[0]?.textContent?.trim() || '';
    const point = pm.getElementsByTagName('Point')[0];
    if (point) {
      const coord = point.getElementsByTagName('coordinates')[0]?.textContent?.trim() || '';
      const [lon, lat] = coord.split(',').map(parseFloat);
      if (isFinite(lat) && isFinite(lon)) out.waypoints.push({ name: name || `지점 ${out.waypoints.length + 1}`, lat, lon });
    }
    const line = pm.getElementsByTagName('LineString')[0];
    if (line) {
      const coord = line.getElementsByTagName('coordinates')[0]?.textContent?.trim() || '';
      const pts: [number, number][] = [];
      for (const tok of coord.split(/\s+/)) {
        const [lon, lat] = tok.split(',').map(parseFloat);
        if (isFinite(lat) && isFinite(lon)) pts.push([lon, lat]);
      }
      if (pts.length >= 2) out.tracks.push({ name, path: pts });
    }
  }
  return out;
}

export function parseGeoJson(text: string): ParsedImport {
  const j = JSON.parse(text);
  const out: ParsedImport = { waypoints: [], tracks: [] };
  const feats: any[] = j.type === 'FeatureCollection' ? j.features || [] : j.type === 'Feature' ? [j] : [{ type: 'Feature', geometry: j, properties: {} }];
  for (const f of feats) {
    const g = f.geometry || f;
    const name = f.properties?.name || f.properties?.NAME || f.properties?.title || '';
    if (!g) continue;
    if (g.type === 'Point') {
      const [lon, lat] = g.coordinates;
      if (isFinite(lat) && isFinite(lon)) out.waypoints.push({ name: name || `지점 ${out.waypoints.length + 1}`, lat, lon });
    } else if (g.type === 'MultiPoint') {
      for (const c of g.coordinates) {
        if (isFinite(c[1]) && isFinite(c[0])) out.waypoints.push({ name: name || `지점 ${out.waypoints.length + 1}`, lat: c[1], lon: c[0] });
      }
    } else if (g.type === 'LineString') {
      const pts = (g.coordinates as number[][]).map((c) => [c[0], c[1]] as [number, number]);
      if (pts.length >= 2) out.tracks.push({ name, path: pts });
    } else if (g.type === 'MultiLineString') {
      for (const line of g.coordinates as number[][][]) {
        const pts = line.map((c) => [c[0], c[1]] as [number, number]);
        if (pts.length >= 2) out.tracks.push({ name, path: pts });
      }
    } else if (g.type === 'Polygon') {
      // treat outer ring as a closed track
      const pts = (g.coordinates[0] as number[][]).map((c) => [c[0], c[1]] as [number, number]);
      if (pts.length >= 2) out.tracks.push({ name, path: pts });
    }
  }
  return out;
}

// ---------------- Photo EXIF GPS ----------------
export interface PhotoStop {
  lat: number;
  lon: number;
  time: number;
  filename: string;
  thumb: string; // dataURL
}

async function resizePhoto(file: File | Blob, maxDim = 420, quality = 0.72): Promise<string> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as any);
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    return cv.toDataURL('image/jpeg', quality);
  } catch {
    return '';
  }
}

export async function extractPhotoStops(
  files: File[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ located: PhotoStop[]; skipped: number }> {
  const exifr = (await import('exifr')).default;
  const located: PhotoStop[] = [];
  let skipped = 0;
  let done = 0;
  for (const file of files) {
    try {
      const gps = await exifr.gps(file).catch(() => null);
      let when: number | null = null;
      try {
        const meta = await exifr.parse(file, ['DateTimeOriginal', 'CreateDate', 'ModifyDate']);
        const d = meta?.DateTimeOriginal || meta?.CreateDate || meta?.ModifyDate;
        if (d instanceof Date) when = d.getTime();
      } catch {
        /* ignore */
      }
      if (gps && isFinite(gps.latitude) && isFinite(gps.longitude)) {
        const thumb = await resizePhoto(file, 420, 0.72);
        located.push({
          lat: gps.latitude,
          lon: gps.longitude,
          time: when || file.lastModified || Date.now(),
          filename: file.name,
          thumb,
        });
      } else {
        skipped++;
      }
    } catch {
      skipped++;
    }
    done++;
    onProgress?.(done, files.length);
  }
  located.sort((a, b) => a.time - b.time);
  return { located, skipped };
}

export async function readFileText(file: File): Promise<string> {
  return await file.text();
}

export async function fileToThumbDataUrl(file: File, maxDim = 420, quality = 0.72): Promise<string> {
  return await resizePhoto(file, maxDim, quality);
}
