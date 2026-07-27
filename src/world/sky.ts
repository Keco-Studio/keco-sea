import * as THREE from 'three';
import { seaState } from './waves';

export interface WeatherPreset {
  name: string;
  /** direction *towards* the sun */
  sun: THREE.Vector3;
  sunCol: THREE.Color;
  zenith: THREE.Color;
  horizon: THREE.Color;
  fog: THREE.Color;
  fogDensity: number;
  ambient: THREE.Color;
  ambientI: number;
  sunI: number;
  cloud: number;
  cloudCol: THREE.Color;
  /** wave amplitude multiplier */
  sea: number;
  rain: number;
  stars: number;
}

const P = (
  name: string,
  sun: [number, number, number],
  sunCol: string,
  zenith: string,
  horizon: string,
  fog: string,
  fogDensity: number,
  ambient: string,
  ambientI: number,
  sunI: number,
  cloud: number,
  cloudCol: string,
  sea: number,
  rain: number,
  stars: number,
): WeatherPreset => ({
  name,
  sun: new THREE.Vector3(...sun).normalize(),
  sunCol: new THREE.Color(sunCol),
  zenith: new THREE.Color(zenith),
  horizon: new THREE.Color(horizon),
  fog: new THREE.Color(fog),
  fogDensity,
  ambient: new THREE.Color(ambient),
  ambientI,
  sunI,
  cloud,
  cloudCol: new THREE.Color(cloudCol),
  sea,
  rain,
  stars,
});

export const WEATHER: WeatherPreset[] = [
  P('Fair winds', [0.35, 0.62, -0.7], '#fff3d6', '#1f6bb8', '#bcd9e8', '#a9cbdc', 0.0009, '#8fb6d8', 0.75, 2.6, 0.35, '#ffffff', 0.85, 0, 0),
  P('Golden hour', [0.72, 0.22, -0.66], '#ffbe6a', '#1d5a9c', '#e8b578', '#d3a578', 0.0012, '#c08a5a', 0.7, 3.0, 0.5, '#ffd7a8', 1.0, 0, 0),
  P('Squall', [0.3, 0.35, -0.88], '#9fb0bd', '#26333e', '#5d6c77', '#4b565e', 0.0032, '#5f7180', 0.62, 0.9, 0.95, '#7d8a94', 1.55, 1, 0),
  P('Moonlight', [-0.4, 0.5, -0.76], '#b9cbe8', '#03091a', '#16253c', '#0f1a2b', 0.0021, '#3b4f76', 0.5, 0.8, 0.4, '#8ea3c4', 1.1, 0, 1),
  P('Blood sunset', [0.85, 0.11, -0.52], '#ff8a4a', '#33244e', '#f08a4e', '#c9663f', 0.0018, '#a05a6a', 0.66, 2.4, 0.62, '#ffb08a', 1.15, 0, 0.25),
];

/** Sky dome, sun/moon light rig, cloud layer, rain, and the weather crossfade. */
export class Sky {
  readonly dome: THREE.Mesh;
  readonly sunLight: THREE.DirectionalLight;
  readonly ambient: THREE.HemisphereLight;
  readonly current: WeatherPreset;

  private readonly mat: THREE.ShaderMaterial;
  private from: WeatherPreset;
  private to: WeatherPreset;
  private blend = 1;
  private rain: THREE.Points;
  private rainGeo: THREE.BufferGeometry;
  private rainMat: THREE.PointsMaterial;
  private rainCount = 2600;

