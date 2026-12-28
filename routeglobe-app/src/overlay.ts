import type { PlayState, Timeline } from './route';
import type { Settings, Stop, Widget } from './types';
import { formatDistance, kmToDisplay, flagEmoji } from './geo';
import { getFlagImage, getPhotoImage } from './api';
import { TRANSPORT_GLYPH } from './icons';

export const FONT_STACK = `Inter, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif`;

export interface Projected {
  x: number;
  y: number;
  occluded: boolean;
}

export interface OverlayEnv {
  W: number;
  H: number;
  state: PlayState;
  tl: Timeline;
  settings: Settings;
  widgets: Widget[];
  project: (lon: number, lat: number) => Projected;
  clock: number;
  flagVersion: number;
  requestRedraw: () => void;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function hexToRgba(hex: string, alpha: number): string {
  let h = (hex || '#3ecf8e').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  if (isNaN(n)) return `rgba(62,207,142,${alpha})`;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function font(weight: number, size: number): string {
  return `${weight} ${size}px ${FONT_STACK}`;
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const s = Math.max(w / iw, h / ih);
  const sw = w / s;
  const sh = h / s;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function overlaps(a: Rect, b: Rect, pad = 3): boolean {
  return !(a.x + a.w + pad < b.x || b.x + b.w + pad < a.x || a.y + a.h + pad < b.y || b.y + b.h + pad < a.y);
}

function inView(x: number, y: number, W: number, H: number, margin = 60): boolean {
  return x > -margin && y > -margin && x < W + margin && y < H + margin;
}

export function drawOverlay(ctx: CanvasRenderingContext2D, env: OverlayEnv): void {
  const { W, H, state, tl, settings, widgets } = env;
  const stops = tl.stops;
  const n = stops.length;
  if (!n) return;
  const accent = settings.accent || '#3ecf8e';
  const isIdle = state.phase === 'idle';
  const project = env.project;

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const mode = settings.labelMode;
  const showAll = isIdle || mode === 'always';
  const isStopShown = (idx: number): boolean => {
    if (showAll) return true;
    if (mode === 'current') return idx === state.currentStop;
    return idx < state.reachedCount; // visited
  };

  // ---------- visited stop rings & current pulse ----------
  const reached = isIdle ? n : state.reachedCount;
  for (let i = 0; i < Math.min(n, reached); i++) {
    const p = project(stops[i].lon, stops[i].lat);
    if (p.occluded || !inView(p.x, p.y, W, H)) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 7.2, 0, Math.PI * 2);
    ctx.strokeStyle = i === state.currentStop && !isIdle ? '#ffffff' : accent;
    ctx.lineWidth = 1.7;
    ctx.globalAlpha = 0.95;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (!isIdle && state.currentStop >= 0 && state.currentStop < n && state.phase !== 'intro') {
    const cur = stops[state.currentStop];
    const p = project(cur.lon, cur.lat);
    if (!p.occluded && inView(p.x, p.y, W, H)) {
      for (let k = 0; k < 2; k++) {
        const ph = ((env.clock * 0.55 + k * 0.5) % 1 + 1) % 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 7.5 + ph * 18, 0, Math.PI * 2);
        ctx.strokeStyle = accent;
        ctx.globalAlpha = (1 - ph) * 0.65;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  }

  // ---------- trail glow is in WebGL layer; here: vehicle icon ----------
  if (!isIdle && state.phase === 'travel') {
    const leg = tl.legs[state.legIndex];
    if (leg && leg.transport !== 'invisible' && leg.transport !== 'line') {
      const p = project(state.pos[0], state.pos[1]);
      if (!p.occluded && inView(p.x, p.y, W, H)) {
        // compute screen heading from two nearby projected points
        const pt = env.state;
        const lookAhead = 6; // km ahead for stable screen angle
        // approximate ahead point using heading & destination
        const rad = (pt.heading * Math.PI) / 180;
        const dLat = Math.cos(rad) * 0.05;
        const dLon = (Math.sin(rad) * 0.05) / Math.max(0.15, Math.cos((pt.pos[1] * Math.PI) / 180));
        const ahead = project(pt.pos[0] + dLon, pt.pos[1] + dLat);
        let rot = 0;
        if (!ahead.occluded) {
          const dx = ahead.x - p.x;
          const dy = ahead.y - p.y;
          if (Math.hypot(dx, dy) > 0.5) rot = Math.atan2(dy, dx) + Math.PI / 2;
        }
        const icon = getVehicleIcon(leg.transport);
        // soft halo under the transport icon
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, 15, 0, Math.PI * 2);
        ctx.fillStyle = hexToRgba(leg.color, 0.28);
        ctx.fill();
        ctx.restore();
        if (icon) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(rot + ((icon.rotation || 0) * Math.PI) / 180);
          const size = 40;
          ctx.shadowColor = 'rgba(0,0,0,0.6)';
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 2;
          ctx.drawImage(icon.canvas, -size / 2, -size / 2, size, size);
          ctx.restore();
        } else {
          ctx.save();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = 'rgba(0,0,0,0.45)';
          ctx.shadowBlur = 4;
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  // ---------- label collision system ----------
  const placed: Rect[] = [];
  const canPlace = (r: Rect): boolean => {
    if (settings.labelCollision) {
      for (const o of placed) if (overlaps(r, o, 4)) return false;
    }
    placed.push(r);
    return true;
  };

  // order: current stop first, then most recently reached
  const order: number[] = [];
  for (let i = 0; i < n; i++) if (isStopShown(i)) order.push(i);
  order.sort((a, b) => {
    const ca = a === state.currentStop && !isIdle ? 1 : 0;
    const cb = b === state.currentStop && !isIdle ? 1 : 0;
    if (ca !== cb) return cb - ca;
    return b - a;
  });

  // ---------- stop photo cards ----------
  for (const i of order) {
    const st = stops[i];
    if (!st.photos || !st.photos.length) continue;
    const p = project(st.lon, st.lat);
    if (p.occluded || !inView(p.x, p.y, W, H) || p.x > W - 120 || p.y < 110) continue;
    // pop-in animation when arriving at a stop
    let appears = 1;
    if (!isIdle && tl.pauseStart[i] != null) {
      const arrive = i === 0 ? 0 : tl.pauseStart[i];
      const dt = state.t - arrive;
      if (dt < 0) continue;
      const q = Math.min(1, dt / 0.32);
      appears = 1 - Math.pow(1 - q, 3);
    }
    const photos = st.photos.slice(0, 4);
    const cell = 56;
    const pad = 5;
    const cols = photos.length === 1 ? 1 : 2;
    const rows = photos.length === 1 ? 1 : photos.length <= 2 ? 1 : 2;
    const cw = cols * cell + pad * 2 + (cols - 1) * 3;
    const ch = (photos.length === 1 ? 74 : rows * cell) + pad * 2 + (rows - 1) * 3;
    const x = Math.min(W - cw - 10, p.x + 16);
    const y = p.y - ch - 18;
    if (y < 60) continue;
    let need = false;
    for (const ph of photos) if (!getPhotoImage(ph, env.requestRedraw)) need = true;
    if (need) env.requestRedraw();
    ctx.save();
    ctx.globalAlpha = appears;
    ctx.translate(x + cw / 2, y + ch / 2);
    ctx.scale(0.85 + 0.15 * appears, 0.85 + 0.15 * appears);
    ctx.translate(-(x + cw / 2), -(y + ch / 2));
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    rr(ctx, x, y, cw, ch, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (idx >= photos.length) break;
        const img = getPhotoImage(photos[idx], env.requestRedraw);
        const ix = x + pad + c * (cell + 3);
        const iy = y + pad + r * (cell + 3);
        ctx.save();
        rr(ctx, ix, iy, cell, cell, 4);
        ctx.clip();
        if (img) {
          drawImageCover(ctx, img, ix, iy, cell, cell);
        } else {
          ctx.fillStyle = '#d7dde8';
          ctx.fillRect(ix, iy, cell, cell);
        }
        ctx.restore();
        idx++;
      }
    }
    ctx.restore();
    placed.push({ x, y, w: cw, h: ch });
  }

  // ---------- country badges ----------
  if (settings.showCountryLabels) {
    const seen = new Set<string>();
    // anchor per country = first shown stop of that country (in chronological order)
    const anchors: { code: string; name: string; stopIdx: number }[] = [];
    for (let i = 0; i < n; i++) {
      if (!isStopShown(i)) continue;
      const st = stops[i];
      const key = (st.countryCode || st.country || st.name || '').toUpperCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      anchors.push({ code: st.countryCode || '', name: st.country || st.countryCode || st.name, stopIdx: i });
    }
    // priority: current stop's country first, then latest
    anchors.sort((a, b) => {
      const ca = a.stopIdx === state.currentStop && !isIdle ? 1 : 0;
      const cb = b.stopIdx === state.currentStop && !isIdle ? 1 : 0;
      if (ca !== cb) return cb - ca;
      return b.stopIdx - a.stopIdx;
    });
    for (const a of anchors) {
      const st = stops[a.stopIdx];
      const p = project(st.lon, st.lat);
      if (p.occluded || !inView(p.x, p.y, W, H, 10)) continue;
      const text = a.name;
      const fs = 13.5;
      ctx.font = font(600, fs);
      const tw = ctx.measureText(text).width;
      const hasFlag = !!a.code && a.code.length === 2;
      const flagW = 19;
      const flagH = 13;
      const padL = 9;
      const padR = 11;
      const gap = hasFlag ? 6 : 0;
      const bw = padL + (hasFlag ? flagW + gap : 0) + tw + padR;
      const bh = 27;
      const bx = Math.round(Math.max(4, Math.min(W - bw - 4, p.x - bw / 2)));
      const by = Math.round(Math.max(4, p.y - 20 - bh));
      const rect: Rect = { x: bx, y: by, w: bw, h: bh };
      if (!canPlace(rect)) continue;

      // pill
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      rr(ctx, bx, by, bw, bh, 9);
      ctx.fillStyle = hexToRgba(accent, 0.5);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      // gradient sheen
      const g = ctx.createLinearGradient(bx, by, bx, by + bh);
      g.addColorStop(0, 'rgba(255,255,255,0.20)');
      g.addColorStop(1, 'rgba(255,255,255,0.02)');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.30)';
      ctx.lineWidth = 1;
      rr(ctx, bx + 0.5, by + 0.5, bw - 1, bh - 1, 9);
      ctx.stroke();

      let cx = bx + padL;
      if (hasFlag) {
        const img = getFlagImage(a.code);
        if (img) {
          ctx.save();
          rr(ctx, cx, by + (bh - flagH) / 2, flagW, flagH, 3);
          ctx.clip();
          drawImageCover(ctx, img, cx, by + (bh - flagH) / 2, flagW, flagH);
          ctx.restore();
          ctx.strokeStyle = 'rgba(255,255,255,0.35)';
          ctx.lineWidth = 0.8;
          rr(ctx, cx + 0.3, by + (bh - flagH) / 2 + 0.3, flagW - 0.6, flagH - 0.6, 3);
          ctx.stroke();
        } else {
          ctx.font = font(500, 13);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.fillText(flagEmoji(a.code), cx + flagW / 2, by + bh / 2 + 0.5);
          ctx.textAlign = 'left';
          env.requestRedraw();
        }
        cx += flagW + gap;
      }
      ctx.font = font(600, fs);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 3;
      ctx.fillText(text, cx, by + bh / 2 + 0.5);
      ctx.restore();
    }
  }

  // ---------- city labels ----------
  if (settings.showCityLabels) {
    for (const i of order) {
      const st = stops[i];
      const p = project(st.lon, st.lat);
      if (p.occluded || !inView(p.x, p.y, W, H, 10)) continue;
      const fs = 12.5;
      ctx.font = font(600, fs);
      const tw = ctx.measureText(st.name).width;
      const bw = tw + 14;
      const bh = 20;
      const bx = Math.round(Math.max(4, Math.min(W - bw - 4, p.x - bw / 2)));
      const by = Math.round(p.y + 13);
      const rect: Rect = { x: bx, y: by, w: bw, h: bh };
      if (!canPlace(rect)) continue;
      ctx.save();
      rr(ctx, bx, by, bw, bh, 6);
      ctx.fillStyle = 'rgba(4,8,16,0.42)';
      ctx.fill();
      ctx.font = font(600, fs);
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0,0,0,0.7)';
      ctx.shadowBlur = 4;
      ctx.fillText(st.name, p.x, by + bh / 2 + 0.5);
      ctx.restore();
    }
  }

  // ---------- widgets ----------
  for (const w of widgets) drawWidget(ctx, w, env, project, accent);

  // ---------- distance HUD (Mult style "+3668 km") ----------
  if (settings.distanceMode !== 'off' && state.phase !== 'intro' && state.phase !== 'idle') {
    const disp = formatDistance(state.traveledKm, settings.distanceMode === 'mi' ? 'mi' : 'km');
    let hx = W * 0.5 + 16;
    let hy = H * 0.52;
    let visible = true;
    const vp = project(state.pos[0], state.pos[1]);
    if (!vp.occluded && inView(vp.x, vp.y, W, H, -20)) {
      hx = vp.x + 28;
      hy = vp.y + 44;
    } else {
      // vehicle occluded (behind globe) → hide to keep the globe clean
      visible = false;
    }
    if (visible) {
      hx = Math.max(54, Math.min(W - 90, hx));
      hy = Math.max(40, Math.min(H - 40, hy));
      ctx.save();
      ctx.textAlign = 'left';
      ctx.shadowColor = 'rgba(0,0,0,0.75)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 1;
      ctx.font = font(700, 20);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 3;
      const big = `+${disp.value}`;
      ctx.strokeText(big, hx, hy);
      ctx.fillText(big, hx, hy);
      const bw = ctx.measureText(big).width;
      ctx.font = font(600, 11.5);
      ctx.strokeText(disp.unit, hx + bw + 4, hy + 4);
      ctx.fillText(disp.unit, hx + bw + 4, hy + 4);
      ctx.restore();
    }
  }

  // ---------- intro title card ----------
  if (settings.introEnabled && settings.showTitle && state.phase === 'intro' && tl.introDur > 0) {
    const t = state.t;
    const dur = tl.introDur;
    const fin = Math.min(1, t / 0.35);
    const fout = Math.min(1, Math.max(0, (dur - t) / 0.4));
    const alpha = Math.max(0, Math.min(fin, fout));
    if (alpha > 0.01) {
      const scale = 0.95 + 0.05 * Math.min(1, t / 0.5);
      drawTitleCard(ctx, W, H, settings.title || '나의 여행', settings.subtitle || '', alpha, scale, accent, 30, 14.5);
    }
  }

  // ---------- outro title card ----------
  if (settings.outroEnabled && state.phase === 'outro') {
    const local = state.t - tl.outroStart;
    const fin = Math.min(1, local / 0.4);
    const fout = tl.outroDur > 0 ? Math.min(1, Math.max(0, (tl.total - state.t) / 0.3)) : 1;
    const alpha = Math.max(0, Math.min(fin, fout));
    if (alpha > 0.01) {
      const unit = settings.distanceMode === 'mi' ? 'mi' : 'km';
      const totalTxt = `${Math.round(kmToDisplay(tl.totalKm, settings.distanceMode === 'mi' ? 'mi' : 'km'))} ${unit}`;
      const countryCount = new Set(stops.map((s) => s.countryCode || s.country || s.name)).size;
      const sub =
        settings.outroSubtitle && settings.outroSubtitle.trim()
          ? settings.outroSubtitle
          : `${stops.length}개 장소 · ${countryCount}개 국가 · ${totalTxt}`;
      drawTitleCard(ctx, W, H, settings.outroTitle || '여행 완성!', sub, alpha, 1, accent, 30, 14.5);
    }
  }

  // ---------- attribution ----------
  ctx.save();
  ctx.font = font(500, 9.5);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.shadowColor = 'rgba(0,0,0,0.4)';
  ctx.shadowBlur = 2;
  ctx.fillText('© Esri · OpenStreetMap', 10, H - 10);
  ctx.restore();

  ctx.restore();
}

function drawTitleCard(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  title: string,
  subtitle: string,
  alpha: number,
  scale: number,
  accent: string,
  titleSize: number,
  subSize: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(800, titleSize);
  const tw = ctx.measureText(title).width;
  ctx.font = font(500, subSize);
  const sw = subtitle ? ctx.measureText(subtitle).width : 0;
  const w = Math.max(tw, sw) + 56;
  const h = subtitle ? titleSize + subSize + 46 : titleSize + 34;
  const cx = W / 2;
  const cy = H * 0.44;
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 6;
  rr(ctx, -w / 2, -h / 2, w, h, 20);
  ctx.fillStyle = 'rgba(6,10,18,0.55)';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = hexToRgba(accent, 0.55);
  ctx.lineWidth = 1.2;
  rr(ctx, -w / 2 + 0.6, -h / 2 + 0.6, w - 1.2, h - 1.2, 20);
  ctx.stroke();
  ctx.font = font(800, titleSize);
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = 6;
  ctx.fillText(title, 0, subtitle ? -subSize / 2 - 2 : 0);
  if (subtitle) {
    ctx.font = font(500, subSize);
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillText(subtitle, 0, titleSize / 2 + 2);
  }
  ctx.restore();
}

function drawWidget(
  ctx: CanvasRenderingContext2D,
  w: Widget,
  env: OverlayEnv,
  project: (lon: number, lat: number) => Projected,
  accent: string,
): void {
  const { W, H, settings } = env;
  const col = w.color || accent;
  if (w.type === 'ruler') {
    const a = env.tl.stops[w.startStop ?? 0];
    const b = env.tl.stops[w.endStop ?? 1];
    if (!a || !b) return;
    const pa = project(a.lon, a.lat);
    const pb = project(b.lon, b.lat);
    if (pa.occluded || pb.occluded) return;
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.8;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
    ctx.setLineDash([]);
    // end ticks
    for (const p of [pa, pb]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
    }
    // label at midpoint
    const mx = (pa.x + pb.x) / 2;
    const my = (pa.y + pb.y) / 2 - 14;
    const dKm = Math.max(1, distanceBetweenStops(a, b));
    const mode = settings.distanceMode === 'off' ? 'km' : settings.distanceMode;
    const disp = formatDistance(dKm, mode);
    const txt = `${disp.value} ${disp.unit}`;
    ctx.font = font(700, 12.5);
    const tw = ctx.measureText(txt).width;
    const bw = tw + 18;
    const bh = 24;
    ctx.shadowColor = 'rgba(0,0,0,0.4)';
    ctx.shadowBlur = 8;
    rr(ctx, mx - bw / 2, my - bh / 2, bw, bh, 12);
    ctx.fillStyle = 'rgba(6,10,18,0.78)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    rr(ctx, mx - bw / 2 + 0.5, my - bh / 2 + 0.5, bw - 1, bh - 1, 12);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(txt, mx, my + 0.5);
    ctx.restore();
    return;
  }
  if (w.lat == null || w.lon == null) return;
  const p = project(w.lon, w.lat);
  if (p.occluded || !inView(p.x, p.y, W, H, 20)) return;

  if (w.type === 'beacon') {
    ctx.save();
    for (let k = 0; k < 3; k++) {
      const ph = ((env.clock * 0.5 + k / 3) % 1 + 1) % 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5 + ph * 26, 0, Math.PI * 2);
      ctx.strokeStyle = col;
      ctx.globalAlpha = (1 - ph) * 0.85;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = col;
    ctx.shadowBlur = 10;
    ctx.fill();
    ctx.restore();
    return;
  }

  if (w.type === 'caption') {
    const text = (w.text || '').trim();
    if (!text) return;
    ctx.save();
    ctx.font = font(600, 13);
    const tw = Math.min(ctx.measureText(text).width, 230);
    const bw = tw + 24;
    const bh = 30;
    const x = p.x - bw / 2;
    const y = p.y - bh / 2 - 18;
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    rr(ctx, x, y, bw, bh, 10);
    ctx.fillStyle = 'rgba(6,10,18,0.8)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.4;
    rr(ctx, x + 0.7, y + 0.7, bw - 1.4, bh - 1.4, 10);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(text.length > 26 ? text.slice(0, 25) + '…' : text, p.x, y + bh / 2 + 0.5);
    ctx.restore();
    return;
  }

  if (w.type === 'sticker') {
    const em = (w.emoji || '✨').trim().slice(0, 8) || '✨';
    ctx.save();
    ctx.font = `44px "Apple Color Emoji", "Noto Color Emoji", "Segoe UI Emoji", ${FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    ctx.fillText(em, p.x, p.y - 14);
    ctx.restore();
    return;
  }

  if (w.type === 'photo') {
    const img = getPhotoImage(w.photo, env.requestRedraw);
    const cw = 112;
    const ih = 92;
    const caption = (w.text || '').trim();
    const ch = ih + 10 + (caption ? 22 : 0);
    const x = Math.max(6, Math.min(W - cw - 6, p.x - cw / 2));
    const y = Math.max(6, Math.min(H - ch - 6, p.y - ch - 18));
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    rr(ctx, x, y, cw, ch, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.save();
    rr(ctx, x + 5, y + 5, cw - 10, ih, 3);
    ctx.clip();
    if (img) drawImageCover(ctx, img, x + 5, y + 5, cw - 10, ih);
    else {
      ctx.fillStyle = '#d7dde8';
      ctx.fillRect(x + 5, y + 5, cw - 10, ih);
    }
    ctx.restore();
    if (caption) {
      ctx.font = font(600, 11);
      ctx.fillStyle = '#1d2635';
      ctx.textAlign = 'center';
      ctx.fillText(caption.length > 16 ? caption.slice(0, 15) + '…' : caption, x + cw / 2, y + ih + 16);
    }
    ctx.restore();
  }
}

function distanceBetweenStops(a: Stop, b: Stop): number {
  // haversine inline to avoid import cycle
  const R = 6371.0088;
  const toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat);
  const dLon = toR(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------- rasterized vehicle icons ----------
import type { TransportId } from './types';
import { TRANSPORTS } from './types';

export interface VehicleIcon {
  canvas: HTMLCanvasElement;
  rotation: number;
}
const vehicleIcons = new Map<TransportId, VehicleIcon>();
const vehiclePending = new Set<TransportId>();

export function getVehicleIcon(id: TransportId): VehicleIcon | null {
  if (id === 'line' || id === 'invisible') return null;
  const hit = vehicleIcons.get(id);
  if (hit) return hit;
  if (vehiclePending.has(id)) return null;
  vehiclePending.add(id);
  // rasterize the SVG into a 96x96 canvas
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="#ffffff">${TRANSPORT_GLYPH[id] || ''}</svg>`;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = 96;
    cv.height = 96;
    const c = cv.getContext('2d')!;
    c.drawImage(img, 0, 0, 96, 96);
    vehicleIcons.set(id, { canvas: cv, rotation: TRANSPORTS[id]?.rotation || 0 });
    vehiclePending.delete(id);
    (globalThis as any).__requestOverlayRedraw__?.();
  };
  img.onerror = () => vehiclePending.delete(id);
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  return null;
}

export function preloadVehicleIcons(): void {
  for (const id of Object.keys(TRANSPORTS) as TransportId[]) {
    if (id !== 'line' && id !== 'invisible') getVehicleIcon(id);
  }
}
