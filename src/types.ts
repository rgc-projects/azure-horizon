import * as THREE from 'three';

export type CarId = 'v12' | 'gt' | 'roadster' | 'hyper';

export type CameraMode = 'chase' | 'low' | 'hood' | 'orbit';

export type TimePresetId = 'dawn' | 'noon' | 'sunset' | 'night';

export interface PaintPreset {
  id: string;
  name: string;
  nameZh: string;
  color: string;
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  sheenColor?: string;
}

export interface CarSpec {
  id: CarId;
  name: string;
  nameZh: string;
  subtitle: string;
  defaultPaintId: string;
  // Physical & performance characteristics
  topSpeedKmh: number;       // Max speed in km/h
  accelPower: number;        // Longitudinal acceleration multiplier
  gripLevel: number;         // Cornering grip multiplier
  driftFactor: number;       // Ease of controlled drift
  brakePower: number;        // Braking deceleration multiplier
  suspensionStiffness: number;
  suspensionDamping: number;
  pitchFactor: number;
  rollFactor: number;
  redlineRpm: number;
  idleRpm: number;
  gearRatios: number[];      // 6 forward gear ratios
  // Visual & structural flags
  hasActiveWing: boolean;
  isOpenTop: boolean;
  hasCyberLights: boolean;
  // Dimensions
  length: number;
  width: number;
  wheelbase: number;
  trackWidth: number;
  wheelRadius: number;
  // Audio synthesis character
  audioProfile: 'v12' | 'gt' | 'roadster' | 'hyper';
  // Ratings 0-100 for garage UI
  stats: {
    speed: number;
    accel: number;
    handling: number;
  };
}

export interface ScenicViewpoint {
  id: string;
  name: string;
  nameZh: string;
  subtitle: string;
  position: THREE.Vector3;
  heading: number; // Radians, 0 = -Z (North), +PI/2 = -X (West) or standard yaw
  recommendedTime?: number; // Optional suggested hour (0-24)
}

export interface ColliderBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
}

export interface SpeedBumpZone {
  x: number;
  z: number;
  halfWidth: number;
  halfLength: number;
  angle: number; // rotation around Y
  height: number;
}

export interface VehicleTelemetry {
  speedKmh: number;
  rpm: number;
  redlineRpm: number;
  gear: number; // -1 = R, 0 = N, 1..6 = forward
  throttle: number;
  brake: number;
  steerAngle: number;
  isDrifting: boolean;
  driftIntensity: number;
  slipRatio: number;
  activeWingDeploy: number; // 0..1
  headlightsOn: boolean;
  position: THREE.Vector3;
  heading: number;
  justShifted: boolean;
  isAirborne: boolean;
  regionName: string;
}

export interface TrafficDot {
  x: number;
  z: number;
  heading: number;
}
