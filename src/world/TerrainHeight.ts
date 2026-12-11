import * as THREE from 'three';
import { ColliderBox, ScenicViewpoint, SpeedBumpZone } from '../types';

export interface SplineSample {
  x: number;
  y: number;
  z: number;
  tx: number; // unit tangent x
  ty: number;
  tz: number;
  dist: number; // cumulative arc length
}

export interface GroundInfo {
  height: number;
  normal: THREE.Vector3;
  surface: 'asphalt' | 'bridge' | 'sand' | 'grass' | 'rock' | 'water';
  bumpBoost: number;
}

export const CITY_Y = 2.5;
export const NS_ROADS = [-260, -120, 20, 160];
export const EW_ROADS = [-200, -100, 0, 90];
export const CITY_ROAD_HALF_WIDTH = 9.0;
export const MOUNTAIN_ROAD_HALF_WIDTH = 6.8;
export const ISLAND_ROAD_HALF_WIDTH = 6.8;
export const BRIDGE_X = 160;
export const BRIDGE_Z_START = 100;
export const BRIDGE_Z_END = 480;
export const BRIDGE_HALF_WIDTH = 10.0;
export const BRIDGE_PEAK_HEIGHT = 24.5;

export const ISLAND_CENTER_X = 160;
export const ISLAND_CENTER_Z = 590;
export const ISLAND_RING_RADIUS = 88;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Smooth deterministic 2D value/trig noise for organic mountain peaks and shoreline
function fbm2D(x: number, z: number): number {
  let sum = 0;
  sum += Math.sin(x * 0.0085 + 0.4) * Math.cos(z * 0.0085 - 0.7) * 0.5;
  sum += Math.sin(x * 0.019 - z * 0.013 + 1.2) * 0.28;
  sum += Math.cos(x * 0.037 + z * 0.029 - 0.5) * 0.14;
  sum += Math.sin(x * 0.075 - z * 0.061) * 0.08;
  return sum;
}

export class TerrainHeight {
  readonly mountainCurve: THREE.CatmullRomCurve3;
  readonly mountainSamples: SplineSample[];
  readonly islandRingSamples: SplineSample[];
  readonly colliders: ColliderBox[] = [];
  readonly speedBumps: SpeedBumpZone[] = [];
  readonly viewpoints: ScenicViewpoint[];

  // Spatial grid for fast mountain road distance queries
  private gridCellSize = 40;
  private mountainGrid = new Map<string, number[]>();

