import * as THREE from 'three';
import { SkyAtmosphere } from './SkyAtmosphere';

const OCEAN_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorldPos;
  varying float vWaveHeight;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    // Gentle coastal swells (subtle amplitude so shoreline stays clean)
    float w1 = sin(worldPos.x * 0.032 + uTime * 1.15) * 0.16;
    float w2 = cos(worldPos.z * 0.041 - uTime * 0.92 + worldPos.x * 0.015) * 0.12;
    float w3 = sin((worldPos.x - worldPos.z) * 0.075 + uTime * 1.65) * 0.05;
    float h = w1 + w2 + w3;
    worldPos.y += h;
    vWaveHeight = h;
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const OCEAN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyHorizon;
  uniform vec3 uSkyZenith;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uNightFactor;

  varying vec3 vWorldPos;
  varying float vWaveHeight;

  // Multi-octave procedural ripple normal
  vec3 computeWaveNormal(vec2 p, float t) {
    float eps = 0.25;
    float h0 =
      sin(p.x * 0.11 + t * 1.55) * cos(p.y * 0.09 - t * 1.12) * 0.22 +
      sin(p.x * 0.27 - p.y * 0.23 + t * 2.15) * 0.11 +
      cos(p.x * 0.53 + p.y * 0.48 - t * 2.8) * 0.05 +
      sin(p.x * 1.15 - p.y * 0.95 + t * 3.4) * 0.025;

    float hx =
      sin((p.x + eps) * 0.11 + t * 1.55) * cos(p.y * 0.09 - t * 1.12) * 0.22 +
      sin((p.x + eps) * 0.27 - p.y * 0.23 + t * 2.15) * 0.11 +
      cos((p.x + eps) * 0.53 + p.y * 0.48 - t * 2.8) * 0.05 +
      sin((p.x + eps) * 1.15 - p.y * 0.95 + t * 3.4) * 0.025;

    float hz =
      sin(p.x * 0.11 + t * 1.55) * cos((p.y + eps) * 0.09 - t * 1.12) * 0.22 +
      sin(p.x * 0.27 - (p.y + eps) * 0.23 + t * 2.15) * 0.11 +
      cos(p.x * 0.53 + (p.y + eps) * 0.48 - t * 2.8) * 0.05 +
      sin(p.x * 1.15 - (p.y + eps) * 0.95 + t * 3.4) * 0.025;

    return normalize(vec3((h0 - hx) / eps * 0.85, 1.0, (h0 - hz) / eps * 0.85));
  }

  void main() {
    vec3 viewVec = cameraPosition - vWorldPos;
    float dist = length(viewVec);
    vec3 V = viewVec / max(dist, 0.001);

    // Distance fade on high-frequency ripples to avoid distant aliasing
    float rippleFade = 1.0 - smoothstep(140.0, 950.0, dist);
    vec3 N = normalize(mix(vec3(0.0, 1.0, 0.0), computeWaveNormal(vWorldPos.xz, uTime), 0.35 + 0.65 * rippleFade));

    // Schlick Fresnel reflection
    float NdotV = max(dot(N, V), 0.001);
    float fresnel = 0.04 + 0.96 * pow(1.0 - NdotV, 4.2);

    // Deep sapphire ocean to shallow coastal turquoise
    vec3 deepColor = mix(vec3(0.015, 0.09, 0.19), vec3(0.008, 0.022, 0.055), uNightFactor);
    vec3 shallowColor = mix(vec3(0.04, 0.34, 0.42), vec3(0.02, 0.06, 0.12), uNightFactor);
    float shoreProximity = smoothstep(240.0, 118.0, vWorldPos.z) * smoothstep(-400.0, -250.0, vWorldPos.x) * smoothstep(320.0, 190.0, vWorldPos.x);
    vec3 waterBody = mix(deepColor, shallowColor, clamp(shoreProximity * 0.72 + (vWaveHeight + 0.3) * 0.2, 0.0, 1.0));

    // Reflected sky gradient
    vec3 R = reflect(-V, N);
    float reflElev = clamp(R.y, 0.0, 1.0);
    vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(reflElev, 0.55));

    vec3 color = mix(waterBody, skyRefl, clamp(fresnel * 0.88 + 0.08, 0.0, 0.95));

    // Golden-hour / midday glittering solar specular path across ripples
    vec3 L = normalize(uSunDir);
    vec3 H = normalize(L + V);
    float sunVis = smoothstep(-0.04, 0.08, L.y);
    float specTight = pow(max(dot(N, H), 0.0), 220.0) * 3.8;
    float specBroad = pow(max(dot(N, H), 0.0), 28.0) * 0.42;
    color += uSunColor * (specTight + specBroad) * sunVis;

    // Subtle moonlight & city skyline warm reflection glow at night
    if (uNightFactor > 0.05) {
      vec3 moonL = normalize(vec3(-L.x, abs(L.y) + 0.3, -L.z));
      vec3 moonH = normalize(moonL + V);
      float moonSpec = pow(max(dot(N, moonH), 0.0), 95.0) * 0.95 * uNightFactor;
      color += vec3(0.55, 0.72, 1.0) * moonSpec;

      // Warm golden shimmer from city lights near coast
      float cityGlow = exp(-pow((vWorldPos.x + 40.0) / 260.0, 2.0)) * smoothstep(360.0, 115.0, vWorldPos.z);
      color += vec3(0.45, 0.28, 0.12) * cityGlow * (0.25 + 0.75 * abs(N.x)) * uNightFactor * 0.45;
    }

    // Subtle shoreline white foam line along mainland beach & island cove
    float beachLine = abs(vWorldPos.z - (132.0 + sin(vWorldPos.x * 0.015) * 6.0));
    float islandDist = length(vWorldPos.xz - vec2(160.0, 590.0));
    float foamMask = (1.0 - smoothstep(0.0, 6.5, beachLine)) * step(-350.0, vWorldPos.x) * step(vWorldPos.x, 235.0);
    foamMask = max(foamMask, 1.0 - smoothstep(0.0, 5.5, abs(islandDist - 129.0)));
    float foamAnim = smoothstep(0.25, 0.85, sin(vWorldPos.x * 0.14 + uTime * 2.2) * 0.5 + 0.5);
    color = mix(color, mix(vec3(0.92, 0.96, 0.98), uSkyHorizon, 0.35), foamMask * foamAnim * 0.48);

    // Exponential fog matching Three.js FogExp2
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, 1.0);
  }
