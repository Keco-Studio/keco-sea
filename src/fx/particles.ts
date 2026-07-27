import * as THREE from 'three';

/**
 * One CPU-simulated particle pool, drawn as two Points batches — one alpha
 * blended (powder smoke, spray, foam) and one additive (muzzle flash, embers).
 */

const MAX = 4200;

interface P {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; total: number;
  size: number; grow: number;
  drag: number; grav: number;
  r: number; g: number; b: number;
  add: boolean;
  turb: number;
  /** peak opacity — smoke is thin and stacks, spray is not */
  av: number;
}

const VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (300.0 / max(-mv.z, 1.0));
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
precision mediump float;
uniform float uSoft;
uniform vec3 uFog;
uniform float uFogDensity;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  float a = pow(1.0 - r, uSoft) * vAlpha;
  gl_FragColor = vec4(vColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class Particles {
  private pool: P[] = [];
  private free: number[] = [];
  private geoA = new THREE.BufferGeometry();
  private geoB = new THREE.BufferGeometry();
  private posA = new Float32Array(MAX * 3);
  private posB = new Float32Array(MAX * 3);
  private colA = new Float32Array(MAX * 3);
  private colB = new Float32Array(MAX * 3);
  private sizeA = new Float32Array(MAX);
  private sizeB = new Float32Array(MAX);
  private alphaA = new Float32Array(MAX);
  private alphaB = new Float32Array(MAX);
  readonly points: THREE.Points[] = [];

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < MAX; i++) {
      this.pool.push({
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        life: 0, total: 1, size: 1, grow: 0, drag: 0, grav: 0,
        r: 1, g: 1, b: 1, add: false, turb: 0, av: 1,
      });
      this.free.push(i);
    }

    const mk = (
      geo: THREE.BufferGeometry,
      pos: Float32Array,
      col: Float32Array,
      size: Float32Array,
      alpha: Float32Array,
      blending: THREE.Blending,
      soft: number,
    ) => {
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
      geo.setDrawRange(0, 0);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uSoft: { value: soft }, uFog: { value: new THREE.Color() }, uFogDensity: { value: 0 } },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        blending,
      });
      const pts = new THREE.Points(geo, mat);
      pts.frustumCulled = false;
      pts.renderOrder = 5;
      scene.add(pts);
      return pts;
    };

    this.points.push(
      mk(this.geoA, this.posA, this.colA, this.sizeA, this.alphaA, THREE.NormalBlending, 2.3),
      mk(this.geoB, this.posB, this.colB, this.sizeB, this.alphaB, THREE.AdditiveBlending, 2.4),
    );
  }

  private take(): P | null {
    const i = this.free.pop();
    if (i === undefined) return null;
    return this.pool[i];
  }

  private emit(cfg: Partial<P>): void {
    const p = this.take();
    if (!p) return;
    p.av = 1;
    p.turb = 0;
    p.grow = 0;
    Object.assign(p, cfg);
    p.total = p.life;
  }

  // ------------------------------------------------------------ emitters

  /** Thick white powder smoke rolling away from the muzzle. */
  gunSmoke(pos: THREE.Vector3, dir: THREE.Vector3, scale = 1): void {
    for (let i = 0; i < 22; i++) {
      const s = 0.4 + Math.random() * 0.9;
      // the bank of smoke rolls outboard and hangs there
      const along = Math.random() * Math.random();
      this.emit({
        x: pos.x + dir.x * along * 9,
        y: pos.y + Math.random() * 1.6,
        z: pos.z + dir.z * along * 9,
        vx: dir.x * (7 + Math.random() * 19) + (Math.random() - 0.5) * 4,
        vy: 1.4 + Math.random() * 3.8,
        vz: dir.z * (7 + Math.random() * 19) + (Math.random() - 0.5) * 4,
        life: 3.0 + Math.random() * 3.4,
        size: (10 + Math.random() * 13) * scale,
        grow: 26 * scale, drag: 1.5, grav: 0.15, turb: 1.0,
        r: 0.94, g: 0.93, b: 0.9, add: false, av: 0.42,
      });
      if (i < 7) {
        // the flash, gone in a blink
        this.emit({
          x: pos.x, y: pos.y, z: pos.z,
          vx: dir.x * 30 * s, vy: 2 + Math.random() * 3, vz: dir.z * 30 * s,
          life: 0.1 + Math.random() * 0.14,
          size: (16 + Math.random() * 14) * scale,
          grow: 36, drag: 3, grav: 0, turb: 0,
          r: 1.0, g: 0.8, b: 0.36, add: true,
        });
      }
    }
  }

  /** Column of white water where a ball goes in. */
  splash(pos: THREE.Vector3, scale = 1): void {
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.4;
      this.emit({
        x: pos.x + Math.cos(a) * r, y: pos.y, z: pos.z + Math.sin(a) * r,
        vx: Math.cos(a) * (2 + Math.random() * 6) * scale,
        vy: (7 + Math.random() * 12) * scale,
        vz: Math.sin(a) * (2 + Math.random() * 6) * scale,
        life: 0.8 + Math.random() * 0.9,
        size: (2.6 + Math.random() * 3.4) * scale,
        grow: 2.4, drag: 0.5, grav: 20, turb: 0,
        r: 0.92, g: 0.97, b: 0.99, add: false, av: 0.9,
      });
    }
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      this.emit({
        x: pos.x, y: pos.y + 0.2, z: pos.z,
        vx: Math.cos(a) * (5 + Math.random() * 9) * scale,
        vy: 0.6 + Math.random() * 1.5,
        vz: Math.sin(a) * (5 + Math.random() * 9) * scale,
        life: 1.1 + Math.random(),
        size: (4 + Math.random() * 5) * scale,
        grow: 6, drag: 2.2, grav: 1.5, turb: 0.2,
        r: 0.88, g: 0.95, b: 0.97, add: false, av: 0.7,
      });
    }
  }

  /** Splinters, flame and smoke where a ball bites into a hull. */
  hullHit(pos: THREE.Vector3, normal: THREE.Vector3): void {
    for (let i = 0; i < 14; i++) {
      this.emit({
        x: pos.x, y: pos.y, z: pos.z,
        vx: normal.x * 6 + (Math.random() - 0.5) * 16,
        vy: 3 + Math.random() * 9,
        vz: normal.z * 6 + (Math.random() - 0.5) * 16,
        life: 0.7 + Math.random() * 0.8,
        size: 1.4 + Math.random() * 1.6,
        grow: 0, drag: 1.2, grav: 16, turb: 0,
        r: 0.55, g: 0.4, b: 0.24, add: false, av: 0.95,
      });
    }
    for (let i = 0; i < 8; i++) {
      this.emit({
        x: pos.x, y: pos.y, z: pos.z,
        vx: (Math.random() - 0.5) * 8, vy: 1 + Math.random() * 4, vz: (Math.random() - 0.5) * 8,
        life: 0.9 + Math.random() * 1.4,
        size: 4 + Math.random() * 5,
        grow: 9, drag: 1.5, grav: -0.6, turb: 0.6,
        r: 0.2, g: 0.19, b: 0.18, add: false, av: 0.5,
      });
    }
    for (let i = 0; i < 6; i++) {
      this.emit({
        x: pos.x, y: pos.y, z: pos.z,
        vx: (Math.random() - 0.5) * 12, vy: 2 + Math.random() * 6, vz: (Math.random() - 0.5) * 12,
        life: 0.25 + Math.random() * 0.3,
        size: 3 + Math.random() * 4,
        grow: 3, drag: 2, grav: 3, turb: 0,
        r: 1, g: 0.62, b: 0.22, add: true,
      });
    }
  }

  /** Magazine going up. */
  explosion(pos: THREE.Vector3, scale = 1): void {
    for (let i = 0; i < 46; i++) {
      const a = Math.random() * Math.PI * 2;
      const e = Math.random() * Math.PI * 0.5;
      const sp = (10 + Math.random() * 34) * scale;
      this.emit({
        x: pos.x, y: pos.y, z: pos.z,
        vx: Math.cos(a) * Math.cos(e) * sp, vy: Math.sin(e) * sp * 1.4, vz: Math.sin(a) * Math.cos(e) * sp,
        life: 0.4 + Math.random() * 0.8,
        size: (7 + Math.random() * 12) * scale,
        grow: 14, drag: 1.5, grav: 2, turb: 0.4,
        r: 1, g: 0.55 + Math.random() * 0.35, b: 0.16, add: true,
      });
    }
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * Math.PI * 2;
      this.emit({
        x: pos.x, y: pos.y, z: pos.z,
        vx: Math.cos(a) * (3 + Math.random() * 12) * scale,
        vy: 3 + Math.random() * 12,
        vz: Math.sin(a) * (3 + Math.random() * 12) * scale,
        life: 2.5 + Math.random() * 3,
        size: (10 + Math.random() * 16) * scale,
        grow: 20, drag: 1.1, grav: -0.7, turb: 1.1,
        r: 0.16, g: 0.15, b: 0.14, add: false, av: 0.45,
      });
    }
  }

  /** A ship that is burning trails smoke and embers. */
  fire(pos: THREE.Vector3, intensity: number): void {
    if (Math.random() > intensity) return;
    this.emit({
      x: pos.x + (Math.random() - 0.5) * 4, y: pos.y, z: pos.z + (Math.random() - 0.5) * 4,
      vx: (Math.random() - 0.5) * 2, vy: 4 + Math.random() * 5, vz: (Math.random() - 0.5) * 2,
      life: 0.5 + Math.random() * 0.5,
      size: 4 + Math.random() * 5,
      grow: 5, drag: 1.2, grav: -2, turb: 0.5,
      r: 1, g: 0.5, b: 0.15, add: true,
    });
    this.emit({
      x: pos.x + (Math.random() - 0.5) * 4, y: pos.y + 2, z: pos.z + (Math.random() - 0.5) * 4,
      vx: (Math.random() - 0.5) * 3, vy: 5 + Math.random() * 5, vz: (Math.random() - 0.5) * 3,
      life: 2.5 + Math.random() * 2.5,
      size: 8 + Math.random() * 10,
      grow: 16, drag: 1, grav: -1.4, turb: 1.4,
      r: 0.13, g: 0.12, b: 0.11, add: false, av: 0.42,
    });
  }

  /** Bow spray thrown up by a hull driving through a sea. */
  bowSpray(pos: THREE.Vector3, dir: THREE.Vector3, strength: number): void {
    if (Math.random() > strength) return;
    this.emit({
      x: pos.x + (Math.random() - 0.5) * 2, y: pos.y, z: pos.z + (Math.random() - 0.5) * 2,
      vx: dir.x * 5 + (Math.random() - 0.5) * 7,
      vy: 3 + Math.random() * 5 * strength,
      vz: dir.z * 5 + (Math.random() - 0.5) * 7,
      life: 0.6 + Math.random() * 0.7,
      size: 2.6 + Math.random() * 3.6,
      grow: 4, drag: 1.8, grav: 11, turb: 0,
      r: 0.93, g: 0.98, b: 0.99, add: false, av: 0.75,
    });
  }

  /** Wreckage bobbing where a ship went down. */
  debris(pos: THREE.Vector3): void {
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2;
      this.emit({
        x: pos.x, y: pos.y + 1, z: pos.z,
        vx: Math.cos(a) * (4 + Math.random() * 14), vy: 6 + Math.random() * 14, vz: Math.sin(a) * (4 + Math.random() * 14),
        life: 2 + Math.random() * 2,
        size: 1.8 + Math.random() * 2.4,
        grow: 0, drag: 0.8, grav: 15, turb: 0,
        r: 0.42, g: 0.31, b: 0.19, add: false, av: 0.95,
      });
    }
  }

  /** Ghostly wisps for the Dutchman's wake. */
  spectral(pos: THREE.Vector3): void {
    if (Math.random() > 0.6) return;
    this.emit({
      x: pos.x + (Math.random() - 0.5) * 10, y: pos.y + Math.random() * 6, z: pos.z + (Math.random() - 0.5) * 10,
      vx: (Math.random() - 0.5) * 2, vy: 1.5 + Math.random() * 2, vz: (Math.random() - 0.5) * 2,
      life: 2 + Math.random() * 2,
      size: 6 + Math.random() * 9,
      grow: 8, drag: 0.8, grav: -0.4, turb: 1.2,
      r: 0.25, g: 0.9, b: 0.6, add: true,
    });
  }

  setFog(col: THREE.Color, density: number): void {
    for (const p of this.points) {
      const m = p.material as THREE.ShaderMaterial;
      (m.uniforms.uFog.value as THREE.Color).copy(col);
      m.uniforms.uFogDensity.value = density;
    }
  }

  update(dt: number, time: number): void {
    let na = 0;
    let nb = 0;
    for (let i = 0; i < MAX; i++) {
      const p = this.pool[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.free.push(i);
        continue;
      }
      const drag = Math.pow(1 / (1 + p.drag), dt * 2);
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag - p.grav * dt;
      if (p.turb > 0) {
        p.vx += Math.sin(time * 1.7 + p.y * 0.3 + i) * p.turb * dt * 3;
        p.vz += Math.cos(time * 1.3 + p.x * 0.3 + i) * p.turb * dt * 3;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      // spray dies when it falls back into the sea
      if (p.y < 0 && p.grav > 5) {
        p.life = Math.min(p.life, 0.05);
        p.y = 0;
      }

      const t = 1 - p.life / p.total;
      const size = p.size + p.grow * t;
      // Smoke is deliberately thin per-particle: a broadside puts dozens of
      // them in the same place, and anything denser reads as a solid slab.
      const alpha = p.add
        ? Math.pow(1 - t, 1.6) * p.av
        : Math.min(1, t * 7) * Math.pow(1 - t, 1.3) * p.av;

      if (p.add) {
        this.posB[nb * 3] = p.x; this.posB[nb * 3 + 1] = p.y; this.posB[nb * 3 + 2] = p.z;
        this.colB[nb * 3] = p.r; this.colB[nb * 3 + 1] = p.g; this.colB[nb * 3 + 2] = p.b;
        this.sizeB[nb] = size;
        this.alphaB[nb] = alpha;
        nb++;
      } else {
        this.posA[na * 3] = p.x; this.posA[na * 3 + 1] = p.y; this.posA[na * 3 + 2] = p.z;
        this.colA[na * 3] = p.r; this.colA[na * 3 + 1] = p.g; this.colA[na * 3 + 2] = p.b;
        this.sizeA[na] = size;
        this.alphaA[na] = alpha;
        na++;
      }
    }

    this.geoA.setDrawRange(0, na);
    this.geoB.setDrawRange(0, nb);
    for (const [geo, n] of [[this.geoA, na], [this.geoB, nb]] as const) {
      if (n === 0) continue;
      (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
      (geo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    }
  }
}
