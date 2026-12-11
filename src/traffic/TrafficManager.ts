import * as THREE from 'three';
import { AssetManager } from '../assets/AssetManager';
import { TrafficDot } from '../types';
import {
  BRIDGE_X,
  ISLAND_CENTER_X,
  ISLAND_CENTER_Z,
  ISLAND_RING_RADIUS,
  TerrainHeight,
} from '../world/TerrainHeight';

interface TrafficCar {
  mesh: THREE.Group;
  wheels: THREE.Object3D[];
  headlightMats: THREE.MeshStandardMaterial[];
  taillightMats: THREE.MeshStandardMaterial[];
  curve: THREE.CatmullRomCurve3;
  curveLength: number;
  dist: number;
  cruiseSpeed: number;
  currentSpeed: number;
  pos: THREE.Vector3;
  heading: number;
  braking: boolean;
}

const TRAFFIC_MODELS = [
  { url: '/models/traffic/sedan.glb', length: 4.35, recolor: true },
  { url: '/models/traffic/suv.glb', length: 4.65, recolor: true },
  { url: '/models/traffic/sports.glb', length: 4.3, recolor: true },
  { url: '/models/traffic/taxi.glb', length: 4.4, recolor: false },
  { url: '/models/traffic/camaro.glb', length: 4.55, recolor: false },
];

