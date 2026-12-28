import type { StyleSpecification } from 'maplibre-gl';
import type { MapStyleId, Settings } from './types';

export interface MapStyleDef {
  id: MapStyleId;
  label: string;
  desc: string;
  dark: boolean;
  tiles: string[];
  minzoom?: number;
  maxzoom: number;
  attribution: string;
  labels?: string[];
  labelOpacity?: number;
  paint?: Record<string, any>;
  swatch: string;
}

export const MAP_STYLES: MapStyleDef[] = [
  {
    id: 'satellite',
    label: '위성',
    desc: '실제 위성 지구본 (Mult 기본)',
    dark: true,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 19,
    attribution: 'Esri, Maxar, Earthstar Geographics',
    paint: { 'raster-saturation': 0.1, 'raster-contrast': 0.05 },
    swatch: 'linear-gradient(135deg,#0b2a55,#1f6f4a 45%,#d8b98a 80%)',
  },
  {
    id: 'dark',
    label: '다크',
    desc: '미니멀 다크 글로브',
    dark: true,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
    labels: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
    labelOpacity: 0.85,
    maxzoom: 16,
    attribution: 'Esri, HERE, Garmin',
    paint: { 'raster-contrast': 0.08 },
    swatch: 'linear-gradient(135deg,#0b0f1a,#1b2538 60%,#2c3d5c)',
  },
  {
    id: 'light',
    label: '라이트',
    desc: '밝고 깔끔한 미니멀',
    dark: false,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'],
    labels: ['https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}'],
    labelOpacity: 0.9,
    maxzoom: 16,
    attribution: 'Esri, HERE, Garmin',
    swatch: 'linear-gradient(135deg,#f4f6f8,#d9e2ec 60%,#a7c4d9)',
  },
  {
    id: 'terrain',
    label: '지형',
    desc: '지형도 / 등고선',
    dark: false,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 19,
    attribution: 'Esri, HERE, Garmin, USGS',
    swatch: 'linear-gradient(135deg,#cfd8b8,#9bb07a 55%,#7c9c8c)',
  },
  {
    id: 'classic',
    label: '클래식',
    desc: '클래식 거리 지도',
    dark: false,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 19,
    attribution: 'Esri, HERE, Garmin, USGS',
    swatch: 'linear-gradient(135deg,#f2ead9,#dfe7d0 55%,#a9cde3)',
  },
  {
    id: 'eco',
    label: '에코',
    desc: '자연 지형 (Physical)',
    dark: false,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Physical_Map/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 8,
    attribution: 'Esri',
    swatch: 'linear-gradient(135deg,#2f6b3a,#6ba368 45%,#2f6fa3 85%)',
  },
];

export function getStyleDef(id: MapStyleId): MapStyleDef {
  return MAP_STYLES.find((s) => s.id === id) || MAP_STYLES[0];
}

export function skySpec(dark: boolean): any {
  if (dark) {
    return {
      'sky-color': 'rgba(2,4,12,0.0)',
      'sky-horizon-blend': 0.5,
      'horizon-color': 'rgba(70,130,220,0.55)',
      'horizon-fog-blend': 0.65,
      'fog-color': 'rgba(25,55,110,0.25)',
      'fog-ground-blend': 0.35,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4.5, 1, 8, 0],
    };
  }
  return {
    'sky-color': 'rgba(200,225,255,0.0)',
    'sky-horizon-blend': 0.4,
    'horizon-color': 'rgba(120,170,240,0.4)',
    'horizon-fog-blend': 0.6,
    'fog-color': 'rgba(200,220,245,0.15)',
    'fog-ground-blend': 0.25,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4.5, 1, 8, 0],
  };
}

export function buildStyle(id: MapStyleId): StyleSpecification {
  const def = getStyleDef(id);
  const sources: any = {
    basemap: {
      type: 'raster',
      tiles: def.tiles,
      tileSize: 256,
      maxzoom: def.maxzoom,
      attribution: def.attribution,
    },
  };
  const layers: any[] = [
    {
      id: 'basemap',
      type: 'raster',
      source: 'basemap',
      paint: {
        'raster-fade-duration': 120,
        'raster-resampling': 'linear',
        ...(def.paint || {}),
      },
    },
  ];
  if (def.labels?.length) {
    sources['basemap-labels'] = {
      type: 'raster',
      tiles: def.labels,
      tileSize: 256,
      maxzoom: def.maxzoom,
    };
    layers.push({
      id: 'basemap-labels',
      type: 'raster',
      source: 'basemap-labels',
      paint: { 'raster-opacity': def.labelOpacity ?? 0.85, 'raster-fade-duration': 120 },
    });
  }
  const style: any = {
    version: 8,
    name: 'RouteGlobe ' + def.id,
    projection: { type: 'globe' },
    sky: skySpec(def.dark),
    sources,
    layers,
  };
  return style as StyleSpecification;
}

// ---------------- space background ----------------

function mulberry32(a: number) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Star {
  x: number;
  y: number;
  r: number;
  a: number;
  hue: number;
}

let starCache: Star[] | null = null;
function getStars(): Star[] {
  if (starCache) return starCache;
  const rnd = mulberry32(20261228);
  const arr: Star[] = [];
  for (let i = 0; i < 260; i++) {
    arr.push({
      x: rnd(),
      y: rnd(),
      r: 0.4 + rnd() * 1.25,
      a: 0.35 + rnd() * 0.65,
      hue: rnd(),
    });
  }
  starCache = arr;
  return arr;
}

/** Draws the outer-space backdrop (gradient + stars + optional aurora) in device pixels W×H. */
export function drawSpace(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  settings: Pick<Settings, 'spaceTop' | 'spaceBottom' | 'stars' | 'aurora'>,
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, settings.spaceTop);
  g.addColorStop(1, settings.spaceBottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  if (settings.aurora) {
    // soft aurora ribbons
    const base = Math.min(W, H);
    const ribbons = [
      { x: 0.22, y: 0.28, c1: 'rgba(40,220,170,0.22)', c2: 'rgba(40,120,220,0)' },
      { x: 0.78, y: 0.42, c1: 'rgba(120,80,240,0.2)', c2: 'rgba(40,80,200,0)' },
      { x: 0.5, y: 0.14, c1: 'rgba(60,200,255,0.14)', c2: 'rgba(20,60,160,0)' },
    ];
    for (const r of ribbons) {
      const rg = ctx.createRadialGradient(W * r.x, H * r.y, 0, W * r.x, H * r.y, base * 0.72);
      rg.addColorStop(0, r.c1);
      rg.addColorStop(0.55, r.c2.replace(/0\.\d+\)/, '0.06)'));
      rg.addColorStop(1, r.c2);
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    }
  }

  if (settings.stars) {
    const scale = Math.min(W, H) / 600;
    for (const s of getStars()) {
      const x = s.x * W;
      const y = s.y * H;
      const rad = s.r * Math.max(0.55, Math.min(2.2, scale));
      ctx.globalAlpha = s.a;
      // subtle star colors: mostly white, a few warm/cool
      ctx.fillStyle = s.hue > 0.85 ? '#ffe9c4' : s.hue > 0.7 ? '#cfe2ff' : '#ffffff';
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
      if (rad > 1.25) {
        ctx.globalAlpha = s.a * 0.35;
        ctx.beginPath();
        ctx.arc(x, y, rad * 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}
