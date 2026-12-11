import {
  CameraMode,
  CarId,
  PaintPreset,
  ScenicViewpoint,
  TimePresetId,
  TrafficDot,
  VehicleTelemetry,
} from '../types';
import { CAMERA_MODE_LABELS } from '../camera/CameraController';
import { CAR_CATALOG, CAR_ORDER, PAINT_PRESETS } from '../vehicles/CarCatalog';
import { TIME_PRESETS } from '../world/SkyAtmosphere';
import {
  BRIDGE_X,
  BRIDGE_Z_END,
  BRIDGE_Z_START,
  EW_ROADS,
  ISLAND_CENTER_X,
  ISLAND_CENTER_Z,
  ISLAND_RING_RADIUS,
  NS_ROADS,
  TerrainHeight,
} from '../world/TerrainHeight';

export interface HUDCallbacks {
  onSelectCar: (id: CarId) => void;
  onSelectPaint: (preset: PaintPreset) => void;
  onSelectTimePreset: (preset: TimePresetId) => void;
  onChangeTimeSlider: (hour: number) => void;
  onToggleAutoCycle: () => boolean;
  onTeleportViewpoint: (index: number) => void;
  onCycleCamera: () => CameraMode;
  onToggleHeadlights: () => boolean;
  onToggleMute: () => boolean;
}

export class HUD {
  private readonly hudLayer: HTMLDivElement;
  private readonly photoExitPill: HTMLButtonElement;
  private readonly drawer: HTMLDivElement;
  private readonly drawerToggleBtn: HTMLButtonElement;
  private readonly cameraBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly toastEl: HTMLDivElement;
  private readonly carBadgeText: HTMLSpanElement;
  private readonly carBadgeDot: HTMLSpanElement;
  private readonly regionText: HTMLSpanElement;
  private readonly speedNumEl: HTMLDivElement;
  private readonly gearBadgeEl: HTMLSpanElement;
  private readonly rpmTextEl: HTMLSpanElement;
  private readonly rpmArcEl: SVGPathElement;
  private readonly pillAero: HTMLSpanElement;
  private readonly pillDrift: HTMLSpanElement;
  private readonly pillLights: HTMLSpanElement;
  private readonly timeSlider: HTMLInputElement;
  private readonly timeValLabel: HTMLSpanElement;
  private readonly cycleBtn: HTMLButtonElement;
  private readonly hintBar: HTMLDivElement;

  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private readonly minimapBgCanvas: HTMLCanvasElement;

  private readonly carButtons = new Map<CarId, HTMLButtonElement>();
  private readonly paintButtons = new Map<string, HTMLButtonElement>();
  private readonly timeButtons = new Map<TimePresetId, HTMLButtonElement>();

  private toastTimer = 0;
  private drawerOpen = false;
  private photoMode = false;
  private hasDriven = false;

  // Minimap coordinate mapping: world x in [-420, 340], z in [-660, 740]
  private readonly mapMinX = -420;
  private readonly mapMaxX = 340;
  private readonly mapMinZ = -660;
  private readonly mapMaxZ = 740;
  private readonly mapSize = 176;

