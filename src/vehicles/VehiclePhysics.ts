import * as THREE from 'three';
import { CarSpec, TrafficDot, VehicleTelemetry } from '../types';
import {
  BRIDGE_HALF_WIDTH,
  BRIDGE_X,
  BRIDGE_Z_END,
  BRIDGE_Z_START,
  TerrainHeight,
} from '../world/TerrainHeight';
import { SupercarModel } from './SupercarBuilder';

export interface ControlInput {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (right) .. +1 (left)
  handbrake: boolean;
}

export class VehiclePhysics {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  heading = Math.PI / 2; // radians, 0 = -Z, +PI/2 = -X (West)

  private yawRate = 0;
  private steerAngle = 0;
  private wheelSpin = 0;
  private smoothThrottle = 0;
  private smoothBrake = 0;

  // Suspension & weight-transfer spring states
  private prevGroundY = 2.5;
  private verticalVel = 0;
  private bodyHeave = 0;
  private bodyHeaveVel = 0;
  private bodyPitch = 0;
  private bodyPitchVel = 0;
  private bodyRoll = 0;
  private bodyRollVel = 0;
  private smoothNormal = new THREE.Vector3(0, 1, 0);

  // Powertrain & 6-speed gearbox states
  private gear = 1; // -1 = R, 1..6 = forward
  private rpm = 1000;
  private shiftCooldown = 0;
  private shiftCutTimer = 0;
  private exhaustFlameTimer = 0;
  private activeWingDeploy = 0;
  private manualHeadlights: boolean | null = null; // null = auto

  // Drift & slip tracking
  private isDrifting = false;
  private driftIntensity = 0;
  private slipRatio = 0;
  private isAirborne = false;

  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuatYaw = new THREE.Quaternion();
  private readonly tmpQuatTilt = new THREE.Quaternion();

  constructor(private readonly terrain: TerrainHeight) {
    const startVp = this.terrain.viewpoints[0];
    this.teleport(startVp.position, startVp.heading);
  }

  teleport(pos: THREE.Vector3, heading: number): void {
    const groundY = this.terrain.getHeightAt(pos.x, pos.z);
    this.position.set(pos.x, groundY, pos.z);
    this.prevGroundY = groundY;
    this.velocity.set(0, 0, 0);
    this.verticalVel = 0;
    this.heading = heading;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.smoothThrottle = 0;
    this.smoothBrake = 0;
    this.gear = 1;
    this.rpm = 1000;
    this.bodyHeave = 0;
    this.bodyHeaveVel = 0;
    this.bodyPitch = 0;
    this.bodyPitchVel = 0;
    this.bodyRoll = 0;
    this.bodyRollVel = 0;
    this.smoothNormal.copy(this.terrain.getGroundInfo(pos.x, pos.z).normal);
  }

  toggleHeadlights(currentNightFactor: number): boolean {
    const currentlyOn = this.areHeadlightsOn(currentNightFactor);
    this.manualHeadlights = !currentlyOn;
    return this.manualHeadlights;
  }

  areHeadlightsOn(nightFactor: number): boolean {
    if (this.manualHeadlights !== null) return this.manualHeadlights;
    return nightFactor > 0.22;
  }

  getRearTireWorldPositions(model: SupercarModel): [THREE.Vector3, THREE.Vector3] {
    const rl = new THREE.Vector3();
    const rr = new THREE.Vector3();
    model.wheels[2].steerPivot.getWorldPosition(rl);
    model.wheels[3].steerPivot.getWorldPosition(rr);
    rl.y -= model.spec.wheelRadius - 0.04;
    rr.y -= model.spec.wheelRadius - 0.04;
    return [rl, rr];
  }

