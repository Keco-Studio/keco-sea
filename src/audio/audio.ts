/**
 * Every sound in the game is synthesised at runtime — no samples, no network.
 * Guns, sea, wind, gulls, and an original shanty that grows drums when the
 * shooting starts.
 */

type Ctx = AudioContext;

function noiseBuffer(ctx: Ctx, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    // leaky integrator -> pink-ish, which reads as water rather than static
    last = (last + 0.02 * white) / 1.02;
    d[i] = last * 3.6;
  }
  return buf;
}

export class Audio {
  private ctx: Ctx | null = null;
  private master!: GainNode;
  private sfxBus!: GainNode;
  private musicBus!: GainNode;
  private ambientBus!: GainNode;
  private noise!: AudioBuffer;
  private seaGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private started = false;
  muted = false;

  /** 0..1 — drives the drum layer and how hard the sea is pushed. */
  intensity = 0;
  private intensityNow = 0;

  // scheduler
  private nextNoteTime = 0;
  private step = 0;
  private tempo = 112; // dotted-quarter per minute, 6/8 feel

  start(): void {
    if (this.started) return;
    this.started = true;
    const C = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new C();
    const ctx = this.ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.85;
    this.master.connect(ctx.destination);

    // a touch of compression keeps broadsides from clipping the mix
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.25;
    comp.connect(this.master);

    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.9;
    this.sfxBus.connect(comp);

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = 0.22;
    this.musicBus.connect(comp);

    this.ambientBus = ctx.createGain();
    this.ambientBus.gain.value = 0.5;
    this.ambientBus.connect(comp);

    this.noise = noiseBuffer(ctx, 4);

    // ---- sea: looping pink noise through a slowly swept band
    const sea = ctx.createBufferSource();
    sea.buffer = this.noise;
    sea.loop = true;
    const seaFilter = ctx.createBiquadFilter();
    seaFilter.type = 'lowpass';
    seaFilter.frequency.value = 520;
    seaFilter.Q.value = 0.7;
    this.seaGain = ctx.createGain();
    this.seaGain.gain.value = 0.55;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.14;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.24;
    lfo.connect(lfoGain).connect(this.seaGain.gain);
    lfo.start();
    sea.connect(seaFilter).connect(this.seaGain).connect(this.ambientBus);
    sea.start();

    // ---- wind: a second noise source, brighter, tied to wind speed
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 900;
    this.windFilter.Q.value = 0.55;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.16;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.ambientBus);
    wind.start();

