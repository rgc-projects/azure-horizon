import * as THREE from 'three';
import { TimePresetId } from '../types';

export interface TimePreset {
  id: TimePresetId;
  nameZh: string;
  hour: number;
}

export const TIME_PRESETS: TimePreset[] = [
  { id: 'dawn', nameZh: '清晨', hour: 6.3 },
  { id: 'noon', nameZh: '正午', hour: 12.5 },
  { id: 'sunset', nameZh: '日落', hour: 17.65 },
  { id: 'night', nameZh: '夜景', hour: 21.8 },
];

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDirection;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDirection = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunGlowColor;
  uniform vec3 uGroundColor;
  uniform float uNightFactor;
  uniform float uCloudStrength;
  uniform float uTime;

  varying vec3 vWorldDirection;

  // Fast 2D hash & smooth noise for subtle sunset clouds and starry night sky
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.05 + vec2(13.2, 7.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDirection);
    float y = dir.y;

    // Sky vertical gradient (Rayleigh-inspired horizon scatter)
    float horizonCurve = pow(1.0 - max(y, 0.0), 2.8);
    vec3 sky = mix(uZenithColor, uHorizonColor, horizonCurve);

    // Below horizon: subtle coastal reflection tint
    if (y < 0.0) {
      sky = mix(uHorizonColor, uGroundColor, smoothstep(0.0, -0.22, y));
    }

    // Mie forward scattering solar aura + crisp sun disk
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float sunHaloBroad = pow(sunDot, 5.0) * 0.42;
    float sunHaloTight = pow(sunDot, 48.0) * 0.85;
    float sunDisk = smoothstep(0.9985, 0.9996, sunDot) * 4.5;
    float sunVisibility = smoothstep(-0.04, 0.06, uSunDir.y);

    sky += uSunGlowColor * (sunHaloBroad + sunHaloTight) * sunVisibility;
    sky += mix(uSunGlowColor, vec3(1.0, 0.98, 0.92), 0.65) * sunDisk * sunVisibility;

    // High-altitude wispy clouds tinted by sunset or moonlight
    if (y > 0.03) {
      vec2 cloudUV = dir.xz / (y + 0.18) * 1.45 + vec2(uTime * 0.008, uTime * 0.004);
      float c = fbm(cloudUV);
      float cloudMask = smoothstep(0.46, 0.78, c) * smoothstep(0.03, 0.25, y) * smoothstep(0.92, 0.3, y);
      vec3 cloudBase = mix(vec3(0.96, 0.97, 1.0), uSunGlowColor * 1.15, clamp(pow(sunDot, 2.0) * 0.8 + (1.0 - sunVisibility * 0.4) * 0.3, 0.0, 1.0));
      cloudBase = mix(cloudBase, vec3(0.14, 0.18, 0.28), uNightFactor * 0.85);
      sky = mix(sky, cloudBase, cloudMask * uCloudStrength * 0.62);
    }

    // Twinkling stars & faint moon glow at night
    if (uNightFactor > 0.05 && y > 0.06) {
      vec2 starGrid = floor(dir.xz / (y + 0.35) * 190.0);
      float starRand = hash(starGrid);
      if (starRand > 0.992) {
        float twinkle = 0.65 + 0.35 * sin(uTime * 2.5 + starRand * 100.0);
        float starFade = smoothstep(0.06, 0.35, y) * uNightFactor;
        sky += vec3(0.88, 0.94, 1.0) * (starRand - 0.992) * 150.0 * twinkle * starFade;
      }
      // Moon glow opposite the sun
      vec3 moonDir = normalize(vec3(-uSunDir.x, abs(uSunDir.y) + 0.28, -uSunDir.z));
      float moonDot = max(dot(dir, moonDir), 0.0);
      sky += vec3(0.42, 0.56, 0.82) * pow(moonDot, 28.0) * 0.45 * uNightFactor;
      sky += vec3(0.92, 0.96, 1.0) * smoothstep(0.9991, 0.9997, moonDot) * 2.4 * uNightFactor;
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

export class SkyAtmosphere {
  readonly skyMesh: THREE.Mesh;
  readonly sunLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly ambientLight: THREE.AmbientLight;
  readonly sunDirection = new THREE.Vector3(-0.8, 0.16, 0.56).normalize();

  private readonly uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uZenithColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uSunGlowColor: { value: THREE.Color };
    uGroundColor: { value: THREE.Color };
    uNightFactor: { value: number };
    uCloudStrength: { value: number };
    uTime: { value: number };
  };

  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly envScene: THREE.Scene;
  private readonly envSkyMesh: THREE.Mesh;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private lastEnvHour = -999;

  timeHours = 17.65; // Golden Hour sunset default
  autoCycle = false;
  nightFactor = 0; // 0 = day, 1 = deep night
  sunColor = new THREE.Color('#ffaa5e');
  fogColor = new THREE.Color('#e89968');

  constructor(private readonly scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.uniforms = {
      uSunDir: { value: this.sunDirection.clone() },
      uZenithColor: { value: new THREE.Color('#1d4478') },
      uHorizonColor: { value: new THREE.Color('#f48b4b') },
      uSunGlowColor: { value: new THREE.Color('#ff9d42') },
      uGroundColor: { value: new THREE.Color('#1d2a3d') },
      uNightFactor: { value: 0 },
      uCloudStrength: { value: 0.75 },
      uTime: { value: 0 },
    };

    const skyGeo = new THREE.SphereGeometry(2800, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.renderOrder = -10;
    this.scene.add(this.skyMesh);

    // Offscreen sky scene for crisp PMREM dynamic environment reflections
    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.envScene = new THREE.Scene();
    this.envSkyMesh = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 16), skyMat);
    this.envScene.add(this.envSkyMesh);

    // Primary Sun / Moon directional light with crisp shadow frustum following the car
    this.sunLight = new THREE.DirectionalLight('#ffb470', 2.8);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 360;
    const d = 115;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight('#88b8e8', '#3c342e', 0.85);
    this.scene.add(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight('#405070', 0.2);
    this.scene.add(this.ambientLight);

    this.scene.fog = new THREE.FogExp2('#e49664', 0.00062);

    this.applyTime(this.timeHours, true);
  }

  setTime(hours: number, forceEnvUpdate = false): void {
    this.timeHours = ((hours % 24) + 24) % 24;
    this.applyTime(this.timeHours, forceEnvUpdate);
  }

  setPreset(presetId: TimePresetId): void {
    const found = TIME_PRESETS.find((p) => p.id === presetId);
    if (found) {
      this.setTime(found.hour, true);
    }
  }

  update(dt: number, focusPos: THREE.Vector3): void {
    this.uniforms.uTime.value += dt;

    if (this.autoCycle) {
      // Complete 24h cycle in ~2.5 minutes for a soothing cruising timelapse
      this.timeHours = (this.timeHours + dt * 0.16) % 24;
      this.applyTime(this.timeHours, false);
    }

    // Keep sky dome centered on camera/car and shadow frustum tightly framed around car
    this.skyMesh.position.set(focusPos.x, 0, focusPos.z);

    // Move sun directional shadow camera smoothly with player (quantized slightly to avoid shadow shimmer)
    const snapX = Math.round(focusPos.x / 2) * 2;
    const snapZ = Math.round(focusPos.z / 2) * 2;
    const lightDir =
      this.nightFactor > 0.72
        ? new THREE.Vector3(-this.sunDirection.x, 0.55, -this.sunDirection.z).normalize()
        : this.sunDirection;

    this.sunLight.target.position.set(snapX, focusPos.y, snapZ);
    this.sunLight.position.set(
      snapX + lightDir.x * 165,
      focusPos.y + Math.max(lightDir.y, 0.12) * 165,
      snapZ + lightDir.z * 165
    );
  }

  private applyTime(h: number, forceEnv: boolean): void {
    // Sun path: rises East-Southeast (~6:00), peaks South-Overhead (12:00), sets West-Southwest (~18:15)
    // Angle theta = 0 at 6:00, PI/2 at 12:00, PI at 18:00
    const sunProgress = ((h - 6.0) / 12.2) * Math.PI;
    const elevation = Math.sin(sunProgress) * 1.05; // radians max ~60 deg
    // Azimuth sweeps from East (+X, slight +Z) across South (+Z) to West-Southwest (-X, +Z) for gorgeous bay sunsets!
    const azimuth = -0.25 + ((h - 6.0) / 12.2) * Math.PI * 1.12;

    const cosEl = Math.cos(elevation);
    this.sunDirection.set(
      Math.cos(azimuth) * cosEl,
      Math.sin(elevation),
      Math.sin(azimuth) * cosEl * 0.75 + 0.25 * cosEl
    ).normalize();

    this.uniforms.uSunDir.value.copy(this.sunDirection);

    // Compute smooth blending weights for Dawn, Day, Sunset, Night
    const sunY = this.sunDirection.y;
    const night = 1 - THREE.MathUtils.smoothstep(sunY, -0.14, 0.14);
    this.nightFactor = night;

    // Golden-hour intensity peaks when sunY is around 0.02..0.24
    const golden =
      THREE.MathUtils.smoothstep(sunY, -0.1, 0.06) *
      (1 - THREE.MathUtils.smoothstep(sunY, 0.18, 0.45));
    const isMorning = h < 12;

    // Sky palette keyframes
    const zenithDay = new THREE.Color('#1958a8');
    const zenithGolden = isMorning ? new THREE.Color('#354f85') : new THREE.Color('#1c2d5e');
    const zenithNight = new THREE.Color('#040814');

    const horizonDay = new THREE.Color('#9cd4f5');
    const horizonGolden = isMorning ? new THREE.Color('#f7b18e') : new THREE.Color('#f57e3d');
    const horizonNight = new THREE.Color('#0c172e');

    const glowDay = new THREE.Color('#fff5dc');
    const glowGolden = isMorning ? new THREE.Color('#ffc485') : new THREE.Color('#ff8c33');
    const glowNight = new THREE.Color('#405d99');

    const zenith = zenithDay.clone().lerp(zenithGolden, golden).lerp(zenithNight, night);
    const horizon = horizonDay.clone().lerp(horizonGolden, golden).lerp(horizonNight, night);
    const glow = glowDay.clone().lerp(glowGolden, golden).lerp(glowNight, night);
    const ground = new THREE.Color('#2a3f57').lerp(new THREE.Color('#060b16'), night);

    this.uniforms.uZenithColor.value.copy(zenith);
    this.uniforms.uHorizonColor.value.copy(horizon);
    this.uniforms.uSunGlowColor.value.copy(glow);
    this.uniforms.uGroundColor.value.copy(ground);
    this.uniforms.uNightFactor.value = night;
    this.uniforms.uCloudStrength.value = isMorning ? 0.65 : 0.82;

    // Directional Sun/Moon light colors and intensity
    const sunDayCol = new THREE.Color('#fff9ee');
    const sunGoldCol = isMorning ? new THREE.Color('#ffc78f') : new THREE.Color('#ff9447');
    const moonCol = new THREE.Color('#7ca3e0');

    this.sunColor.copy(sunDayCol).lerp(sunGoldCol, golden).lerp(moonCol, night);
    this.sunLight.color.copy(this.sunColor);

    const dayIntensity = THREE.MathUtils.lerp(2.75, 3.3, golden * 0.5);
    const nightIntensity = 0.55;
    this.sunLight.intensity = THREE.MathUtils.lerp(dayIntensity, nightIntensity, night);

    // Hemisphere ambient lighting
    this.hemiLight.color.copy(zenith).lerp(horizon, 0.45);
    this.hemiLight.groundColor
      .set('#4c4740')
      .lerp(new THREE.Color('#47332b'), golden)
      .lerp(new THREE.Color('#131926'), night);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.95, 0.34, night);

    this.ambientLight.color.copy(horizon);
    this.ambientLight.intensity = THREE.MathUtils.lerp(0.18, 0.26, night);

    // Exponential atmospheric mist (slightly thicker in dawn mist & sunset golden haze)
    this.fogColor.copy(horizon).lerp(zenith, 0.18);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(this.fogColor);
    const dawnMist = isMorning ? golden * 0.00038 : 0;
    const sunsetHaze = !isMorning ? golden * 0.00018 : 0;
    fog.density = 0.00046 + dawnMist + sunsetHaze + night * 0.00024;

    // Regenerate PMREM cubemap for realistic metallic clearcoat & skyscraper glass reflections
    if (forceEnv || Math.abs(h - this.lastEnvHour) >= 0.14) {
      this.lastEnvHour = h;
      const nextRT = this.pmremGenerator.fromScene(this.envScene, 0.02);
      if (this.envRT) {
        this.envRT.dispose();
      }
      this.envRT = nextRT;
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = THREE.MathUtils.lerp(1.15, 0.65, night);
    }
  }
}
