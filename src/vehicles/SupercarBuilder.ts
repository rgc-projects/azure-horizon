import * as THREE from 'three';
import { AssetManager } from '../assets/AssetManager';
import { ProceduralTextures } from '../textures/ProceduralTextures';
import { CarId, CarSpec, PaintPreset } from '../types';

export interface WheelRig {
  steerPivot: THREE.Group;
  spinGroup: THREE.Group;
  baseLocalPos: THREE.Vector3;
  isFront: boolean;
  isLeft: boolean;
}

export interface SupercarModel {
  spec: CarSpec;
  root: THREE.Group;
  chassis: THREE.Group;
  paintMaterials: THREE.MeshPhysicalMaterial[];
  wheels: WheelRig[];
  activeWing: THREE.Group | null;
  activeWingBlade: THREE.Object3D | null;
  steeringWheel: THREE.Object3D | null;
  spotLeft: THREE.SpotLight;
  spotRight: THREE.SpotLight;
  beamCones: THREE.Mesh[];
  exhaustFlames: THREE.Mesh[];
  exhaustTipsLocal: THREE.Vector3[];
  applyPaint(preset: PaintPreset): void;
  setLights(headlightsOn: boolean, braking: boolean, reversing: boolean, steerAngle: number, nightFactor: number): void;
  setActiveWing(deploy01: number, braking: boolean): void;
  setExhaustFlame(intensity: number): void;
  dispose(): void;
}

interface CarGLBConfig {
  url: string;
  rotX: number;
  rotY: number;
  targetLength: number;
  paintMatchers: RegExp[];
  headlightMatchers: RegExp[];
  taillightMatchers: RegExp[];
  glassMatchers: RegExp[];
  wheelMode: 'ferrari' | 'porsche' | 'sf90' | 'concept';
  exhaustZOffset?: number;
}

const CAR_GLB_CONFIGS: Record<CarId, CarGLBConfig> = {
  v12: {
    url: '/models/cars/ferrari.glb',
    rotX: 0,
    rotY: 0,
    targetLength: 4.68,
    paintMatchers: [/^Body_Color$/i],
    headlightMatchers: [/Projector_Glass/i, /leds/i],
    taillightMatchers: [/Taillight_Glass/i, /Turn_Signal_LED/i],
    glassMatchers: [/Glass_Gray/i],
    wheelMode: 'ferrari',
  },
  gt: {
    url: '/models/cars/porsche911.glb',
    rotX: 0,
    rotY: Math.PI,
    targetLength: 4.58,
    paintMatchers: [/^paint$/i],
    headlightMatchers: [/^lights$/i],
    taillightMatchers: [/Material\.001/i],
    glassMatchers: [/^window$/i, /^glass$/i],
    wheelMode: 'porsche',
  },
  roadster: {
    url: '/models/cars/sf90_spider.glb',
    rotX: 0,
    rotY: Math.PI,
    targetLength: 4.7,
    paintMatchers: [/Paint_Material/i],
    headlightMatchers: [/LightA_Material/i],
    taillightMatchers: [/RED_GLASS/i],
    glassMatchers: [/Window_Material/i],
    wheelMode: 'sf90',
  },
  hyper: {
    url: '/models/cars/car_concept.glb',
    rotX: 0,
    rotY: Math.PI,
    targetLength: 4.78,
    paintMatchers: [/^Paint 1/i],
    headlightMatchers: [/^Headlight$/i],
    taillightMatchers: [/^Brakelight$/i, /^Signallight$/i],
    glassMatchers: [/^Glass$/i],
    wheelMode: 'concept',
  },
};

export class SupercarBuilder {
  constructor(
    private readonly assets: AssetManager,
    private readonly textures: ProceduralTextures
  ) {}

  preloadAll(): void {
    // Warm the cache in the background after initial spawn so switching cars feels snappy
    const order: CarId[] = ['gt', 'hyper', 'roadster'];
    order.forEach((id, i) => {
      setTimeout(() => {
        void this.assets.loadGLB(CAR_GLB_CONFIGS[id].url).catch(() => {});
      }, 1500 + i * 2200);
    });
  }