  constructor(
    root: HTMLElement,
    private readonly terrain: TerrainHeight,
    private readonly callbacks: HUDCallbacks
  ) {
    root.innerHTML = '';

    // Pure Photo Mode floating exit button
    this.photoExitPill = document.createElement('button');
    this.photoExitPill.className = 'photo-exit-pill';
    this.photoExitPill.textContent = '退出纯净模式 (H)';
    this.photoExitPill.addEventListener('click', () => this.togglePhotoMode());
    root.appendChild(this.photoExitPill);

    // Main HUD Container
    this.hudLayer = document.createElement('div');
    this.hudLayer.className = 'hud-layer';
    root.appendChild(this.hudLayer);

    // ================= TOP-LEFT BRAND & TOAST =================
    const topLeft = document.createElement('div');
    topLeft.className = 'top-left-brand';
    topLeft.innerHTML = `
      <div class="brand-card">
        <div class="brand-title">AZURE <span>HORIZON</span></div>
        <div class="car-badge-sub">
          <span class="car-badge-dot" id="hud-car-dot"></span>
          <span id="hud-car-name">意式 V12 旗舰超跑 · Veloce V12 Stradale</span>
        </div>
      </div>
      <div class="toast-banner" id="hud-toast"></div>
    `;
    this.hudLayer.appendChild(topLeft);
    this.carBadgeText = topLeft.querySelector('#hud-car-name')!;
    this.carBadgeDot = topLeft.querySelector('#hud-car-dot')!;
    this.toastEl = topLeft.querySelector('#hud-toast')!;

    // ================= TOP-RIGHT QUICK TOOLBAR + COLLAPSIBLE DRAWER =================
    const topRight = document.createElement('div');
    topRight.className = 'top-right-dock';

    const toolbar = document.createElement('div');
    toolbar.className = 'quick-toolbar';

    this.drawerToggleBtn = this.makeToolBtn('车库与光影', 'G', () => this.toggleDrawer());
    this.cameraBtn = this.makeToolBtn('追尾视角', 'C', () => {
      const mode = this.callbacks.onCycleCamera();
      this.setCameraLabel(mode);
      this.showToast(`视角切换 · ${CAMERA_MODE_LABELS[mode]}`);
    });
    this.muteBtn = this.makeToolBtn('声浪开', 'M', () => {
      const muted = this.callbacks.onToggleMute();
      this.setMutedState(muted);
      this.showToast(muted ? '引擎声浪已静音' : '引擎声浪已开启');
    });
    const photoBtn = this.makeToolBtn('纯净拍照', 'H', () => this.togglePhotoMode());

    toolbar.append(this.drawerToggleBtn, this.cameraBtn, this.muteBtn, photoBtn);
    topRight.appendChild(toolbar);

    // Collapsible Luxury Drawer
    this.drawer = document.createElement('div');
    this.drawer.className = 'control-drawer collapsed';

    // Section 1: Garage (4 Supercars)
    const carSec = document.createElement('div');
    carSec.className = 'panel-section';
    carSec.innerHTML = `<div class="section-header"><span>超跑车库 · GARAGE</span><span class="section-val">4 台</span></div>`;
    const carGrid = document.createElement('div');
    carGrid.className = 'car-grid';
    for (const id of CAR_ORDER) {
      const spec = CAR_CATALOG[id];
      const card = document.createElement('button');
      card.className = 'car-card';
      card.innerHTML = `
        <div class="car-card-top">
          <span class="car-card-name">${spec.nameZh}</span>
          <span class="car-card-en">${spec.name}</span>
        </div>
        <div class="car-card-sub">${spec.subtitle}</div>
        <div class="car-stats">
          <div class="stat-mini">极速<div class="stat-bar"><i style="width:${spec.stats.speed}%"></i></div></div>
          <div class="stat-mini">加速<div class="stat-bar"><i style="width:${spec.stats.accel}%"></i></div></div>
          <div class="stat-mini">操控<div class="stat-bar"><i style="width:${spec.stats.handling}%"></i></div></div>
        </div>
      `;
      card.addEventListener('click', () => {
        this.callbacks.onSelectCar(id);
      });
      this.carButtons.set(id, card);
      carGrid.appendChild(card);
    }
    carSec.appendChild(carGrid);

    // Section 2: Paint Swatches
    const paintSec = document.createElement('div');
    paintSec.className = 'panel-section';
    paintSec.innerHTML = `<div class="section-header"><span>尊享车漆 · PAINT</span><span class="section-val" id="hud-paint-label">法拉利红</span></div>`;
    const paintRow = document.createElement('div');
    paintRow.className = 'paint-row';
    for (const p of PAINT_PRESETS) {
      const sw = document.createElement('button');
      sw.className = 'paint-swatch';
      sw.title = `${p.nameZh} · ${p.name}`;
      sw.style.background = p.id === 'matte-black'
        ? 'radial-gradient(circle at 35% 30%, #3a3f4b, #14171d)'
        : `radial-gradient(circle at 32% 28%, #ffffff88, ${p.color} 46%, #00000055 100%)`;
      sw.addEventListener('click', () => {
        this.callbacks.onSelectPaint(p);
      });
      this.paintButtons.set(p.id, sw);
      paintRow.appendChild(sw);
    }
    paintSec.appendChild(paintRow);

    // Section 3: Time of Day & Dynamic Cycle
    const timeSec = document.createElement('div');
    timeSec.className = 'panel-section';
    timeSec.innerHTML = `<div class="section-header"><span>昼夜光影 · ATMOSPHERE</span><span class="section-val" id="hud-time-val">17:39</span></div>`;
    this.timeValLabel = timeSec.querySelector('#hud-time-val')!;

    const presetGrid = document.createElement('div');
    presetGrid.className = 'preset-grid';
    for (const preset of TIME_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'chip-btn';
      btn.textContent = preset.nameZh;
      btn.addEventListener('click', () => {
        this.callbacks.onSelectTimePreset(preset.id);
        this.setTimeHighlight(preset.hour);
        this.showToast(`环境光影 · ${preset.nameZh}`);
      });
      this.timeButtons.set(preset.id, btn);
      presetGrid.appendChild(btn);
    }

    const sliderRow = document.createElement('div');
    sliderRow.className = 'time-slider-row';
    this.timeSlider = document.createElement('input');
    this.timeSlider.type = 'range';
    this.timeSlider.className = 'time-slider';
    this.timeSlider.min = '0';
    this.timeSlider.max = '24';
    this.timeSlider.step = '0.05';
    this.timeSlider.value = '17.65';
    this.timeSlider.addEventListener('input', () => {
      const h = parseFloat(this.timeSlider.value);
      this.callbacks.onChangeTimeSlider(h);
      this.setTimeHighlight(h);
    });

    this.cycleBtn = document.createElement('button');
    this.cycleBtn.className = 'cycle-toggle';
    this.cycleBtn.textContent = '自动循环';
    this.cycleBtn.addEventListener('click', () => {
      const active = this.callbacks.onToggleAutoCycle();
      this.cycleBtn.classList.toggle('active', active);
      this.showToast(active ? '已开启昼夜自动循环' : '已暂停昼夜自动循环');
    });

    sliderRow.append(this.timeSlider, this.cycleBtn);
    timeSec.append(presetGrid, sliderRow);

    // Section 4: Scenic Viewpoints Instant Teleport
    const vpSec = document.createElement('div');
    vpSec.className = 'panel-section';
    vpSec.innerHTML = `<div class="section-header"><span>绝美观景点 · TELEPORT</span><span class="section-val">1–4 键</span></div>`;
    const vpGrid = document.createElement('div');
    vpGrid.className = 'vp-grid';
    this.terrain.viewpoints.forEach((vp: ScenicViewpoint, idx: number) => {
      const btn = document.createElement('button');
      btn.className = 'vp-btn';
      btn.innerHTML = `
        <span class="vp-btn-title">${vp.nameZh}</span>
        <span class="vp-btn-key">快捷键 ${idx + 1}</span>
      `;
      btn.addEventListener('click', () => {
        this.callbacks.onTeleportViewpoint(idx);
      });
      vpGrid.appendChild(btn);
    });
    vpSec.appendChild(vpGrid);

    this.drawer.append(carSec, paintSec, timeSec, vpSec);
    topRight.appendChild(this.drawer);
    this.hudLayer.appendChild(topRight);

    // ================= BOTTOM-LEFT LIVE MINIMAP & REGION PILL =================
    const bottomLeft = document.createElement('div');
    bottomLeft.className = 'bottom-left-nav';
    bottomLeft.innerHTML = `
      <div class="region-pill">
        <span class="region-dot"></span>
        <span id="hud-region-name">海滨棕榈大道 · Sunset Palm Coast</span>
      </div>
      <div class="minimap-frame" id="hud-minimap-frame" title="点击金色观景点可直接传送">
        <canvas id="minimap-canvas"></canvas>
        <div class="minimap-hint">点击金色菱形传送观景点</div>
      </div>
    `;
    this.hudLayer.appendChild(bottomLeft);
    this.regionText = bottomLeft.querySelector('#hud-region-name')!;
    this.minimapCanvas = bottomLeft.querySelector('#minimap-canvas')!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.minimapCanvas.width = this.mapSize * dpr;
    this.minimapCanvas.height = this.mapSize * dpr;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    this.minimapCtx.scale(dpr, dpr);

    // Pre-render static map background (coastline, city roads, bridge, mountain switchbacks) once!
    this.minimapBgCanvas = this.bakeStaticMinimap(dpr);

    // Click viewpoint pins directly on the minimap to teleport!
    const minimapFrame = bottomLeft.querySelector('#hud-minimap-frame') as HTMLDivElement;
    minimapFrame.addEventListener('click', (e) => {
      const rect = minimapFrame.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) / rect.width) * this.mapSize;
      const my = ((e.clientY - rect.top) / rect.height) * this.mapSize;
      let bestIdx = -1;
      let bestDist = 24;
      this.terrain.viewpoints.forEach((vp, idx) => {
        const [vx, vy] = this.worldToMap(vp.position.x, vp.position.z);
        const d = Math.hypot(mx - vx, my - vy);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) {
        this.callbacks.onTeleportViewpoint(bestIdx);
      }
    });

