export type TransportId =
  | 'plane'
  | 'paperplane'
  | 'helicopter'
  | 'balloon'
  | 'rocket'
  | 'car'
  | 'motorcycle'
  | 'camper'
  | 'bus'
  | 'train'
  | 'ship'
  | 'bicycle'
  | 'walking'
  | 'line'
  | 'invisible';

export type TransportKind = 'air' | 'car' | 'bike' | 'foot' | 'arc' | 'none';

export interface TransportMeta {
  label: string;
  kind: TransportKind;
  /** cruise speed in km per second at pace 1 */
  speed: number;
  minDur: number;
  bulge: number;
  /** extra rotation (deg) applied to the icon so its "nose" points along the travel direction (up = north) */
  rotation: number;
}

export const TRANSPORTS: Record<TransportId, TransportMeta> = {
  plane: { label: '비행기', kind: 'air', speed: 2600, minDur: 1.15, bulge: 0.2, rotation: -45 },
  paperplane: { label: '종이비행기', kind: 'air', speed: 2200, minDur: 1.1, bulge: 0.16, rotation: -45 },
  helicopter: { label: '헬리콥터', kind: 'air', speed: 1800, minDur: 1.1, bulge: 0.12, rotation: -90 },
  balloon: { label: '열기구', kind: 'air', speed: 1500, minDur: 1.1, bulge: 0.1, rotation: 0 },
  rocket: { label: '로켓', kind: 'air', speed: 3200, minDur: 1.0, bulge: 0.24, rotation: 0 },
  car: { label: '자동차', kind: 'car', speed: 900, minDur: 1.4, bulge: 0.05, rotation: 0 },
  motorcycle: { label: '오토바이', kind: 'car', speed: 900, minDur: 1.4, bulge: 0.05, rotation: -90 },
  camper: { label: '캠핑카', kind: 'car', speed: 850, minDur: 1.4, bulge: 0.05, rotation: -90 },
  bus: { label: '버스', kind: 'car', speed: 850, minDur: 1.4, bulge: 0.05, rotation: 0 },
  train: { label: '기차', kind: 'arc', speed: 1800, minDur: 1.2, bulge: 0.07, rotation: 0 },
  ship: { label: '배', kind: 'arc', speed: 1600, minDur: 1.2, bulge: 0.08, rotation: 0 },
  bicycle: { label: '자전거', kind: 'bike', speed: 700, minDur: 1.3, bulge: 0.05, rotation: -90 },
  walking: { label: '도보', kind: 'foot', speed: 600, minDur: 1.3, bulge: 0.04, rotation: -90 },
  line: { label: '선만', kind: 'arc', speed: 2600, minDur: 1.15, bulge: 0.12, rotation: 0 },
  invisible: { label: '안 보이기', kind: 'none', speed: 2600, minDur: 1.15, bulge: 0.12, rotation: 0 },
};

export const TRANSPORT_ORDER: TransportId[] = [
  'plane',
  'paperplane',
  'car',
  'train',
  'ship',
  'helicopter',
  'motorcycle',
  'camper',
  'bus',
  'bicycle',
  'walking',
  'balloon',
  'rocket',
  'line',
  'invisible',
];

export const PALETTE = [
  '#35d6e8',
  '#ff6b6b',
  '#3ee07a',
  '#ff5fa8',
  '#4d8dff',
  '#ffb347',
  '#b07bff',
  '#ffe066',
];

export type CameraMode = 'follow' | 'look' | 'swing';

export interface Stop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  country?: string;
  countryCode?: string;
  /** pause at this stop in seconds (except the first stop) */
  pause: number;
  /** up to 4 small photo data URLs */
  photos?: string[];
}

export interface Segment {
  transport: TransportId;
  color: string;
  /** per-segment overrides (null/undefined = use global settings) */
  width?: number | null;
  duration?: number | null;
  zoom?: number | null;
  pitch?: number | null;
  cameraMode?: CameraMode | null;
  /** imported or hand-drawn [lon,lat] track geometry */
  customPath?: [number, number][] | null;
}

