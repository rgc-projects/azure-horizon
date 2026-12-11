import * as THREE from 'three';
import { AssetManager, InstancedPlacement } from '../assets/AssetManager';
import { ProceduralTextures } from '../textures/ProceduralTextures';
import {
  BRIDGE_HALF_WIDTH,
  BRIDGE_X,
  BRIDGE_Z_END,
  BRIDGE_Z_START,
  CITY_ROAD_HALF_WIDTH,
  CITY_Y,
  EW_ROADS,
  ISLAND_CENTER_X,
  ISLAND_CENTER_Z,
  ISLAND_RING_RADIUS,
  ISLAND_ROAD_HALF_WIDTH,
  MOUNTAIN_ROAD_HALF_WIDTH,
  NS_ROADS,
  SplineSample,
  TerrainHeight,
} from './TerrainHeight';

interface TrafficLightGroup {
  nsRed: THREE.MeshStandardMaterial;
  nsGreen: THREE.MeshStandardMaterial;
  ewRed: THREE.MeshStandardMaterial;
  ewGreen: THREE.MeshStandardMaterial;
}

interface FloatingBoat {
  obj: THREE.Object3D;
  baseY: number;
  phase: number;
  baseRotY: number;
}

interface BuildingSlot {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  isWaterfront: boolean;
  isCore: boolean;
  styleIdx: number;
}

export class WorldBuilder {
  private readonly facadeMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly nightEmissiveMats: { mat: THREE.MeshStandardMaterial; dayVal: number; nightVal: number }[] = [];
  private readonly glowSprites: THREE.Sprite[] = [];
  private readonly beaconMats: THREE.MeshBasicMaterial[] = [];
  private readonly windTimeUniform = { value: 0 };
  private readonly floatingBoats: FloatingBoat[] = [];
  private readonly glbTowerSlots: BuildingSlot[] = [];
  private readonly rooftopSpots: { x: number; y: number; z: number }[] = [];
  private readonly intersectionLightAnchors: { x: number; z: number; rotY: number; isNS: boolean }[] = [];