    // ================= BOTTOM-RIGHT SPEEDOMETER & TACHOMETER =================
    const bottomRight = document.createElement('div');
    bottomRight.className = 'bottom-right-cluster';
    bottomRight.innerHTML = `
      <div class="status-pills">
        <span class="status-pill" id="pill-drift">DRIFT</span>
        <span class="status-pill" id="pill-aero">AERO</span>
        <span class="status-pill" id="pill-lights">LED</span>
      </div>
      <div class="tach-card">
        <svg class="tach-svg" viewBox="0 0 184 150">
          <defs>
            <linearGradient id="rpmGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#4de1ff" />
              <stop offset="55%" stop-color="#ffaa4c" />
              <stop offset="100%" stop-color="#ff3344" />
            </linearGradient>
          </defs>
          <!-- Background Track Arc (225 deg sweep from bottom-left to bottom-right) -->
          <path d="M 30 124 A 74 74 0 1 1 154 124" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="7.5" stroke-linecap="round" />
          <!-- Live Active RPM Arc -->
          <path id="hud-rpm-arc" d="M 30 124 A 74 74 0 1 1 154 124" fill="none" stroke="url(#rpmGrad)" stroke-width="7.5" stroke-linecap="round" stroke-dasharray="312" stroke-dashoffset="312" />
        </svg>
        <div class="tach-readout">
          <div class="speed-num" id="hud-speed">0</div>
          <div class="speed-unit">KM / H</div>
          <div class="gear-row">
            <span class="gear-badge" id="hud-gear">1</span>
            <span class="rpm-text" id="hud-rpm">1050 RPM</span>
          </div>
        </div>
      </div>
    `;
    this.hudLayer.appendChild(bottomRight);

