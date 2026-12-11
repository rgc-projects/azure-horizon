import { sdk } from 'virtual:rgc-sdk';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import './ui/styles.css';

import { CarId, PaintPreset } from './types';
import { AssetManager } from './assets/AssetManager';
import { ProceduralTextures } from './textures/ProceduralTextures';
import { TerrainHeight } from './world/TerrainHeight';
import { SkyAtmosphere } from './world/SkyAtmosphere';
import { OceanSystem } from './world/OceanSystem';
import { WorldBuilder } from './world/WorldBuilder';
import { CAR_CATALOG, PAINT_PRESETS } from './vehicles/CarCatalog';
import { SupercarBuilder, SupercarModel } from './vehicles/SupercarBuilder';
import { ControlInput, VehiclePhysics } from './vehicles/VehiclePhysics';
import { EffectsSystem } from './vehicles/EffectsSystem';
import { CameraController, CAMERA_MODE_LABELS } from './camera/CameraController';
import { TrafficManager } from './traffic/TrafficManager';
import { EngineAudio } from './audio/EngineAudio';
import { HUD } from './ui/HUD';

void sdk.init().then(() => sdk.platform.signalGameReady());

class AzureHorizonApp {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;

  private readonly assets: AssetManager;
  private readonly terrain: TerrainHeight;
  private readonly textures: ProceduralTextures;
  private readonly sky: SkyAtmosphere;
  private readonly ocean: OceanSystem;
  private readonly world: WorldBuilder;
  private readonly carBuilder: SupercarBuilder;
  private readonly physics: VehiclePhysics;
  private readonly effects: EffectsSystem;
  private readonly cameraCtrl: CameraController;
  private readonly traffic: TrafficManager;
  private readonly audio: EngineAudio;
  private readonly hud: HUD;

  private currentCarId: CarId = 'v12';
  private currentPaint: PaintPreset = PAINT_PRESETS[0];
  private activeCarModel: SupercarModel | null = null;
  private carSwapSeq = 0;

  private readonly keys = new Set<string>();
  private lastTimestamp = performance.now();

  constructor() {
    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    const hudRoot = document.getElementById('hud-root') as HTMLElement;

    // 1. Cinematic PBR WebGLRenderer with ACESFilmicToneMapping
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.25, 4200);

    this.setupPostProcessing();

    // 2. Local GLB Asset Manager (Draco-enabled), Procedural PBR Textures & Core Open World
    this.assets = new AssetManager();
    this.textures = new ProceduralTextures(this.renderer.capabilities.getMaxAnisotropy());
    this.terrain = new TerrainHeight();
    this.sky = new SkyAtmosphere(this.scene, this.renderer);
    this.ocean = new OceanSystem(this.scene);
    this.world = new WorldBuilder(this.scene, this.terrain, this.textures);

    // 3. Supercars, Vehicle Physics, Drift Effects & Camera
    this.carBuilder = new SupercarBuilder(this.assets, this.textures);
    this.physics = new VehiclePhysics(this.terrain);
    this.effects = new EffectsSystem(this.scene, this.textures, this.terrain);
    this.cameraCtrl = new CameraController(this.camera, canvas, this.terrain);

    // 4. Living GLB AI City Traffic & Web Audio Synthesizer
    this.traffic = new TrafficManager(this.scene, this.terrain, this.assets);
    this.audio = new EngineAudio();

    // 5. Minimalist Luxury Forza-Inspired HUD
    this.hud = new HUD(hudRoot, this.terrain, {
      onSelectCar: (id) => {
        void this.switchCar(id);
      },
      onSelectPaint: (preset) => this.applyPaint(preset),
      onSelectTimePreset: (presetId) => {
        this.sky.autoCycle = false;
        this.sky.setPreset(presetId);
      },
      onChangeTimeSlider: (hour) => {
        this.sky.autoCycle = false;
        this.sky.setTime(hour, false);
      },
      onToggleAutoCycle: () => {
        this.sky.autoCycle = !this.sky.autoCycle;
        return this.sky.autoCycle;
      },
      onTeleportViewpoint: (idx) => this.teleportToViewpoint(idx),
      onCycleCamera: () => this.cameraCtrl.cycleMode(),
      onToggleHeadlights: () => {
        const on = this.physics.toggleHeadlights(this.sky.nightFactor);
        this.hud.showToast(on ? 'LED 矩阵大灯 · 已开启' : 'LED 矩阵大灯 · 已关闭');
        return on;
      },
      onToggleMute: () => this.audio.toggleMute(),
    });