  update(
    dt: number,
    input: ControlInput,
    model: SupercarModel,
    nightFactor: number,
    trafficDots: TrafficDot[]
  ): VehicleTelemetry {
    const spec: CarSpec = model.spec;
    const clampedDt = Math.min(dt, 0.05);

    // Local basis vectors on XZ plane (Forward = -Z rotated by heading)
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    const fwdX = -sinH;
    const fwdZ = -cosH;
    const rightX = cosH;
    const rightZ = -sinH;

    // Decompose horizontal velocity into forward & lateral components
    let vForward = this.velocity.x * fwdX + this.velocity.z * fwdZ;
    let vLateral = this.velocity.x * rightX + this.velocity.z * rightZ;
    const speedMs = Math.hypot(this.velocity.x, this.velocity.z);
    const speedKmh = speedMs * 3.6;

    // Query terrain ground & surface properties
    const ground = this.terrain.getGroundInfo(this.position.x, this.position.z);
    const surfaceGripMul =
      ground.surface === 'asphalt' || ground.surface === 'bridge'
        ? 1.0
        : ground.surface === 'sand'
          ? 0.72
          : 0.82;
    const surfaceDragMul =
      ground.surface === 'asphalt' || ground.surface === 'bridge' ? 1.0 : 1.75;

    // Progressive city-friendly pedal smoothing (gentle pull-away in urban traffic, crisp release)
    const throttleRate = input.throttle > this.smoothThrottle ? 3.2 : 11.0;
    this.smoothThrottle = THREE.MathUtils.lerp(
      this.smoothThrottle,
      input.throttle,
      1 - Math.exp(-clampedDt * throttleRate)
    );
    const brakeRate = input.brake > this.smoothBrake ? 8.5 : 14.0;
    this.smoothBrake = THREE.MathUtils.lerp(
      this.smoothBrake,
      input.brake,
      1 - Math.exp(-clampedDt * brakeRate)
    );

    // Smooth steering response (calm in city streets, steady at 300+ km/h)
    const maxSteer = THREE.MathUtils.lerp(0.52, 0.22, THREE.MathUtils.clamp(speedKmh / 290, 0, 1));
    const targetSteer = input.steer * maxSteer;
    const steerLerp = 1 - Math.exp(-clampedDt * (Math.abs(input.steer) > 0.05 ? 7.8 : 12.5));
    this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, targetSteer, steerLerp);

    // ==================== 6-SPEED AUTOMATIC GEARBOX ====================
    let justShifted = false;
    this.shiftCooldown = Math.max(0, this.shiftCooldown - clampedDt);
    this.shiftCutTimer = Math.max(0, this.shiftCutTimer - clampedDt);
    this.exhaustFlameTimer = Math.max(0, this.exhaustFlameTimer - clampedDt);

    let driveInput = this.smoothThrottle;
    let brakeInput = this.smoothBrake;
    let reversing = false;

    // Automatic forward <-> reverse seamless switching
    if (input.brake > 0.1 && vForward <= 1.2 && input.throttle < 0.05) {
      this.gear = -1;
      reversing = true;
      driveInput = -this.smoothBrake * 0.42;
      brakeInput = 0;
    } else if (this.gear === -1 && (input.throttle > 0.1 || vForward > 0.5)) {
      this.gear = 1;
    }

    const maxSpeedMs = spec.topSpeedKmh / 3.6;
    if (this.gear >= 1) {
      const gearSpeedSpan = maxSpeedMs / spec.gearRatios.length;
      const ratio = spec.gearRatios[this.gear - 1];
      const gearMaxMs = (maxSpeedMs / ratio) * spec.gearRatios[spec.gearRatios.length - 1] * 1.04;
      const normalizedGearSpeed = Math.abs(vForward) / Math.max(gearMaxMs, 8);
      const targetRpm =
        spec.idleRpm +
        normalizedGearSpeed * (spec.redlineRpm - spec.idleRpm) +
        (this.isDrifting ? 650 : 0) +
        (this.smoothThrottle * 320 * (1 - Math.min(1, speedMs / 18)));
      this.rpm = THREE.MathUtils.lerp(
        this.rpm,
        THREE.MathUtils.clamp(targetRpm, spec.idleRpm, spec.redlineRpm + 250),
        1 - Math.exp(-clampedDt * 12)
      );

      // Upshift / downshift hysteresis
      if (this.shiftCooldown <= 0) {
        if (this.gear < 6 && this.rpm > spec.redlineRpm * 0.91 && input.throttle > 0.15) {
          this.gear++;
          this.shiftCooldown = 0.48;
          this.shiftCutTimer = 0.11;
          this.exhaustFlameTimer = 0.22;
          justShifted = true;
          this.rpm *= 0.72;
        } else if (
          this.gear > 1 &&
          (this.rpm < spec.redlineRpm * 0.45 || vForward < (this.gear - 1) * gearSpeedSpan * 0.6)
        ) {
          this.gear--;
          this.shiftCooldown = 0.35;
          if (speedKmh > 65) {
            this.exhaustFlameTimer = 0.14;
            justShifted = true;
          }
          this.rpm = Math.min(spec.redlineRpm * 0.85, this.rpm * 1.28);
        }
      }
    } else {
      // Reverse RPM
      const revRpm = spec.idleRpm + (Math.abs(vForward) / 22) * (spec.redlineRpm * 0.65);
      this.rpm = THREE.MathUtils.lerp(this.rpm, revRpm, 1 - Math.exp(-clampedDt * 12));
    }