  constructor() {
    // Continuous scenic switchback highway from Downtown (-120, -200) -> Summit (-75, 79, -605) -> Downtown (160, -200)
    const controlPoints = [
      new THREE.Vector3(-120, CITY_Y, -200),
      new THREE.Vector3(-120, CITY_Y + 0.4, -238),
      new THREE.Vector3(-165, 7.5, -278),
      new THREE.Vector3(-265, 15.0, -308),
      new THREE.Vector3(-335, 22.5, -342),
      new THREE.Vector3(-342, 27.5, -385), // Hairpin 1 apex
      new THREE.Vector3(-255, 34.0, -412),
      new THREE.Vector3(-125, 41.5, -428),
      new THREE.Vector3(10, 49.0, -445),
      new THREE.Vector3(58, 54.5, -478),   // Hairpin 2 apex
      new THREE.Vector3(-15, 60.5, -504),
      new THREE.Vector3(-135, 66.5, -522),
      new THREE.Vector3(-225, 72.5, -552),
      new THREE.Vector3(-200, 77.0, -598), // Hairpin 3 apex
      new THREE.Vector3(-85, 79.0, -608),  // Panoramic Summit Overlook
      new THREE.Vector3(55, 75.5, -598),
      new THREE.Vector3(175, 64.0, -558),
      new THREE.Vector3(248, 48.0, -482),
      new THREE.Vector3(262, 33.0, -390),
      new THREE.Vector3(230, 19.0, -308),
      new THREE.Vector3(178, 8.0, -252),
      new THREE.Vector3(160, CITY_Y + 0.5, -222),
      new THREE.Vector3(160, CITY_Y, -200),
    ];

    this.mountainCurve = new THREE.CatmullRomCurve3(controlPoints, false, 'centripetal', 0.5);
    this.mountainSamples = this.sampleCurve(this.mountainCurve, 440);
    this.buildMountainSpatialGrid();

    // Horizon Island circular scenic ring centered at (160, 590), radius 88
    this.islandRingSamples = this.buildIslandRingSamples(180);

    // Subtle speed bumps near downtown entrances for tactile suspension feel
    this.speedBumps = [
      { x: -50, z: 0, halfWidth: 2.2, halfLength: 8.5, angle: 0, height: 0.17 },
      { x: 90, z: 0, halfWidth: 2.2, halfLength: 8.5, angle: 0, height: 0.17 },
      { x: 20, z: -50, halfWidth: 8.5, halfLength: 2.2, angle: 0, height: 0.17 },
      { x: -120, z: 45, halfWidth: 8.5, halfLength: 2.2, angle: 0, height: 0.17 },
    ];

    // 4 Iconic Scenic Viewpoints for quick teleport
    this.viewpoints = [
      {
        id: 'palm-coast',
        name: 'Sunset Palm Boulevard',
        nameZh: '海滨棕榈大道',
        subtitle: '日落海景 · 摇曳棕榈与金色浪光',
        position: new THREE.Vector3(62, CITY_Y + 0.05, 85.5),
        heading: Math.PI / 2, // Facing West (-X) toward the Golden Hour sunset!
      },
      {
        id: 'cable-bridge',
        name: 'Grand Cable-Stayed Bridge',
        nameZh: '跨海斜拉大桥',
        subtitle: '全油门直道 · 凌空跨海双塔',
        position: new THREE.Vector3(BRIDGE_X - 4.2, this.getBridgeDeckY(165) + 0.05, 165),
        heading: Math.PI, // Facing South (+Z) across the bridge toward Horizon Island
      },
      {
        id: 'mountain-summit',
        name: 'Emerald Summit Overlook',
        nameZh: '盘山观景峰顶',
        subtitle: '海拔 79m · 俯瞰全城与跨海大桥全景',
        position: new THREE.Vector3(-85, 79.1, -592),
        heading: Math.PI, // Facing South (+Z) straight out over Downtown Skyline, Cable Bridge & Sunset Ocean!
      },
      {
        id: 'downtown-plaza',
        name: 'Financial District Canyon',
        nameZh: '市中心金融大道',
        subtitle: '玻璃幕墙摩天群 · 都市光影穿梭',
        position: new THREE.Vector3(-120 + 4.2, CITY_Y + 0.05, -138),
        heading: Math.PI, // Facing South (+Z) down skyscraper canyon toward the sea
      },
    ];
  }