    this.speedNumEl = bottomRight.querySelector('#hud-speed')!;
    this.gearBadgeEl = bottomRight.querySelector('#hud-gear')!;
    this.rpmTextEl = bottomRight.querySelector('#hud-rpm')!;
    this.rpmArcEl = bottomRight.querySelector('#hud-rpm-arc')!;
    this.pillDrift = bottomRight.querySelector('#pill-drift')!;
    this.pillAero = bottomRight.querySelector('#pill-aero')!;
    this.pillLights = bottomRight.querySelector('#pill-lights')!;

    // ================= BOTTOM-CENTER SUBTLE CONTROLS HINT =================
    this.hintBar = document.createElement('div');
    this.hintBar.className = 'bottom-hint-bar';
    this.hintBar.innerHTML = `
      <span class="hint-item"><span class="hint-key">WASD</span> 驾驶</span>
      <span class="hint-item"><span class="hint-key">Space</span> 手刹漂移</span>
      <span class="hint-item"><span class="hint-key">C</span> 切换视角</span>
      <span class="hint-item"><span class="hint-key">鼠标拖拽</span> 环绕赏车</span>
      <span class="hint-item"><span class="hint-key">L</span> 车灯</span>
      <span class="hint-item"><span class="hint-key">G</span> 车库</span>
      <span class="hint-item"><span class="hint-key">H</span> 拍照模式</span>
    `;
    this.hudLayer.appendChild(this.hintBar);