    this.bindInputEvents();
    window.addEventListener('resize', () => this.handleResize());

    // Async bootstrap: load flagship Ferrari GLB, world GLB models & AI traffic GLBs!
    void this.bootstrapAssets();

    requestAnimationFrame((t) => this.loop(t));
  }

  private async bootstrapAssets(): Promise<void> {
    this.hud.showToast('正在加载高精度 3D 超跑与海滨都市模型...');
    try {
      await Promise.all([
        this.spawnCar('v12', PAINT_PRESETS[0], false),
        this.world.loadWorldModels(this.assets),
        this.traffic.init(),
      ]);
      if (this.activeCarModel) {
        this.cameraCtrl.snapToTarget(this.activeCarModel, this.physics.heading);
      }
      this.hud.showToast('欢迎来到蔚蓝地平线 · 按 WASD 开启城市黄金时刻巡航');
      // Quietly preload the remaining 3 supercars in background
      this.carBuilder.preloadAll();
    } catch (err) {
      console.error('Failed to load GLB assets:', err);
      this.hud.showToast('部分 3D 模型加载失败，请刷新重试');
    }
  }

  private setupPostProcessing(): void {
    try {
      const size = new THREE.Vector2(window.innerWidth, window.innerHeight);
      const pr = this.renderer.getPixelRatio();
      const rt = new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, {
        type: THREE.HalfFloatType,
        samples: this.renderer.capabilities.isWebGL2 ? 4 : 0,
      });
      const composer = new EffectComposer(this.renderer, rt);
      composer.setPixelRatio(pr);
      composer.setSize(size.x, size.y);

      const renderPass = new RenderPass(this.scene, this.camera);
      const bloomPass = new UnrealBloomPass(size, 0.28, 0.42, 1.08);
      const outputPass = new OutputPass();

      composer.addPass(renderPass);
      composer.addPass(bloomPass);
      composer.addPass(outputPass);

      this.composer = composer;
      this.bloomPass = bloomPass;
    } catch {
      this.composer = null;
      this.bloomPass = null;
    }
  }

  private async spawnCar(id: CarId, paint: PaintPreset, showToast = true): Promise<void> {
    const seq = ++this.carSwapSeq;
    const spec = CAR_CATALOG[id];
    if (showToast) {
      this.hud.showToast(`正在调出车库 · ${spec.nameZh}...`);
    }

    const nextModel = await this.carBuilder.build(spec, paint);
    if (seq !== this.carSwapSeq) {
      nextModel.dispose();
      return;
    }

    if (this.activeCarModel) {
      this.scene.remove(this.activeCarModel.root);
      this.activeCarModel.dispose();
    }

    this.currentCarId = id;
    this.currentPaint = paint;
    this.activeCarModel = nextModel;
    this.scene.add(this.activeCarModel.root);

    this.audio.applyCarProfile(spec.audioProfile);
    this.hud.setSelectedCar(id);
    this.hud.setSelectedPaint(paint);

    if (showToast) {
      this.hud.showToast(`已切换超跑 · ${spec.nameZh} (${spec.name})`);
    }
  }

  private async switchCar(id: CarId): Promise<void> {
    if (id === this.currentCarId) return;
    const spec = CAR_CATALOG[id];
    const defaultPaint = PAINT_PRESETS.find((p) => p.id === spec.defaultPaintId) ?? this.currentPaint;
    await this.spawnCar(id, defaultPaint, true);
  }

  private applyPaint(preset: PaintPreset): void {
    this.currentPaint = preset;
    if (this.activeCarModel) {
      this.activeCarModel.applyPaint(preset);
    }
    this.hud.setSelectedPaint(preset);
    this.hud.showToast(`车漆已更换 · ${preset.nameZh}`);
  }

  private teleportToViewpoint(index: number): void {
    const vp = this.terrain.viewpoints[index];
    if (!vp) return;
    this.physics.teleport(vp.position, vp.heading);
    this.effects.clearSkidHistory();
    if (this.activeCarModel) {
      this.cameraCtrl.snapToTarget(this.activeCarModel, vp.heading);
    }
    this.hud.showToast(`已传送至 · ${vp.nameZh} (${vp.subtitle})`);
  }

  private bindInputEvents(): void {
    const unlockAudio = () => {
      this.audio.unlock();
      this.audio.applyCarProfile(CAR_CATALOG[this.currentCarId].audioProfile);
    };

    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', (e) => {
      unlockAudio();

      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
        e.preventDefault();
      }

      const wasDown = this.keys.has(e.code);
      this.keys.add(e.code);

      if (wasDown) return;

      switch (e.code) {
        case 'KeyC': {
          const mode = this.cameraCtrl.cycleMode();
          this.hud.setCameraLabel(mode);
          this.hud.showToast(`视角切换 · ${CAMERA_MODE_LABELS[mode]}`);
          break;
        }
        case 'KeyG':
          this.hud.toggleDrawer();
          break;
        case 'KeyH':
          this.hud.togglePhotoMode();
          break;
        case 'KeyM': {
          const muted = this.audio.toggleMute();
          this.hud.setMutedState(muted);
          this.hud.showToast(muted ? '引擎声浪已静音' : '引擎声浪已开启');
          break;
        }
        case 'KeyL': {
          const on = this.physics.toggleHeadlights(this.sky.nightFactor);
          this.hud.showToast(on ? 'LED 矩阵大灯 · 已开启' : 'LED 矩阵大灯 · 已关闭');
          break;
        }
        case 'KeyR': {
          const curPos = this.physics.position.clone();
          this.physics.teleport(curPos, this.physics.heading);
          this.effects.clearSkidHistory();
          this.hud.showToast('车辆已重置回正');
          break;
        }
        case 'Digit1':
          this.teleportToViewpoint(0);
          break;
        case 'Digit2':
          this.teleportToViewpoint(1);
          break;
        case 'Digit3':
          this.teleportToViewpoint(2);
          break;
        case 'Digit4':
          this.teleportToViewpoint(3);
          break;
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
    });
  }

  private sampleControls(): ControlInput {
    const throttle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const brake = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    const handbrake = this.keys.has('Space');
    return {
      throttle,
      brake,
      steer: left - right,
      handbrake,
    };
  }

  private handleResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.composer) {
      this.composer.setSize(w, h);
    }
  }

  private loop(now: number): void {
    requestAnimationFrame((t) => this.loop(t));

    const dt = Math.min((now - this.lastTimestamp) / 1000, 0.05);
    this.lastTimestamp = now;

    this.traffic.update(dt, this.physics.position, this.sky.nightFactor);

    if (this.activeCarModel) {
      const input = this.sampleControls();
      const telemetry = this.physics.update(
        dt,
        input,
        this.activeCarModel,
        this.sky.nightFactor,
        this.traffic.getTrafficDots()
      );

      const [rl, rr] = this.physics.getRearTireWorldPositions(this.activeCarModel);
      this.effects.update(dt, telemetry.isDrifting, telemetry.driftIntensity, rl, rr, this.sky.nightFactor);

      this.sky.update(dt, telemetry.position);
      this.ocean.update(dt, this.sky);
      this.world.update(dt, this.sky.nightFactor);

      this.cameraCtrl.update(dt, this.activeCarModel, telemetry);
      this.audio.update(telemetry, this.activeCarModel.spec);
      this.hud.update(dt, telemetry, this.sky.timeHours, this.traffic.getTrafficDots());
    } else {
      this.sky.update(dt, this.physics.position);
      this.ocean.update(dt, this.sky);
      this.world.update(dt, this.sky.nightFactor);
    }

    if (this.bloomPass) {
      this.bloomPass.strength = THREE.MathUtils.lerp(0.24, 0.48, this.sky.nightFactor);
      this.bloomPass.threshold = THREE.MathUtils.lerp(1.14, 0.88, this.sky.nightFactor);
    }
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(1.12, 1.24, this.sky.nightFactor);

    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}

new AzureHorizonApp();
