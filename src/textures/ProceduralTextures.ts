import * as THREE from 'three';

export interface FacadeTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  metalnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export interface RoadTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export class ProceduralTextures {
  readonly road4Lane: RoadTextureSet;
  readonly road2Lane: RoadTextureSet;
  readonly asphaltPlain: RoadTextureSet;
  readonly crosswalk: THREE.CanvasTexture;
  readonly facades: FacadeTextureSet[];
  readonly carbonFiber: THREE.CanvasTexture;
  readonly brakeRotor: THREE.CanvasTexture;
  readonly palmFrond: THREE.CanvasTexture;
  readonly terrainDetail: THREE.CanvasTexture;
  readonly terrainBump: THREE.CanvasTexture;
  readonly speedBump: THREE.CanvasTexture;
  readonly smokeParticle: THREE.CanvasTexture;
  readonly lightGlow: THREE.CanvasTexture;
  readonly concrete: THREE.CanvasTexture;

  constructor(maxAnisotropy: number) {
    const aniso = Math.min(maxAnisotropy, 16);

    this.road4Lane = this.createRoadTexture(true, aniso);
    this.road2Lane = this.createRoadTexture(false, aniso);
    this.asphaltPlain = this.createPlainAsphalt(aniso);
    this.crosswalk = this.createCrosswalkTexture(aniso);
    this.facades = [
      this.createFacadeSet('#1a2b3d', '#2b4764', '#94b8d8', '#ffd996', 1, aniso),
      this.createFacadeSet('#272320', '#443b33', '#c8b295', '#ffe3b3', 2, aniso),
      this.createFacadeSet('#161b22', '#26303d', '#7d92ab', '#cce8ff', 3, aniso),
    ];
    this.carbonFiber = this.createCarbonFiberTexture(aniso);
    this.brakeRotor = this.createBrakeRotorTexture();
    this.palmFrond = this.createPalmFrondTexture();
    const terrain = this.createTerrainDetailTextures(aniso);
    this.terrainDetail = terrain.map;
    this.terrainBump = terrain.bump;
    this.speedBump = this.createSpeedBumpTexture(aniso);
    this.smokeParticle = this.createSmokeTexture();
    this.lightGlow = this.createGlowTexture();
    this.concrete = this.createConcreteTexture(aniso);
  }

