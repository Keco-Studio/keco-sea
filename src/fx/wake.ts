import * as THREE from 'three';
import { waveHeight } from '../world/waves';

const SEGMENTS = 56;

/**
 * The foam a hull leaves behind: a ribbon of quads that widens with age and
 * is re-seated on the wave surface every frame so it never floats or sinks.
 */
export class Wake {
  readonly mesh: THREE.Mesh;
  private geo: THREE.BufferGeometry;
  private pos: Float32Array;
  private alpha: Float32Array;
  private pts: { x: number; z: number; dx: number; dz: number; age: number; strength: number }[] = [];
  private accum = 0;
  private mat: THREE.ShaderMaterial;

  constructor(scene: THREE.Scene, private width: number) {
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(SEGMENTS * 2 * 3);
    this.alpha = new Float32Array(SEGMENTS * 2);
    const uv = new Float32Array(SEGMENTS * 2 * 2);
    const idx: number[] = [];
    for (let i = 0; i < SEGMENTS; i++) {
      uv[i * 4] = 0;
      uv[i * 4 + 1] = i / (SEGMENTS - 1);
      uv[i * 4 + 2] = 1;
      uv[i * 4 + 3] = i / (SEGMENTS - 1);
      if (i < SEGMENTS - 1) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(idx);

    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying float vA;
        varying vec2 vUv;
        varying vec3 vW;
        void main() {
          vA = aAlpha;
          vUv = uv;
          vW = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision mediump float;
        uniform float uTime;
        varying float vA;
        varying vec2 vUv;
        varying vec3 vW;
        float h(vec2 p){ p = fract(p*vec2(127.1,311.7)); p += dot(p,p+31.4); return fract(p.x*p.y); }
        float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f);
          return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
        void main() {
          // soft edges across the ribbon, churned by noise
          float edge = 1.0 - abs(vUv.x * 2.0 - 1.0);
          float foam = n(vW.xz * 1.1 + uTime * 0.35) * 0.6 + n(vW.xz * 3.3 - uTime * 0.6) * 0.4;
          float a = vA * smoothstep(0.0, 0.45, edge) * (0.35 + foam * 0.9);
          // churn is densest right behind the transom
          a *= mix(1.0, 0.45, vUv.y);
          if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(0.94, 0.98, 0.99), a);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  update(dt: number, time: number, sternX: number, sternZ: number, dirX: number, dirZ: number, speed: number): void {
    this.mat.uniforms.uTime.value = time;
    this.accum += dt;
    const strength = Math.min(1, speed / 6);
    if (this.accum > 0.055) {
      this.accum = 0;
      this.pts.unshift({ x: sternX, z: sternZ, dx: dirX, dz: dirZ, age: 0, strength });
      if (this.pts.length > SEGMENTS) this.pts.pop();
    }
    for (const p of this.pts) p.age += dt;

    const n = this.pts.length;
    for (let i = 0; i < SEGMENTS; i++) {
      const p = this.pts[Math.min(i, n - 1)];
      if (!p) break;
      // perpendicular to the direction of travel at the time of emission
      const px = -p.dz;
      const pz = p.dx;
      const spread = this.width * (0.45 + p.age * 0.55);
      const y = waveHeight(p.x, p.z, time) + 0.12;
      const a = i < n ? Math.max(0, 1 - p.age / 4.2) * p.strength * 0.85 : 0;

      this.pos[i * 6] = p.x + px * spread;
      this.pos[i * 6 + 1] = y;
      this.pos[i * 6 + 2] = p.z + pz * spread;
      this.pos[i * 6 + 3] = p.x - px * spread;
      this.pos[i * 6 + 4] = y;
      this.pos[i * 6 + 5] = p.z - pz * spread;
      this.alpha[i * 2] = a;
      this.alpha[i * 2 + 1] = a;
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }
}