export type WidgetType = 'caption' | 'sticker' | 'photo' | 'beacon' | 'ruler';

export interface Widget {
  id: string;
  type: WidgetType;
  lat?: number;
  lon?: number;
  text?: string;
  emoji?: string;
  photo?: string;
  startStop?: number;
  endStop?: number;
  color?: string;
}

export type MapStyleId = 'satellite' | 'dark' | 'light' | 'terrain' | 'classic' | 'eco';
export type AspectId = 'full' | '9:16' | '16:9';
export type DistanceMode = 'km' | 'mi' | 'off';
export type LabelMode = 'current' | 'visited' | 'always';
export type MusicTrack = 'off' | 'skyline' | 'horizon' | 'drift' | 'custom';

export interface Settings {
  mapStyle: MapStyleId;
  spaceTop: string;
  spaceBottom: string;
  stars: boolean;
  aurora: boolean;
  aspect: AspectId;
  distanceMode: DistanceMode;
  labelMode: LabelMode;
  labelCollision: boolean;
  showCountryLabels: boolean;
  showCityLabels: boolean;
  showHighlight: boolean;
  showBorders: boolean;
  lineWidth: number;
  startZoom: number;
  endZoom: number;
  pitch: number;
  cameraMode: CameraMode;
  dynamicAltitude: boolean;
  pace: number;
  title: string;
  subtitle: string;
  showTitle: boolean;
  introEnabled: boolean;
  introDuration: number;
  outroEnabled: boolean;
  outroTitle: string;
  outroSubtitle: string;
  outroDuration: number;
  accent: string;
  musicTrack: MusicTrack;
  musicVolume: number;
  resolution: 720 | 1080;
  fps: 30 | 60;
}

export const DEFAULT_SETTINGS: Settings = {
  mapStyle: 'satellite',
  spaceTop: '#02030a',
  spaceBottom: '#0a1226',
  stars: true,
  aurora: false,
  aspect: 'full',
  distanceMode: 'km',
  labelMode: 'visited',
  labelCollision: true,
  showCountryLabels: true,
  showCityLabels: true,
  showHighlight: true,
  showBorders: false,
  lineWidth: 2.6,
  startZoom: 3.7,
  endZoom: 2.0,
  pitch: 0,
  cameraMode: 'follow',
  dynamicAltitude: true,
  pace: 1,
  title: '세계 한 바퀴',
  subtitle: '서울에서 오클랜드까지',
  showTitle: true,
  introEnabled: true,
  introDuration: 2.4,
  outroEnabled: true,
  outroTitle: '여행 완성!',
  outroSubtitle: '',
  outroDuration: 2.8,
  accent: '#3ecf8e',
  musicTrack: 'off',
  musicVolume: 0.6,
  resolution: 720,
  fps: 30,
};

export interface RouteData {
  stops: Stop[];
  segments: Segment[];
  widgets: Widget[];
  settings: Settings;
}

export interface Trip {
  id: string;
  name: string;
  updatedAt: number;
  data: RouteData;
}

export interface TripStore {
  activeId: string;
  trips: Trip[];
}

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export const SPACE_PRESETS: { id: string; label: string; top: string; bottom: string; stars: boolean; aurora: boolean }[] = [
  { id: 'space', label: '우주', top: '#02030a', bottom: '#0a1226', stars: true, aurora: false },
  { id: 'midnight', label: '미드나잇', top: '#030a18', bottom: '#0e2148', stars: true, aurora: false },
  { id: 'aurora', label: '오로라', top: '#020c10', bottom: '#0a2330', stars: true, aurora: true },
  { id: 'nebula', label: '성운', top: '#0b0418', bottom: '#221040', stars: true, aurora: true },
  { id: 'ink', label: '먹색', top: '#000000', bottom: '#05070c', stars: true, aurora: false },
];