    // Initialize default selections
    this.setSelectedCar('v12');
    this.setSelectedPaint(PAINT_PRESETS[0]);
    this.setTimeHighlight(17.65);
  }

  private makeToolBtn(label: string, keyCap: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'tool-btn';
    btn.innerHTML = `<span class="btn-label">${label}</span><span class="key-cap">${keyCap}</span>`;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private worldToMap(x: number, z: number): [number, number] {
    // Keep uniform aspect scale centered in the 176x176 minimap
    const span = Math.max(this.mapMaxX - this.mapMinX, this.mapMaxZ - this.mapMinZ);
    const pad = 12;
    const drawArea = this.mapSize - pad * 2;
    const cx = (this.mapMinX + this.mapMaxX) * 0.5;
    const cz = (this.mapMinZ + this.mapMaxZ) * 0.5;
    const mx = this.mapSize * 0.5 + ((x - cx) / span) * drawArea;
    const my = this.mapSize * 0.5 + ((z - cz) / span) * drawArea;
    return [mx, my];
  }

  private bakeStaticMinimap(dpr: number): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = this.mapSize * dpr;
    c.height = this.mapSize * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);

    // Ocean deep navy base
    ctx.fillStyle = '#091829';
    ctx.fillRect(0, 0, this.mapSize, this.mapSize);

    // Sample terrain land/mountain/beach silhouette on a crisp grid
    const step = 2.5;
    for (let py = 0; py < this.mapSize; py += step) {
      for (let px = 0; px < this.mapSize; px += step) {
        const span = Math.max(this.mapMaxX - this.mapMinX, this.mapMaxZ - this.mapMinZ);
        const drawArea = this.mapSize - 24;
        const cx = (this.mapMinX + this.mapMaxX) * 0.5;
        const cz = (this.mapMinZ + this.mapMaxZ) * 0.5;
        const wx = cx + ((px - this.mapSize * 0.5) / drawArea) * span;
        const wz = cz + ((py - this.mapSize * 0.5) / drawArea) * span;
        const h = this.terrain.getNaturalTerrainHeight(wx, wz);
        if (h > 0.15) {
          if (h < 2.2) {
            ctx.fillStyle = 'rgba(218, 192, 144, 0.35)'; // beach
          } else if (h > 14) {
            const shade = Math.min(1, (h - 14) / 72);
            ctx.fillStyle = `rgba(${56 + shade * 48}, ${96 + shade * 40}, ${62 + shade * 32}, 0.55)`;
          } else {
            ctx.fillStyle = 'rgba(56, 74, 92, 0.55)'; // city plateau
          }
          ctx.fillRect(px, py, step + 0.4, step + 0.4);
        }
      }
    }

    // Draw Downtown & Coastal Boulevard road grid
    ctx.strokeStyle = 'rgba(220, 232, 248, 0.58)';
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    for (const rz of EW_ROADS) {
      const [x0, y0] = this.worldToMap(rz === 90 ? -330 : NS_ROADS[0], rz);
      const [x1, y1] = this.worldToMap(rz === 90 ? 205 : NS_ROADS[NS_ROADS.length - 1], rz);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    for (const rx of NS_ROADS) {
      const [x0, y0] = this.worldToMap(rx, EW_ROADS[0]);
      const [x1, y1] = this.worldToMap(rx, EW_ROADS[EW_ROADS.length - 1]);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Draw Mountain Switchback Highway
    ctx.strokeStyle = 'rgba(130, 224, 175, 0.72)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    this.terrain.mountainSamples.forEach((s, i) => {
      const [mx, my] = this.worldToMap(s.x, s.z);
      if (i === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    });
    ctx.stroke();

    // Draw Grand Cable-Stayed Ocean Bridge (golden highlight!)
    ctx.strokeStyle = 'rgba(255, 190, 95, 0.88)';
    ctx.lineWidth = 2.6;
    const [bx0, by0] = this.worldToMap(BRIDGE_X, BRIDGE_Z_START);
    const [bx1, by1] = this.worldToMap(BRIDGE_X, BRIDGE_Z_END + 20);
    ctx.beginPath();
    ctx.moveTo(bx0, by0);
    ctx.lineTo(bx1, by1);
    ctx.stroke();

    // Draw Horizon Island Scenic Ring
    ctx.strokeStyle = 'rgba(120, 220, 255, 0.75)';
    ctx.lineWidth = 1.9;
    const [ix, iy] = this.worldToMap(ISLAND_CENTER_X, ISLAND_CENTER_Z);
    const [ixR] = this.worldToMap(ISLAND_CENTER_X + ISLAND_RING_RADIUS, ISLAND_CENTER_Z);
    ctx.beginPath();
    ctx.arc(ix, iy, Math.abs(ixR - ix), 0, Math.PI * 2);
    ctx.stroke();

    return c;
  }

  toggleDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
    this.drawer.classList.toggle('collapsed', !this.drawerOpen);
    this.drawerToggleBtn.classList.toggle('active', this.drawerOpen);
  }

  togglePhotoMode(): void {
    this.photoMode = !this.photoMode;
    this.hudLayer.classList.toggle('photo-hidden', this.photoMode);
    this.photoExitPill.classList.toggle('visible', this.photoMode);
  }

  setSelectedCar(id: CarId): void {
    const spec = CAR_CATALOG[id];
    this.carBadgeText.textContent = `${spec.nameZh} · ${spec.name}`;
    this.carButtons.forEach((btn, key) => {
      btn.classList.toggle('selected', key === id);
    });
  }

  setSelectedPaint(preset: PaintPreset): void {
    this.carBadgeDot.style.background = preset.color;
    const paintLabel = this.drawer.querySelector('#hud-paint-label');
    if (paintLabel) paintLabel.textContent = preset.nameZh;
    this.paintButtons.forEach((btn, key) => {
      btn.classList.toggle('selected', key === preset.id);
    });
  }

  setCameraLabel(mode: CameraMode): void {
    const span = this.cameraBtn.querySelector('.btn-label');
    if (span) {
      span.textContent = CAMERA_MODE_LABELS[mode];
    }
  }

  setMutedState(muted: boolean): void {
    const span = this.muteBtn.querySelector('.btn-label');
    if (span) {
      span.textContent = muted ? '静音中' : '声浪开';
    }
    this.muteBtn.classList.toggle('active', muted);
  }

  setTimeHighlight(hours: number): void {
    const h = ((hours % 24) + 24) % 24;
    const hh = Math.floor(h);
    const mm = Math.floor((h - hh) * 60);
    this.timeValLabel.textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    if (document.activeElement !== this.timeSlider) {
      this.timeSlider.value = h.toFixed(2);
    }

    // Highlight nearest preset chip
    let activeId: TimePresetId | null = null;
    for (const p of TIME_PRESETS) {
      const diff = Math.min(Math.abs(h - p.hour), 24 - Math.abs(h - p.hour));
      if (diff < 1.35) activeId = p.id;
    }
    this.timeButtons.forEach((btn, key) => {
      btn.classList.toggle('active', key === activeId);
    });
  }

  showToast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    this.toastTimer = 2.4;
  }

  update(dt: number, telemetry: VehicleTelemetry, timeHours: number, trafficDots: TrafficDot[]): void {
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) {
        this.toastEl.classList.remove('show');
      }
    }

    if (!this.hasDriven && telemetry.speedKmh > 18) {
      this.hasDriven = true;
      this.hintBar.classList.add('faded');
    }

    // Speedometer & RPM Arc
    this.speedNumEl.textContent = String(Math.round(telemetry.speedKmh));
    this.gearBadgeEl.textContent = telemetry.gear === -1 ? 'R' : String(telemetry.gear);
    this.rpmTextEl.textContent = `${Math.round(telemetry.rpm)} RPM`;

    const rpmFrac = Math.max(0, Math.min(1, telemetry.rpm / telemetry.redlineRpm));
    const arcTotal = 312;
    this.rpmArcEl.style.strokeDashoffset = (arcTotal * (1 - rpmFrac)).toFixed(1);

    // Status pills
    this.pillDrift.className = `status-pill ${telemetry.isDrifting ? 'lit-red' : ''}`;
    this.pillAero.className = `status-pill ${telemetry.activeWingDeploy > 0.35 ? 'lit-gold' : ''}`;
    this.pillLights.className = `status-pill ${telemetry.headlightsOn ? 'lit-cyan' : ''}`;

    // Region name & time readout sync
    this.regionText.textContent = telemetry.regionName;
    this.setTimeHighlight(timeHours);

    // Redraw Live Minimap
    this.renderMinimap(telemetry, trafficDots);
  }

  private renderMinimap(telemetry: VehicleTelemetry, trafficDots: TrafficDot[]): void {
    const ctx = this.minimapCtx;
    ctx.clearRect(0, 0, this.mapSize, this.mapSize);
    ctx.drawImage(this.minimapBgCanvas, 0, 0, this.mapSize, this.mapSize);

    // Subtle traffic vehicle dots
    ctx.fillStyle = 'rgba(210, 228, 250, 0.52)';
    for (let i = 0; i < trafficDots.length; i++) {
      const [tx, ty] = this.worldToMap(trafficDots[i].x, trafficDots[i].z);
      ctx.beginPath();
      ctx.arc(tx, ty, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4 Golden Diamond Scenic Viewpoint pins
    for (const vp of this.terrain.viewpoints) {
      const [vx, vy] = this.worldToMap(vp.position.x, vp.position.z);
      ctx.save();
      ctx.translate(vx, vy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#ffba49';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
      ctx.strokeRect(-3.2, -3.2, 6.4, 6.4);
      ctx.restore();
    }

    // Player Supercar Glowing Directional Arrow
    const [px, py] = this.worldToMap(telemetry.position.x, telemetry.position.z);
    // Forward world vector is (-sin(heading), -cos(heading)); canvas +Y = +Z, +X = +X -> screen angle = atan2(-sinH, -cosH) rotated appropriately
    const fwdX = -Math.sin(telemetry.heading);
    const fwdZ = -Math.cos(telemetry.heading);
    const angle = Math.atan2(fwdZ, fwdX) + Math.PI / 2;

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);
    ctx.shadowColor = '#4de1ff';
    ctx.shadowBlur = 8;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -6.5);
    ctx.lineTo(4.6, 5.2);
    ctx.lineTo(0, 2.8);
    ctx.lineTo(-4.6, 5.2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