    this.nextNoteTime = ctx.currentTime + 0.2;
  }

  resume(): void {
    this.ctx?.resume();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.85, this.ctx.currentTime, 0.05);
  }

  /** Sea and wind respond to the weather. */
  setEnvironment(windSpeed: number, seaAmp: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.windGain.gain.setTargetAtTime(0.05 + Math.min(0.34, windSpeed * 0.022), t, 1.5);
    this.windFilter.frequency.setTargetAtTime(600 + windSpeed * 70, t, 1.5);
    this.seaGain.gain.setTargetAtTime(0.35 + seaAmp * 0.35, t, 1.5);
  }

  // ------------------------------------------------------------ one-shots

  private env(node: AudioNode, gain: number, attack: number, decay: number, when: number): GainNode {
    const g = this.ctx!.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), when + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);
    node.connect(g);
    return g;
  }

  private noiseSource(when: number, dur: number): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.playbackRate.value = 0.8 + Math.random() * 0.5;
    s.start(when, Math.random() * 3);
    s.stop(when + dur + 0.05);
    return s;
  }

  /** `distance` 0 = alongside, 1 = at the edge of hearing. */
  cannon(distance = 0, size = 1): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime + Math.min(1.4, distance * 1.1);
    const near = 1 - Math.min(1, distance);
    const vol = (0.28 + near * 0.5) * size;

    // crack
    const n = this.noiseSource(when, 0.7);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(2600 * (0.35 + near * 0.65), when);
    f.frequency.exponentialRampToValueAtTime(160, when + 0.5);
    n.connect(f);
    this.env(f, vol, 0.006, 0.55, when).connect(this.sfxBus);

    // body
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(120 * size, when);
    o.frequency.exponentialRampToValueAtTime(34, when + 0.45);
    this.env(o, vol * 1.1, 0.008, 0.5, when).connect(this.sfxBus);
    o.start(when);
    o.stop(when + 0.8);
  }

  hitWood(distance = 0): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime + Math.min(1.2, distance);
    const near = 1 - Math.min(1, distance);
    const n = this.noiseSource(when, 0.4);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 420 + Math.random() * 380;
    f.Q.value = 1.6;
    n.connect(f);
    this.env(f, 0.22 + near * 0.3, 0.004, 0.34, when).connect(this.sfxBus);

    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(180 + Math.random() * 90, when);
    o.frequency.exponentialRampToValueAtTime(60, when + 0.2);
    this.env(o, 0.12 * (0.4 + near), 0.005, 0.24, when).connect(this.sfxBus);
    o.start(when);
    o.stop(when + 0.4);
  }

  splash(distance = 0): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime + Math.min(1.2, distance);
    const near = 1 - Math.min(1, distance);
    if (near < 0.12) return;
    const n = this.noiseSource(when, 0.6);
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.setValueAtTime(400, when);
    f.frequency.exponentialRampToValueAtTime(1800, when + 0.4);
    n.connect(f);
    this.env(f, 0.1 + near * 0.16, 0.01, 0.45, when).connect(this.sfxBus);
  }

  explosion(distance = 0): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime + Math.min(1.6, distance * 1.2);
    const near = 1 - Math.min(1, distance);
    const n = this.noiseSource(when, 2.2);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1800, when);
    f.frequency.exponentialRampToValueAtTime(90, when + 1.6);
    n.connect(f);
    this.env(f, 0.4 + near * 0.5, 0.01, 1.8, when).connect(this.sfxBus);

    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, when);
    o.frequency.exponentialRampToValueAtTime(22, when + 1.2);
    this.env(o, 0.5 * (0.3 + near), 0.02, 1.3, when).connect(this.sfxBus);
    o.start(when);
    o.stop(when + 1.6);
  }

  creak(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const base = 140 + Math.random() * 120;
    o.frequency.setValueAtTime(base, when);
    o.frequency.linearRampToValueAtTime(base * 0.72, when + 0.55);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 700;
    f.Q.value = 6;
    o.connect(f);
    this.env(f, 0.05, 0.12, 0.5, when).connect(this.sfxBus);
    o.start(when);
    o.stop(when + 0.75);
  }

  gull(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime + Math.random() * 0.2;
    for (let i = 0; i < 2 + Math.floor(Math.random() * 2); i++) {
      const t = when + i * (0.16 + Math.random() * 0.1);
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      const p = 900 + Math.random() * 500;
      o.frequency.setValueAtTime(p, t);
      o.frequency.exponentialRampToValueAtTime(p * 1.5, t + 0.05);
      o.frequency.exponentialRampToValueAtTime(p * 0.7, t + 0.16);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 1600;
      f.Q.value = 4;
      o.connect(f);
      this.env(f, 0.035, 0.02, 0.15, t).connect(this.sfxBus);
      o.start(t);
      o.stop(t + 0.25);
    }
  }

  bell(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const when = ctx.currentTime;
    for (const [mult, gain] of [[1, 0.1], [2.76, 0.05], [5.4, 0.025]] as const) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = 660 * mult;
      this.env(o, gain, 0.005, 1.6, when).connect(this.sfxBus);
      o.start(when);
      o.stop(when + 1.8);
    }
  }

  coins(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    for (let i = 0; i < 7; i++) {
      const t = ctx.currentTime + i * 0.045 + Math.random() * 0.03;
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = 1400 + Math.random() * 1400;
      this.env(o, 0.05, 0.003, 0.13, t).connect(this.sfxBus);
      o.start(t);
      o.stop(t + 0.2);
    }
  }

  // ------------------------------------------------------------ the shanty

  /**
   * An original tune in D minor with a 6/8 lilt: melody over a plucked
   * accompaniment, with a drum layer that fades in as the fighting heats up.
   * Grid is one eighth-note per step, six steps to the bar.
   */
  private static readonly MELODY: (number | null)[] = [
    // bar 1 (Dm)      bar 2 (Bb)        bar 3 (F)         bar 4 (C)
    69, null, 69, 74, null, 72, 70, null, 69, 67, null, 65, 65, null, 67, 69, null, null, 72, null, 74, 72, null, 69,
    // bar 5 (Dm)      bar 6 (Bb)        bar 7 (C)         bar 8 (Dm)
    74, null, 74, 77, null, 76, 74, null, 72, 70, null, 69, 72, null, 74, 76, null, 74, 74, null, null, null, null, null,
  ];

  private static readonly CHORDS: number[][] = [
    [50, 53, 57], [46, 50, 53], [41, 45, 48], [48, 52, 55],
    [50, 53, 57], [46, 50, 53], [48, 52, 55], [50, 53, 57],
  ];

  private static readonly BASS = [38, 34, 29, 36, 38, 34, 36, 38];

  private pluck(freq: number, when: number, dur: number, gain: number, type: OscillatorType, bus: GainNode): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(Math.max(700, freq * 6), when);
    f.frequency.exponentialRampToValueAtTime(Math.max(320, freq * 2), when + dur);
    o.connect(f);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(gain, when + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    f.connect(g).connect(bus);
    o.start(when);
    o.stop(when + dur + 0.05);
  }

  private drum(when: number, gain: number, low: boolean): void {
    const ctx = this.ctx!;
    const n = this.noiseSource(when, 0.3);
    const f = ctx.createBiquadFilter();
    f.type = low ? 'lowpass' : 'bandpass';
    f.frequency.value = low ? 220 : 2400;
    n.connect(f);
    this.env(f, gain, 0.004, low ? 0.28 : 0.09, when).connect(this.musicBus);
    if (low) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(96, when);
      o.frequency.exponentialRampToValueAtTime(44, when + 0.22);
      this.env(o, gain * 1.4, 0.005, 0.25, when).connect(this.musicBus);
      o.start(when);
      o.stop(when + 0.35);
    }
  }

  private static midi(n: number): number {
    return 440 * Math.pow(2, (n - 69) / 12);
  }

  /** Call every frame; schedules a little way ahead of the clock. */
  tick(dt: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.intensityNow += (this.intensity - this.intensityNow) * Math.min(1, dt * 0.6);

    const eighth = 60 / this.tempo / 3; // three eighths per dotted quarter
    while (this.nextNoteTime < ctx.currentTime + 0.25) {
      const t = this.nextNoteTime;
      const s = this.step % 48;
      const bar = Math.floor(s / 6);
      const beat = s % 6;

      const note = Audio.MELODY[s];
      if (note !== null && note !== undefined) {
        this.pluck(Audio.midi(note), t, 0.42, 0.16, 'triangle', this.musicBus);
        this.pluck(Audio.midi(note + 12), t, 0.3, 0.035, 'sine', this.musicBus);
      }

      if (beat === 0 || beat === 3) {
        this.pluck(Audio.midi(Audio.BASS[bar]), t, 0.5, 0.13, 'sine', this.musicBus);
      }
      if (beat === 2 || beat === 4 || beat === 5) {
        const chord = Audio.CHORDS[bar];
        const n2 = chord[(beat + bar) % chord.length];
        this.pluck(Audio.midi(n2 + 12), t, 0.22, 0.045, 'triangle', this.musicBus);
      }

      const heat = this.intensityNow;
      if (heat > 0.05) {
        if (beat === 0) this.drum(t, 0.16 * heat, true);
        if (beat === 3) this.drum(t, 0.12 * heat, true);
        if (beat === 2 || beat === 5) this.drum(t, 0.06 * heat, false);
      }

      this.nextNoteTime += eighth;
      this.step++;
    }
  }
}
