import * as THREE from 'three';
import { waveGLSL, seaState } from './waves';

export const MAX_ISLES = 12;

/**
 * The sea.
 *
 * A single large grid that is re-centred on the camera every frame, snapped to
 * the grid pitch so vertices never crawl. Displacement happens in world space,
 * so the recentre is invisible.
 */
export class Ocean {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  private readonly pitch: number;

  constructor(size = 1900, segments = 384) {
    this.pitch = size / segments;

    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uAmp: { value: 1 },
        uCam: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0.4, 0.55, -0.7).normalize() },
        uSunCol: { value: new THREE.Color('#fff0cf') },
        uSkyCol: { value: new THREE.Color('#8fb9d4') },
        uHorizon: { value: new THREE.Color('#bcd4dd') },
        uDeep: { value: new THREE.Color('#062a3c') },
        uMid: { value: new THREE.Color('#0e6f86') },
        uShallow: { value: new THREE.Color('#38c2b4') },
        uSand: { value: new THREE.Color('#8fd8c8') },
        uFogCol: { value: new THREE.Color('#bcd4dd') },
        uFogDensity: { value: 0.0016 },
        uIsleCount: { value: 0 },
        uIsles: {
          value: Array.from({ length: MAX_ISLES }, () => new THREE.Vector4(0, 0, -1, 1)),
        },
      },
      vertexShader: OCEAN_VERT,
      fragmentShader: OCEAN_FRAG,
      side: THREE.FrontSide,
    });

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 0;
    this.mesh.receiveShadow = false;
  }

  /** Islands make the water above their skirt go turquoise. */
  setIslands(list: { x: number; z: number; radius: number; beach: number }[]): void {
    const arr = this.mat.uniforms.uIsles.value as THREE.Vector4[];
    const n = Math.min(list.length, MAX_ISLES);
    for (let i = 0; i < n; i++) {
      arr[i].set(list[i].x, list[i].z, list[i].radius, list[i].beach);
    }
    this.mat.uniforms.uIsleCount.value = n;
  }

  setSun(dir: THREE.Vector3, col: THREE.Color): void {
    (this.mat.uniforms.uSunDir.value as THREE.Vector3).copy(dir).normalize();
    (this.mat.uniforms.uSunCol.value as THREE.Color).copy(col);
  }

  setFog(col: THREE.Color, density: number): void {
    (this.mat.uniforms.uFogCol.value as THREE.Color).copy(col);
    (this.mat.uniforms.uHorizon.value as THREE.Color).copy(col);
    this.mat.uniforms.uFogDensity.value = density;
  }

  update(time: number, camera: THREE.Camera): void {
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uAmp.value = seaState.amp;
    camera.getWorldPosition(this.mat.uniforms.uCam.value as THREE.Vector3);
    const c = this.mat.uniforms.uCam.value as THREE.Vector3;
    // Snap to the grid pitch: sub-cell motion would make vertices shimmer.
    this.mesh.position.x = Math.round(c.x / this.pitch) * this.pitch;
    this.mesh.position.z = Math.round(c.z / this.pitch) * this.pitch;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

const OCEAN_VERT = /* glsl */ `
uniform float uTime;
uniform float uAmp;

varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;

${waveGLSL()}

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec2 p = wp.xz;

  // Cheap LOD: flatten the short waves far away so the horizon stops sparkling.
  float dist = length(p - cameraPosition.xz);
  float lod = 1.0 - smoothstep(280.0, 900.0, dist);
  float amp = uAmp * mix(0.55, 1.0, lod);

  vec3 c = gerstnerDisplace(p, uTime, amp);

  // Normal from two neighbours of the displaced surface.
  float e = 1.6;
  vec3 dx = gerstnerDisplace(p + vec2(e, 0.0), uTime, amp);
  vec3 dz = gerstnerDisplace(p + vec2(0.0, e), uTime, amp);
  vec3 n = normalize(cross(dz - c, dx - c));
  if (n.y < 0.0) n = -n;

  vWorld = c;
  vNormal = n;
  // Crests sit high and are pinched — both show up as foam.
  vCrest = clamp(c.y / max(amp * 3.6, 0.001), -1.0, 1.0);

  gl_Position = projectionMatrix * viewMatrix * vec4(c, 1.0);
}
`;

const OCEAN_FRAG = /* glsl */ `
precision highp float;

uniform vec3 uCam;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uHorizon;
uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uShallow;
uniform vec3 uSand;
uniform vec3 uFogCol;
uniform float uFogDensity;
uniform float uTime;
uniform int uIsleCount;
uniform vec4 uIsles[${MAX_ISLES}];

varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return v;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCam - vWorld);
  vec3 L = normalize(uSunDir);

  // ---- depth: 0 = abyss, 1 = ankle-deep on the beach
  float shore = 0.0;
  for (int i = 0; i < ${MAX_ISLES}; i++) {
    if (i >= uIsleCount) break;
    vec4 isle = uIsles[i];
    float d = distance(vWorld.xz, isle.xy);
    shore = max(shore, 1.0 - smoothstep(isle.z, isle.z + isle.w, d));
  }

  vec3 base = mix(uDeep, uMid, smoothstep(0.0, 0.35, shore));
  base = mix(base, uShallow, smoothstep(0.3, 0.75, shore));
  base = mix(base, uSand, smoothstep(0.78, 1.0, shore));

  // ---- sky reflection through a Schlick fresnel
  float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
  fres = mix(0.02, 1.0, fres);
  float up = clamp(reflect(-V, N).y, 0.0, 1.0);
  vec3 skyRefl = mix(uHorizon, uSkyCol, pow(up, 0.45));

  vec3 col = mix(base, skyRefl, fres * 0.82);

  // ---- sun glitter
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), 220.0);
  float glint = pow(max(dot(N, H), 0.0), 26.0) * 0.16;
  col += uSunCol * (spec * 2.6 + glint);

  // ---- back-lit crests: light scattering through the top of a wave
  float sss = pow(clamp(vCrest, 0.0, 1.0), 2.0) * clamp(dot(V, -L) * 0.5 + 0.5, 0.0, 1.0);
  col += vec3(0.05, 0.32, 0.28) * sss * 0.7;

  // ---- whitecaps
  float n = fbm(vWorld.xz * 0.13 + vec2(uTime * 0.05, uTime * -0.03));
  float caps = smoothstep(0.74, 1.02, vCrest * (0.5 + 0.8 * n));
  // ---- surf: animated bands that ring every island
  float surf = 0.0;
  for (int i = 0; i < ${MAX_ISLES}; i++) {
    if (i >= uIsleCount) break;
    vec4 isle = uIsles[i];
    float d = distance(vWorld.xz, isle.xy);
    float band = 1.0 - smoothstep(isle.z * 0.86, isle.z + isle.w * 0.55, d);
    float roll = sin(d * 0.35 - uTime * 1.7 + fbm(vWorld.xz * 0.3) * 3.0) * 0.5 + 0.5;
    surf = max(surf, band * pow(roll, 2.2));
  }
  float foam = clamp(caps + surf * 0.9 + smoothstep(0.9, 1.0, shore) * 0.5, 0.0, 1.0);
  foam *= 0.35 + 0.65 * fbm(vWorld.xz * 0.55 + uTime * 0.12);
  col = mix(col, vec3(0.9, 0.96, 0.98), clamp(foam, 0.0, 1.0) * 0.78);

  // ---- fog, matched to THREE.FogExp2 so ships and sea meet at the horizon
  float d = distance(uCam, vWorld);
  float f = 1.0 - exp(-(uFogDensity * d) * (uFogDensity * d));
  col = mix(col, uFogCol, clamp(f, 0.0, 1.0));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
