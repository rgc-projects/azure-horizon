import * as THREE from 'three';
import { ProceduralTextures } from '../textures/ProceduralTextures';
import { TerrainHeight } from '../world/TerrainHeight';

interface SmokeParticle {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  baseScale: number;
  active: boolean;
}

export class EffectsSystem {
  // Pooled Skid Mark Ribbon Buffer (zero per-frame geometry allocation)
  private readonly maxSkidQuads = 900;
  private readonly skidPositions: Float32Array;
  private readonly skidGeo: THREE.BufferGeometry;
  private skidQuadCursor = 0;
  private prevRearLeft: THREE.Vector3 | null = null;
  private prevRearRight: THREE.Vector3 | null = null;

  // Pooled Tire Drift Smoke Particles
  private readonly smokePool: SmokeParticle[] = [];
  private smokeCursor = 0;
  private smokeSpawnAccum = 0;

  constructor(
    scene: THREE.Scene,
    textures: ProceduralTextures,
    private readonly terrain: TerrainHeight
  ) {
    // 1. Skid Marks Mesh (pre-allocated dynamic BufferGeometry)
    const vertCount = this.maxSkidQuads * 6; // 2 triangles per quad
    this.skidPositions = new Float32Array(vertCount * 3);
    this.skidGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.skidPositions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    this.skidGeo.setAttribute('position', posAttr);

    const skidMat = new THREE.MeshBasicMaterial({
      color: '#111318',
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
    });
    const skidMesh = new THREE.Mesh(this.skidGeo, skidMat);
    skidMesh.frustumCulled = false;
    scene.add(skidMesh);

    // 2. Drift Smoke Sprite Pool
    for (let i = 0; i < 140; i++) {
      const mat = new THREE.SpriteMaterial({
        map: textures.smokeParticle,
        color: '#e8eef5',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      scene.add(sprite);
      this.smokePool.push({
        sprite,
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        baseScale: 1,
        active: false,
      });
    }
  }

  clearSkidHistory(): void {
    this.prevRearLeft = null;
    this.prevRearRight = null;
  }

  update(
    dt: number,
    isDrifting: boolean,
    driftIntensity: number,
    rearLeft: THREE.Vector3,
    rearRight: THREE.Vector3,
    nightFactor: number
  ): void {
    // 1. Lay crisp dual tire skid marks during drift / hard brake / launch wheelspin
    if (isDrifting && driftIntensity > 0.14) {
      if (this.prevRearLeft && this.prevRearRight) {
        const distL = this.prevRearLeft.distanceTo(rearLeft);
        if (distL > 0.28 && distL < 6.5) {
          this.pushSkidSegment(this.prevRearLeft, rearLeft, 0.24);
          this.pushSkidSegment(this.prevRearRight, rearRight, 0.24);
          this.prevRearLeft.copy(rearLeft);
          this.prevRearRight.copy(rearRight);
        } else if (distL >= 6.5) {
          this.prevRearLeft.copy(rearLeft);
          this.prevRearRight.copy(rearRight);
        }
      } else {
        this.prevRearLeft = rearLeft.clone();
        this.prevRearRight = rearRight.clone();
      }

      // 2. Spawn billowing tire smoke puffs from both rear contact patches
      this.smokeSpawnAccum += dt * (24 + driftIntensity * 42);
      while (this.smokeSpawnAccum >= 1) {
        this.smokeSpawnAccum -= 1;
        this.spawnSmoke(rearLeft, driftIntensity, nightFactor);
        this.spawnSmoke(rearRight, driftIntensity, nightFactor);
      }
    } else {
      this.prevRearLeft = null;
      this.prevRearRight = null;
      this.smokeSpawnAccum = 0;
    }

    // 3. Animate active smoke particles
    for (let i = 0; i < this.smokePool.length; i++) {
      const p = this.smokePool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      const t = p.age / p.maxAge;
      p.sprite.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.exp(-dt * 2.2));
      p.vel.y += dt * 0.45;
      const scale = p.baseScale * (1 + t * 3.1);
      p.sprite.scale.set(scale, scale, 1);
      (p.sprite.material as THREE.SpriteMaterial).opacity = (1 - t) * (1 - t) * 0.46;
    }
  }

  private pushSkidSegment(a: THREE.Vector3, b: THREE.Vector3, halfWidth: number): void {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-3) return;
    const px = (-dz / len) * halfWidth;
    const pz = (dx / len) * halfWidth;

    const ay = this.terrain.getHeightAt(a.x, a.z) + 0.055;
    const by = this.terrain.getHeightAt(b.x, b.z) + 0.055;

    const ax0 = a.x - px;
    const az0 = a.z - pz;
    const ax1 = a.x + px;
    const az1 = a.z + pz;
    const bx0 = b.x - px;
    const bz0 = b.z - pz;
    const bx1 = b.x + px;
    const bz1 = b.z + pz;

    const base = this.skidQuadCursor * 18;
    const arr = this.skidPositions;

    // Triangle 1: a0, a1, b0
    arr[base] = ax0; arr[base + 1] = ay; arr[base + 2] = az0;
    arr[base + 3] = ax1; arr[base + 4] = ay; arr[base + 5] = az1;
    arr[base + 6] = bx0; arr[base + 7] = by; arr[base + 8] = bz0;

    // Triangle 2: a1, b1, b0
    arr[base + 9] = ax1; arr[base + 10] = ay; arr[base + 11] = az1;
    arr[base + 12] = bx1; arr[base + 13] = by; arr[base + 14] = bz1;
    arr[base + 15] = bx0; arr[base + 16] = by; arr[base + 17] = bz0;

    this.skidQuadCursor = (this.skidQuadCursor + 1) % this.maxSkidQuads;
    (this.skidGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private spawnSmoke(origin: THREE.Vector3, intensity: number, nightFactor: number): void {
    const p = this.smokePool[this.smokeCursor];
    this.smokeCursor = (this.smokeCursor + 1) % this.smokePool.length;
    p.active = true;
    p.age = 0;
    p.maxAge = 0.65 + Math.random() * 0.55;
    p.baseScale = 0.65 + intensity * 0.65 + Math.random() * 0.35;
    p.sprite.position.set(
      origin.x + (Math.random() - 0.5) * 0.35,
      origin.y + 0.18,
      origin.z + (Math.random() - 0.5) * 0.35
    );
    p.vel.set(
      (Math.random() - 0.5) * 1.8,
      0.85 + Math.random() * 0.9,
      (Math.random() - 0.5) * 1.8
    );
    const tint = new THREE.Color('#f0ede6').lerp(new THREE.Color('#6f7e99'), nightFactor * 0.72);
    (p.sprite.material as THREE.SpriteMaterial).color.copy(tint);
    p.sprite.scale.set(p.baseScale, p.baseScale, 1);
    p.sprite.visible = true;
  }
}