  constructor(scene: THREE.Scene, start = 1) {
    this.from = WEATHER[start];
    this.to = WEATHER[start];
    this.current = P('live', [0, 1, 0], '#fff', '#fff', '#fff', '#fff', 0.002, '#fff', 1, 1, 0.5, '#fff', 1, 0, 0);
    this.applyBlend(0);

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSun: { value: new THREE.Vector3() },
        uSunCol: { value: new THREE.Color() },
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uCloud: { value: 0.4 },
        uCloudCol: { value: new THREE.Color() },
        uStars: { value: 0 },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.dome = new THREE.Mesh(new THREE.SphereGeometry(4200, 48, 32), this.mat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1;
    scene.add(this.dome);

    this.sunLight = new THREE.DirectionalLight(0xffffff, 2.5);
    this.sunLight.castShadow = false;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.ambient = new THREE.HemisphereLight(0xffffff, 0x18404f, 0.8);
    scene.add(this.ambient);

    // --- rain
    this.rainGeo = new THREE.BufferGeometry();
    const pos = new Float32Array(this.rainCount * 3);
    for (let i = 0; i < this.rainCount; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 260;
      pos[i * 3 + 1] = Math.random() * 90;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 260;
    }
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.rainMat = new THREE.PointsMaterial({
      color: 0xbcd6e4,
      size: 0.5,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      sizeAttenuation: true,
      fog: false,
    });
    this.rain = new THREE.Points(this.rainGeo, this.rainMat);
    this.rain.frustumCulled = false;
    scene.add(this.rain);
  }

  /** Begin a crossfade to another weather state. */
  transitionTo(idx: number, seconds = 14): void {
    this.from = cloneLive(this.current);
    this.to = WEATHER[idx % WEATHER.length];
    this.blend = 0;
    this.fadeRate = 1 / seconds;
  }
  private fadeRate = 1;

  get weatherName(): string {
    return this.blend > 0.5 ? this.to.name : this.from.name;
  }

  private applyBlend(t: number): void {
    const a = this.from;
    const b = this.to;
    const c = this.current;
    c.sun.copy(a.sun).lerp(b.sun, t).normalize();
    c.sunCol.copy(a.sunCol).lerp(b.sunCol, t);
    c.zenith.copy(a.zenith).lerp(b.zenith, t);
    c.horizon.copy(a.horizon).lerp(b.horizon, t);
    c.fog.copy(a.fog).lerp(b.fog, t);
    c.ambient.copy(a.ambient).lerp(b.ambient, t);
    c.fogDensity = a.fogDensity + (b.fogDensity - a.fogDensity) * t;
    c.ambientI = a.ambientI + (b.ambientI - a.ambientI) * t;
    c.sunI = a.sunI + (b.sunI - a.sunI) * t;
    c.cloud = a.cloud + (b.cloud - a.cloud) * t;
    c.cloudCol.copy(a.cloudCol).lerp(b.cloudCol, t);
    c.sea = a.sea + (b.sea - a.sea) * t;
    c.rain = a.rain + (b.rain - a.rain) * t;
    c.stars = a.stars + (b.stars - a.stars) * t;
  }

  update(dt: number, time: number, camera: THREE.Camera, scene: THREE.Scene): void {
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt * this.fadeRate);
      this.applyBlend(smootherstep(this.blend));
    }
    const c = this.current;

    const camPos = camera.getWorldPosition(new THREE.Vector3());
    this.dome.position.copy(camPos);

    this.mat.uniforms.uTime.value = time;
    (this.mat.uniforms.uSun.value as THREE.Vector3).copy(c.sun);
    (this.mat.uniforms.uSunCol.value as THREE.Color).copy(c.sunCol);
    (this.mat.uniforms.uZenith.value as THREE.Color).copy(c.zenith);
    (this.mat.uniforms.uHorizon.value as THREE.Color).copy(c.horizon);
    (this.mat.uniforms.uCloudCol.value as THREE.Color).copy(c.cloudCol);
    this.mat.uniforms.uCloud.value = c.cloud;
    this.mat.uniforms.uStars.value = c.stars;

    this.sunLight.position.copy(camPos).addScaledVector(c.sun, 500);
    this.sunLight.target.position.copy(camPos);
    this.sunLight.color.copy(c.sunCol);
    this.sunLight.intensity = c.sunI;
    this.ambient.color.copy(c.ambient);
    this.ambient.intensity = c.ambientI;

    const fog = scene.fog as THREE.FogExp2;
    fog.color.copy(c.fog);
    fog.density = c.fogDensity;
    scene.background = null;

    seaState.target = c.sea;

