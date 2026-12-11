import * as THREE from 'three';
import { CameraMode, VehicleTelemetry } from '../types';
import { SupercarModel } from '../vehicles/SupercarBuilder';
import { TerrainHeight } from '../world/TerrainHeight';

export const CAMERA_MODE_ORDER: CameraMode[] = ['chase', 'low', 'hood', 'orbit'];

export const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  chase: '第三人称追尾',
  low: '贴地速度视角',
  hood: '驾驶舱 / 引擎盖',
  orbit: '自由环绕运镜',
};

export class CameraController {
  mode: CameraMode = 'chase';

  private currentPos = new THREE.Vector3();
  private currentLook = new THREE.Vector3();
  private initialized = false;

  // Free orbit & temporary mouse peek state
  private isDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private orbitYaw = 0.52;     // Offset relative to world in orbit mode, or relative to car in chase peek
  private orbitPitch = 0.24;
  private orbitDistance = 7.8;
  private peekYaw = 0;
  private peekPitch = 0;
  private timeSinceDrag = 99;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly domElement: HTMLElement,
    private readonly terrain: TerrainHeight
  ) {
    this.bindMouseEvents();
  }

  private bindMouseEvents(): void {
    this.domElement.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.timeSinceDrag = 0;
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.timeSinceDrag = 0;

      if (this.mode === 'orbit') {
        this.orbitYaw -= dx * 0.0065;
        this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.005, 0.05, 1.12);
      } else if (this.mode === 'chase' || this.mode === 'low') {
        this.peekYaw -= dx * 0.006;
        this.peekPitch = THREE.MathUtils.clamp(this.peekPitch + dy * 0.004, -0.15, 0.55);
      }
    });

    window.addEventListener('pointerup', () => {
      this.isDragging = false;
    });

    this.domElement.addEventListener(
      'wheel',
      (e) => {
        if (this.mode === 'orbit') {
          this.orbitDistance = THREE.MathUtils.clamp(this.orbitDistance + e.deltaY * 0.006, 4.4, 17.5);
        }
      },
      { passive: true }
    );
  }

  cycleMode(): CameraMode {
    const idx = CAMERA_MODE_ORDER.indexOf(this.mode);
    const next = CAMERA_MODE_ORDER[(idx + 1) % CAMERA_MODE_ORDER.length];
    this.setMode(next);
    return next;
  }

  setMode(mode: CameraMode, currentHeading?: number): void {
    this.mode = mode;
    this.peekYaw = 0;
    this.peekPitch = 0;
    if (mode === 'orbit' && currentHeading !== undefined) {
      // Frame a dramatic 3/4 golden-hour beauty angle when entering orbit mode!
      this.orbitYaw = currentHeading + 0.58;
      this.orbitPitch = 0.24;
      this.orbitDistance = 7.6;
    }
  }

  snapToTarget(model: SupercarModel, heading: number): void {
    this.initialized = false;
    this.peekYaw = 0;
    this.peekPitch = 0;
    this.orbitYaw = heading + 0.55;
  }

  update(dt: number, model: SupercarModel, telemetry: VehicleTelemetry): void {
    const clampedDt = Math.min(dt, 0.05);
    this.timeSinceDrag += clampedDt;

    const carPos = telemetry.position;
    const heading = telemetry.heading;
    const speedFrac = THREE.MathUtils.clamp(telemetry.speedKmh / 330, 0, 1);

    // Smoothly return temporary mouse-peek in chase mode after 1.6s of no drag
    if (!this.isDragging && this.timeSinceDrag > 1.6 && this.mode !== 'orbit') {
      this.peekYaw = THREE.MathUtils.lerp(this.peekYaw, 0, 1 - Math.exp(-clampedDt * 3.8));
      this.peekPitch = THREE.MathUtils.lerp(this.peekPitch, 0, 1 - Math.exp(-clampedDt * 3.8));
    }

    const targetPos = new THREE.Vector3();
    const targetLook = new THREE.Vector3();
    let targetFov = 56;
    let posSharpness = 8.5;
    let lookSharpness = 12.0;

    if (this.mode === 'chase') {
      const dist = 7.1 + speedFrac * 1.15;
      const height = 2.38 + this.peekPitch * 3.4;
      const yaw = heading + this.peekYaw - telemetry.steerAngle * 0.18;
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);

      // Behind the car (+Z in local car frame -> +sinY, +cosY)
      targetPos.set(carPos.x + sinY * dist, carPos.y + height, carPos.z + cosY * dist);
      targetLook.set(
        carPos.x - Math.sin(heading) * 6.5,
        carPos.y + 1.15,
        carPos.z - Math.cos(heading) * 6.5
      );
      targetFov = 54 + speedFrac * 19;
      posSharpness = 7.5;
      lookSharpness = 12.0;
    } else if (this.mode === 'low') {
      // Dramatic ground-skimming speed angle!
      const dist = 5.15 + speedFrac * 0.7;
      const yaw = heading + this.peekYaw;
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      targetPos.set(carPos.x + sinY * dist, carPos.y + 0.94 + this.peekPitch * 2.0, carPos.z + cosY * dist);
      targetLook.set(
        carPos.x - Math.sin(heading) * 14.0,
        carPos.y + 0.82,
        carPos.z - Math.cos(heading) * 14.0
      );
      targetFov = 63 + speedFrac * 20;
      posSharpness = 12.0;
      lookSharpness = 16.0;
    } else if (this.mode === 'hood') {
      // First-person Cockpit (Open-Top Roadster) or Sculpted Hood Cam (Coupes)
      const localEye = model.spec.isOpenTop
        ? new THREE.Vector3(-0.38, 1.16, 0.24)
        : new THREE.Vector3(0.0, 1.14, -0.35);
      const localLook = model.spec.isOpenTop
        ? new THREE.Vector3(-0.34, 0.98, -18.0)
        : new THREE.Vector3(0.0, 0.95, -22.0);

      model.chassis.updateMatrixWorld();
      targetPos.copy(localEye).applyMatrix4(model.chassis.matrixWorld);
      targetLook.copy(localLook).applyMatrix4(model.chassis.matrixWorld);
      targetFov = 64 + speedFrac * 13;
      posSharpness = 45.0;
      lookSharpness = 45.0;
    } else {
      // Cinematic 360 Free Cruise Orbit
      if (!this.isDragging && this.timeSinceDrag > 2.5) {
        this.orbitYaw += clampedDt * 0.16; // gentle cinematic slow pan when hands-off!
      }
      const horizR = Math.cos(this.orbitPitch) * this.orbitDistance;
      const vertY = Math.sin(this.orbitPitch) * this.orbitDistance;
      targetPos.set(
        carPos.x + Math.sin(this.orbitYaw) * horizR,
        carPos.y + 0.85 + vertY,
        carPos.z + Math.cos(this.orbitYaw) * horizR
      );
      targetLook.set(carPos.x, carPos.y + 0.82, carPos.z);
      targetFov = 50 + speedFrac * 8;
      posSharpness = 10.0;
      lookSharpness = 14.0;
    }

    // Prevent camera from ever dipping beneath hillsides or bridge ramps
    if (this.mode !== 'hood') {
      const groundBelowCam = this.terrain.getHeightAt(targetPos.x, targetPos.z);
      const minCamY = Math.max(groundBelowCam + 0.65, 0.9);
      if (targetPos.y < minCamY) {
        targetPos.y = minCamY;
      }
    }

    // Subtle high-speed asphalt vibration micro-shake
    if (speedFrac > 0.45 && this.mode !== 'orbit') {
      const shakeAmt = (speedFrac - 0.45) * 0.045;
      targetPos.x += (Math.random() - 0.5) * shakeAmt;
      targetPos.y += (Math.random() - 0.5) * shakeAmt * 0.7;
    }

    if (!this.initialized || this.mode === 'hood') {
      this.currentPos.copy(targetPos);
      this.currentLook.copy(targetLook);
      this.initialized = true;
    } else {
      this.currentPos.lerp(targetPos, 1 - Math.exp(-clampedDt * posSharpness));
      this.currentLook.lerp(targetLook, 1 - Math.exp(-clampedDt * lookSharpness));
    }

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLook);

    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 1 - Math.exp(-clampedDt * 6));
      this.camera.updateProjectionMatrix();
    }
  }
}