export class TrafficManager {
  private readonly cars: TrafficCar[] = [];
  private readonly dots: TrafficDot[] = [];
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpQuatYaw = new THREE.Quaternion();
  private readonly tmpQuatTilt = new THREE.Quaternion();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly terrain: TerrainHeight,
    private readonly assets: AssetManager
  ) {}

  async init(): Promise<void> {
    // Preload all 5 real GLB traffic archetypes in parallel (~900 KB total!)
    await Promise.all(TRAFFIC_MODELS.map((m) => this.assets.loadGLB(m.url).catch(() => null)));

    const routes = this.createRoutes();
    const palette = [
      '#d9e0ea',
      '#222934',
      '#244672',
      '#841f2c',
      '#c2b194',
      '#394654',
      '#edf2f7',
      '#1e5047',
      '#515f70',
    ];

    const carsPerRoute = [7, 5, 6, 5]; // 23 real GLB AI vehicles cruising around the city & bridge!
    let idxCounter = 0;

    for (let rIdx = 0; rIdx < routes.length; rIdx++) {
      const curve = routes[rIdx];
      const count = carsPerRoute[rIdx] ?? 4;
      const len = curve.getLength();

      for (let i = 0; i < count; i++) {
        const modelDef = TRAFFIC_MODELS[idxCounter % TRAFFIC_MODELS.length];
        const paint = palette[idxCounter % palette.length];
        idxCounter++;

        const built = await this.createTrafficVehicleFromGLB(modelDef.url, modelDef.length, modelDef.recolor ? paint : null);
        this.scene.add(built.mesh);

        const dist = ((i + 0.35) / count) * len;
        const car: TrafficCar = {
          mesh: built.mesh,
          wheels: built.wheels,
          headlightMats: built.headlightMats,
          taillightMats: built.taillightMats,
          curve,
          curveLength: len,
          dist,
          cruiseSpeed: 10.5 + (idxCounter % 4) * 1.9, // ~38-58 km/h realistic calm city flow!
          currentSpeed: 11.0,
          pos: new THREE.Vector3(),
          heading: 0,
          braking: false,
        };
        this.cars.push(car);
        this.dots.push({ x: 0, z: 0, heading: 0 });
      }
    }
  }

  private createRoutes(): THREE.CatmullRomCurve3[] {
    const laneOffset = 4.4;

    const route1 = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(160 - laneOffset, 0, 90 - laneOffset),
        new THREE.Vector3(20, 0, 90 - laneOffset),
        new THREE.Vector3(-120, 0, 90 - laneOffset),
        new THREE.Vector3(-260 + laneOffset, 0, 90 - laneOffset),
        new THREE.Vector3(-260 + laneOffset, 0, 0 + laneOffset),
        new THREE.Vector3(-120, 0, 0 + laneOffset),
        new THREE.Vector3(20, 0, 0 + laneOffset),
        new THREE.Vector3(160 - laneOffset, 0, 0 + laneOffset),
      ],
      true,
      'catmullrom',
      0.18
    );

    const route2 = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-120 + laneOffset, 0, 90 + laneOffset),
        new THREE.Vector3(20 - laneOffset, 0, 90 + laneOffset),
        new THREE.Vector3(20 - laneOffset, 0, -100 + laneOffset),
        new THREE.Vector3(-120 + laneOffset, 0, -100 + laneOffset),
      ],
      true,
      'catmullrom',
      0.2
    );

    const bridgeLoopPts: THREE.Vector3[] = [
      new THREE.Vector3(BRIDGE_X - 4.4, 0, 0),
      new THREE.Vector3(BRIDGE_X - 4.4, 0, 95),
      new THREE.Vector3(BRIDGE_X - 4.4, 0, 290),
      new THREE.Vector3(BRIDGE_X - 4.4, 0, 480),
    ];
    const ringSteps = 12;
    for (let i = 0; i <= ringSteps; i++) {
      const a = -Math.PI / 2 - (i / ringSteps) * Math.PI * 2;
      const r = ISLAND_RING_RADIUS + 3.0;
      bridgeLoopPts.push(
        new THREE.Vector3(
          ISLAND_CENTER_X + Math.cos(a) * r,
          0,
          ISLAND_CENTER_Z + Math.sin(a) * r
        )
      );
    }
    bridgeLoopPts.push(
      new THREE.Vector3(BRIDGE_X + 4.4, 0, 475),
      new THREE.Vector3(BRIDGE_X + 4.4, 0, 290),
      new THREE.Vector3(BRIDGE_X + 4.4, 0, 95),
      new THREE.Vector3(BRIDGE_X + 4.4, 0, -100),
      new THREE.Vector3(20 + laneOffset, 0, -100 - laneOffset),
      new THREE.Vector3(20 + laneOffset, 0, 0 - laneOffset)
    );
    const route3 = new THREE.CatmullRomCurve3(bridgeLoopPts, true, 'catmullrom', 0.2);

    const route4 = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-260 - laneOffset, 0, -200 + laneOffset),
        new THREE.Vector3(-120, 0, -200 + laneOffset),
        new THREE.Vector3(160 - laneOffset, 0, -200 + laneOffset),
        new THREE.Vector3(160 - laneOffset, 0, -100 - laneOffset),
        new THREE.Vector3(-120, 0, -100 - laneOffset),
        new THREE.Vector3(-260 - laneOffset, 0, -100 - laneOffset),
      ],
      true,
      'catmullrom',
      0.18
    );

    return [route1, route2, route3, route4];
  }

  private async createTrafficVehicleFromGLB(
    url: string,
    targetLength: number,
    recolorHex: string | null
  ): Promise<{
    mesh: THREE.Group;
    wheels: THREE.Object3D[];
    headlightMats: THREE.MeshStandardMaterial[];
    taillightMats: THREE.MeshStandardMaterial[];
  }> {
    const root = new THREE.Group();
    const wheels: THREE.Object3D[] = [];
    const headlightMats: THREE.MeshStandardMaterial[] = [];
    const taillightMats: THREE.MeshStandardMaterial[] = [];

    const raw = await this.assets.cloneModel(url, true);
    const orient = new THREE.Group();
    // Traffic GLBs from drSaut/game-assets face +Z; rotate 180 deg so forward = -Z!
    orient.rotation.y = Math.PI;
    orient.add(raw);
    orient.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(orient);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxHoriz = Math.max(size.z, size.x, 0.01);
    const scale = targetLength / maxHoriz;
    orient.scale.setScalar(scale);
    orient.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    root.add(orient);
    root.updateMatrixWorld(true);

    const invRoot = root.matrixWorld.clone().invert();
    const wheelNodes: THREE.Object3D[] = [];

    orient.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;

        if (/wheel/i.test(obj.name)) {
          wheelNodes.push(obj);
        }

        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (!(m instanceof THREE.MeshStandardMaterial)) return;
          const mName = m.name || '';
          if (/Headlight/i.test(mName)) {
            m.emissive = new THREE.Color('#eef6ff');
            m.emissiveIntensity = 0.6;
            headlightMats.push(m);
          } else if (/TailLight/i.test(mName)) {
            m.emissive = new THREE.Color('#ff1e2e');
            m.emissiveIntensity = 0.8;
            taillightMats.push(m);
          } else if (/Window/i.test(mName)) {
            m.metalness = 0.35;
            m.roughness = 0.08;
            m.envMapIntensity = 1.6;
          } else if (
            recolorHex &&
            /^(LightBlue|White|Orange|DarkOrange|Red|Yellow)$/i.test(mName)
          ) {
            m.color.set(recolorHex);
            m.metalness = 0.48;
            m.roughness = 0.22;
            m.envMapIntensity = 1.25;
          }
        });
      }
    });

    // Re-pivot individual traffic wheels around their own center so they rotate smoothly
    for (const wn of wheelNodes) {
      wn.updateMatrixWorld(true);
      const wb = new THREE.Box3().setFromObject(wn);
      const wc = new THREE.Vector3();
      wb.getCenter(wc).applyMatrix4(invRoot);
      const pivot = new THREE.Group();
      pivot.position.copy(wc);
      root.add(pivot);
      pivot.updateMatrixWorld(true);
      pivot.attach(wn);
      wheels.push(pivot);
    }

    return { mesh: root, wheels, headlightMats, taillightMats };
  }

  getTrafficDots(): TrafficDot[] {
    return this.dots;
  }

  update(dt: number, playerPos: THREE.Vector3, nightFactor: number): void {
    const clampedDt = Math.min(dt, 0.05);
    const hlOn = nightFactor > 0.22;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];

      const u = (((car.dist % car.curveLength) + car.curveLength) % car.curveLength) / car.curveLength;
      const pt = car.curve.getPointAt(u);
      const tan = car.curve.getTangentAt(u);
      const dirLen = Math.hypot(tan.x, tan.z) || 1;
      const fwdX = tan.x / dirLen;
      const fwdZ = tan.z / dirLen;

      let targetSpeed = car.cruiseSpeed;
      const checkObstacle = (ox: number, oz: number, safetyGap: number) => {
        const dx = ox - pt.x;
        const dz = oz - pt.z;
        const ahead = dx * fwdX + dz * fwdZ;
        if (ahead > 1.5 && ahead < safetyGap) {
          const lateral = Math.abs(dx * -fwdZ + dz * fwdX);
          if (lateral < 3.4) {
            const factor = THREE.MathUtils.clamp((ahead - 6.5) / (safetyGap - 6.5), 0, 1);
            targetSpeed = Math.min(targetSpeed, car.cruiseSpeed * factor);
          }
        }
      };

      checkObstacle(playerPos.x, playerPos.z, 22);
      for (let j = 0; j < this.cars.length; j++) {
        if (i === j) continue;
        checkObstacle(this.cars[j].pos.x, this.cars[j].pos.z, 17);
      }

      const rate = targetSpeed < car.currentSpeed ? 7.5 : 3.2;
      car.braking = targetSpeed < car.currentSpeed - 1.5 || car.currentSpeed < 1.2;
      car.currentSpeed = THREE.MathUtils.lerp(car.currentSpeed, targetSpeed, 1 - Math.exp(-clampedDt * rate));
      car.dist = (car.dist + car.currentSpeed * clampedDt) % car.curveLength;

      const ground = this.terrain.getGroundInfo(pt.x, pt.z);
      car.pos.set(pt.x, ground.height, pt.z);
      car.heading = Math.atan2(-fwdX, -fwdZ);

      car.mesh.position.copy(car.pos);
      this.tmpQuatYaw.setFromAxisAngle(this.tmpUp, car.heading);
      this.tmpQuatTilt.setFromUnitVectors(this.tmpUp, ground.normal);
      car.mesh.quaternion.copy(this.tmpQuatTilt).multiply(this.tmpQuatYaw);

      const spinDelta = -(car.currentSpeed / 0.34) * clampedDt;
      for (const w of car.wheels) {
        w.rotation.x += spinDelta;
      }

      const hlVal = hlOn ? 4.2 : 0.3;
      const tlVal = car.braking ? 5.2 : hlOn ? 2.2 : 0.45;
      for (const hm of car.headlightMats) hm.emissiveIntensity = hlVal;
      for (const tm of car.taillightMats) tm.emissiveIntensity = tlVal;

      this.dots[i].x = car.pos.x;
      this.dots[i].z = car.pos.z;
      this.dots[i].heading = car.heading;
    }
  }
}