  private trafficLights: TrafficLightGroup | null = null;
  private lighthouseBeamGroup: THREE.Group | null = null;
  private lighthouseBeamUniforms: { uOpacity: { value: number } } | null = null;
  private elapsedTime = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly terrain: TerrainHeight,
    private readonly textures: ProceduralTextures
  ) {
    this.buildTerrainMesh();
    this.buildCityRoadNetwork();
    this.buildSpeedBumps();
    this.buildMountainHighway();
    this.buildCableStayedBridge();
    this.buildHorizonIslandRoadAndBeam();
    this.buildDowntownSkylineCore();
    this.buildCoastalPromenadeAndPier();
  }

  /**
   * Loads all 26 local open-source GLB models (palms, pines, cypresses, skyscrapers, lighthouse,
   * lifeguard towers, beach parasols, loungers, boats, streetlamps, traffic lights, Mediterranean villas)
   * and batches repeated assets into GPU InstancedMeshes for crisp 60 FPS realism!
   */
  async loadWorldModels(assets: AssetManager): Promise<void> {
    await Promise.all([
      this.populateGLBBuildingsAndProps(assets),
      this.populateGLBVegetationAndRocks(assets),
      this.populateGLBStreetLampsAndSignals(assets),
      this.populateGLBBeachBoatsAndIsland(assets),
    ]);
  }

  private createSeededRand(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  private buildTerrainMesh(): void {
    const minX = -520;
    const maxX = 440;
    const minZ = -750;
    const maxZ = 780;
    const segX = 210;
    const segZ = 270;

    const width = maxX - minX;
    const depth = maxZ - minZ;
    const geo = new THREE.PlaneGeometry(width, depth, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + (minX + maxX) * 0.5;
      const z = pos.getZ(i) + (minZ + maxZ) * 0.5;
      pos.setXYZ(i, x, this.terrain.getNaturalTerrainHeight(x, z), z);
    }
    geo.computeVertexNormals();

    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const cSandWet = new THREE.Color('#8e846a');
    const cSand = new THREE.Color('#e2caa0');
    const cGrass = new THREE.Color('#3b6a33');
    const cMeadow = new THREE.Color('#567b3c');
    const cRock = new THREE.Color('#6c665f');
    const cCliff = new THREE.Color('#847d73');
    const cUrban = new THREE.Color('#525c50');
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ny = norm.getY(i);

      if (y < 0.35) {
        tmp.copy(cSandWet);
      } else if (y < 2.28 && (z > 95 || z > 450)) {
        const t = THREE.MathUtils.smoothstep(y, 0.35, 2.2);
        tmp.copy(cSandWet).lerp(cSand, t);
      } else if (z > -205 && z < 106 && x > -340 && x < 235 && y < 3.5) {
        tmp.copy(cUrban);
      } else {
        const grassMix = Math.sin(x * 0.025) * Math.cos(z * 0.022) * 0.5 + 0.5;
        tmp.copy(cGrass).lerp(cMeadow, grassMix);
        const rockFactor = Math.max(
          1 - THREE.MathUtils.smoothstep(ny, 0.72, 0.9),
          THREE.MathUtils.smoothstep(y, 64, 98) * 0.65
        );
        const rockTone = tmp.clone().copy(cRock).lerp(cCliff, THREE.MathUtils.smoothstep(y, 20, 85));
        tmp.lerp(rockTone, rockFactor);
      }

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.textures.terrainDetail,
      bumpMap: this.textures.terrainBump,
      bumpScale: 0.25,
      roughness: 0.88,
      metalness: 0.02,
    });

    const terrainMesh = new THREE.Mesh(geo, mat);
    terrainMesh.receiveShadow = true;
    this.scene.add(terrainMesh);
  }

  private makeRoadMaterial(
    set: { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture },
    repeatX: number,
    repeatY: number
  ): THREE.MeshStandardMaterial {
    const map = set.map.clone();
    map.needsUpdate = true;
    map.repeat.set(repeatX, repeatY);
    const rough = set.roughnessMap.clone();
    rough.needsUpdate = true;
    rough.repeat.set(repeatX, repeatY);
    const bump = set.bumpMap.clone();
    bump.needsUpdate = true;
    bump.repeat.set(repeatX, repeatY);

    return new THREE.MeshStandardMaterial({
      map,
      roughnessMap: rough,
      bumpMap: bump,
      bumpScale: 0.06,
      roughness: 0.78,
      metalness: 0.05,
    });
  }

  private buildCityRoadNetwork(): void {
    const group = new THREE.Group();
    const roadY = CITY_Y + 0.04;
    const roadW = CITY_ROAD_HALF_WIDTH * 2;

    const plainMat = this.makeRoadMaterial(this.textures.asphaltPlain, 2, 2);
    const crosswalkMat = new THREE.MeshStandardMaterial({
      map: this.textures.crosswalk,
      transparent: true,
      roughness: 0.75,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });

    const xMin = NS_ROADS[0];
    const xMax = NS_ROADS[NS_ROADS.length - 1];

    for (const rz of EW_ROADS) {
      for (let i = 0; i < NS_ROADS.length - 1; i++) {
        const x0 = NS_ROADS[i] + CITY_ROAD_HALF_WIDTH;
        const x1 = NS_ROADS[i + 1] - CITY_ROAD_HALF_WIDTH;
        const len = x1 - x0;
        const segGeo = new THREE.PlaneGeometry(roadW, len);
        segGeo.rotateX(-Math.PI / 2);
        segGeo.rotateY(Math.PI / 2);
        const segMat = this.makeRoadMaterial(this.textures.road4Lane, 1, len / 22);
        const mesh = new THREE.Mesh(segGeo, segMat);
        mesh.position.set((x0 + x1) * 0.5, roadY, rz);
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    }

    // Coastal Palm Boulevard scenic extension west & east
    const westExtLen = 74;
    const westExtGeo = new THREE.PlaneGeometry(roadW, westExtLen);
    westExtGeo.rotateX(-Math.PI / 2);
    westExtGeo.rotateY(Math.PI / 2);
    const westExt = new THREE.Mesh(westExtGeo, this.makeRoadMaterial(this.textures.road4Lane, 1, westExtLen / 22));
    westExt.position.set(xMin - CITY_ROAD_HALF_WIDTH - westExtLen * 0.5, roadY, 90);
    westExt.receiveShadow = true;
    group.add(westExt);

    const eastExtLen = 44;
    const eastExtGeo = new THREE.PlaneGeometry(roadW, eastExtLen);
    eastExtGeo.rotateX(-Math.PI / 2);
    eastExtGeo.rotateY(Math.PI / 2);
    const eastExt = new THREE.Mesh(eastExtGeo, this.makeRoadMaterial(this.textures.road4Lane, 1, eastExtLen / 22));
    eastExt.position.set(xMax + CITY_ROAD_HALF_WIDTH + eastExtLen * 0.5, roadY, 90);
    eastExt.receiveShadow = true;
    group.add(eastExt);

    for (const rx of NS_ROADS) {
      for (let j = 0; j < EW_ROADS.length - 1; j++) {
        const z0 = EW_ROADS[j] + CITY_ROAD_HALF_WIDTH;
        const z1 = EW_ROADS[j + 1] - CITY_ROAD_HALF_WIDTH;
        const len = z1 - z0;
        const segGeo = new THREE.PlaneGeometry(roadW, len);
        segGeo.rotateX(-Math.PI / 2);
        const segMat = this.makeRoadMaterial(this.textures.road4Lane, 1, len / 22);
        const mesh = new THREE.Mesh(segGeo, segMat);
        mesh.position.set(rx, roadY, (z0 + z1) * 0.5);
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    }

    // Traffic light dynamic glowing signal materials (paired with real GLB traffic light posts!)
    const nsRed = new THREE.MeshStandardMaterial({ color: '#3a0808', emissive: '#ff2222', emissiveIntensity: 2.5 });
    const nsGreen = new THREE.MeshStandardMaterial({ color: '#083a14', emissive: '#22ff66', emissiveIntensity: 0.1 });
    const ewRed = new THREE.MeshStandardMaterial({ color: '#3a0808', emissive: '#ff2222', emissiveIntensity: 0.1 });
    const ewGreen = new THREE.MeshStandardMaterial({ color: '#083a14', emissive: '#22ff66', emissiveIntensity: 2.5 });
    this.trafficLights = { nsRed, nsGreen, ewRed, ewGreen };

    const cwGeo = new THREE.PlaneGeometry(roadW - 1.2, 3.6);
    cwGeo.rotateX(-Math.PI / 2);

    for (const rx of NS_ROADS) {
      for (const rz of EW_ROADS) {
        const interGeo = new THREE.PlaneGeometry(roadW + 0.6, roadW + 0.6);
        interGeo.rotateX(-Math.PI / 2);
        const interMesh = new THREE.Mesh(interGeo, plainMat);
        interMesh.position.set(rx, roadY + 0.005, rz);
        interMesh.receiveShadow = true;
        group.add(interMesh);

        const offsets: [number, number, number][] = [
          [0, -CITY_ROAD_HALF_WIDTH - 2.2, 0],
          [0, CITY_ROAD_HALF_WIDTH + 2.2, 0],
          [-CITY_ROAD_HALF_WIDTH - 2.2, 0, Math.PI / 2],
          [CITY_ROAD_HALF_WIDTH + 2.2, 0, Math.PI / 2],
        ];
        for (const [ox, oz, rot] of offsets) {
          if (rz === 90 && oz > 0 && rx !== BRIDGE_X) continue;
          if (rz === -200 && oz < 0 && rx !== -120 && rx !== 160) continue;
          const cw = new THREE.Mesh(cwGeo, crosswalkMat);
          cw.position.set(rx + ox, roadY + 0.015, rz + oz);
          cw.rotation.y = rot;
          group.add(cw);
        }

        // Record core intersection anchors for real GLB traffic light posts
        if (rz >= -100 && rz <= 0 && rx >= -120 && rx <= 20) {
          this.intersectionLightAnchors.push(
            { x: rx + 10.6, z: rz + 10.6, rotY: 0, isNS: true },
            { x: rx - 10.6, z: rz - 10.6, rotY: Math.PI, isNS: true },
            { x: rx + 10.6, z: rz - 10.6, rotY: Math.PI / 2, isNS: false },
            { x: rx - 10.6, z: rz + 10.6, rotY: -Math.PI / 2, isNS: false }
          );
        }
      }
    }

    // Raised concrete sidewalks & landscaped medians for each downtown block
    const sidewalkMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete,
      roughness: 0.85,
      metalness: 0.05,
    });
    const grassPatchMat = new THREE.MeshStandardMaterial({
      color: '#3f6934',
      roughness: 0.9,
    });

    for (let i = 0; i < NS_ROADS.length - 1; i++) {
      for (let j = 0; j < EW_ROADS.length - 1; j++) {
        const x0 = NS_ROADS[i] + CITY_ROAD_HALF_WIDTH + 0.2;
        const x1 = NS_ROADS[i + 1] - CITY_ROAD_HALF_WIDTH - 0.2;
        const z0 = EW_ROADS[j] + CITY_ROAD_HALF_WIDTH + 0.2;
        const z1 = EW_ROADS[j + 1] - CITY_ROAD_HALF_WIDTH - 0.2;
        const bw = x1 - x0;
        const bd = z1 - z0;
        const cx = (x0 + x1) * 0.5;
        const cz = (z0 + z1) * 0.5;

        const pad = new THREE.Mesh(new THREE.BoxGeometry(bw, 0.24, bd), sidewalkMat);
        pad.position.set(cx, CITY_Y + 0.1, cz);
        pad.receiveShadow = true;
        group.add(pad);

        const greenStrip = new THREE.Mesh(new THREE.BoxGeometry(bw - 8, 0.26, bd - 8), grassPatchMat);
        greenStrip.position.set(cx, CITY_Y + 0.11, cz);
        greenStrip.receiveShadow = true;
        group.add(greenStrip);
      }
    }

    this.scene.add(group);
  }

  private buildSpeedBumps(): void {
    const mat = new THREE.MeshStandardMaterial({
      map: this.textures.speedBump,
      roughness: 0.65,
      metalness: 0.1,
    });
    for (const sb of this.terrain.speedBumps) {
      const isNS = sb.halfLength > sb.halfWidth;
      const w = sb.halfWidth * 2;
      const l = sb.halfLength * 2;
      const geo = new THREE.CylinderGeometry(sb.height, sb.height, isNS ? l : w, 10, 1, false, 0, Math.PI);
      if (isNS) {
        geo.rotateZ(Math.PI / 2);
        geo.rotateY(Math.PI / 2);
      } else {
        geo.rotateZ(Math.PI / 2);
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.scale.set(isNS ? 5.5 : 1, 1.0, isNS ? 1 : 5.5);
      mesh.position.set(sb.x, CITY_Y + 0.04, sb.z);
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
  }

  private buildRibbonGeometry(samples: SplineSample[], halfWidth: number, yOffset: number): THREE.BufferGeometry {
    const count = samples.length;
    const positions = new Float32Array(count * 2 * 3);
    const uvs = new Float32Array(count * 2 * 2);
    const indices: number[] = [];

    for (let i = 0; i < count; i++) {
      const s = samples[i];
      const rx = -s.tz;
      const rz = s.tx;
      const rLen = Math.hypot(rx, rz) || 1;
      const nx = rx / rLen;
      const nz = rz / rLen;

      const lx = s.x - nx * halfWidth;
      const lz = s.z - nz * halfWidth;
      const rpx = s.x + nx * halfWidth;
      const rpz = s.z + nz * halfWidth;

      const vi = i * 2;
      positions[vi * 3] = lx;
      positions[vi * 3 + 1] = s.y + yOffset;
      positions[vi * 3 + 2] = lz;

      positions[(vi + 1) * 3] = rpx;
      positions[(vi + 1) * 3 + 1] = s.y + yOffset;
      positions[(vi + 1) * 3 + 2] = rpz;

      const vCoord = s.dist / 16.0;
      uvs[vi * 2] = 0;
      uvs[vi * 2 + 1] = vCoord;
      uvs[(vi + 1) * 2] = 1;
      uvs[(vi + 1) * 2 + 1] = vCoord;

      if (i < count - 1) {
        const a = vi;
        const b = vi + 1;
        const c = vi + 2;
        const d = vi + 3;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildMountainHighway(): void {
    const samples = this.terrain.mountainSamples;
    const roadGeo = this.buildRibbonGeometry(samples, MOUNTAIN_ROAD_HALF_WIDTH, 0.08);
    const roadMat = this.makeRoadMaterial(this.textures.road2Lane, 1, 1);
    roadMat.polygonOffset = true;
    roadMat.polygonOffsetFactor = -1;
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    this.scene.add(roadMesh);

    const postGeo = new THREE.BoxGeometry(0.16, 0.95, 0.16);
    const railMat = new THREE.MeshStandardMaterial({ color: '#c4cad2', metalness: 0.72, roughness: 0.35 });
    const postMatrices: THREE.Matrix4[] = [];
    const railMatrices: THREE.Matrix4[] = [];
    const reflectorMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (let i = 10; i < samples.length - 10; i += 2) {
      const a = samples[i];
      const b = samples[Math.min(i + 2, samples.length - 1)];
      if (a.y < 6.0) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dy, dz);
      const nx = -a.tz;
      const nz = a.tx;
      const nLen = Math.hypot(nx, nz) || 1;
      const rx = nx / nLen;
      const rz = nz / nLen;

      for (const side of [-1, 1]) {
        const probeX = a.x + rx * side * (MOUNTAIN_ROAD_HALF_WIDTH + 5.5);
        const probeZ = a.z + rz * side * (MOUNTAIN_ROAD_HALF_WIDTH + 5.5);
        const drop = a.y - this.terrain.getNaturalTerrainHeight(probeX, probeZ);
        if (drop > 1.25) {
          const px = a.x + rx * side * (MOUNTAIN_ROAD_HALF_WIDTH + 0.45);
          const pz = a.z + rz * side * (MOUNTAIN_ROAD_HALF_WIDTH + 0.45);
          dummy.position.set(px, a.y + 0.45, pz);
          dummy.rotation.set(0, Math.atan2(dx, dz), 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          postMatrices.push(dummy.matrix.clone());

          const mx = (a.x + b.x) * 0.5 + rx * side * (MOUNTAIN_ROAD_HALF_WIDTH + 0.45);
          const my = (a.y + b.y) * 0.5 + 0.68;
          const mz = (a.z + b.z) * 0.5 + rz * side * (MOUNTAIN_ROAD_HALF_WIDTH + 0.45);
          dummy.position.set(mx, my, mz);
          dummy.lookAt(
            b.x + rx * side * (MOUNTAIN_ROAD_HALF_WIDTH + 0.45),
            b.y + 0.68,
            b.z + rz * side * (MOUNTAIN_ROAD_HALF_WIDTH + 0.45)
          );
          dummy.scale.set(1, 1, segLen * 1.06);
          dummy.updateMatrix();
          railMatrices.push(dummy.matrix.clone());

          if (i % 4 === 0) {
            dummy.position.set(px, a.y + 0.88, pz);
            dummy.rotation.set(0, Math.atan2(dx, dz), 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            reflectorMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }

    if (postMatrices.length > 0) {
      const posts = new THREE.InstancedMesh(postGeo, railMat, postMatrices.length);
      postMatrices.forEach((m, idx) => posts.setMatrixAt(idx, m));
      posts.instanceMatrix.needsUpdate = true;
      this.scene.add(posts);

      const railGeo = new THREE.BoxGeometry(0.1, 0.28, 1.0);
      const rails = new THREE.InstancedMesh(railGeo, railMat, railMatrices.length);
      railMatrices.forEach((m, idx) => rails.setMatrixAt(idx, m));
      rails.instanceMatrix.needsUpdate = true;
      this.scene.add(rails);

      const reflMat = new THREE.MeshStandardMaterial({
        color: '#ffb020',
        emissive: '#ff9010',
        emissiveIntensity: 0.4,
      });
      this.nightEmissiveMats.push({ mat: reflMat, dayVal: 0.35, nightVal: 2.8 });
      const refl = new THREE.InstancedMesh(new THREE.BoxGeometry(0.18, 0.16, 0.18), reflMat, reflectorMatrices.length);
      reflectorMatrices.forEach((m, idx) => refl.setMatrixAt(idx, m));
      refl.instanceMatrix.needsUpdate = true;
      this.scene.add(refl);
    }

    // Panoramic Summit Overlook Terrace perched on the South rim (-85, 78.75, -581)
    const deckGroup = new THREE.Group();
    deckGroup.position.set(-85, 78.75, -581);

    const deckMat = new THREE.MeshStandardMaterial({ color: '#7a5a40', roughness: 0.78 });
    const concreteMat = new THREE.MeshStandardMaterial({ map: this.textures.concrete, roughness: 0.8 });
    const deckBase = new THREE.Mesh(new THREE.CylinderGeometry(14.0, 15.2, 2.2, 28), concreteMat);
    deckBase.position.y = -1.05;
    deckBase.receiveShadow = true;
    deckGroup.add(deckBase);

    const timber = new THREE.Mesh(new THREE.CylinderGeometry(13.2, 13.2, 0.16, 28), deckMat);
    timber.position.y = 0.08;
    timber.receiveShadow = true;
    deckGroup.add(timber);

    const archMat = new THREE.MeshStandardMaterial({ color: '#eef2f7', metalness: 0.55, roughness: 0.22 });
    const arch = new THREE.Mesh(new THREE.TorusGeometry(9.2, 0.38, 12, 36, Math.PI), archMat);
    arch.position.set(0, 0.15, 9.8);
    arch.castShadow = true;
    deckGroup.add(arch);

    const archLedMat = new THREE.MeshStandardMaterial({
      color: '#ffdca8',
      emissive: '#ffaa44',
      emissiveIntensity: 0.3,
    });
    this.nightEmissiveMats.push({ mat: archLedMat, dayVal: 0.2, nightVal: 2.8 });
    const archLed = new THREE.Mesh(new THREE.TorusGeometry(8.85, 0.11, 8, 36, Math.PI), archLedMat);
    archLed.position.set(0, 0.15, 9.8);
    deckGroup.add(archLed);

    this.scene.add(deckGroup);
  }

  private buildCableStayedBridge(): void {
    const group = new THREE.Group();
    const steps = 96;
    const halfW = BRIDGE_HALF_WIDTH;

    const deckSamples: SplineSample[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const z = BRIDGE_Z_START + t * (BRIDGE_Z_END - BRIDGE_Z_START);
      const y = this.terrain.getBridgeDeckY(z);
      deckSamples.push({
        x: BRIDGE_X,
        y,
        z,
        tx: 0,
        ty: 0,
        tz: 1,
        dist: z - BRIDGE_Z_START,
      });
    }

    const deckRoadGeo = this.buildRibbonGeometry(deckSamples, halfW - 0.6, 0.05);
    const deckRoadMat = this.makeRoadMaterial(this.textures.road4Lane, 1, 1);
    const deckRoad = new THREE.Mesh(deckRoadGeo, deckRoadMat);
    deckRoad.receiveShadow = true;
    group.add(deckRoad);

    const concreteMat = new THREE.MeshStandardMaterial({ color: '#d4d9e0', roughness: 0.68, metalness: 0.1 });
    const railMat = new THREE.MeshStandardMaterial({ color: '#9aa4b2', metalness: 0.78, roughness: 0.28 });
    const ledStripMat = new THREE.MeshStandardMaterial({
      color: '#a8e6ff',
      emissive: '#38c8ff',
      emissiveIntensity: 0.3,
    });
    this.nightEmissiveMats.push({ mat: ledStripMat, dayVal: 0.25, nightVal: 3.4 });

    for (let i = 0; i < steps; i++) {
      const a = deckSamples[i];
      const b = deckSamples[i + 1];
      const segLen = Math.hypot(b.y - a.y, b.z - a.z);
      const midY = (a.y + b.y) * 0.5;
      const midZ = (a.z + b.z) * 0.5;
      const pitch = Math.atan2(b.y - a.y, b.z - a.z);

      const girder = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + 1.4, 2.2, segLen + 0.15), concreteMat);
      girder.position.set(BRIDGE_X, midY - 1.12, midZ);
      girder.rotation.x = -pitch;
      girder.castShadow = true;
      girder.receiveShadow = true;
      group.add(girder);

      for (const side of [-1, 1]) {
        const rx = BRIDGE_X + side * (halfW + 0.15);
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.15, segLen + 0.1), railMat);
        rail.position.set(rx, midY + 0.58, midZ);
        rail.rotation.x = -pitch;
        group.add(rail);

        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, segLen + 0.1), ledStripMat);
        strip.position.set(BRIDGE_X + side * (halfW + 0.75), midY - 0.15, midZ);
        strip.rotation.x = -pitch;
        group.add(strip);
      }
    }

    const towerZs = [205, 375];
    const towerMat = new THREE.MeshStandardMaterial({ color: '#e6ebf0', roughness: 0.45, metalness: 0.18 });
    const pierMat = new THREE.MeshStandardMaterial({ color: '#8f969e', roughness: 0.85 });
    const cableMat = new THREE.MeshStandardMaterial({ color: '#e0e6ee', metalness: 0.85, roughness: 0.25 });
    const cableGeo = new THREE.CylinderGeometry(0.11, 0.11, 1, 6);
    const cableMatrices: THREE.Matrix4[] = [];

    const beaconMat = new THREE.MeshBasicMaterial({ color: '#ff2828' });
    this.beaconMats.push(beaconMat);

    for (const tz of towerZs) {
      const deckY = this.terrain.getBridgeDeckY(tz);
      const topY = 92;

      const pierTopY = deckY - 2.4;
      const pierBottomY = -6.0;
      const pierH = pierTopY - pierBottomY;
      const pier = new THREE.Mesh(new THREE.BoxGeometry(27, pierH, 8.2), pierMat);
      pier.position.set(BRIDGE_X, (pierTopY + pierBottomY) * 0.5, tz);
      group.add(pier);

      for (const side of [-1, 1]) {
        const legBot = new THREE.Vector3(BRIDGE_X + side * 12.2, deckY - 1.5, tz);
        const legTop = new THREE.Vector3(BRIDGE_X + side * 2.2, topY, tz);
        const legVec = legTop.clone().sub(legBot);
        const legLen = legVec.length();
        const leg = new THREE.Mesh(new THREE.BoxGeometry(2.6, legLen, 3.8), towerMat);
        leg.position.copy(legBot).addScaledVector(legVec, 0.5);
        leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), legVec.clone().normalize());
        leg.castShadow = true;
        group.add(leg);
      }

      const cap = new THREE.Mesh(new THREE.BoxGeometry(6.8, 7.5, 4.2), towerMat);
      cap.position.set(BRIDGE_X, topY - 1, tz);
      cap.castShadow = true;
      group.add(cap);

      const lowerStrut = new THREE.Mesh(new THREE.BoxGeometry(19.5, 2.6, 3.2), towerMat);
      lowerStrut.position.set(BRIDGE_X, deckY + 14.5, tz);
      group.add(lowerStrut);

      const midStrut = new THREE.Mesh(new THREE.BoxGeometry(13.5, 2.2, 2.8), towerMat);
      midStrut.position.set(BRIDGE_X, deckY + 42, tz);
      group.add(midStrut);

      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.65, 10, 10), beaconMat);
      beacon.position.set(BRIDGE_X, topY + 3.4, tz);
      group.add(beacon);

      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.textures.lightGlow,
          color: '#ff3b3b',
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          opacity: 0.7,
        })
      );
      glow.position.copy(beacon.position);
      glow.scale.set(9, 9, 1);
      group.add(glow);
      this.glowSprites.push(glow);

      const up = new THREE.Vector3(0, 1, 0);
      for (const side of [-1, 1]) {
        for (const dir of [-1, 1]) {
          for (let k = 1; k <= 8; k++) {
            const anchorY = topY - 4 - k * 4.4;
            const anchorX = BRIDGE_X + side * (2.6 + k * 0.48);
            const targetZ = tz + dir * (12 + k * 10.5);
            if (targetZ < BRIDGE_Z_START + 8 || targetZ > BRIDGE_Z_END - 8) continue;

            const start = new THREE.Vector3(anchorX, anchorY, tz);
            const end = new THREE.Vector3(
              BRIDGE_X + side * (halfW + 0.1),
              this.terrain.getBridgeDeckY(targetZ) + 0.6,
              targetZ
            );
            const diff = end.clone().sub(start);
            const len = diff.length();
            const mid = start.clone().addScaledVector(diff, 0.5);
            const quat = new THREE.Quaternion().setFromUnitVectors(up, diff.normalize());
            const mat4 = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, len, 1));
            cableMatrices.push(mat4);
          }
        }
      }
    }

    const cables = new THREE.InstancedMesh(cableGeo, cableMat, cableMatrices.length);
    cableMatrices.forEach((m, i) => cables.setMatrixAt(i, m));
    cables.instanceMatrix.needsUpdate = true;
    group.add(cables);

    const connLen = 28;
    const connGeo = new THREE.PlaneGeometry(halfW * 2 - 1.2, connLen);
    connGeo.rotateX(-Math.PI / 2);
    const conn = new THREE.Mesh(connGeo, this.makeRoadMaterial(this.textures.road2Lane, 1, 1.5));
    conn.position.set(BRIDGE_X, CITY_Y + 0.05, BRIDGE_Z_END + connLen * 0.5 - 2);
    conn.receiveShadow = true;
    group.add(conn);

    this.scene.add(group);
  }

  private buildHorizonIslandRoadAndBeam(): void {
    const ringGeo = this.buildRibbonGeometry(this.terrain.islandRingSamples, ISLAND_ROAD_HALF_WIDTH, 0.07);
    const ringMat = this.makeRoadMaterial(this.textures.road2Lane, 1, 1);
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.receiveShadow = true;
    this.scene.add(ringMesh);

    // Sweeping soft atmospheric lighthouse beam anchored atop the real GLB lighthouse lantern!
    const lhX = ISLAND_CENTER_X;
    const lhZ = ISLAND_CENTER_Z + 12;
    const lhY = this.terrain.getNaturalTerrainHeight(lhX, lhZ);

    const beamGroup = new THREE.Group();
    beamGroup.position.set(lhX, lhY + 26.2, lhZ);
    const beamUniforms = { uOpacity: { value: 0.04 } };
    const beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: beamUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(normalMatrix * normal);
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        void main() {
          float axial = pow(clamp(vUv.y, 0.0, 1.0), 1.85) * smoothstep(0.0, 0.22, vUv.y);
          float edgeSoft = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.7);
          gl_FragColor = vec4(1.0, 0.9, 0.62, axial * edgeSoft * uOpacity);
        }
      `,
    });
    const coneGeo = new THREE.ConeGeometry(14, 130, 24, 1, true);
    coneGeo.translate(0, -65, 0);
    coneGeo.rotateX(Math.PI / 2);
    const beamA = new THREE.Mesh(coneGeo, beamMat);
    const beamB = new THREE.Mesh(coneGeo, beamMat);
    beamB.rotation.y = Math.PI;
    beamGroup.add(beamA, beamB);

    const lanternHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.lightGlow,
        color: '#ffdb88',
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0.85,
      })
    );
    lanternHalo.scale.set(11, 11, 1);
    beamGroup.add(lanternHalo);
    this.glowSprites.push(lanternHalo);

    this.lighthouseBeamGroup = beamGroup;
    this.lighthouseBeamUniforms = beamUniforms;
    this.scene.add(beamGroup);

    this.terrain.addCollider({
      minX: lhX - 6.5,
      maxX: lhX + 6.5,
      minZ: lhZ - 6.5,
      maxZ: lhZ + 6.5,
      maxY: lhY + 34,
    });
  }

  private buildDowntownSkylineCore(): void {
    const rand = this.createSeededRand(8842);

    for (const f of this.textures.facades) {
      const mat = new THREE.MeshStandardMaterial({
        map: f.map,
        roughnessMap: f.roughnessMap,
        metalnessMap: f.metalnessMap,
        emissiveMap: f.emissiveMap,
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: 0.08,
        roughness: 0.9,
        metalness: 0.92,
      });
      this.facadeMaterials.push(mat);
    }

    const trimMat = new THREE.MeshStandardMaterial({ color: '#262d38', metalness: 0.78, roughness: 0.3 });
    const lobbyGlassMat = new THREE.MeshStandardMaterial({
      color: '#203246',
      metalness: 0.88,
      roughness: 0.1,
      emissive: '#ffcf88',
      emissiveIntensity: 0.25,
    });
    const crownAccentWarm = new THREE.MeshStandardMaterial({
      color: '#ffe0a8',
      emissive: '#ffaa44',
      emissiveIntensity: 0.3,
    });
    const crownAccentCyan = new THREE.MeshStandardMaterial({
      color: '#a8f0ff',
      emissive: '#38d2ff',
      emissiveIntensity: 0.3,
    });
    this.nightEmissiveMats.push(
      { mat: lobbyGlassMat, dayVal: 0.15, nightVal: 1.9 },
      { mat: crownAccentWarm, dayVal: 0.2, nightVal: 3.2 },
      { mat: crownAccentCyan, dayVal: 0.2, nightVal: 3.2 }
    );

    const beaconMat = this.beaconMats[0] ?? new THREE.MeshBasicMaterial({ color: '#ff2828' });
    const group = new THREE.Group();

    // Populate the 9 city blocks with a realistic mix of:
    // - Towering architectural glass supertalls with corner steel fins, lobby colonnades & spires
    // - Detailed artist-modeled GLB Art Deco / Office / Monolith / Waterfront Hotel towers!
    for (let i = 0; i < NS_ROADS.length - 1; i++) {
      for (let j = 0; j < EW_ROADS.length - 1; j++) {
        const bx0 = NS_ROADS[i] + CITY_ROAD_HALF_WIDTH + 6;
        const bx1 = NS_ROADS[i + 1] - CITY_ROAD_HALF_WIDTH - 6;
        const bz0 = EW_ROADS[j] + CITY_ROAD_HALF_WIDTH + 6;
        const bz1 = EW_ROADS[j + 1] - CITY_ROAD_HALF_WIDTH - 6;
        const isWaterfront = j === 2;
        const isCore = i === 1 && j <= 1;

        const cols = 3;
        const rows = 2;
        const plotW = (bx1 - bx0) / cols;
        const plotD = (bz1 - bz0) / rows;

        for (let c = 0; c < cols; c++) {
          for (let r = 0; r < rows; r++) {
            // Keep open urban fountain plaza in block (1,1) center-south
            if (i === 1 && j === 1 && c === 1 && r === 1) continue;

            const px = bx0 + (c + 0.5) * plotW + (rand() - 0.5) * 3.5;
            const pz = bz0 + (r + 0.5) * plotD + (rand() - 0.5) * 3.5;
            const w = plotW * (0.58 + rand() * 0.2);
            const d = plotD * (0.56 + rand() * 0.2);

            let baseH: number;
            if (isWaterfront) {
              baseH = 26 + rand() * 30;
            } else if (isCore) {
              baseH = 74 + rand() * 72;
            } else {
              baseH = 40 + rand() * 54;
            }
            const styleIdx = Math.floor(rand() * this.facadeMaterials.length);

            // Reserve ~55% of non-supertall & waterfront plots for real sculpted GLB architectural towers!
            const useGLBTower = isWaterfront ? rand() < 0.72 : !isCore && rand() < 0.58;
            if (useGLBTower) {
              this.glbTowerSlots.push({ x: px, z: pz, w, d, h: baseH, isWaterfront, isCore, styleIdx });
              this.terrain.addCollider({
                minX: px - w * 0.52,
                maxX: px + w * 0.52,
                minZ: pz - d * 0.52,
                maxZ: pz + d * 0.52,
                maxY: CITY_Y + baseH + 15,
              });
              continue;
            }

            // Glass Curtain-Wall Supertall with Ground Lobby Podium + Steel Corner Fins + Setbacks!
            const facadeMat = this.facadeMaterials[styleIdx];

            // Architectural recessed ground lobby + overhang canopy
            const lobbyH = 6.2;
            const lobby = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, lobbyH, d * 0.92), lobbyGlassMat);
            lobby.position.set(px, CITY_Y + lobbyH * 0.5, pz);
            group.add(lobby);

            const canopy = new THREE.Mesh(new THREE.BoxGeometry(w * 1.04, 0.7, d * 1.04), trimMat);
            canopy.position.set(px, CITY_Y + lobbyH + 0.2, pz);
            group.add(canopy);

            const shaftH = baseH - lobbyH;
            const shaftGeo = this.createBuildingBox(w, shaftH, d);
            const shaft = new THREE.Mesh(shaftGeo, [
              facadeMat,
              facadeMat,
              trimMat,
              trimMat,
              facadeMat,
              facadeMat,
            ]);
            shaft.position.set(px, CITY_Y + lobbyH + shaftH * 0.5, pz);
            shaft.castShadow = true;
            shaft.receiveShadow = true;
            group.add(shaft);

            // Vertical metallic corner pilasters framing the glass curtain wall
            for (const sx of [-1, 1]) {
              for (const sz of [-1, 1]) {
                const fin = new THREE.Mesh(new THREE.BoxGeometry(0.9, baseH + 0.8, 0.9), trimMat);
                fin.position.set(px + sx * (w * 0.5), CITY_Y + baseH * 0.5, pz + sz * (d * 0.5));
                group.add(fin);
              }
            }

            let topH = baseH;
            if (baseH > 50 && rand() > 0.2) {
              const tierW = w * (0.66 + rand() * 0.14);
              const tierD = d * (0.66 + rand() * 0.14);
              const tierH = 14 + rand() * 24;
              const tierGeo = this.createBuildingBox(tierW, tierH, tierD);
              const tier = new THREE.Mesh(tierGeo, [
                facadeMat,
                facadeMat,
                trimMat,
                trimMat,
                facadeMat,
                facadeMat,
              ]);
              tier.position.set(px, CITY_Y + baseH + tierH * 0.5, pz);
              tier.castShadow = true;
              group.add(tier);
              topH += tierH;

              const accentMat = styleIdx === 1 ? crownAccentWarm : crownAccentCyan;
              const crown = new THREE.Mesh(new THREE.BoxGeometry(tierW + 0.5, 0.9, tierD + 0.5), accentMat);
              crown.position.set(px, CITY_Y + topH - 0.8, pz);
              group.add(crown);
            } else {
              const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.8, 1.2, d + 0.8), trimMat);
              cap.position.set(px, CITY_Y + topH + 0.4, pz);
              group.add(cap);
            }

            this.rooftopSpots.push({ x: px + w * 0.18, y: CITY_Y + topH + 0.5, z: pz - d * 0.15 });

            if (topH > 95) {
              const spireH = 18 + rand() * 14;
              const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.55, spireH, 6), trimMat);
              spire.position.set(px, CITY_Y + topH + spireH * 0.5, pz);
              group.add(spire);

              const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 8), beaconMat);
              beacon.position.set(px, CITY_Y + topH + spireH + 0.5, pz);
              group.add(beacon);
            }

            this.terrain.addCollider({
              minX: px - w * 0.52,
              maxX: px + w * 0.52,
              minZ: pz - d * 0.52,
              maxZ: pz + d * 0.52,
              maxY: CITY_Y + topH,
            });
          }
        }
      }
    }

    this.scene.add(group);
  }

  private createBuildingBox(w: number, h: number, d: number): THREE.BoxGeometry {
    const geo = new THREE.BoxGeometry(w, h, d);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const tileW_X = Math.max(1, Math.round(d / 14));
    const tileW_Z = Math.max(1, Math.round(w / 14));
    const tileH = Math.max(1, Math.round(h / 28));

    const scaleFace = (start: number, sx: number, sy: number) => {
      for (let i = start; i < start + 4; i++) {
        uv.setXY(i, uv.getX(i) * sx, uv.getY(i) * sy);
      }
    };
    scaleFace(0, tileW_X, tileH);
    scaleFace(4, tileW_X, tileH);
    scaleFace(16, tileW_Z, tileH);
    scaleFace(20, tileW_Z, tileH);
    uv.needsUpdate = true;
    return geo;
  }

  private buildCoastalPromenadeAndPier(): void {
    const group = new THREE.Group();

    const promMat = new THREE.MeshStandardMaterial({
      map: this.textures.concrete,
      color: '#e8e2d8',
      roughness: 0.78,
    });
    const promWest = new THREE.Mesh(new THREE.BoxGeometry(480, 0.55, 9.5), promMat);
    promWest.position.set(-96, CITY_Y - 0.06, 104);
    promWest.receiveShadow = true;
    group.add(promWest);

    const promEast = new THREE.Mesh(new THREE.BoxGeometry(58, 0.55, 9.5), promMat);
    promEast.position.set(202, CITY_Y - 0.06, 104);
    promEast.receiveShadow = true;
    group.add(promEast);

    const curbMat = new THREE.MeshStandardMaterial({ color: '#d8d4cc', roughness: 0.72 });
    const railWest = new THREE.Mesh(new THREE.BoxGeometry(478, 0.72, 0.45), curbMat);
    railWest.position.set(-96, CITY_Y + 0.34, 108.5);
    railWest.castShadow = true;
    group.add(railWest);
    this.terrain.addCollider({ minX: -336, maxX: 143, minZ: 108.1, maxZ: 109.1, maxY: CITY_Y + 2 });

    const railEast = new THREE.Mesh(new THREE.BoxGeometry(56, 0.72, 0.45), curbMat);
    railEast.position.set(202, CITY_Y + 0.34, 108.5);
    railEast.castShadow = true;
    group.add(railEast);
    this.terrain.addCollider({ minX: 174, maxX: 230, minZ: 108.1, maxZ: 109.1, maxY: CITY_Y + 2 });

    // Wooden Sunset Beach Pier jutting into the bay at x = -110
    const woodMat = new THREE.MeshStandardMaterial({ color: '#8a6849', roughness: 0.82 });
    const pierDeck = new THREE.Mesh(new THREE.BoxGeometry(9.5, 0.5, 62), woodMat);
    pierDeck.position.set(-110, 2.35, 138);
    pierDeck.castShadow = true;
    pierDeck.receiveShadow = true;
    group.add(pierDeck);

    for (let z = 112; z <= 166; z += 9) {
      for (const sx of [-4.1, 4.1]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 5.2, 6), woodMat);
        post.position.set(-110 + sx, 0.1, z);
        group.add(post);
      }
    }

    this.scene.add(group);
  }

  // ==================== ASYNC REAL GLB ASSET POPULATION ====================

  private async populateGLBBuildingsAndProps(assets: AssetManager): Promise<void> {
    const rand = this.createSeededRand(9921);

    const towerGroups: Record<string, InstancedPlacement[]> = {
      '/models/world/art_deco_tower.glb': [],
      '/models/world/office_tower.glb': [],
      '/models/world/monolith_tower.glb': [],
      '/models/world/capsule_tower.glb': [],
      '/models/world/hotel.glb': [],
    };
    const baseHeights: Record<string, number> = {
      '/models/world/art_deco_tower.glb': 62,
      '/models/world/office_tower.glb': 48,
      '/models/world/monolith_tower.glb': 56,
      '/models/world/capsule_tower.glb': 38,
      '/models/world/hotel.glb': 34,
    };

    for (const slot of this.glbTowerSlots) {
      let url: string;
      if (slot.isWaterfront) {
        const choices = ['/models/world/hotel.glb', '/models/world/capsule_tower.glb', '/models/world/office_tower.glb'];
        url = choices[Math.floor(rand() * choices.length)];
      } else {
        const choices = [
          '/models/world/art_deco_tower.glb',
          '/models/world/office_tower.glb',
          '/models/world/monolith_tower.glb',
          '/models/world/capsule_tower.glb',
        ];
        url = choices[Math.floor(rand() * choices.length)];
      }
      const refH = baseHeights[url];
      const scaleY = slot.h / refH;
      const scaleXZ = Math.max(0.85, Math.min(1.55, slot.w / 16));
      towerGroups[url].push({
        position: new THREE.Vector3(slot.x, CITY_Y + 0.18, slot.z),
        rotationY: Math.floor(rand() * 4) * (Math.PI / 2),
        scale: new THREE.Vector3(scaleXZ, scaleY, scaleXZ),
      });
    }

    const tasks: Promise<void>[] = [];

    for (const [url, placements] of Object.entries(towerGroups)) {
      if (placements.length === 0) continue;
      tasks.push(
        assets
          .buildInstancedFromGLB(url, baseHeights[url], placements, { castShadow: true, receiveShadow: true })
          .then((grp) => {
            // Subtle warm ambient night window bounce on GLB towers
            grp.traverse((o) => {
              if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
                o.material.emissive = new THREE.Color('#4a3c2a');
                o.material.emissiveIntensity = 0.04;
                this.nightEmissiveMats.push({ mat: o.material, dayVal: 0.02, nightVal: 0.34 });
              }
            });
            this.scene.add(grp);
          })
          .catch(() => {})
      );
    }

    // Rooftop HVAC AC units atop glass skyscrapers
    if (this.rooftopSpots.length > 0) {
      const acPlacements: InstancedPlacement[] = this.rooftopSpots.map((s, idx) => ({
        position: new THREE.Vector3(s.x, s.y, s.z),
        rotationY: (idx % 4) * (Math.PI / 2),
        scale: 1.4,
      }));
      tasks.push(
        assets
          .buildInstancedFromGLB('/models/world/rooftop_ac.glb', 2.4, acPlacements, { castShadow: false })
          .then((g) => {
            this.scene.add(g);
          })
          .catch(() => {})
      );
    }

    // Downtown Central Plaza Fountain + Park Benches + Bus Shelters!
    const plazaX = -50;
    const plazaZ = -32;
    tasks.push(
      assets
        .cloneModel('/models/world/plaza_fountain.glb')
        .then((m) => {
          const norm = assets.normalizeToHeight(m, 5.2);
          norm.position.set(plazaX, CITY_Y + 0.22, plazaZ);
          norm.traverse((o) => {
            if (o instanceof THREE.Mesh) {
              o.castShadow = true;
              o.receiveShadow = true;
            }
          });
          this.scene.add(norm);
        })
        .catch(() => {})
    );

    const benchSpots: InstancedPlacement[] = [
      { position: new THREE.Vector3(plazaX - 8, CITY_Y + 0.22, plazaZ), rotationY: Math.PI / 2, scale: 1.1 },
      { position: new THREE.Vector3(plazaX + 8, CITY_Y + 0.22, plazaZ), rotationY: -Math.PI / 2, scale: 1.1 },
      { position: new THREE.Vector3(plazaX, CITY_Y + 0.22, plazaZ - 8), rotationY: 0, scale: 1.1 },
      { position: new THREE.Vector3(plazaX, CITY_Y + 0.22, plazaZ + 8), rotationY: Math.PI, scale: 1.1 },
    ];
    // Add beachfront promenade benches overlooking the ocean sunset!
    for (let x = -280; x <= 120; x += 48) {
      benchSpots.push({
        position: new THREE.Vector3(x, CITY_Y + 0.2, 105.5),
        rotationY: 0,
        scale: 1.05,
      });
    }
    tasks.push(
      assets
        .buildInstancedFromGLB('/models/world/park_bench.glb', 1.15, benchSpots, { castShadow: true })
        .then((g) => {
          this.scene.add(g);
        })
        .catch(() => {})
    );

    const shelterSpots: InstancedPlacement[] = [
      { position: new THREE.Vector3(-190, CITY_Y + 0.22, 11.2), rotationY: Math.PI, scale: 1.05 },
      { position: new THREE.Vector3(-50, CITY_Y + 0.22, -88.8), rotationY: 0, scale: 1.05 },
      { position: new THREE.Vector3(90, CITY_Y + 0.22, 11.2), rotationY: Math.PI, scale: 1.05 },
      { position: new THREE.Vector3(-50, CITY_Y + 0.22, 78.6), rotationY: 0, scale: 1.05 },
    ];
    tasks.push(
      assets
        .buildInstancedFromGLB('/models/world/bus_shelter.glb', 3.4, shelterSpots, { castShadow: true })
        .then((g) => {
          this.scene.add(g);
        })
        .catch(() => {})
    );

    await Promise.all(tasks);
  }

  private async populateGLBVegetationAndRocks(assets: AssetManager): Promise<void> {
    const rand = this.createSeededRand(5510);

    // 1. REAL 3D COASTAL PALM TREES (mix of curved tropical palm.glb & stately chilean_palm.glb!)
    const palmA: InstancedPlacement[] = [];
    const palmB: InstancedPlacement[] = [];

    const pushPalm = (x: number, y: number, z: number, scale: number, rotY: number) => {
      const p: InstancedPlacement = {
        position: new THREE.Vector3(x, y, z),
        rotationY: rotY,
        scale,
        tiltX: (rand() - 0.5) * 0.08,
        tiltZ: (rand() - 0.5) * 0.08,
      };
      if (rand() < 0.62) palmA.push(p);
      else palmB.push(p);
    };

    for (let x = -325; x <= 205; x += 15.5) {
      const nearNS = NS_ROADS.some((rx) => Math.abs(x - rx) < 14);
      if (!nearNS) {
        pushPalm(x + (rand() - 0.5) * 1.4, CITY_Y + 0.14, 79.2, 0.92 + rand() * 0.34, rand() * Math.PI * 2);
      }
      if (Math.abs(x - BRIDGE_X) > 15) {
        pushPalm(x + (rand() - 0.5) * 1.4, CITY_Y + 0.14, 101.6, 0.96 + rand() * 0.36, rand() * Math.PI * 2);
      }
      if (rand() > 0.55 && Math.abs(x - BRIDGE_X) > 22 && Math.abs(x + 110) > 14 && x < 140) {
        const bz = 112 + rand() * 7;
        pushPalm(x + (rand() - 0.5) * 4, this.terrain.getNaturalTerrainHeight(x, bz), bz, 0.88 + rand() * 0.36, rand() * Math.PI * 2);
      }
    }

    // Horizon Island coastal palm ring
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2;
      const rad = i % 2 === 0 ? ISLAND_RING_RADIUS + 11.5 : ISLAND_RING_RADIUS - 12.5;
      const px = ISLAND_CENTER_X + Math.cos(a) * rad;
      const pz = ISLAND_CENTER_Z + Math.sin(a) * rad;
      if (Math.abs(px - BRIDGE_X) < 16 && pz < 515) continue;
      const py = this.terrain.getNaturalTerrainHeight(px, pz);
      if (py < 1.2) continue;
      pushPalm(px, py - 0.15, pz, 0.88 + rand() * 0.35, rand() * Math.PI * 2);
    }

    // 2. REAL 3D MOUNTAIN FOREST (pine.glb + cypress.glb + olive.glb) & BOULDERS (boulder.glb)
    const pines: InstancedPlacement[] = [];
    const cypresses: InstancedPlacement[] = [];
    const olives: InstancedPlacement[] = [];
    const boulders: InstancedPlacement[] = [];

    for (let attempt = 0; attempt < 950 && pines.length + cypresses.length < 410; attempt++) {
      const x = -410 + rand() * 720;
      const z = -675 + rand() * 455;
      const h = this.terrain.getNaturalTerrainHeight(x, z);
      if (h < 5.5 || h > 82) continue;
      const mr = this.terrain.getNearestMountainRoad(x, z);
      if (mr.dist < MOUNTAIN_ROAD_HALF_WIDTH + 5.2) continue;
      if (Math.hypot(x + 85, z + 581) < 30) continue;
      if (x > -125 && x < -45 && z > -582 && z < -535) continue;

      const place: InstancedPlacement = {
        position: new THREE.Vector3(x, h - 0.3, z),
        rotationY: rand() * Math.PI * 2,
        scale: 0.82 + rand() * 0.72,
      };
      if (rand() < 0.65) pines.push(place);
      else cypresses.push(place);
    }

    // Urban boulevard olive / ornamental trees lining downtown avenues
    for (const rz of [-200, -100, 0]) {
      for (let x = -240; x <= 140; x += 28) {
        if (NS_ROADS.some((rx) => Math.abs(x - rx) < 15)) continue;
        olives.push({
          position: new THREE.Vector3(x, CITY_Y + 0.18, rz + 10.7),
          rotationY: rand() * Math.PI * 2,
          scale: 0.85 + rand() * 0.25,
        });
      }
    }
    // Mediterranean olive grove inside Horizon Island
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + 0.2;
      const r = 24 + rand() * 44;
      const ox = ISLAND_CENTER_X + Math.cos(a) * r;
      const oz = ISLAND_CENTER_Z + Math.sin(a) * r;
      if (Math.hypot(ox - ISLAND_CENTER_X, oz - (ISLAND_CENTER_Z + 12)) < 14) continue;
      olives.push({
        position: new THREE.Vector3(ox, this.terrain.getNaturalTerrainHeight(ox, oz) - 0.15, oz),
        rotationY: rand() * Math.PI * 2,
        scale: 0.9 + rand() * 0.4,
      });
    }

    // Sculpted boulders flanking mountain road cuts & coastal headlands
    for (let i = 0; i < 75; i++) {
      const x = -380 + rand() * 640;
      const z = -640 + rand() * 410;
      const h = this.terrain.getNaturalTerrainHeight(x, z);
      if (h < 8) continue;
      if (this.terrain.getNearestMountainRoad(x, z).dist < MOUNTAIN_ROAD_HALF_WIDTH + 3.8) continue;
      boulders.push({
        position: new THREE.Vector3(x, h - 0.5, z),
        rotationY: rand() * Math.PI * 2,
        scale: new THREE.Vector3(1.1 + rand() * 1.8, 0.8 + rand() * 1.2, 1.1 + rand() * 1.8),
      });
    }

    await Promise.all([
      assets
        .buildInstancedFromGLB('/models/world/palm.glb', 11.8, palmA, {
          castShadow: true,
          windSwayUniform: this.windTimeUniform,
          windSwayStrength: 0.3,
        })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/chilean_palm.glb', 12.6, palmB, {
          castShadow: true,
          windSwayUniform: this.windTimeUniform,
          windSwayStrength: 0.24,
        })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/pine.glb', 11.5, pines, {
          castShadow: true,
          windSwayUniform: this.windTimeUniform,
          windSwayStrength: 0.12,
        })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/cypress.glb', 9.2, cypresses, {
          castShadow: true,
          windSwayUniform: this.windTimeUniform,
          windSwayStrength: 0.14,
        })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/olive.glb', 5.8, olives, {
          castShadow: true,
          windSwayUniform: this.windTimeUniform,
          windSwayStrength: 0.1,
        })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/boulder.glb', 2.8, boulders, { castShadow: true })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
    ]);
  }

  private async populateGLBStreetLampsAndSignals(assets: AssetManager): Promise<void> {
    const lampPlacements: InstancedPlacement[] = [];
    const haloPositions: THREE.Vector3[] = [];

    const addLamp = (x: number, y: number, z: number, rotY: number) => {
      lampPlacements.push({
        position: new THREE.Vector3(x, y, z),
        rotationY: rotY,
        scale: 1.0,
      });
      const bulbOff = new THREE.Vector3(0, 7.6, 1.55).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
      haloPositions.push(new THREE.Vector3(x + bulbOff.x, y + bulbOff.y, z + bulbOff.z));
    };

    for (const rz of EW_ROADS) {
      for (let x = -250; x <= 155; x += 36) {
        if (NS_ROADS.some((rx) => Math.abs(x - rx) < 15)) continue;
        addLamp(x, CITY_Y, rz - 10.2, 0);
        if (rz !== 90) addLamp(x + 18, CITY_Y, rz + 10.2, Math.PI);
      }
    }
    for (const rx of NS_ROADS) {
      for (let z = -182; z <= 70; z += 36) {
        if (EW_ROADS.some((rz) => Math.abs(z - rz) < 15)) continue;
        addLamp(rx - 10.2, CITY_Y, z, Math.PI / 2);
      }
    }
    for (let z = BRIDGE_Z_START + 20; z <= BRIDGE_Z_END - 20; z += 32) {
      const y = this.terrain.getBridgeDeckY(z);
      addLamp(BRIDGE_X - BRIDGE_HALF_WIDTH + 0.2, y, z, Math.PI / 2);
      addLamp(BRIDGE_X + BRIDGE_HALF_WIDTH - 0.2, y, z, -Math.PI / 2);
    }
    for (let i = 0; i < this.terrain.islandRingSamples.length; i += 14) {
      const s = this.terrain.islandRingSamples[i];
      if (Math.abs(s.x - BRIDGE_X) < 14 && s.z < 515) continue;
      const nx = -s.tz;
      const nz = s.tx;
      addLamp(
        s.x + nx * (ISLAND_ROAD_HALF_WIDTH + 1.2),
        s.y,
        s.z + nz * (ISLAND_ROAD_HALF_WIDTH + 1.2),
        Math.atan2(-nx, -nz)
      );
    }

    // Soft warm golden glow halos for night/dusk streetlights
    const glowMat = new THREE.SpriteMaterial({
      map: this.textures.lightGlow,
      color: '#ffbe66',
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.0,
    });
    for (const hp of haloPositions) {
      const sprite = new THREE.Sprite(glowMat);
      sprite.position.copy(hp);
      sprite.scale.set(7.2, 7.2, 1);
      this.scene.add(sprite);
      this.glowSprites.push(sprite);
    }

    // Traffic light real GLB posts + live Red/Green signal orbs
    const tlPlacements: InstancedPlacement[] = this.intersectionLightAnchors.map((a) => ({
      position: new THREE.Vector3(a.x, CITY_Y + 0.15, a.z),
      rotationY: a.rotY,
      scale: 1.0,
    }));

    if (this.trafficLights) {
      const orbGeo = new THREE.SphereGeometry(0.16, 8, 8);
      for (const a of this.intersectionLightAnchors) {
        const redM = a.isNS ? this.trafficLights.nsRed : this.trafficLights.ewRed;
        const greenM = a.isNS ? this.trafficLights.nsGreen : this.trafficLights.ewGreen;
        const g = new THREE.Group();
        g.position.set(a.x, CITY_Y + 0.15, a.z);
        g.rotation.y = a.rotY;
        const rOrb = new THREE.Mesh(orbGeo, redM);
        rOrb.position.set(0, 5.7, -1.6);
        const gOrb = new THREE.Mesh(orbGeo, greenM);
        gOrb.position.set(0, 5.1, -1.6);
        g.add(rOrb, gOrb);
        this.scene.add(g);
      }
    }

    await Promise.all([
      assets
        .buildInstancedFromGLB('/models/world/street_lamp.glb', 8.2, lampPlacements, { castShadow: false })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/traffic_light.glb', 6.4, tlPlacements, { castShadow: false })
        .then((g) => this.scene.add(g))
        .catch(() => {}),
    ]);
  }

  private async populateGLBBeachBoatsAndIsland(assets: AssetManager): Promise<void> {
    const tasks: Promise<void>[] = [];

    // 1. Real 3D Beach Parasols & Sun Loungers along the golden coast
    const parasols: InstancedPlacement[] = [];
    const loungers: InstancedPlacement[] = [];
    for (let x = -280; x <= 125; x += 22) {
      if (Math.abs(x + 110) < 16) continue;
      const bx = x + Math.sin(x) * 3;
      const bz = 117 + Math.cos(x * 0.3) * 3.5;
      const by = this.terrain.getNaturalTerrainHeight(bx, bz);
      parasols.push({ position: new THREE.Vector3(bx, by - 0.05, bz), rotationY: x * 0.4, scale: 1.15 });
      loungers.push({ position: new THREE.Vector3(bx + 1.7, by - 0.02, bz + 0.9), rotationY: 0.15, scale: 0.95 });
      loungers.push({ position: new THREE.Vector3(bx - 1.7, by - 0.02, bz + 0.9), rotationY: -0.1, scale: 0.95 });
    }

    tasks.push(
      assets
        .buildInstancedFromGLB('/models/world/beach_parasol.glb', 3.2, parasols, { castShadow: true })
        .then((g) => {
          this.scene.add(g);
        })
        .catch(() => {}),
      assets
        .buildInstancedFromGLB('/models/world/sun_lounger.glb', 0.95, loungers, { castShadow: true })
        .then((g) => {
          this.scene.add(g);
        })
        .catch(() => {})
    );

    // 2. Iconic Coastal Lifeguard Towers + Boardwalk Beach Cafe Kiosks
    const lgSpots: InstancedPlacement[] = [
      { position: new THREE.Vector3(-225, this.terrain.getNaturalTerrainHeight(-225, 118), 118), rotationY: 0.12, scale: 1.0 },
      { position: new THREE.Vector3(-30, this.terrain.getNaturalTerrainHeight(-30, 118), 118), rotationY: -0.08, scale: 1.0 },
      { position: new THREE.Vector3(88, this.terrain.getNaturalTerrainHeight(88, 118), 118), rotationY: -0.15, scale: 1.0 },
    ];
    tasks.push(
      assets
        .buildInstancedFromGLB('/models/world/lifeguard_tower.glb', 6.8, lgSpots, { castShadow: true })
        .then((g) => {
          this.scene.add(g);
        })
        .catch(() => {})
    );

    const cafeSpots: InstancedPlacement[] = [
      { position: new THREE.Vector3(-110, 2.55, 162), rotationY: Math.PI, scale: 1.15 }, // Right at end of Sunset Pier!
      { position: new THREE.Vector3(-175, CITY_Y + 0.18, 104.5), rotationY: Math.PI, scale: 1.0 },
      { position: new THREE.Vector3(25, CITY_Y + 0.18, 104.5), rotationY: Math.PI, scale: 1.0 },
    ];
    tasks.push(
      assets
        .buildInstancedFromGLB('/models/world/beach_cafe.glb', 4.4, cafeSpots, { castShadow: true })
        .then((g) => {
          this.scene.add(g);
        })
        .catch(() => {})
    );

    // 3. Genuine Sculpted GLB Coastal Lighthouse atop Horizon Island
    const lhX = ISLAND_CENTER_X;
    const lhZ = ISLAND_CENTER_Z + 12;
    const lhY = this.terrain.getNaturalTerrainHeight(lhX, lhZ);
    tasks.push(
      assets
        .cloneModel('/models/world/lighthouse.glb')
        .then((m) => {
          const norm = assets.normalizeToHeight(m, 30.5);
          norm.position.set(lhX, lhY - 0.6, lhZ);
          norm.traverse((o) => {
            if (o instanceof THREE.Mesh) {
              o.castShadow = true;
              o.receiveShadow = true;
            }
          });
          this.scene.add(norm);
        })
        .catch(() => {})
    );

    // 4. Mediterranean Coastal Island Villas & Blue-Domed Chapel on Horizon Island!
    const villaSpots = [
      { x: ISLAND_CENTER_X - 42, z: ISLAND_CENTER_Z - 14, rot: 0.4, chapel: false },
      { x: ISLAND_CENTER_X + 44, z: ISLAND_CENTER_Z - 12, rot: -0.5, chapel: true },
      { x: ISLAND_CENTER_X - 36, z: ISLAND_CENTER_Z + 38, rot: 1.1, chapel: false },
      { x: ISLAND_CENTER_X + 38, z: ISLAND_CENTER_Z + 36, rot: -1.0, chapel: false },
    ];
    for (const v of villaSpots) {
      const vy = this.terrain.getNaturalTerrainHeight(v.x, v.z);
      const url = v.chapel ? '/models/world/blue_chapel.glb' : '/models/world/island_villa.glb';
      const targetH = v.chapel ? 13.5 : 10.5;
      tasks.push(
        assets
          .cloneModel(url)
          .then((m) => {
            const norm = assets.normalizeToHeight(m, targetH);
            norm.position.set(v.x, vy - 0.6, v.z);
            norm.rotation.y = v.rot;
            norm.traverse((o) => {
              if (o instanceof THREE.Mesh) {
                o.castShadow = true;
                o.receiveShadow = true;
              }
            });
            this.scene.add(norm);
          })
          .catch(() => {})
      );
      this.terrain.addCollider({
        minX: v.x - 8,
        maxX: v.x + 8,
        minZ: v.z - 8,
        maxZ: v.z + 8,
        maxY: vy + 15,
      });
    }

    // 5. Gently Bobbing 3D Coastal Boats & Mediterranean Caiques anchored in the bay!
    const boatAnchors = [
      { x: -168, z: 188, rot: 0.6, caique: true },
      { x: -64, z: 210, rot: -0.9, caique: false },
      { x: 42, z: 235, rot: 0.4, caique: true },
      { x: 96, z: 330, rot: 1.4, caique: false },
      { x: 238, z: 280, rot: -1.1, caique: true },
      { x: 255, z: 420, rot: 0.8, caique: false },
      { x: 28, z: 540, rot: 2.1, caique: true },
      { x: 312, z: 625, rot: -0.5, caique: false },
    ];
    boatAnchors.forEach((b, i) => {
      const url = b.caique ? '/models/world/caique.glb' : '/models/world/boat.glb';
      tasks.push(
        assets
          .cloneModel(url)
          .then((m) => {
            const norm = assets.normalizeToHeight(m, b.caique ? 7.8 : 5.8);
            norm.position.set(b.x, -0.35, b.z);
            norm.rotation.y = b.rot;
            norm.traverse((o) => {
              if (o instanceof THREE.Mesh) o.castShadow = true;
            });
            this.scene.add(norm);
            this.floatingBoats.push({
              obj: norm,
              baseY: -0.35,
              phase: i * 1.15,
              baseRotY: b.rot,
            });
          })
          .catch(() => {})
      );
    });

    await Promise.all(tasks);
  }

  update(dt: number, nightFactor: number): void {
    this.elapsedTime += dt;
    this.windTimeUniform.value = this.elapsedTime;

    const cityLightIntensity = THREE.MathUtils.smoothstep(nightFactor, 0.12, 0.85);
    for (const fmat of this.facadeMaterials) {
      fmat.emissiveIntensity = THREE.MathUtils.lerp(0.05, 1.85, cityLightIntensity);
    }
    for (const item of this.nightEmissiveMats) {
      item.mat.emissiveIntensity = THREE.MathUtils.lerp(item.dayVal, item.nightVal, cityLightIntensity);
    }

    for (const sp of this.glowSprites) {
      const mat = sp.material as THREE.SpriteMaterial;
      if (mat.color.r > 0.9 && mat.color.g < 0.35) {
        const pulse = 0.45 + 0.55 * Math.sin(this.elapsedTime * 3.2);
        mat.opacity = (0.25 + cityLightIntensity * 0.75) * pulse;
      } else {
        mat.opacity = cityLightIntensity * 0.78;
      }
    }

    if (this.lighthouseBeamGroup && this.lighthouseBeamUniforms) {
      this.lighthouseBeamGroup.rotation.y += dt * 0.55;
      this.lighthouseBeamUniforms.uOpacity.value = 0.02 + cityLightIntensity * 0.34;
    }

    // Gentle ocean swell bobbing on moored bay boats!
    for (let i = 0; i < this.floatingBoats.length; i++) {
      const fb = this.floatingBoats[i];
      const t = this.elapsedTime * 1.15 + fb.phase;
      fb.obj.position.y = fb.baseY + Math.sin(t) * 0.18;
      fb.obj.rotation.z = Math.sin(t * 0.85) * 0.045;
      fb.obj.rotation.x = Math.cos(t * 0.7) * 0.032;
    }

    if (this.trafficLights) {
      const phase = Math.floor(this.elapsedTime / 9) % 2;
      this.trafficLights.nsGreen.emissiveIntensity = phase === 0 ? 3.2 : 0.08;
      this.trafficLights.nsRed.emissiveIntensity = phase === 0 ? 0.08 : 3.2;
      this.trafficLights.ewGreen.emissiveIntensity = phase === 1 ? 3.2 : 0.08;
      this.trafficLights.ewRed.emissiveIntensity = phase === 1 ? 0.08 : 3.2;
    }
  }
}