    // ==================== LONGITUDINAL FORCES (URBAN PROGRESSIVE LAUNCH + HIGHWAY SURGE) ====================
    const speedFrac = THREE.MathUtils.clamp(Math.abs(vForward) / maxSpeedMs, 0, 1.1);
    // Gentle city-cruise modulation at 0-60 km/h (~42-50 km/h in 1.4s) so urban cruising feels natural & smooth,
    // transitioning cleanly into full supercar pull on open boulevards & the Cable-Stayed Bridge!
    const urbanLaunchRamp = THREE.MathUtils.lerp(0.68, 1.0, THREE.MathUtils.smoothstep(speedKmh, 12, 75));
    const torqueCurve = (1.0 - 0.54 * Math.pow(speedFrac, 1.4)) * urbanLaunchRamp;
    const shiftMul = this.shiftCutTimer > 0 ? 0.25 : 1.0;

    let accelLong = 0;
    if (driveInput > 0) {
      accelLong = driveInput * 13.4 * spec.accelPower * torqueCurve * shiftMul;
    } else if (driveInput < 0) {
      accelLong = vForward > -13.5 ? driveInput * 10.5 : 0;
    }

    // Braking deceleration
    const isBrakingVisual = (brakeInput > 0.08 && !reversing) || input.handbrake;
    if (brakeInput > 0 && vForward > 0.2) {
      accelLong -= brakeInput * 26.5 * spec.brakePower * surfaceGripMul;
    } else if (brakeInput > 0 && vForward < -0.2) {
      accelLong += brakeInput * 22.0;
    }

    if (input.handbrake) {
      accelLong -= Math.sign(vForward) * Math.min(Math.abs(vForward) * 3.5, 14.0);
    }

    // Slope gravity projection along car's forward axis (feels real climbing the mountain & bombing downhill!)
    const forwardNormalDot = ground.normal.x * fwdX + ground.normal.z * fwdZ;
    accelLong += forwardNormalDot * 9.81 * 0.85;

    // Aerodynamic drag + rolling resistance
    const aeroDrag = (0.00052 * vForward * Math.abs(vForward) + 0.085 * vForward) * surfaceDragMul;
    accelLong -= aeroDrag;

    // Natural gentle coasting stop at very low speeds
    if (Math.abs(driveInput) < 0.02 && brakeInput < 0.02 && Math.abs(vForward) < 0.35) {
      vForward *= Math.exp(-clampedDt * 8);
    } else {
      vForward += accelLong * clampedDt;
    }

    // Cap hard top speed smoothly
    if (vForward > maxSpeedMs) {
      vForward = THREE.MathUtils.lerp(vForward, maxSpeedMs, clampedDt * 3);
    }

    // ==================== LATERAL GRIP, STEERING & DRIFT PHYSICS ====================
    const directionSign = vForward >= -0.1 ? 1 : -1;
    const turnSpeedFactor = THREE.MathUtils.clamp(speedMs / 3.8, 0, 1);

    // Ackermann-inspired base yaw rate enhanced during controlled handbrake drift
    const driftBonus = input.handbrake ? 1.48 * spec.driftFactor : 1.0;
    const baseYawTarget =
      (vForward / Math.max(spec.wheelbase, 2.2)) *
      Math.tan(this.steerAngle) *
      directionSign *
      driftBonus;

    // Clamp extreme yaw rate at high speed for smooth, controllable Forza cornering
    const maxYawRate = THREE.MathUtils.lerp(2.65, 1.15, THREE.MathUtils.clamp(speedKmh / 260, 0, 1)) * (input.handbrake ? 1.35 : 1.0);
    const clampedYawTarget = THREE.MathUtils.clamp(baseYawTarget, -maxYawRate, maxYawRate) * turnSpeedFactor;

    this.yawRate = THREE.MathUtils.lerp(this.yawRate, clampedYawTarget, 1 - Math.exp(-clampedDt * 11));
    this.heading += this.yawRate * clampedDt;

    // Lateral grip (handbrake loosens rear tail for buttery drift slides!)
    const lateralStiffness = input.handbrake
      ? 1.85 / spec.driftFactor
      : 8.8 * spec.gripLevel * surfaceGripMul;