  async build(spec: CarSpec, initialPaint: PaintPreset): Promise<SupercarModel> {
    const cfg = CAR_GLB_CONFIGS[spec.id];
    const root = new THREE.Group();
    const chassis = new THREE.Group();
    root.add(chassis);

    // Load & deep-clone the real studio GLB supercar model!
    const rawScene = await this.assets.cloneModel(cfg.url, true);

    // Apply orientation fix so UP = +Y and FRONT = -Z
    const orientWrap = new THREE.Group();
    const innerRot = new THREE.Group();
    innerRot.rotation.x = cfg.rotX;
    innerRot.add(rawScene);
    orientWrap.rotation.y = cfg.rotY;
    orientWrap.add(innerRot);
    orientWrap.updateMatrixWorld(true);

    // Compute accurate bounding box & normalize scale to exact real-world supercar length
    const rawBox = new THREE.Box3().setFromObject(orientWrap);
    const rawSize = new THREE.Vector3();
    const rawCenter = new THREE.Vector3();
    rawBox.getSize(rawSize);
    rawBox.getCenter(rawCenter);

    const scale = rawSize.z > 1e-4 ? cfg.targetLength / rawSize.z : 1;
    orientWrap.scale.setScalar(scale);
    orientWrap.position.set(
      -rawCenter.x * scale,
      -rawBox.min.y * scale,
      -rawCenter.z * scale
    );
    chassis.add(orientWrap);
    root.updateMatrixWorld(true);

    // Compute final normalized dimensions for lights, exhausts, active wing & contact shadow
    const finalBox = new THREE.Box3().setFromObject(orientWrap);
    const finalSize = new THREE.Vector3();
    finalBox.getSize(finalSize);

    // Identify & upgrade Paint, Glass, Headlight & Taillight PBR materials across the loaded GLB!
    const paintMaterials: THREE.MeshPhysicalMaterial[] = [];
    const headlightMats: THREE.MeshStandardMaterial[] = [];
    const taillightMats: THREE.MeshStandardMaterial[] = [];
    const upgradedMap = new Map<THREE.Material, THREE.Material>();

    const matchesAny = (name: string, list: RegExp[]) => list.some((re) => re.test(name));

    orientWrap.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      const processMat = (m: THREE.Material): THREE.Material => {
        if (upgradedMap.has(m)) return upgradedMap.get(m)!;
        const mName = m.name || obj.name || '';

        if (matchesAny(mName, cfg.paintMatchers)) {
          const pMat = new THREE.MeshPhysicalMaterial({
            color: new THREE.Color(initialPaint.color),
            metalness: initialPaint.metalness,
            roughness: initialPaint.roughness,
            clearcoat: initialPaint.clearcoat,
            clearcoatRoughness: initialPaint.clearcoatRoughness,
            reflectivity: 1.0,
            envMapIntensity: 1.5,
          });
          pMat.name = mName;
          paintMaterials.push(pMat);
          upgradedMap.set(m, pMat);
          return pMat;
        }

        if (matchesAny(mName, cfg.headlightMatchers)) {
          const hl = (m instanceof THREE.MeshStandardMaterial ? m : new THREE.MeshStandardMaterial()) as THREE.MeshStandardMaterial;
          hl.emissive = new THREE.Color('#eef7ff');
          hl.emissiveIntensity = 1.6;
          headlightMats.push(hl);
          upgradedMap.set(m, hl);
          return hl;
        }

        if (matchesAny(mName, cfg.taillightMatchers)) {
          const tl = (m instanceof THREE.MeshStandardMaterial ? m : new THREE.MeshStandardMaterial()) as THREE.MeshStandardMaterial;
          tl.emissive = new THREE.Color('#ff1525');
          tl.emissiveIntensity = 1.5;
          taillightMats.push(tl);
          upgradedMap.set(m, tl);
          return tl;
        }

        if (matchesAny(mName, cfg.glassMatchers) && m instanceof THREE.MeshStandardMaterial) {
          m.metalness = 0.2;
          m.roughness = 0.05;
          m.envMapIntensity = 1.9;
        } else if (m instanceof THREE.MeshStandardMaterial) {
          m.envMapIntensity = Math.max(m.envMapIntensity, 1.1);
        }

        upgradedMap.set(m, m);
        return m;
      };

      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map(processMat);
      } else if (obj.material) {
        obj.material = processMat(obj.material);
      }
    });

    // Extract & Rig 4 Spinning/Steering Wheels (and optimize high-mesh Sketchfab wheels for locked 60 FPS!)
    const { wheels, steeringWheel } = this.rigWheelsAndSteering(cfg.wheelMode, orientWrap, root, spec);

    // Add Signature High-Tech Accessories matching the 4 distinct supercar archetypes:
    // 1. V12 Flagship: Dynamic Speed-Deploying Carbon Active Aero Rear Wing!
    let activeWing: THREE.Group | null = null;
    let activeWingBlade: THREE.Object3D | null = null;
    const carbonMat = new THREE.MeshPhysicalMaterial({
      map: this.textures.carbonFiber,
      roughness: 0.28,
      metalness: 0.25,
      clearcoat: 0.9,
      clearcoatRoughness: 0.1,
    });
    const darkMat = new THREE.MeshStandardMaterial({ color: '#161920', metalness: 0.65, roughness: 0.35 });

    if (spec.hasActiveWing) {
      activeWing = new THREE.Group();
      activeWing.position.set(0, finalBox.max.y * 0.79, finalBox.max.z - 0.34);
      for (const sx of [-0.42, 0.42]) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.26, 0.12), darkMat);
        strut.position.set(sx, -0.1, 0);
        activeWing.add(strut);
      }
      activeWingBlade = new THREE.Group();
      const wingMain = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.042, 0.26), carbonMat);
      wingMain.castShadow = true;
      activeWingBlade.add(wingMain);
      for (const sx of [-0.87, 0.87]) {
        const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.13, 0.31), paintMaterials[0] ?? darkMat);
        endplate.position.set(sx, 0.015, 0);
        activeWingBlade.add(endplate);
      }
      activeWing.add(activeWingBlade);
      chassis.add(activeWing);
    }

    // 2. Hypercar: Sleek Futuristic Glowing Cyan Cyber Accent Blades tucked flush into lower rocker skirts!
    let cyberAccentMat: THREE.MeshStandardMaterial | null = null;
    if (spec.hasCyberLights) {
      cyberAccentMat = new THREE.MeshStandardMaterial({
        color: '#88f6ff',
        emissive: '#10dcff',
        emissiveIntensity: 2.5,
        roughness: 0.1,
      });
      for (const side of [-1, 1]) {
        const sideStrip = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.028, finalSize.z * 0.35), cyberAccentMat);
        sideStrip.position.set(side * (finalSize.x * 0.445), 0.26, 0.06);
        chassis.add(sideStrip);
      }
    }

    // Subtle integrated reverse lamp tucked cleanly inside the rear valance
    const reverseMat = new THREE.MeshStandardMaterial({
      color: '#b8c2ce',
      emissive: '#ffffff',
      emissiveIntensity: 0.05,
      roughness: 0.15,
    });
    const revLamp = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.028, 0.025), reverseMat);
    revLamp.position.set(0, 0.44, finalBox.max.z - 0.12);
    chassis.add(revLamp);

    // Exhaust Backfire Flame Cones aligned neatly under the real rear diffuser
    const exhaustZ = finalBox.max.z - 0.06;
    const exhaustTipsLocal = [
      new THREE.Vector3(-0.34, 0.31, exhaustZ),
      new THREE.Vector3(0.34, 0.31, exhaustZ),
    ];
    const exhaustFlames: THREE.Mesh[] = [];
    const flameGeo = new THREE.ConeGeometry(0.095, 0.56, 8);
    flameGeo.rotateX(Math.PI / 2);
    flameGeo.translate(0, 0, 0.28);
    const flameMat = new THREE.MeshBasicMaterial({
      color: '#ff8a24',
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (const tip of exhaustTipsLocal) {
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.copy(tip);
      flame.visible = false;
      chassis.add(flame);
      exhaustFlames.push(flame);
    }

    // Ground-Illuminating Adaptive Matrix Headlights (Real SpotLights + Feathered Soft Ground Cones!)
    const hlY = 0.62;
    const hlZ = finalBox.min.z + 0.12;
    const hlX = finalSize.x * 0.33;

    const spotLeft = new THREE.SpotLight('#eef6ff', 0, 92, Math.PI * 0.28, 0.72, 1.2);
    spotLeft.position.set(-hlX, hlY + 0.1, hlZ);
    const leftTarget = new THREE.Object3D();
    leftTarget.position.set(-hlX * 0.6, 0.0, hlZ - 28);
    chassis.add(spotLeft, leftTarget);
    spotLeft.target = leftTarget;

    const spotRight = new THREE.SpotLight('#eef6ff', 0, 92, Math.PI * 0.28, 0.72, 1.2);
    spotRight.position.set(hlX, hlY + 0.1, hlZ);
    const rightTarget = new THREE.Object3D();
    rightTarget.position.set(hlX * 0.6, 0.0, hlZ - 28);
    chassis.add(spotRight, rightTarget);
    spotRight.target = rightTarget;

    // Silky low-slung ground-projected headlight light cones (Fresnel + axial falloff, zero hard disc!)
    const beamCones: THREE.Mesh[] = [];
    const beamGeo = new THREE.ConeGeometry(1.4, 11.2, 24, 1, true);
    beamGeo.translate(0, -5.6, 0);
    beamGeo.rotateX(Math.PI / 2);
    beamGeo.scale(1.15, 0.36, 1.0);
    const beamUniforms = { uOpacity: { value: 0.0 } };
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
          float axial = pow(clamp(vUv.y, 0.0, 1.0), 2.15) * smoothstep(0.0, 0.28, vUv.y);
          float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.55);
          gl_FragColor = vec4(0.86, 0.94, 1.0, axial * fresnel * uOpacity);
        }
      `,
    });
    for (const sx of [-hlX, hlX]) {
      const cone = new THREE.Mesh(beamGeo, beamMat);
      cone.position.set(sx, hlY - 0.14, hlZ - 0.08);
      cone.rotation.x = -0.055;
      cone.visible = false;
      chassis.add(cone);
      beamCones.push(cone);
    }

    // Soft grounded contact shadow underneath the car
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = 128;
    shadowCanvas.height = 256;
    const sctx = shadowCanvas.getContext('2d')!;
    const sgrad = sctx.createRadialGradient(64, 128, 18, 64, 128, 62);
    sgrad.addColorStop(0, 'rgba(0,0,0,0.72)');
    sgrad.addColorStop(0.65, 'rgba(0,0,0,0.42)');
    sgrad.addColorStop(1, 'rgba(0,0,0,0.0)');
    sctx.fillStyle = sgrad;
    sctx.fillRect(0, 0, 128, 256);
    const shadowTex = new THREE.CanvasTexture(shadowCanvas);
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(finalSize.x * 1.18, finalSize.z * 1.12),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
      })
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.03;
    root.add(contactShadow);

    const baseWingY = activeWing ? activeWing.position.y : 0.9;

    const model: SupercarModel = {
      spec,
      root,
      chassis,
      paintMaterials,
      wheels,
      activeWing,
      activeWingBlade,
      steeringWheel,
      spotLeft,
      spotRight,
      beamCones,
      exhaustFlames,
      exhaustTipsLocal,

      applyPaint(preset: PaintPreset) {
        for (const pm of paintMaterials) {
          pm.color.set(preset.color);
          pm.metalness = preset.metalness;
          pm.roughness = preset.roughness;
          pm.clearcoat = preset.clearcoat;
          pm.clearcoatRoughness = preset.clearcoatRoughness;
          pm.needsUpdate = true;
        }
      },

      setLights(headlightsOn: boolean, braking: boolean, reversing: boolean, steerAngle: number, nightFactor: number) {
        const hlIntensity = headlightsOn ? (nightFactor > 0.35 ? 115 : 32) : 0;
        spotLeft.intensity = hlIntensity;
        spotRight.intensity = hlIntensity;

        const steerShift = -steerAngle * 14.0;
        leftTarget.position.x = -hlX * 0.6 + steerShift;
        rightTarget.position.x = hlX * 0.6 + steerShift;

        for (const hm of headlightMats) {
          hm.emissiveIntensity = headlightsOn ? 4.8 : 0.8;
        }

        const beamVisible = headlightsOn && nightFactor > 0.12;
        beamUniforms.uOpacity.value = beamVisible ? THREE.MathUtils.lerp(0.05, 0.24, nightFactor) : 0;
        for (const c of beamCones) {
          c.visible = beamVisible;
          c.rotation.y = steerAngle * 0.55;
        }

        const brakeLevel = braking ? 6.2 : headlightsOn ? 2.4 : 0.9;
        for (const tm of taillightMats) {
          tm.emissiveIntensity = brakeLevel;
        }
        reverseMat.emissiveIntensity = reversing ? 5.2 : 0.05;

        if (cyberAccentMat) {
          cyberAccentMat.emissiveIntensity = THREE.MathUtils.lerp(1.6, 4.4, Math.max(nightFactor, headlightsOn ? 0.65 : 0));
        }
      },

      setActiveWing(deploy01: number, braking: boolean) {
        if (!activeWing || !activeWingBlade) return;
        const clamped = THREE.MathUtils.clamp(deploy01, 0, 1);
        activeWing.position.y = baseWingY + clamped * 0.24;
        const targetPitch = braking && clamped > 0.2 ? -0.45 : -clamped * 0.14;
        activeWingBlade.rotation.x = THREE.MathUtils.lerp(activeWingBlade.rotation.x, targetPitch, 0.18);
      },

      setExhaustFlame(intensity: number) {
        const show = intensity > 0.04;
        for (const f of exhaustFlames) {
          f.visible = show;
          if (show) {
            f.scale.set(0.8 + intensity * 0.5, 0.8 + intensity * 0.5, 0.6 + intensity * 1.1);
            (f.material as THREE.MeshBasicMaterial).opacity = Math.min(0.95, intensity);
          }
        }
      },

      dispose() {
        root.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            // Only dispose our dynamically created helper geometries, not shared cached GLB buffers
            if (obj === contactShadow || exhaustFlames.includes(obj) || beamCones.includes(obj)) {
              obj.geometry.dispose();
            }
          }
        });
        for (const pm of paintMaterials) pm.dispose();
        carbonMat.dispose();
        darkMat.dispose();
        reverseMat.dispose();
        if (cyberAccentMat) cyberAccentMat.dispose();
        shadowTex.dispose();
      },
    };

    return model;
  }

  /**
   * Re-parents wheel meshes from each real studio GLB into clean (steerPivot -> spinGroup) rigs centered at each wheel's exact axle!
   * Also collapses SF90 Spider's 1,231 wheel/caliper micro-meshes into 4 clean merged wheel rigs for locked 60 FPS!
   */
  private rigWheelsAndSteering(
    mode: CarGLBConfig['wheelMode'],
    orientWrap: THREE.Group,
    root: THREE.Group,
    spec: CarSpec
  ): { wheels: WheelRig[]; steeringWheel: THREE.Object3D | null } {
    root.updateMatrixWorld(true);
    const invRoot = root.matrixWorld.clone().invert();
    const wheels: WheelRig[] = [];
    let steeringWheel: THREE.Object3D | null = null;

    const wrapNodeAsWheel = (node: THREE.Object3D, isFront: boolean, isLeft: boolean): WheelRig => {
      node.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(node);
      const centerWorld = new THREE.Vector3();
      box.getCenter(centerWorld);
      const centerLocal = centerWorld.clone().applyMatrix4(invRoot);

      const steerPivot = new THREE.Group();
      steerPivot.position.copy(centerLocal);
      const spinGroup = new THREE.Group();
      steerPivot.add(spinGroup);
      root.add(steerPivot);
      steerPivot.updateMatrixWorld(true);

      // Attach node into spinGroup preserving exact world transform!
      spinGroup.attach(node);

      return {
        steerPivot,
        spinGroup,
        baseLocalPos: centerLocal.clone(),
        isFront,
        isLeft,
      };
    };

    if (mode === 'ferrari') {
      const mapping: [string, boolean, boolean][] = [
        ['wheel_fl', true, true],
        ['wheel_fr', true, false],
        ['wheel_rl', false, true],
        ['wheel_rr', false, false],
      ];
      for (const [name, isFront, isLeft] of mapping) {
        const node = orientWrap.getObjectByName(name);
        if (node) {
          wheels.push(wrapNodeAsWheel(node, isFront, isLeft));
        }
      }
      steeringWheel = orientWrap.getObjectByName('steering_wheel') ?? null;
    } else if (mode === 'concept') {
      // Khronos CarConcept exports front wheels baked at a static showroom turn angle (~24 deg),
      // while rear wheels are perfectly straight & upright! Clone the straight rear wheels into the
      // front wheel-well centers so all 4 wheels steer cleanly & spin with zero wobble!
      const rearL = orientWrap.getObjectByName('WheelRearL');
      const rearR = orientWrap.getObjectByName('WheelRearR');
      const frontL = orientWrap.getObjectByName('WheelFrontL');
      const frontR = orientWrap.getObjectByName('WheelFrontR');

      const rigStraightCloneAt = (sourceRear: THREE.Object3D, targetFront: THREE.Object3D, isLeft: boolean): WheelRig => {
        targetFront.updateMatrixWorld(true);
        const fBox = new THREE.Box3().setFromObject(targetFront);
        const fCenterLocal = new THREE.Vector3();
        fBox.getCenter(fCenterLocal).applyMatrix4(invRoot);

        // Compute straight rear wheel center in root space
        sourceRear.updateMatrixWorld(true);
        const rBox = new THREE.Box3().setFromObject(sourceRear);
        const rCenterWorld = new THREE.Vector3();
        rBox.getCenter(rCenterWorld);

        const cloned = sourceRear.clone(true);
        const steerPivot = new THREE.Group();
        steerPivot.position.copy(fCenterLocal);
        const spinGroup = new THREE.Group();
        steerPivot.add(spinGroup);
        root.add(steerPivot);
        steerPivot.updateMatrixWorld(true);

        // Attach clone preserving its upright orientation, then shift so its axle sits at spinGroup origin (0,0,0)!
        sourceRear.parent?.add(cloned);
        cloned.updateMatrixWorld(true);
        spinGroup.attach(cloned);
        const cBox = new THREE.Box3().setFromObject(cloned);
        const cCenter = new THREE.Vector3();
        cBox.getCenter(cCenter);
        const offsetWorld = steerPivot.getWorldPosition(new THREE.Vector3()).sub(cCenter);
        cloned.position.add(offsetWorld.applyQuaternion(spinGroup.getWorldQuaternion(new THREE.Quaternion()).invert()));

        // Hide original pre-turned front wheel mesh
        targetFront.visible = false;

        return {
          steerPivot,
          spinGroup,
          baseLocalPos: fCenterLocal.clone(),
          isFront: true,
          isLeft,
        };
      };

      if (rearL && frontL) wheels.push(rigStraightCloneAt(rearL, frontL, true));
      if (rearR && frontR) wheels.push(rigStraightCloneAt(rearR, frontR, false));
      if (rearL) wheels.push(wrapNodeAsWheel(rearL, false, true));
      if (rearR) wheels.push(wrapNodeAsWheel(rearR, false, false));

      steeringWheel = orientWrap.getObjectByName('InteriorSteeringBase') ?? null;
    } else if (mode === 'sf90') {
      // SF90 Spider has 800 exploded wheel spoke meshes + 431 caliper meshes!
      // Group wheel meshes into 4 quadrants (FL, FR, RL, RR) and merge each into crisp low-draw-call wheel rigs!
      const wheelBuckets: THREE.Mesh[][] = [[], [], [], []]; // FL, FR, RL, RR
      const caliperMeshes: THREE.Mesh[] = [];
      const toRemove: THREE.Mesh[] = [];

      const tmpBox = new THREE.Box3();
      const tmpCenter = new THREE.Vector3();

      orientWrap.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const fullName = `${obj.name} ${obj.parent?.name ?? ''}`;
        if (/3DWheel|Wheel1A/i.test(fullName)) {
          tmpBox.setFromObject(obj);
          tmpBox.getCenter(tmpCenter).applyMatrix4(invRoot);
          const isFront = tmpCenter.z < 0;
          const isLeft = tmpCenter.x < 0;
          const idx = (isFront ? 0 : 2) + (isLeft ? 0 : 1);
          wheelBuckets[idx].push(obj);
          toRemove.push(obj);
        } else if (/Calliper/i.test(fullName)) {
          caliperMeshes.push(obj);
          toRemove.push(obj);
        }
      });

      const flags: [boolean, boolean][] = [
        [true, true],
        [true, false],
        [false, true],
        [false, false],
      ];
      wheelBuckets.forEach((meshes, idx) => {
        if (meshes.length === 0) return;
        const wBox = new THREE.Box3();
        for (const m of meshes) wBox.expandByObject(m);
        const centerWorld = new THREE.Vector3();
        wBox.getCenter(centerWorld);
        const centerLocal = centerWorld.clone().applyMatrix4(invRoot);

        const steerPivot = new THREE.Group();
        steerPivot.position.copy(centerLocal);
        const spinGroup = new THREE.Group();
        steerPivot.add(spinGroup);
        root.add(steerPivot);
        steerPivot.updateMatrixWorld(true);

        const mergedWheel = this.assets.mergeMeshesInSpace(meshes, spinGroup.matrixWorld.clone().invert());
        spinGroup.add(mergedWheel);

        wheels.push({
          steerPivot,
          spinGroup,
          baseLocalPos: centerLocal.clone(),
          isFront: flags[idx][0],
          isLeft: flags[idx][1],
        });
      });

      // Merge all 431 static brake caliper fragments into 1 crisp draw call on chassis!
      if (caliperMeshes.length > 0) {
        root.children[0].updateMatrixWorld(true);
        const mergedCalipers = this.assets.mergeMeshesInSpace(
          caliperMeshes,
          root.children[0].matrixWorld.clone().invert()
        );
        root.children[0].add(mergedCalipers);
      }

      // Remove original exploded nodes
      for (const m of toRemove) {
        m.parent?.remove(m);
      }
    } else if (mode === 'porsche') {
      // Porsche 911 has combined front-axle (Cylinder.001) & rear-axle (Cylinder.000) wheel meshes:
      // Spin both axles cleanly around their true axle center!
      const frontAxle = orientWrap.getObjectByName('Cylinder.001');
      const rearAxle = orientWrap.getObjectByName('Cylinder.000');
      if (frontAxle) {
        // Virtual front-left/right markers + spinning front axle
        wheels.push(wrapNodeAsWheel(frontAxle, false, true)); // axle spins cleanly without twisting both wheels together
      }
      if (rearAxle) {
        wheels.push(wrapNodeAsWheel(rearAxle, false, false));
      }
    }

    // Ensure at least 4 virtual tire anchor slots exist if a car uses paired axles (used by skidmark/smoke emitters!)
    if (wheels.length < 4) {
      const halfT = spec.trackWidth * 0.5;
      const halfWb = spec.wheelbase * 0.5;
      const anchors: [number, number, boolean, boolean][] = [
        [-halfT, -halfWb, true, true],
        [halfT, -halfWb, true, false],
        [-halfT, halfWb, false, true],
        [halfT, halfWb, false, false],
      ];
      while (wheels.length < 4) {
        const a = anchors[wheels.length];
        const sp = new THREE.Group();
        sp.position.set(a[0], spec.wheelRadius, a[1]);
        const sg = new THREE.Group();
        sp.add(sg);
        root.add(sp);
        wheels.push({
          steerPivot: sp,
          spinGroup: sg,
          baseLocalPos: sp.position.clone(),
          isFront: a[2],
          isLeft: a[3],
        });
      }
    }

    return { wheels, steeringWheel };
  }
}
