import * as THREE from 'three';
import { GLTFLoader, GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface InstancedPlacement {
  position: THREE.Vector3;
  rotationY: number;
  scale: number | THREE.Vector3;
  tiltX?: number;
  tiltZ?: number;
}

export class AssetManager {
  private readonly loader: GLTFLoader;
  private readonly draco: DRACOLoader;
  private readonly cache = new Map<string, Promise<GLTF>>();

  constructor() {
    this.draco = new DRACOLoader();
    this.draco.setDecoderPath('./draco/');
    this.draco.setDecoderConfig({ type: 'wasm' });

    this.loader = new GLTFLoader();
    this.loader.setDRACOLoader(this.draco);
  }

  loadGLB(url: string): Promise<GLTF> {
    const resolvedUrl = url.startsWith('/') ? `.${url}` : url;
    let promise = this.cache.get(resolvedUrl);
    if (!promise) {
      promise = new Promise<GLTF>((resolve, reject) => {
        this.loader.load(resolvedUrl, resolve, undefined, reject);
      });
      this.cache.set(resolvedUrl, promise);
    }
    return promise;
  }

  /**
   * Deep-clones a cached GLTF scene with optionally cloned materials so individual instances can modify colors/emissives safely.
   */
  async cloneModel(url: string, cloneMaterials = false): Promise<THREE.Group> {
    const gltf = await this.loadGLB(url);
    const cloned = gltf.scene.clone(true);
    if (cloneMaterials) {
      cloned.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (Array.isArray(obj.material)) {
            obj.material = obj.material.map((m) => m.clone());
          } else if (obj.material) {
            obj.material = obj.material.clone();
          }
        }
      });
    }
    return cloned;
  }

  /**
   * Normalizes a GLB scene so its bottom sits flush on y=0, XZ is centered at (0,0),
   * and its height (or largest horizontal dim) matches targetSize.
   */
  normalizeToHeight(root: THREE.Object3D, targetHeight: number): THREE.Group {
    const wrapper = new THREE.Group();
    wrapper.add(root);
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const scale = size.y > 1e-4 ? targetHeight / size.y : 1;
    root.scale.multiplyScalar(scale);
    root.position.set(
      -center.x * scale,
      -box.min.y * scale,
      -center.z * scale
    );
    wrapper.updateMatrixWorld(true);
    return wrapper;
  }

  /**
   * Converts all sub-meshes of a GLB asset into GPU-instanced InstancedMesh batches!
   * Delivers real multi-material 3D GLB assets across hundreds of trees/lamps/props at 60 FPS!
   */
  async buildInstancedFromGLB(
    url: string,
    targetHeight: number,
    placements: InstancedPlacement[],
    options?: {
      castShadow?: boolean;
      receiveShadow?: boolean;
      windSwayUniform?: { value: number };
      windSwayStrength?: number;
      emissiveBoost?: { color: string; intensity: number };
      nightEmissiveCollector?: { mat: THREE.MeshStandardMaterial; dayVal: number; nightVal: number }[];
      emissiveFilter?: (mat: THREE.MeshStandardMaterial, meshName: string) => boolean;
      rotateYOffset?: number;
    }
  ): Promise<THREE.Group> {
    const out = new THREE.Group();
    if (placements.length === 0) return out;

    const gltf = await this.loadGLB(url);
    const sample = gltf.scene.clone(true);
    if (options?.rotateYOffset) {
      sample.rotation.y = options.rotateYOffset;
    }
    const normalized = this.normalizeToHeight(sample, targetHeight);
    normalized.updateMatrixWorld(true);

    // Group sub-mesh geometries by material so draw calls stay minimal
    const invRoot = normalized.matrixWorld.clone().invert();
    const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();

    normalized.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!mat) return;

      const geom = obj.geometry.clone();
      const relMatrix = invRoot.clone().multiply(obj.matrixWorld);
      geom.applyMatrix4(relMatrix);

      // Ensure non-indexed or consistent attributes for clean merging
      const clean = geom.index ? geom.toNonIndexed() : geom;
      // Strip morph/skin attributes if present so mergeGeometries never complains
      for (const attr of Object.keys(clean.attributes)) {
        if (!['position', 'normal', 'uv', 'color'].includes(attr)) {
          clean.deleteAttribute(attr);
        }
      }
      if (!clean.attributes.normal) {
        clean.computeVertexNormals();
      }

      let arr = groups.get(mat);
      if (!arr) {
        arr = [];
        groups.set(mat, arr);
      }
      arr.push(clean);
    });

    const dummy = new THREE.Object3D();

    for (const [origMat, geoms] of groups.entries()) {
      // Normalize attribute presence across all geometries sharing this material
      const hasColor = geoms.every((g) => !!g.attributes.color);
      const hasUv = geoms.every((g) => !!g.attributes.uv);
      for (const g of geoms) {
        if (!hasColor && g.attributes.color) g.deleteAttribute('color');
        if (!hasUv && g.attributes.uv) g.deleteAttribute('uv');
      }

      const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
      if (!merged) continue;

      const mat = origMat.clone();
      if (mat instanceof THREE.MeshStandardMaterial) {
        mat.envMapIntensity = 0.85;
        if (options?.windSwayUniform) {
          const strength = options.windSwayStrength ?? 0.24;
          const uTime = options.windSwayUniform;
          mat.onBeforeCompile = (shader) => {
            shader.uniforms.uWindTime = uTime;
            shader.vertexShader = `uniform float uWindTime;\n` + shader.vertexShader;
            shader.vertexShader = shader.vertexShader.replace(
              '#include <begin_vertex>',
              `
              #include <begin_vertex>
              float hFactor = smoothstep(1.8, ${targetHeight.toFixed(1)}, position.y);
              float ph = uWindTime * 1.65 + instanceMatrix[3][0] * 0.13 + instanceMatrix[3][2] * 0.11;
              transformed.x += sin(ph) * ${strength.toFixed(3)} * hFactor;
              transformed.z += cos(ph * 0.85) * ${(strength * 0.7).toFixed(3)} * hFactor;
              `
            );
          };
        }
      }

      const inst = new THREE.InstancedMesh(merged, mat, placements.length);
      inst.castShadow = options?.castShadow ?? false;
      inst.receiveShadow = options?.receiveShadow ?? true;

      for (let i = 0; i < placements.length; i++) {
        const p = placements[i];
        dummy.position.copy(p.position);
        dummy.rotation.set(p.tiltX ?? 0, p.rotationY, p.tiltZ ?? 0);
        if (typeof p.scale === 'number') {
          dummy.scale.set(p.scale, p.scale, p.scale);
        } else {
          dummy.scale.copy(p.scale);
        }
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      out.add(inst);
    }

    return out;
  }

  /**
   * Merges a list of meshes (baked into targetSpace) grouped by material to dramatically reduce draw calls
   * on high-detail Sketchfab models (e.g., collapsing 800 spoke meshes into 2 clean draw calls!).
   */
  mergeMeshesInSpace(meshes: THREE.Mesh[], targetInvMatrix: THREE.Matrix4): THREE.Group {
    const out = new THREE.Group();
    const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();

    for (const mesh of meshes) {
      if (!mesh.geometry) continue;
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!mat) continue;

      const g = mesh.geometry.clone();
      const rel = targetInvMatrix.clone().multiply(mesh.matrixWorld);
      g.applyMatrix4(rel);
      const clean = g.index ? g.toNonIndexed() : g;
      for (const attr of Object.keys(clean.attributes)) {
        if (!['position', 'normal', 'uv'].includes(attr)) {
          clean.deleteAttribute(attr);
        }
      }
      if (!clean.attributes.normal) {
        clean.computeVertexNormals();
      }
      let arr = byMat.get(mat);
      if (!arr) {
        arr = [];
        byMat.set(mat, arr);
      }
      arr.push(clean);
    }

    for (const [mat, geoms] of byMat.entries()) {
      const hasUv = geoms.every((g) => !!g.attributes.uv);
      if (!hasUv) {
        for (const g of geoms) {
          if (g.attributes.uv) g.deleteAttribute('uv');
        }
      }
      const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
      if (!merged) continue;
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      out.add(m);
    }

    return out;
  }
}