`;

export class OceanSystem {
  readonly mesh: THREE.Mesh;
  private readonly uniforms: {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSkyHorizon: { value: THREE.Color };
    uSkyZenith: { value: THREE.Color };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
    uNightFactor: { value: number };
  };

  constructor(scene: THREE.Scene) {
    this.uniforms = {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-0.8, 0.15, 0.55) },
      uSunColor: { value: new THREE.Color('#ff9d47') },
      uSkyHorizon: { value: new THREE.Color('#f48b4b') },
      uSkyZenith: { value: new THREE.Color('#1d4478') },
      uFogColor: { value: new THREE.Color('#e49664') },
      uFogDensity: { value: 0.00055 },
      uNightFactor: { value: 0 },
    };

    const geo = new THREE.PlaneGeometry(5200, 5200, 140, 140);
    geo.rotateX(-Math.PI / 2);

    const mat = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERTEX_SHADER,
      fragmentShader: OCEAN_FRAGMENT_SHADER,
      uniforms: this.uniforms,
      fog: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.position.y = 0.0;
    this.mesh.receiveShadow = false;
    scene.add(this.mesh);
  }

  update(dt: number, sky: SkyAtmosphere): void {
    this.uniforms.uTime.value += dt;
    this.uniforms.uSunDir.value.copy(sky.sunDirection);
    this.uniforms.uSunColor.value.copy(sky.sunColor);
    const skyMat = sky.skyMesh.material as THREE.ShaderMaterial;
    this.uniforms.uSkyHorizon.value.copy(skyMat.uniforms.uHorizonColor.value);
    this.uniforms.uSkyZenith.value.copy(skyMat.uniforms.uZenithColor.value);
    const fog = (this.mesh.parent as THREE.Scene)?.fog as THREE.FogExp2 | null;
    if (fog) {
      this.uniforms.uFogColor.value.copy(fog.color);
      this.uniforms.uFogDensity.value = fog.density;
    }
    this.uniforms.uNightFactor.value = sky.nightFactor;
  }
}