    // Inject subtle counter-drift lateral slip velocity when initiating handbrake turn at speed
    if (input.handbrake && speedKmh > 30 && Math.abs(this.steerAngle) > 0.05) {
      vLateral -= this.steerAngle * speedMs * 0.22 * clampedDt * 6.0;
    }

    // Dampen lateral slip back into alignment
    vLateral *= Math.exp(-lateralStiffness * clampedDt);

    // Slip angle & drift telemetry (reserved for genuine handbrake drifts & aggressive cornering slides!)
    const slipAngle = speedMs > 4 ? Math.atan2(Math.abs(vLateral), Math.max(Math.abs(vForward), 2.0)) : 0;
    this.slipRatio = THREE.MathUtils.clamp(
      slipAngle * 1.65 + (input.handbrake && speedKmh > 18 ? 0.6 : 0),
      0,
      1
    );
    this.isDrifting = speedKmh > 22 && (this.slipRatio > 0.28 || (input.handbrake && Math.abs(vLateral) > 1.8));
    this.driftIntensity = this.isDrifting ? THREE.MathUtils.clamp((this.slipRatio - 0.16) * 1.4, 0.18, 1) : 0;

    // Reconstruct world XZ velocity from updated heading
    const newSinH = Math.sin(this.heading);
    const newCosH = Math.cos(this.heading);
    const nFwdX = -newSinH;
    const nFwdZ = -newCosH;
    const nRightX = newCosH;
    const nRightZ = -newSinH;

    this.velocity.x = nFwdX * vForward + nRightX * vLateral;
    this.velocity.z = nFwdZ * vForward + nRightZ * vLateral;

    // Integrate XZ position
    const nextX = this.position.x + this.velocity.x * clampedDt;
    const nextZ = this.position.z + this.velocity.z * clampedDt;
    this.position.x = nextX;
    this.position.z = nextZ;

    // ==================== COLLISIONS & WORLD BOUNDARIES ====================
    this.resolveCollisions(spec, trafficDots);

    // ==================== VERTICAL TERRAIN TRACKING & SUSPENSION DYNAMICS ====================
    const nextGround = this.terrain.getGroundInfo(this.position.x, this.position.z);
    const targetGroundY = nextGround.height;
    const deltaGroundY = targetGroundY - this.prevGroundY;
    this.prevGroundY = targetGroundY;

    // Subtle crest airtime when cresting a hill or ramp fast
    if (this.position.y > targetGroundY + 0.08 || this.verticalVel > 0.6) {
      this.verticalVel -= 22.0 * clampedDt;
      this.position.y += this.verticalVel * clampedDt;
      if (this.position.y <= targetGroundY) {
        // Suspension landing compression impulse!
        this.bodyHeaveVel += Math.max(this.verticalVel * 0.45, -2.5);
        this.position.y = targetGroundY;
        this.verticalVel = 0;
        this.isAirborne = false;
      } else {
        this.isAirborne = true;
      }
    } else {
      this.position.y = targetGroundY;
      this.isAirborne = false;
      // Road bump / speed-bump vertical impulse into suspension spring!
      const verticalBumpSpeed = deltaGroundY / Math.max(clampedDt, 0.008);
      if (Math.abs(verticalBumpSpeed) > 0.35 || nextGround.bumpBoost > 0.02) {
        this.bodyHeaveVel -= THREE.MathUtils.clamp(verticalBumpSpeed * 0.22, -1.8, 1.8);
        this.bodyPitchVel += THREE.MathUtils.clamp(verticalBumpSpeed * 0.08, -0.8, 0.8);
      }
      // Small launch if cresting steep drop rapidly
      if (deltaGroundY < -0.22 && speedKmh > 130) {
        this.verticalVel = 1.6;
      }
    }

    // Spring-damper chassis heave (bounce)
    const kHeave = spec.suspensionStiffness;
    const cHeave = spec.suspensionDamping;
    this.bodyHeaveVel += (-kHeave * this.bodyHeave - cHeave * this.bodyHeaveVel) * clampedDt;
    this.bodyHeave = THREE.MathUtils.clamp(this.bodyHeave + this.bodyHeaveVel * clampedDt, -0.11, 0.14);

    // Longitudinal Weight Transfer (Squat on acceleration = nose UP, Dive on braking = nose DOWN)
    const targetPitch = THREE.MathUtils.clamp(
      (accelLong * 0.0036) * spec.pitchFactor,
      -0.068,
      0.055
    );
    this.bodyPitchVel += (48 * (targetPitch - this.bodyPitch) - 8.2 * this.bodyPitchVel) * clampedDt;
    this.bodyPitch = THREE.MathUtils.clamp(this.bodyPitch + this.bodyPitchVel * clampedDt, -0.09, 0.08);