    // rain follows the camera; particles fall and wrap
    this.rainMat.opacity = c.rain * 0.55;
    this.rain.visible = c.rain > 0.02;
    if (this.rain.visible) {
      this.rain.position.set(camPos.x, 0, camPos.z);
      const p = this.rainGeo.attributes.position as THREE.BufferAttribute;
      const arr = p.array as Float32Array;
      for (let i = 0; i < this.rainCount; i++) {
        arr[i * 3 + 1] -= dt * (55 + (i % 17) * 2);
        arr[i * 3] += dt * 9;
        if (arr[i * 3 + 1] < -2) {
          arr[i * 3 + 1] = 90;
          arr[i * 3] = (Math.random() - 0.5) * 260;
          arr[i * 3 + 2] = (Math.random() - 0.5) * 260;
        }
      }
      p.needsUpdate = true;
    }
  }
}

function cloneLive(p: WeatherPreset): WeatherPreset {
  return {
    name: p.name,
    sun: p.sun.clone(),
    sunCol: p.sunCol.clone(),
    zenith: p.zenith.clone(),
    horizon: p.horizon.clone(),
    fog: p.fog.clone(),
    fogDensity: p.fogDensity,
    ambient: p.ambient.clone(),
    ambientI: p.ambientI,
    sunI: p.sunI,
    cloud: p.cloud,
    cloudCol: p.cloudCol.clone(),
    sea: p.sea,
    rain: p.rain,
    stars: p.stars,
  };
}

const smootherstep = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec3 uSun;
uniform vec3 uSunCol;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uCloudCol;
uniform float uCloud;
uniform float uStars;
varying vec3 vDir;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0,0.0)), f.x),
             mix(hash(i + vec2(0.0,1.0)), hash(i + vec2(1.0,1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.55;
  for (int i = 0; i < 5; i++) { v += a * vnoise(p); p = p * 2.07 + 13.7; a *= 0.5; }
  return v;
}

void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, -0.2, 1.0);

  // vertical gradient, tighter near the horizon
  vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.62));

  float sd = max(dot(d, normalize(uSun)), 0.0);

  // stars, only where the sky is dark
  if (uStars > 0.01 && d.y > -0.02) {
    vec2 sp = d.xz / (d.y + 0.35) * 34.0;
    float s = hash(floor(sp * 3.0));
    float tw = step(0.9955, hash(floor(sp))) * (0.6 + 0.4 * sin(uTime * 2.3 + s * 40.0));
    col += vec3(0.85, 0.9, 1.0) * tw * uStars * smoothstep(0.0, 0.35, d.y);
  }

  // atmospheric glow around the sun
  col += uSunCol * pow(sd, 7.0) * 0.42;
  col += uSunCol * pow(sd, 1.6) * 0.09;

  // the disc itself
  float disc = smoothstep(0.99845, 0.99915, sd);
  col = mix(col, uSunCol * 1.9, disc);

  // clouds: drifting fbm projected onto a dome plane
  if (d.y > -0.03) {
    vec2 cp = d.xz / (d.y + 0.22);
    vec2 drift = vec2(uTime * 0.0055, uTime * 0.0022);
    float n = fbm(cp * 0.55 + drift);
    float n2 = fbm(cp * 1.35 - drift * 1.7);
    float mask = smoothstep(0.52 - uCloud * 0.4, 0.86 - uCloud * 0.3, n * 0.78 + n2 * 0.36);
    mask *= smoothstep(-0.02, 0.09, d.y);
    // lit rim on the sun side
    float lit = clamp(dot(normalize(vec3(cp.x, 1.0, cp.y)), normalize(uSun)) * 0.5 + 0.6, 0.0, 1.4);
    vec3 cc = uCloudCol * mix(0.45, 1.25, lit) + uSunCol * pow(sd, 4.0) * 0.35;
    col = mix(col, cc, clamp(mask, 0.0, 1.0) * 0.93);
  }

  // haze band right at the waterline
  col = mix(col, uHorizon, smoothstep(0.05, -0.04, d.y));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