  private configureRepeat(tex: THREE.CanvasTexture, aniso: number, srgb = true): THREE.CanvasTexture {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = aniso;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private drawAsphaltNoise(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    baseVal: number,
    variance: number,
    seed: number
  ): void {
    const img = ctx.createImageData(w, h);
    const data = img.data;
    let s = seed;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const n1 = (rand() - 0.5) * variance;
        const pebble = rand() > 0.92 ? (rand() - 0.3) * variance * 1.4 : 0;
        const v = Math.max(0, Math.min(255, baseVal + n1 + pebble));
        data[idx] = v;
        data[idx + 1] = v + 1;
        data[idx + 2] = v + 3;
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  private createRoadTexture(fourLane: boolean, aniso: number): RoadTextureSet {
    const w = 512;
    const h = 512;

    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = w;
    mapCanvas.height = h;
    const ctx = mapCanvas.getContext('2d')!;

    this.drawAsphaltNoise(ctx, w, h, 42, 24, fourLane ? 1337 : 7331);

    // Subtle tire wear tracks along lane centers
    const trackCenters = fourLane ? [0.16, 0.35, 0.65, 0.84] : [0.26, 0.74];
    for (const tc of trackCenters) {
      const grad = ctx.createLinearGradient((tc - 0.08) * w, 0, (tc + 0.08) * w, 0);
      grad.addColorStop(0, 'rgba(12,14,18,0)');
      grad.addColorStop(0.5, 'rgba(12,14,18,0.22)');
      grad.addColorStop(1, 'rgba(12,14,18,0)');
      ctx.fillStyle = grad;
      ctx.fillRect((tc - 0.08) * w, 0, 0.16 * w, h);
    }

    // Crisp shoulder white lines
    ctx.fillStyle = 'rgba(235, 238, 242, 0.88)';
    ctx.fillRect(w * 0.035, 0, w * 0.016, h);
    ctx.fillRect(w * (1 - 0.051), 0, w * 0.016, h);

    // Double yellow center line
    ctx.fillStyle = 'rgba(235, 178, 36, 0.92)';
    ctx.fillRect(w * 0.486, 0, w * 0.011, h);
    ctx.fillRect(w * 0.503, 0, w * 0.011, h);

    // Dashed white lane dividers for 4-lane avenue
    if (fourLane) {
      ctx.fillStyle = 'rgba(232, 236, 240, 0.82)';
      const dashCount = 4;
      const dashLen = h / (dashCount * 2);
      for (let i = 0; i < dashCount; i++) {
        const y0 = i * dashLen * 2 + dashLen * 0.3;
        ctx.fillRect(w * 0.255, y0, w * 0.011, dashLen * 0.95);
        ctx.fillRect(w * 0.734, y0, w * 0.011, dashLen * 0.95);
      }
    }

    // Roughness map (polished tire tracks slightly glossier for sunset sheen)
    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = 256;
    roughCanvas.height = 256;
    const rctx = roughCanvas.getContext('2d')!;
    this.drawAsphaltNoise(rctx, 256, 256, 175, 42, fourLane ? 412 : 914);
    for (const tc of trackCenters) {
      const grad = rctx.createLinearGradient((tc - 0.07) * 256, 0, (tc + 0.07) * 256, 0);
      grad.addColorStop(0, 'rgba(90,90,90,0)');
      grad.addColorStop(0.5, 'rgba(95,95,95,0.42)');
      grad.addColorStop(1, 'rgba(90,90,90,0)');
      rctx.fillStyle = grad;
      rctx.fillRect((tc - 0.07) * 256, 0, 0.14 * 256, 256);
    }

    // Bump map
    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = 256;
    bumpCanvas.height = 256;
    const bctx = bumpCanvas.getContext('2d')!;
    this.drawAsphaltNoise(bctx, 256, 256, 128, 70, fourLane ? 551 : 882);

    return {
      map: this.configureRepeat(new THREE.CanvasTexture(mapCanvas), aniso, true),
      roughnessMap: this.configureRepeat(new THREE.CanvasTexture(roughCanvas), aniso, false),
      bumpMap: this.configureRepeat(new THREE.CanvasTexture(bumpCanvas), aniso, false),
    };
  }

  private createPlainAsphalt(aniso: number): RoadTextureSet {
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = 256;
    mapCanvas.height = 256;
    const ctx = mapCanvas.getContext('2d')!;
    this.drawAsphaltNoise(ctx, 256, 256, 43, 24, 9001);

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = 256;
    roughCanvas.height = 256;
    this.drawAsphaltNoise(roughCanvas.getContext('2d')!, 256, 256, 175, 45, 9002);

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = 256;
    bumpCanvas.height = 256;
    this.drawAsphaltNoise(bumpCanvas.getContext('2d')!, 256, 256, 128, 65, 9003);

    return {
      map: this.configureRepeat(new THREE.CanvasTexture(mapCanvas), aniso, true),
      roughnessMap: this.configureRepeat(new THREE.CanvasTexture(roughCanvas), aniso, false),
      bumpMap: this.configureRepeat(new THREE.CanvasTexture(bumpCanvas), aniso, false),
    };
  }

  private createCrosswalkTexture(aniso: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 128);
    ctx.fillStyle = 'rgba(238, 240, 244, 0.88)';
    const stripes = 8;
    const step = 512 / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillRect(i * step + step * 0.18, 12, step * 0.56, 104);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createFacadeSet(
    frameHex: string,
    glassDark: string,
    glassTint: string,
    warmLightHex: string,
    seed: number,
    aniso: number
  ): FacadeTextureSet {
    const w = 512;
    const h = 512;

    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = w;
    mapCanvas.height = h;
    const ctx = mapCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = w;
    roughCanvas.height = h;
    const rctx = roughCanvas.getContext('2d')!;

    const metalCanvas = document.createElement('canvas');
    metalCanvas.width = w;
    metalCanvas.height = h;
    const mctx = metalCanvas.getContext('2d')!;

    const emCanvas = document.createElement('canvas');
    emCanvas.width = w;
    emCanvas.height = h;
    const ectx = emCanvas.getContext('2d')!;

    // Base structural frame
    ctx.fillStyle = frameHex;
    ctx.fillRect(0, 0, w, h);

    rctx.fillStyle = '#a8a8a8'; // rougher mullions/concrete
    rctx.fillRect(0, 0, w, h);

    mctx.fillStyle = '#555555';
    mctx.fillRect(0, 0, w, h);

    ectx.fillStyle = '#000000';
    ectx.fillRect(0, 0, w, h);

    let s = seed * 9973 + 17;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    const cols = 8;
    const rows = 16;
    const cellW = w / cols;
    const cellH = h / rows;

    for (let r = 0; r < rows; r++) {
      // Floor slab spandrel band
      ctx.fillStyle = frameHex;
      ctx.fillRect(0, r * cellH, w, cellH * 0.28);

      const floorLitBias = rand() * 0.65;
      for (let c = 0; c < cols; c++) {
        const px = c * cellW + 4;
        const py = r * cellH + cellH * 0.28;
        const pw = cellW - 8;
        const ph = cellH * 0.68;

        // Window glass with subtle gradient reflection feel
        const grad = ctx.createLinearGradient(px, py, px, py + ph);
        grad.addColorStop(0, glassTint);
        grad.addColorStop(0.55, glassDark);
        grad.addColorStop(1, '#101822');
        ctx.fillStyle = grad;
        ctx.fillRect(px, py, pw, ph);

        // Smooth mirror-like glass roughness & high metalness for reflections
        rctx.fillStyle = '#181818';
        rctx.fillRect(px, py, pw, ph);
        mctx.fillStyle = '#d8d8d8';
        mctx.fillRect(px, py, pw, ph);

        // Nighttime office window illumination
        const litRoll = rand();
        if (litRoll < 0.34 + floorLitBias * 0.42) {
          const brightness = 0.45 + rand() * 0.55;
          const coolShift = rand() > 0.72;
          ectx.save();
          ectx.globalAlpha = brightness;
          const egrad = ectx.createLinearGradient(px, py, px, py + ph);
          if (coolShift) {
            egrad.addColorStop(0, '#d8f0ff');
            egrad.addColorStop(1, '#7ab8e8');
          } else {
            egrad.addColorStop(0, '#fff4d4');
            egrad.addColorStop(1, warmLightHex);
          }
          ectx.fillStyle = egrad;
          ectx.fillRect(px + 1, py + 1, pw - 2, ph - 2);

          // Occasional office blinds / interior silhouette
          if (rand() > 0.62) {
            ectx.fillStyle = 'rgba(20, 24, 30, 0.45)';
            ectx.fillRect(px + 1, py + 1, pw - 2, ph * (0.25 + rand() * 0.35));
          }
          ectx.restore();
        }
      }
    }

    return {
      map: this.configureRepeat(new THREE.CanvasTexture(mapCanvas), aniso, true),
      roughnessMap: this.configureRepeat(new THREE.CanvasTexture(roughCanvas), aniso, false),
      metalnessMap: this.configureRepeat(new THREE.CanvasTexture(metalCanvas), aniso, false),
      emissiveMap: this.configureRepeat(new THREE.CanvasTexture(emCanvas), aniso, true),
    };
  }

  private createCarbonFiberTexture(aniso: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#15171c';
    ctx.fillRect(0, 0, 64, 64);

    for (let y = 0; y < 64; y += 8) {
      for (let x = 0; x < 64; x += 8) {
        const shift = ((y / 8) % 2) * 4;
        ctx.fillStyle = '#252932';
        ctx.fillRect((x + shift) % 64, y, 4, 4);
        ctx.fillStyle = '#1c1f26';
        ctx.fillRect((x + shift + 4) % 64, y + 4, 4, 4);
      }
    }

    const tex = this.configureRepeat(new THREE.CanvasTexture(canvas), aniso, true);
    tex.repeat.set(8, 8);
    return tex;
  }

  private createBrakeRotorTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const cx = 128;
    const cy = 128;

    const grad = ctx.createRadialGradient(cx, cy, 34, cx, cy, 124);
    grad.addColorStop(0, '#2a2d33');
    grad.addColorStop(0.32, '#444852');
    grad.addColorStop(0.36, '#b8bec8');
    grad.addColorStop(0.85, '#8c929c');
    grad.addColorStop(1, '#585d66');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    // Concentric brushed steel grooves
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    for (let r = 48; r < 118; r += 4) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Cross-drilled ventilation holes
    ctx.fillStyle = '#181a1f';
    for (let i = 0; i < 12; i++) {
      const a0 = (i / 12) * Math.PI * 2;
      for (let j = 0; j < 3; j++) {
        const r = 64 + j * 18;
        const a = a0 + j * 0.08;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createPalmFrondTexture(): THREE.CanvasTexture {
    const w = 256;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);

    // Central spine
    ctx.strokeStyle = '#4e6f28';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(w / 2, h - 10);
    ctx.quadraticCurveTo(w / 2 + 4, h * 0.45, w / 2, 16);
    ctx.stroke();

    // Pinnate leaflets fanning outward
    const pairs = 26;
    for (let i = 0; i < pairs; i++) {
      const t = i / (pairs - 1);
      const y = h - 36 - t * (h - 68);
      const span = Math.sin(t * Math.PI * 0.92 + 0.14) * (w * 0.46);
      const shade = Math.floor(100 + Math.sin(i * 1.7) * 18 + t * 22);
      const green = `rgb(${Math.floor(shade * 0.45)}, ${shade}, ${Math.floor(shade * 0.28)})`;

      for (const side of [-1, 1]) {
        ctx.fillStyle = green;
        ctx.beginPath();
        ctx.moveTo(w / 2, y);
        ctx.quadraticCurveTo(
          w / 2 + side * span * 0.6,
          y - 12,
          w / 2 + side * span,
          y - 24 + (1 - t) * 10
        );
        ctx.quadraticCurveTo(
          w / 2 + side * span * 0.52,
          y + 2,
          w / 2,
          y + 8
        );
        ctx.closePath();
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createTerrainDetailTextures(aniso: number): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
    const size = 256;
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = size;
    mapCanvas.height = size;
    const mctx = mapCanvas.getContext('2d')!;

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;

    const imgM = mctx.createImageData(size, size);
    const imgB = bctx.createImageData(size, size);
    let s = 2026;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    for (let i = 0; i < size * size; i++) {
      const n = (rand() - 0.5) * 32;
      const v = Math.max(185, Math.min(255, 228 + n));
      imgM.data[i * 4] = v;
      imgM.data[i * 4 + 1] = v;
      imgM.data[i * 4 + 2] = v;
      imgM.data[i * 4 + 3] = 255;

      const bv = Math.max(0, Math.min(255, 128 + n * 2.5));
      imgB.data[i * 4] = bv;
      imgB.data[i * 4 + 1] = bv;
      imgB.data[i * 4 + 2] = bv;
      imgB.data[i * 4 + 3] = 255;
    }

    mctx.putImageData(imgM, 0, 0);
    bctx.putImageData(imgB, 0, 0);

    const map = this.configureRepeat(new THREE.CanvasTexture(mapCanvas), aniso, true);
    const bump = this.configureRepeat(new THREE.CanvasTexture(bumpCanvas), aniso, false);
    map.repeat.set(48, 48);
    bump.repeat.set(48, 48);
    return { map, bump };
  }

  private createSpeedBumpTexture(aniso: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#24262b';
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#f2b705';
    for (let x = -64; x < 320; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 24, 0);
      ctx.lineTo(x + 48, 64);
      ctx.lineTo(x + 24, 64);
      ctx.closePath();
      ctx.fill();
    }
    const tex = this.configureRepeat(new THREE.CanvasTexture(canvas), aniso, true);
    tex.repeat.set(3, 1);
    return tex;
  }

  private createSmokeTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(245, 248, 252, 0.72)');
    grad.addColorStop(0.42, 'rgba(230, 236, 245, 0.36)');
    grad.addColorStop(1, 'rgba(220, 228, 238, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createGlowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.25, 'rgba(255, 255, 255, 0.55)');
    grad.addColorStop(0.6, 'rgba(255, 255, 255, 0.14)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createConcreteTexture(aniso: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    this.drawAsphaltNoise(ctx, 256, 256, 178, 26, 4040);
    ctx.strokeStyle = 'rgba(110,115,122,0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, 254, 254);
    ctx.beginPath();
    ctx.moveTo(0, 128);
    ctx.lineTo(256, 128);
    ctx.moveTo(128, 0);
    ctx.lineTo(128, 256);
    ctx.stroke();
    return this.configureRepeat(new THREE.CanvasTexture(canvas), aniso, true);
  }
}
