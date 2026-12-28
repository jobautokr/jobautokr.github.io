import type { MusicTrack } from './types';

interface SynthDef {
  bpm: number;
  chords: number[][];
  arpType: OscillatorType;
  padType: OscillatorType;
  arpGain: number;
  padGain: number;
  bassGain: number;
  cutoff: number;
  arpOctave: number;
  pattern: number[];
}

const TRACKS: Record<string, SynthDef> = {
  skyline: {
    bpm: 92,
    chords: [
      [57, 60, 64],
      [53, 57, 60],
      [55, 60, 64],
      [55, 59, 62],
    ],
    arpType: 'triangle',
    padType: 'sine',
    arpGain: 0.085,
    padGain: 0.055,
    bassGain: 0.1,
    cutoff: 1500,
    arpOctave: 12,
    pattern: [0, 1, 2, 1, 0, 2, 1, 2],
  },
  horizon: {
    bpm: 112,
    chords: [
      [60, 64, 67],
      [59, 62, 67],
      [57, 60, 64],
      [53, 57, 60],
    ],
    arpType: 'triangle',
    padType: 'triangle',
    arpGain: 0.075,
    padGain: 0.04,
    bassGain: 0.11,
    cutoff: 1900,
    arpOctave: 12,
    pattern: [0, 1, 2, 1, 2, 0, 1, 2],
  },
  drift: {
    bpm: 76,
    chords: [
      [57, 62, 65],
      [58, 62, 65],
      [57, 60, 65],
      [55, 60, 64],
    ],
    arpType: 'sine',
    padType: 'sine',
    arpGain: 0.075,
    padGain: 0.06,
    bassGain: 0.085,
    cutoff: 1100,
    arpOctave: 12,
    pattern: [0, 2, 1, 2, 0, 1, 2, 1],
  },
};

const midi = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

export class MusicEngine {
  private ac: AudioContext | null = null;
  private master: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private timer: number | null = null;
  private step = 0;
  private nextTime = 0;
  private track: MusicTrack = 'off';
  private volume = 0.6;
  private playing = false;

  private customAudio: HTMLAudioElement | null = null;
  private customSrc: MediaElementAudioSourceNode | null = null;
  private customUrl: string | null = null;
  private customName = '';

  private ensure(): AudioContext {
    if (this.ac) return this.ac;
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    this.ac = new AC();
    this.master = this.ac!.createGain();
    this.master.gain.value = 0;
    this.filter = this.ac!.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 1500;
    this.filter.Q.value = 0.4;
    this.master.connect(this.filter);
    this.filter.connect(this.ac!.destination);
    try {
      this.streamDest = this.ac!.createMediaStreamDestination();
      this.filter.connect(this.streamDest);
    } catch {
      this.streamDest = null;
    }
    return this.ac!;
  }

  setCustomFile(file: File): string {
    if (this.customUrl) URL.revokeObjectURL(this.customUrl);
    this.customUrl = URL.createObjectURL(file);
    this.customName = file.name;
    if (this.customAudio) {
      this.customAudio.pause();
      this.customAudio.src = this.customUrl;
    }
    return file.name;
  }

  getCustomName(): string {
    return this.customName;
  }

  private ensureCustomAudio(): HTMLAudioElement {
    if (this.customAudio) return this.customAudio;
    const el = new Audio();
    el.loop = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    if (this.customUrl) el.src = this.customUrl;
    this.customAudio = el;
    return el;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && this.ac && this.playing) {
      this.master.gain.setTargetAtTime(this.volume, this.ac.currentTime, 0.05);
    }
  }

  async start(track: MusicTrack, volume: number): Promise<void> {
    this.stop();
    this.track = track;
    this.volume = volume;
    if (track === 'off') return;
    try {
      const ac = this.ensure();
      if (ac.state === 'suspended') await ac.resume();
      if (this.master) this.master.gain.setTargetAtTime(this.volume, ac.currentTime, 0.04);
      this.playing = true;

      if (track === 'custom') {
        const el = this.ensureCustomAudio();
        if (!this.customUrl && !el.src) {
          this.playing = false;
          return;
        }
        if (!this.customSrc) {
          try {
            this.customSrc = ac.createMediaElementSource(el);
            this.customSrc.connect(this.master!);
          } catch {
            /* already connected */
          }
        }
        el.currentTime = 0;
        await el.play().catch(() => {});
        return;
      }

      const def = TRACKS[track];
      if (!def) return;
      if (this.filter) this.filter.frequency.value = def.cutoff;
      this.step = 0;
      this.nextTime = ac.currentTime + 0.08;
      const stepDur = 60 / def.bpm / 2; // 8th note
      const tick = () => {
        if (!this.playing || !this.ac) return;
        const now = this.ac.currentTime;
        while (this.nextTime < now + 0.2) {
          this.scheduleStep(def, this.step, this.nextTime, stepDur);
          this.step++;
          this.nextTime += stepDur;
        }
      };
      tick();
      this.timer = window.setInterval(tick, 45);
    } catch {
      this.playing = false;
    }
  }

  stop(): void {
    this.playing = false;
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.customAudio) {
      try {
        this.customAudio.pause();
      } catch {
        /* ignore */
      }
    }
    if (this.master && this.ac) {
      this.master.gain.setTargetAtTime(0, this.ac.currentTime, 0.03);
    }
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getAudioTracks(): MediaStreamTrack[] {
    if (!this.playing || !this.streamDest) return [];
    return this.streamDest.stream.getAudioTracks();
  }

  private scheduleStep(def: SynthDef, step: number, t: number, stepDur: number): void {
    const ac = this.ac!;
    const master = this.master!;
    const barLen = 8;
    const bar = Math.floor(step / barLen);
    const idx = step % barLen;
    const chord = def.chords[bar % def.chords.length];

    // pad chord at each bar start
    if (idx === 0) {
      for (const note of chord) {
        for (const det of [-4, 4]) {
          const osc = ac.createOscillator();
          const g = ac.createGain();
          osc.type = def.padType;
          osc.frequency.value = midi(note - 12);
          osc.detune.value = det;
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(def.padGain, t + 0.7);
          g.gain.setValueAtTime(def.padGain, t + barLen * stepDur - 0.4);
          g.gain.linearRampToValueAtTime(0, t + barLen * stepDur + 0.6);
          osc.connect(g);
          g.connect(master);
          osc.start(t);
          osc.stop(t + barLen * stepDur + 0.7);
        }
      }
    }

    // bass
    if (idx === 0 || idx === 4) {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = midi(chord[0] - 24);
      const dur = stepDur * 3.5;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(def.bassGain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.05);
    }

    // arpeggio pluck
    const arpNote = chord[def.pattern[idx % def.pattern.length] % chord.length] + def.arpOctave;
    if (!(def === TRACKS.drift && idx % 2 === 1 && bar % 2 === 1)) {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = def.arpType;
      osc.frequency.value = midi(arpNote);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(def.arpGain, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + stepDur * 1.8);
      osc.connect(g);
      g.connect(master);
      osc.start(t);
      osc.stop(t + stepDur * 1.9);
    }
  }
}

export const musicEngine = new MusicEngine();
