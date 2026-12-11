import { CarSpec, VehicleTelemetry } from '../types';

export class EngineAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private osc3: OscillatorNode | null = null;
  private osc2Gain: GainNode | null = null;
  private osc3Gain: GainNode | null = null;

  private screechGain: GainNode | null = null;
  private screechFilter: BiquadFilterNode | null = null;

  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private initialized = false;
  muted = false;

  unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Master bus
    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : 0.38;
    masterGain.connect(ctx.destination);
    this.masterGain = masterGain;

    // Shared white/pink noise buffer for exhaust pops, tire screech & coastal ocean breeze
    const bufLen = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.18) * 0.7;
    }
    this.noiseBuffer = buffer;

    // ==================== ENGINE EXHAUST SYNTHESIS CHAIN ====================
    const waveshaper = ctx.createWaveShaper();
    waveshaper.curve = this.makeDistortionCurve(24);
    waveshaper.oversample = '2x';

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 320;
    engineFilter.Q.value = 3.2;

    const engineGain = ctx.createGain();
    engineGain.gain.value = 0.18;

    waveshaper.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(masterGain);

    const osc1 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.value = 55;
    const osc1Gain = ctx.createGain();
    osc1Gain.gain.value = 0.55;
    osc1.connect(osc1Gain);
    osc1Gain.connect(waveshaper);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = 82.5;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.45;
    osc2.connect(osc2Gain);
    osc2Gain.connect(waveshaper);

    const osc3 = ctx.createOscillator();
    osc3.type = 'sine';
    osc3.frequency.value = 110;
    const osc3Gain = ctx.createGain();
    osc3Gain.gain.value = 0.15;
    osc3.connect(osc3Gain);
    osc3Gain.connect(engineFilter);

    osc1.start();
    osc2.start();
    osc3.start();

    this.osc1 = osc1;
    this.osc2 = osc2;
    this.osc3 = osc3;
    this.osc2Gain = osc2Gain;
    this.osc3Gain = osc3Gain;
    this.engineFilter = engineFilter;
    this.engineGain = engineGain;

    // ==================== TIRE DRIFT SCREECH ====================
    const screechSrc = ctx.createBufferSource();
    screechSrc.buffer = buffer;
    screechSrc.loop = true;

    const screechFilter = ctx.createBiquadFilter();
    screechFilter.type = 'bandpass';
    screechFilter.frequency.value = 1150;
    screechFilter.Q.value = 6.5;

    const screechGain = ctx.createGain();
    screechGain.gain.value = 0;

    screechSrc.connect(screechFilter);
    screechFilter.connect(screechGain);
    screechGain.connect(masterGain);
    screechSrc.start();

    this.screechFilter = screechFilter;
    this.screechGain = screechGain;

    // ==================== COASTAL OCEAN BREEZE & AERODYNAMIC WIND ====================
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = buffer;
    windSrc.loop = true;

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 260;
    windFilter.Q.value = 0.9;

    const windGain = ctx.createGain();
    windGain.gain.value = 0.06;

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(masterGain);
    windSrc.start();

    this.windFilter = windFilter;
    this.windGain = windGain;

    this.initialized = true;
  }

  private makeDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
    const samples = 256;
    const buffer = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buffer);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(mute ? 0 : 0.38, this.ctx.currentTime, 0.05);
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  applyCarProfile(profile: CarSpec['audioProfile']): void {
    if (!this.initialized || !this.osc1 || !this.osc2 || !this.osc3) return;
    if (profile === 'v12') {
      this.osc1.type = 'sawtooth';
      this.osc2.type = 'sawtooth';
      this.osc3.type = 'triangle';
    } else if (profile === 'gt') {
      this.osc1.type = 'sawtooth';
      this.osc2.type = 'square';
      this.osc3.type = 'sine';
    } else if (profile === 'roadster') {
      this.osc1.type = 'sawtooth';
      this.osc2.type = 'triangle';
      this.osc3.type = 'sawtooth';
    } else {
      // Hypercar hybrid: electric turbine whine + punchy combustion low end
      this.osc1.type = 'sawtooth';
      this.osc2.type = 'triangle';
      this.osc3.type = 'sine';
    }
  }

  triggerBackfire(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    // Twin rapid crackle pops on high-RPM upshift!
    for (let p = 0; p < 2; p++) {
      const t0 = now + p * 0.055;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(p === 0 ? 220 : 380, t0);
      filter.Q.value = 1.8;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(p === 0 ? 0.55 : 0.32, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.11);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      src.start(t0, Math.random() * 1.2, 0.14);
    }
  }

  update(telemetry: VehicleTelemetry, spec: CarSpec): void {
    if (!this.initialized || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;

    const rpmFrac = Math.max(0, Math.min(1.15, (telemetry.rpm - spec.idleRpm) / (spec.redlineRpm - spec.idleRpm)));
    const load = telemetry.throttle;
    const speedFrac = Math.min(1, telemetry.speedKmh / 320);

    // Distinct harmonic tuning per supercar!
    let baseFreq = 46;
    let ratio2 = 1.5;
    let ratio3 = 2.0;
    let g2 = 0.42;
    let g3 = 0.14;
    let filterMin = 240;
    let filterMax = 2100;

    if (spec.audioProfile === 'v12') {
      baseFreq = 54 + rpmFrac * 215; // Soaring soprano Italian V12 wail!
      ratio2 = 1.5;                  // Perfect fifth V12 harmonic
      ratio3 = 3.0;
      g2 = 0.52;
      g3 = 0.22;
      filterMin = 290;
      filterMax = 3200;
    } else if (spec.audioProfile === 'gt') {
      baseFreq = 36 + rpmFrac * 130; // Deep muscular German V8/Flat-6 burble
      ratio2 = 0.5;                  // Sub-bass octave
      ratio3 = 1.5;
      g2 = 0.46;
      g3 = 0.16;
      filterMin = 190;
      filterMax = 1650;
    } else if (spec.audioProfile === 'roadster') {
      baseFreq = 48 + rpmFrac * 175; // Open-air crisp exotic rasp
      ratio2 = 1.25;
      ratio3 = 2.0;
      g2 = 0.38;
      g3 = 0.2;
      filterMin = 260;
      filterMax = 2600;
    } else {
      // Hybrid Hypercar: aggressive low roar + unmistakable rising electric motor whine!
      baseFreq = 44 + rpmFrac * 155;
      ratio2 = 1.5;
      ratio3 = 0; // Handled specially below for pure speed-proportional e-motor whine
      g2 = 0.4;
      g3 = 0.26 * (0.3 + speedFrac * 0.9);
      filterMin = 240;
      filterMax = 2400;
    }

    this.osc1!.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.osc2!.frequency.setTargetAtTime(baseFreq * ratio2, now, 0.03);
    if (spec.audioProfile === 'hyper') {
      const eWhineFreq = 260 + speedFrac * 1250 + load * 160;
      this.osc3!.frequency.setTargetAtTime(eWhineFreq, now, 0.035);
    } else {
      this.osc3!.frequency.setTargetAtTime(baseFreq * ratio3, now, 0.03);
    }

    this.osc2Gain!.gain.setTargetAtTime(g2, now, 0.05);
    this.osc3Gain!.gain.setTargetAtTime(g3, now, 0.05);

    const cutoff = filterMin + (filterMax - filterMin) * (rpmFrac * 0.65 + load * 0.45);
    this.engineFilter!.frequency.setTargetAtTime(cutoff, now, 0.04);

    const engVol = 0.15 + load * 0.16 + rpmFrac * 0.14;
    this.engineGain!.gain.setTargetAtTime(engVol, now, 0.05);

    // Exhaust backfire on gear shift!
    if (telemetry.justShifted) {
      this.triggerBackfire();
    }

    // Tire screech modulation
    const screechAmt = telemetry.isDrifting ? Math.min(1, telemetry.driftIntensity * 0.9) : 0;
    this.screechGain!.gain.setTargetAtTime(screechAmt * 0.24, now, 0.04);
    this.screechFilter!.frequency.setTargetAtTime(920 + speedFrac * 520 + screechAmt * 240, now, 0.05);

    // Ocean breeze & aerodynamic wind rush
    const nearCoast = telemetry.position.z > 40 ? 1.0 : 0.45;
    const windLevel = 0.045 * nearCoast + speedFrac * speedFrac * 0.28;
    this.windGain!.gain.setTargetAtTime(windLevel, now, 0.08);
    this.windFilter!.frequency.setTargetAtTime(220 + speedFrac * 920, now, 0.08);
  }
}
