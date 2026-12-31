// Sound: soft generative music-box ambience via Tone.js (real library),
// plus synthesized cues. Music starts on first user interaction
// (browser autoplay rule), header toggle fades it in/out.
import type * as ToneTypes from 'tone';

class SoundDesign {
  private ctx: AudioContext | null = null;
  enabled = false; // cues follow music toggle
  musicOn = false;
  private tone: typeof ToneTypes | null = null;
  private musicNodes: { stop: () => void }[] = [];
  private master: ToneTypes.Gain | null = null;

  async startMusic(): Promise<boolean> {
    if (this.musicOn) return true;
    try {
      if (!this.tone) this.tone = await import('tone');
      const Tone = this.tone;
      await Tone.start();
      if (!this.master) {
        this.master = new Tone.Gain(0).toDestination();
        const verb = new Tone.Reverb({ decay: 8, wet: 0.62 }).connect(this.master);
        const musicBox = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'sine' },
          envelope: { attack: 0.012, decay: 2.2, sustain: 0, release: 2.4 },
          volume: -21,
        }).connect(verb);
        const pad = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: 'triangle' },
          envelope: { attack: 3.6, decay: 1, sustain: 0.5, release: 4 },
          volume: -35,
        }).connect(verb);
        // gentle lullaby-ish loop in C major pentatonic
        const melody = ['E5', null, 'G5', null, 'C6', null, 'G5', null, 'A5', null, 'G5', 'E5', null, 'D5', null, null,
          'E5', null, 'G5', null, 'A5', null, 'C6', null, 'D6', null, 'C6', 'A5', 'G5', null, null, null];
        let step = 0;
        const loop = new Tone.Loop((time) => {
          const note = melody[step % melody.length];
          if (note) musicBox.triggerAttackRelease(note, '8n', time, 0.36);
          if (step % 16 === 0) pad.triggerAttackRelease(step % 32 === 0 ? ['C4', 'E4', 'G4'] : ['F3', 'A3', 'C4'], '1m', time, 0.24);
          step++;
        }, '8n');
        Tone.getTransport().bpm.value = 56;
        loop.start(0);
        Tone.getTransport().start();
        this.musicNodes = [loop];
      }
      this.master.gain.rampTo(0.55, 3.2);
      this.musicOn = true;
      this.enabled = true;
      return true;
    } catch { return false; }
  }

  async toggleMusic(): Promise<boolean> {
    if (this.musicOn) {
      this.master?.gain.rampTo(0, 1.4);
      this.musicOn = false;
      this.enabled = false;
      return false;
    }
    return this.startMusic();
  }

  toggle(): boolean { void this.toggleMusic(); return !this.musicOn; }
  private ensure(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }
  private env(gain: GainNode, t: number, peak: number, dur: number) {
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }
  private beep(freq: number, dur: number, type: OscillatorType, peak = 0.12, slideTo?: number, delay = 0) {
    if (!this.enabled) return;
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    this.env(g, t, peak, dur);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.05);
  }
  private noise(dur: number, peak: number, filterFreq: number, type: BiquadFilterType = 'lowpass', delay = 0) {
    if (!this.enabled) return;
    const ctx = this.ensure(); if (!ctx) return;
    const t = ctx.currentTime + delay;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = filterFreq;
    const g = ctx.createGain(); this.env(g, t, peak, dur);
    src.connect(f).connect(g).connect(ctx.destination); src.start(t);
  }
  stamp() { this.noise(0.18, 0.32, 420); this.beep(72, 0.28, 'sine', 0.3, 38); this.noise(0.06, 0.18, 2400, 'highpass', 0.02); }
  pour() { this.noise(0.7, 0.14, 900, 'bandpass'); this.beep(320, 0.6, 'sine', 0.05, 520); }
  glug() { [0, 0.14, 0.3].forEach((d, i) => this.beep(180 - i * 30, 0.16, 'sine', 0.16, 90, d)); }
  refusal() { this.beep(165, 0.36, 'triangle', 0.08, 130); this.beep(164, 0.36, 'triangle', 0.08, 129, 0.02); }
  tinkle() { [1568, 2093, 2637].forEach((f, i) => this.beep(f, 0.35, 'sine', 0.045, undefined, i * 0.07)); }
  knit() { this.noise(0.05, 0.06, 3200, 'highpass'); this.beep(880, 0.05, 'triangle', 0.03); }
  poke() { this.beep(470, 0.18, 'sine', 0.08, 640); }
  crank() { for (let i = 0; i < 6; i++) this.noise(0.04, 0.08, 1800, 'bandpass', i * 0.09); }
  deliver() { this.stamp(); this.tinkle(); }
}
export const sound = new SoundDesign();