    // Lateral Cornering Weight Transfer (Body Roll outward around Z axis!)
    const lateralG = (vForward * this.yawRate) / 9.81;
    const targetRoll = THREE.MathUtils.clamp(-lateralG * 0.036 * spec.rollFactor, -0.075, 0.075);
    this.bodyRollVel += (44 * (targetRoll - this.bodyRoll) - 7.8 * this.bodyRollVel) * clampedDt;
    this.bodyRoll = THREE.MathUtils.clamp(this.bodyRoll + this.bodyRollVel * clampedDt, -0.095, 0.095);

    // Smooth surface normal orientation
    this.smoothNormal.lerp(nextGround.normal, 1 - Math.exp(-clampedDt * 12)).normalize();

    // ==================== APPLY TRANSFORMS TO 3D SUPERCAR MODEL ====================
    model.root.position.copy(this.position);
    this.tmpQuatYaw.setFromAxisAngle(this.tmpUp, this.heading);
    this.tmpQuatTilt.setFromUnitVectors(this.tmpUp, this.smoothNormal);
    model.root.quaternion.copy(this.tmpQuatTilt).multiply(this.tmpQuatYaw);

    model.chassis.position.y = this.bodyHeave;
    model.chassis.rotation.x = this.bodyPitch;
    model.chassis.rotation.z = this.bodyRoll;

    // Spin & Steer Wheels accurately + Roadster Steering Wheel animation!
    this.wheelSpin -= (vForward / spec.wheelRadius) * clampedDt;
    for (const w of model.wheels) {
      if (w.isFront) {
        w.steerPivot.rotation.y = this.steerAngle;
      }
      w.spinGroup.rotation.x = this.wheelSpin;
      // Subtle local suspension rebound per wheel
      const cornerBump =
        (w.isFront ? -this.bodyPitch : this.bodyPitch) * 0.55 +
        (w.isLeft ? this.bodyRoll : -this.bodyRoll) * 0.35;
      w.steerPivot.position.y = w.baseLocalPos.y + THREE.MathUtils.clamp(cornerBump * 0.25, -0.04, 0.05);
    }

    if (model.steeringWheel) {
      model.steeringWheel.rotation.z = this.steerAngle * 3.1;
    }

    // Active Rear Aero Wing (auto-deploys smoothly above 105 km/h on V12 flagship!)
    if (spec.hasActiveWing) {
      const targetWing = speedKmh > 105 || (isBrakingVisual && speedKmh > 75) ? 1 : 0;
      this.activeWingDeploy = THREE.MathUtils.lerp(
        this.activeWingDeploy,
        targetWing,
        1 - Math.exp(-clampedDt * 4.5)
      );
      model.setActiveWing(this.activeWingDeploy, isBrakingVisual);
    } else {
      this.activeWingDeploy = 0;
    }

    // Exhaust backfire flame pulse on shift
    model.setExhaustFlame(this.exhaustFlameTimer > 0 ? this.exhaustFlameTimer / 0.22 : 0);

    // Headlights, Brake Lights, Reverse Lights & Ground Light Cones
    const headlightsOn = this.areHeadlightsOn(nightFactor);
    model.setLights(headlightsOn, isBrakingVisual, reversing, this.steerAngle, nightFactor);