  private sampleCurve(curve: THREE.CatmullRomCurve3, count: number): SplineSample[] {
    const samples: SplineSample[] = [];
    let cumDist = 0;
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      const p = curve.getPointAt(t);
      const tan = curve.getTangentAt(t).normalize();
      if (prev) {
        cumDist += p.distanceTo(prev);
      }
      samples.push({
        x: p.x,
        y: p.y,
        z: p.z,
        tx: tan.x,
        ty: tan.y,
        tz: tan.z,
        dist: cumDist,
      });
      prev = p;
    }
    return samples;
  }

  private buildIslandRingSamples(count: number): SplineSample[] {
    const samples: SplineSample[] = [];
    let cumDist = 0;
    for (let i = 0; i <= count; i++) {
      const a = (i / count) * Math.PI * 2 - Math.PI / 2; // Start at north (160, 502)
      const x = ISLAND_CENTER_X + Math.cos(a) * ISLAND_RING_RADIUS;
      const z = ISLAND_CENTER_Z + Math.sin(a) * ISLAND_RING_RADIUS;
      const tx = -Math.sin(a);
      const tz = Math.cos(a);
      // Slight gentle scenic undulation on the southern lighthouse side of the island
      const southFactor = smoothstep(555, 675, z);
      const y = CITY_Y + southFactor * 4.5;
      if (i > 0) {
        const p = samples[i - 1];
        cumDist += Math.hypot(x - p.x, y - p.y, z - p.z);
      }
      samples.push({ x, y, z, tx, ty: 0, tz, dist: cumDist });
    }
    return samples;
  }

  private buildMountainSpatialGrid(): void {
    const cs = this.gridCellSize;
    for (let i = 0; i < this.mountainSamples.length; i++) {
      const s = this.mountainSamples[i];
      const cx = Math.floor(s.x / cs);
      const cz = Math.floor(s.z / cs);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const key = `${cx + dx},${cz + dz}`;
          let arr = this.mountainGrid.get(key);
          if (!arr) {
            arr = [];
            this.mountainGrid.set(key, arr);
          }
          arr.push(i);
        }
      }
    }
  }

  addCollider(box: ColliderBox): void {
    this.colliders.push(box);
  }

  getBridgeDeckY(z: number): number {
    if (z <= BRIDGE_Z_START || z >= BRIDGE_Z_END) return CITY_Y;
    const t = (z - BRIDGE_Z_START) / (BRIDGE_Z_END - BRIDGE_Z_START);
    const arch = Math.sin(t * Math.PI);
    return CITY_Y + arch * arch * (BRIDGE_PEAK_HEIGHT - CITY_Y);
  }

  isOnBridge(x: number, z: number): boolean {
    return (
      Math.abs(x - BRIDGE_X) <= BRIDGE_HALF_WIDTH + 0.5 &&
      z >= BRIDGE_Z_START - 2 &&
      z <= BRIDGE_Z_END + 2
    );
  }

  isOnCityRoad(x: number, z: number): boolean {
    if (x >= -270 && x <= 170) {
      for (const rz of EW_ROADS) {
        if (Math.abs(z - rz) <= CITY_ROAD_HALF_WIDTH) return true;
      }
    }
    if (z >= -210 && z <= 100) {
      for (const rx of NS_ROADS) {
        if (Math.abs(x - rx) <= CITY_ROAD_HALF_WIDTH) return true;
      }
    }
    // Coastal Palm Boulevard extension west to -335
    if (x >= -340 && x <= 210 && Math.abs(z - 90) <= CITY_ROAD_HALF_WIDTH) return true;
    // Bridge connector road onto Island ring (z = 480..505)
    if (Math.abs(x - BRIDGE_X) <= BRIDGE_HALF_WIDTH && z >= BRIDGE_Z_END - 2 && z <= 510) return true;
    return false;
  }

  getNearestMountainRoad(x: number, z: number): { dist: number; y: number; index: number } {
    if (z > -195 || z < -665 || x < -420 || x > 340) {
      return { dist: 9999, y: CITY_Y, index: -1 };
    }
    const cx = Math.floor(x / this.gridCellSize);
    const cz = Math.floor(z / this.gridCellSize);
    const candidates = this.mountainGrid.get(`${cx},${cz}`);
    if (!candidates || candidates.length === 0) {
      return { dist: 9999, y: CITY_Y, index: -1 };
    }

    let bestDistSq = Infinity;
    let bestY = CITY_Y;
    let bestIdx = -1;

    for (let k = 0; k < candidates.length; k++) {
      const idx = candidates[k];
      const a = this.mountainSamples[idx];
      // Segment distance between a and next sample if available for silky smoothness
      if (idx < this.mountainSamples.length - 1) {
        const b = this.mountainSamples[idx + 1];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const abLenSq = abx * abx + abz * abz;
        const t = abLenSq > 1e-5 ? clamp(((x - a.x) * abx + (z - a.z) * abz) / abLenSq, 0, 1) : 0;
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const dx = x - px;
        const dz = z - pz;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestY = a.y + (b.y - a.y) * t;
          bestIdx = idx;
        }
      } else {
        const dx = x - a.x;
        const dz = z - a.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestY = a.y;
          bestIdx = idx;
        }
      }
    }

    return { dist: Math.sqrt(bestDistSq), y: bestY, index: bestIdx };
  }

  /**
   * Natural terrain height WITHOUT bridge deck (used for terrain mesh & shoreline).
   */
  getNaturalTerrainHeight(x: number, z: number): number {
    // 1. Horizon Island (centered at 160, 590)
    const idx = x - ISLAND_CENTER_X;
    const idz = z - ISLAND_CENTER_Z;
    const islandDist = Math.hypot(idx, idz);
    if (islandDist < 185) {
      const coastAngle = Math.atan2(idz, idx);
      const coastNoise = Math.sin(coastAngle * 3 + 0.5) * 9 + Math.cos(coastAngle * 5 - 0.8) * 5;
      const effDist = islandDist + coastNoise;
      const islandLand = 1 - smoothstep(106, 148, effDist);
      const southRise = smoothstep(555, 675, z);
      // Central rocky hill + southern lighthouse promontory
      const centralHill = Math.exp(-(islandDist * islandDist) / (52 * 52)) * 18;
      let h = -4.5 + islandLand * (CITY_Y + 4.5 + southRise * 4.5) + centralHill * islandLand;
      h += fbm2D(x, z) * 2.2 * islandLand;

      // Flatten ring road & bridge approach on the island
      const ringDist = Math.abs(islandDist - ISLAND_RING_RADIUS);
      const ringY = CITY_Y + southRise * 4.5;
      if (ringDist < 20) {
        const blend = 1 - smoothstep(ISLAND_ROAD_HALF_WIDTH + 1.2, 20, ringDist);
        h = h * (1 - blend) + ringY * blend;
      }
      // Bridge south landing pad
      if (Math.abs(x - BRIDGE_X) < 22 && z >= 468 && z <= 515) {
        const bx = 1 - smoothstep(11, 22, Math.abs(x - BRIDGE_X));
        const bz = smoothstep(468, 480, z) * (1 - smoothstep(502, 515, z));
        const blend = bx * bz;
        h = h * (1 - blend) + CITY_Y * blend;
      }
      return h;
    }

    // 2. Mainland footprint mask (city + mountain + beaches)
    // Coastline runs near z = 108 on the south, x = 225 on the east, x = -375 on the west, z = -690 on the north
    const waveS = Math.sin(x * 0.011 + 0.3) * 10 + Math.cos(x * 0.025) * 4;
    const southCoastZ = 112 + waveS * smoothstep(260, 140, Math.abs(x + 40));

    // Distance outside mainland edges
    const southOver = z - southCoastZ;
    const eastEdge = 248 + Math.sin(z * 0.008) * 28 + (z < -220 ? 55 : 0);
    const westEdge = -355 + Math.cos(z * 0.009) * 24 - (z < -220 ? 45 : 0);
    const northEdge = -690 + Math.sin(x * 0.01) * 22;

    const eastOver = x - eastEdge;
    const westOver = westEdge - x;
    const northOver = northEdge - z;

    const coastFactorS = 1 - smoothstep(-2, 46, southOver);
    const coastFactorE = 1 - smoothstep(-10, 52, eastOver);
    const coastFactorW = 1 - smoothstep(-10, 52, westOver);
    const coastFactorN = 1 - smoothstep(-10, 60, northOver);
    const landMask = coastFactorS * coastFactorE * coastFactorW * coastFactorN;

    if (landMask <= 0.001) {
      return -5.0;
    }

    // Base coastal city plateau
    let h = -5.0 + landMask * (CITY_Y + 5.0);

    // Gentle sandy beach slope right along southern shore (z between 106 and 155)
    if (z > 102 && z < 165 && x > -360 && x < 245) {
      const beachT = smoothstep(106, 152, z);
      const beachY = CITY_Y * (1 - beachT) + (-2.8) * beachT;
      const eastFade = 1 - smoothstep(205, 250, x);
      const westFade = 1 - smoothstep(-320, -370, x);
      const bMask = eastFade * westFade;
      h = h * (1 - bMask) + beachY * bMask;
    }

    // 3. Emerald Mountain Range to the North (z < -215)
    // Slopes smoothly UP from city (z=-215) to the Panoramic Summit Ridge (z=-605, y≈78m),
    // keeping southern sightlines 100% unobstructed over the entire city, bridge & ocean!
    if (z < -205) {
      // Concave-to-steep alpine ridge profile: drops cleanly below the 79m Summit Overlook
      // so the entire Downtown skyline, Palm Coast, Cable-Stayed Bridge & Ocean open up below!
      const rawT = clamp((-210 - z) / 398, 0, 1);
      const northRamp = Math.pow(rawT, 1.38);
      const westEastEnv =
        (1 - smoothstep(235, 365, x)) * (1 - smoothstep(-325, -455, x));

      const ridgeH = northRamp * 75.5 * westEastEnv;
      const backdropPeakWest =
        Math.exp(-((x + 260) * (x + 260) + (z + 680) * (z + 680)) / (95 * 95)) * 34;
      const backdropPeakCenter =
        Math.exp(-((x + 20) * (x + 20) + (z + 695) * (z + 695)) / (110 * 110)) * 42;
      const backdropPeakEast =
        Math.exp(-((x - 210) * (x - 210) + (z + 675) * (z + 675)) / (95 * 95)) * 32;

      // Subtle organic rolling hills, damped cleanly in front of the South viewing sightline
      const vistaClear = 1 - Math.exp(-((x + 85) * (x + 85)) / (130 * 130)) * smoothstep(-578, -535, z) * (1 - smoothstep(-420, -280, z)) * 0.55;
      const detail = fbm2D(x, z) * 5.2 * northRamp * westEastEnv * vistaClear;

      h += (ridgeH + backdropPeakWest + backdropPeakCenter + backdropPeakEast + detail) * landMask;

      // Carve / blend the Mountain Scenic Switchback Road cleanly into the mountainside
      const mr = this.getNearestMountainRoad(x, z);
      if (mr.dist < 32) {
        const roadBlend = 1 - smoothstep(MOUNTAIN_ROAD_HALF_WIDTH + 1.2, 32, mr.dist);
        h = h * (1 - roadBlend) + mr.y * roadBlend;
      }

      // Flatten Panoramic Summit Viewing Terrace cleanly to the South rim of the Summit Road (-85, -581)
      const ovDist = Math.hypot(x + 85, z + 581);
      if (ovDist < 25 && mr.dist > MOUNTAIN_ROAD_HALF_WIDTH + 0.6) {
        const ovBlend = 1 - smoothstep(13.5, 25, ovDist);
        h = h * (1 - ovBlend) + 78.82 * ovBlend;
      }
    }

    return h;
  }

  getSpeedBumpOffset(x: number, z: number): number {
    for (const sb of this.speedBumps) {
      const dx = x - sb.x;
      const dz = z - sb.z;
      if (Math.abs(dx) < sb.halfWidth && Math.abs(dz) < sb.halfLength) {
        // Cross profile along the shorter axis
        const t =
          sb.halfWidth < sb.halfLength
            ? 1 - Math.abs(dx) / sb.halfWidth
            : 1 - Math.abs(dz) / sb.halfLength;
        return Math.sin(t * Math.PI * 0.5) * sb.height;
      }
    }
    return 0;
  }

  /**
   * Authoritative driving height at (x, z), including Cable-Stayed Bridge deck,
   * exact mountain road ribbon elevation, and speed bumps (zero tire sinking!).
   */
  getHeightAt(x: number, z: number): number {
    if (this.isOnBridge(x, z)) {
      return this.getBridgeDeckY(z) + 0.05;
    }
    if (z < -202) {
      const mr = this.getNearestMountainRoad(x, z);
      if (mr.dist <= MOUNTAIN_ROAD_HALF_WIDTH + 0.35) {
        return mr.y + 0.08;
      }
      if (Math.hypot(x + 85, z + 581) <= 13.8) {
        return 78.91;
      }
    }
    const idist = Math.hypot(x - ISLAND_CENTER_X, z - ISLAND_CENTER_Z);
    if (Math.abs(idist - ISLAND_RING_RADIUS) <= ISLAND_ROAD_HALF_WIDTH + 0.35 && z > 480) {
      const southFactor = smoothstep(555, 675, z);
      return CITY_Y + southFactor * 4.5 + 0.07;
    }
    if (this.isOnCityRoad(x, z)) {
      return CITY_Y + 0.04 + this.getSpeedBumpOffset(x, z);
    }
    return this.getNaturalTerrainHeight(x, z) + this.getSpeedBumpOffset(x, z);
  }

  getGroundInfo(x: number, z: number): GroundInfo {
    const eps = 0.7;
    const onBridge = this.isOnBridge(x, z);
    const bump = onBridge ? 0 : this.getSpeedBumpOffset(x, z);

    const h = this.getHeightAt(x, z);
    const hx = this.getHeightAt(x + eps, z);
    const hz = this.getHeightAt(x, z + eps);

    const normal = new THREE.Vector3(h - hx, eps, h - hz).normalize();

    let surface: GroundInfo['surface'] = 'grass';
    if (onBridge) {
      surface = 'bridge';
    } else if (this.isOnCityRoad(x, z)) {
      surface = 'asphalt';
    } else if (z < -200 && this.getNearestMountainRoad(x, z).dist <= MOUNTAIN_ROAD_HALF_WIDTH + 0.8) {
      surface = 'asphalt';
    } else {
      const idist = Math.hypot(x - ISLAND_CENTER_X, z - ISLAND_CENTER_Z);
      if (Math.abs(idist - ISLAND_RING_RADIUS) <= ISLAND_ROAD_HALF_WIDTH + 0.8) {
        surface = 'asphalt';
      } else if (h < 0.1) {
        surface = 'water';
      } else if (h < 2.25 && z > 100) {
        surface = 'sand';
      } else if (normal.y < 0.78 || h > 56) {
        surface = 'rock';
      }
    }

    return { height: h, normal, surface, bumpBoost: bump };
  }

  getRegionName(x: number, z: number): string {
    if (this.isOnBridge(x, z)) return '跨海斜拉大桥 · Skyway Bridge';
    if (z > 465) return '蔚蓝海岛 · Horizon Island';
    if (z < -215) return '翠岭盘山公路 · Emerald Mountain Pass';
    if (z > 55) return '海滨棕榈大道 · Sunset Palm Coast';
    return '市中心金融区 · Downtown Financial District';
  }
}