    return {
      speedKmh: Math.abs(speedKmh),
      rpm: this.rpm,
      redlineRpm: spec.redlineRpm,
      gear: this.gear,
      throttle: input.throttle,
      brake: isBrakingVisual ? 1 : 0,
      steerAngle: this.steerAngle,
      isDrifting: this.isDrifting,
      driftIntensity: this.driftIntensity,
      slipRatio: this.slipRatio,
      activeWingDeploy: this.activeWingDeploy,
      headlightsOn,
      position: this.position.clone(),
      heading: this.heading,
      justShifted,
      isAirborne: this.isAirborne,
      regionName: this.terrain.getRegionName(this.position.x, this.position.z),
    };
  }

  private resolveCollisions(spec: CarSpec, trafficDots: TrafficDot[]): void {
    const carRadius = spec.width * 0.62;

    // 1. Bridge Side Guardrails (keep vehicle safely on bridge deck when over ocean!)
    if (this.position.z >= BRIDGE_Z_START - 1 && this.position.z <= BRIDGE_Z_END + 1) {
      const distFromBridge = Math.abs(this.position.x - BRIDGE_X);
      if (distFromBridge < BRIDGE_HALF_WIDTH + 4.5) {
        const limit = BRIDGE_HALF_WIDTH - 1.35;
        if (distFromBridge > limit) {
          const sign = Math.sign(this.position.x - BRIDGE_X) || 1;
          this.position.x = BRIDGE_X + sign * limit;
          this.velocity.x *= -0.25;
          this.velocity.z *= 0.94;
        }
      }
    }

    // 2. Downtown Skyscraper & Island Villa AABB Sliding Colliders
    for (let i = 0; i < this.terrain.colliders.length; i++) {
      const box = this.terrain.colliders[i];
      if (this.position.y > box.maxY) continue;
      const closestX = THREE.MathUtils.clamp(this.position.x, box.minX, box.maxX);
      const closestZ = THREE.MathUtils.clamp(this.position.z, box.minZ, box.maxZ);
      const dx = this.position.x - closestX;
      const dz = this.position.z - closestZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < carRadius * carRadius) {
        const dist = Math.sqrt(dSq);
        let nx = 1;
        let nz = 0;
        let overlap = carRadius - dist;
        if (dist > 1e-4) {
          nx = dx / dist;
          nz = dz / dist;
        } else {
          // Inside box fallback: push out along nearest edge
          const penLeft = Math.abs(this.position.x - box.minX);
          const penRight = Math.abs(box.maxX - this.position.x);
          const penTop = Math.abs(this.position.z - box.minZ);
          const penBot = Math.abs(box.maxZ - this.position.z);
          const minPen = Math.min(penLeft, penRight, penTop, penBot);
          if (minPen === penLeft) { nx = -1; nz = 0; }
          else if (minPen === penRight) { nx = 1; nz = 0; }
          else if (minPen === penTop) { nx = 0; nz = -1; }
          else { nx = 0; nz = 1; }
          overlap = minPen + carRadius;
        }
        this.position.x += nx * overlap;
        this.position.z += nz * overlap;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= 1.35 * vn * nx;
          this.velocity.z -= 1.35 * vn * nz;
          this.velocity.multiplyScalar(0.84);
          this.bodyHeaveVel -= 0.45;
        }
      }
    }

    // 3. Soft Elastic Bump against AI Traffic Vehicles
    for (let i = 0; i < trafficDots.length; i++) {
      const td = trafficDots[i];
      const dx = this.position.x - td.x;
      const dz = this.position.z - td.z;
      const minDist = 2.65;
      const dSq = dx * dx + dz * dz;
      if (dSq < minDist * minDist && dSq > 1e-4) {
        const d = Math.sqrt(dSq);
        const nx = dx / d;
        const nz = dz / d;
        const push = minDist - d;
        this.position.x += nx * push;
        this.position.z += nz * push;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.velocity.x -= 1.25 * vn * nx;
          this.velocity.z -= 1.25 * vn * nz;
          this.velocity.multiplyScalar(0.86);
        }
      }
    }

    // 4. Ocean Waterline Soft Guard (prevent driving off into bottomless sea)
    if (!this.terrain.isOnBridge(this.position.x, this.position.z)) {
      const h = this.terrain.getNaturalTerrainHeight(this.position.x, this.position.z);
      if (h < -0.35) {
        // Compute uphill gradient to push cleanly back onto golden beach!
        const eps = 2.0;
        const gx = this.terrain.getNaturalTerrainHeight(this.position.x + eps, this.position.z) - h;
        const gz = this.terrain.getNaturalTerrainHeight(this.position.x, this.position.z + eps) - h;
        const gLen = Math.hypot(gx, gz);
        if (gLen > 0.01) {
          const nx = gx / gLen;
          const nz = gz / gLen;
          this.position.x += nx * 1.4;
          this.position.z += nz * 1.4;
          this.velocity.multiplyScalar(0.65);
          this.velocity.x += nx * 3.0;
          this.velocity.z += nz * 3.0;
        } else {
          // Far out rescue back to palm boulevard
          const vp = this.terrain.viewpoints[0];
          this.teleport(vp.position, vp.heading);
        }
      }
    }

    // Keep within outer world bounds
    this.position.x = THREE.MathUtils.clamp(this.position.x, -460, 380);
    this.position.z = THREE.MathUtils.clamp(this.position.z, -700, 740);
  }
}
