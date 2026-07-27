import * as THREE from 'three';
import { Rng, fbm2, clamp, smoothstep } from '../core/rng';

export type IslandKind = 'jungle' | 'rock' | 'port' | 'fort';

const SAND_WET = new THREE.Color('#b49a6a');
const SAND = new THREE.Color('#e4cf9e');
const SCRUB = new THREE.Color('#8a9a52');
const JUNGLE = new THREE.Color('#3f6b34');
const JUNGLE_DK = new THREE.Color('#2c5028');
const ROCK = new THREE.Color('#7a7269');
const ROCK_DK = new THREE.Color('#554e47');

export interface ShoreBattery {
  pos: THREE.Vector3;
  cooldown: number;
  hp: number;
  island: Island;
}

/** One procedural island: terrain, trees, and whatever people built on it. */
export class Island {
  readonly group = new THREE.Group();
  readonly batteries: ShoreBattery[] = [];
  /** Water is turquoise out to radius+beach. */
  readonly beach: number;
  private readonly peak: number;
  private readonly seedX: number;
  private readonly seedZ: number;
  private readonly warp: number;

  constructor(
    readonly x: number,
    readonly z: number,
    readonly radius: number,
    readonly kind: IslandKind,
    readonly name: string,
    rng: Rng,
  ) {
    this.beach = radius * 0.5 + 22;
    this.peak = kind === 'rock' ? radius * 0.58 : radius * (kind === 'port' ? 0.22 : 0.34);
    this.seedX = rng.float(0, 400);
    this.seedZ = rng.float(0, 400);
    this.warp = rng.float(0.55, 1.15);

    this.group.position.set(x, 0, z);
    this.buildTerrain();
    if (kind !== 'rock') this.buildTrees(rng);
    this.buildRocks(rng);
    if (kind === 'port') this.buildTown(rng);
    if (kind === 'fort') this.buildFort(rng);
  }

  /** Terrain height in world units above sea level (negative = submerged). */
  heightAtLocal(lx: number, lz: number): number {
    const d = Math.hypot(lx, lz) / this.radius;
    if (d > 1.9) return -40;
    // Warped radius gives a coastline that isn't a circle.
    const wob =
      fbm2(this.seedX + Math.atan2(lz, lx) * 2.6, this.seedZ + d * 1.4, 3) * this.warp - 0.4 * this.warp;
    const dd = clamp(d * (1 + wob * 0.42), 0, 3);
    const falloff = Math.pow(clamp(1 - dd, 0, 1), 1.45);
    const n = fbm2(this.seedX + lx * 0.026, this.seedZ + lz * 0.026, 4);
    const ridge = this.kind === 'rock' ? Math.pow(clamp(1 - dd, 0, 1), 3.2) * this.peak * 0.9 : 0;
    const h = falloff * this.peak * (0.5 + 1.05 * n) + ridge - 3.4;
    return Math.max(h, -34);
  }

  heightAt(wx: number, wz: number): number {
    return this.heightAtLocal(wx - this.x, wz - this.z);
  }

  private buildTerrain(): void {
    const R = this.radius * 1.55;
    const seg = 74;
    const geo = new THREE.PlaneGeometry(R * 2, R * 2, seg, seg);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const lz = pos.getZ(i);
      const h = this.heightAtLocal(lx, lz);
      pos.setY(i, h);

      // paint by elevation, with a noisy boundary so bands don't look banded
      const jitter = (fbm2(lx * 0.09 + 11, lz * 0.09 + 7, 2) - 0.5) * 2.2;
      const e = h + jitter;
      if (e < -0.4) c.copy(SAND_WET);
      else if (e < 1.5) c.lerpColors(SAND_WET, SAND, smoothstep(-0.4, 1.5, e));
      else if (e < 4.5) c.lerpColors(SAND, SCRUB, smoothstep(1.5, 4.5, e));
      else if (e < this.peak * 0.55)
        c.lerpColors(SCRUB, this.kind === 'rock' ? ROCK_DK : JUNGLE, smoothstep(4.5, this.peak * 0.55, e));
      else
        c.lerpColors(this.kind === 'rock' ? ROCK_DK : JUNGLE, this.kind === 'rock' ? ROCK : JUNGLE_DK,
          smoothstep(this.peak * 0.55, this.peak, e));

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0,
      flatShading: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = false;
    this.group.add(mesh);
  }

  private buildTrees(rng: Rng): void {
    const count = Math.floor(this.radius * 0.55);
    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.55, 1, 5, 1, true);
    trunkGeo.translate(0, 0.5, 0);
    const frondGeo = new THREE.ConeGeometry(0.9, 5.4, 4, 1, true);
    frondGeo.rotateX(Math.PI * 0.5);
    frondGeo.translate(0, 0, 2.5);
    frondGeo.scale(1, 0.28, 1);

    const trunkMat = new THREE.MeshStandardMaterial({ color: '#6b5334', roughness: 1, flatShading: true });
    const frondMat = new THREE.MeshStandardMaterial({
      color: '#4e8f3e',
      roughness: 0.9,
      side: THREE.DoubleSide,
      flatShading: true,
    });

    const FRONDS = 6;
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
    const fronds = new THREE.InstancedMesh(frondGeo, frondMat, count * FRONDS);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const v = new THREE.Vector3();
    const s = new THREE.Vector3();
    const col = new THREE.Color();

    let placed = 0;
    let fi = 0;
    for (let guard = 0; guard < count * 30 && placed < count; guard++) {
      const [ux, uz] = rng.disc();
      const lx = ux * this.radius * 1.02;
      const lz = uz * this.radius * 1.02;
      const h = this.heightAtLocal(lx, lz);
      if (h < 0.8 || h > this.peak * 0.72) continue;

      const height = rng.float(5.5, 10.5);
      const lean = rng.float(0, 0.22);
      const leanDir = rng.float(0, Math.PI * 2);
      e.set(Math.sin(leanDir) * lean, rng.float(0, Math.PI * 2), Math.cos(leanDir) * lean);
      q.setFromEuler(e);
      v.set(lx, h - 0.3, lz);
      s.set(1, height, 1);
      m.compose(v, q, s);
      trunks.setMatrixAt(placed, m);

      // crown
      const topOffset = new THREE.Vector3(0, height, 0).applyQuaternion(q);
      for (let f = 0; f < FRONDS; f++) {
        const a = (f / FRONDS) * Math.PI * 2 + rng.float(-0.3, 0.3);
        const droop = rng.float(0.45, 0.95);
        const fq = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, a, 0)).multiply(
          new THREE.Quaternion().setFromEuler(new THREE.Euler(droop, 0, 0)),
        );
        v.set(lx + topOffset.x, h - 0.3 + topOffset.y, lz + topOffset.z);
        s.setScalar(rng.float(0.85, 1.3));
        m.compose(v, fq, s);
        fronds.setMatrixAt(fi, m);
        col.setHSL(0.27 + rng.float(-0.03, 0.03), 0.42, rng.float(0.26, 0.4));
        fronds.setColorAt(fi, col);
        fi++;
      }
      placed++;
    }
    trunks.count = placed;
    fronds.count = fi;
    trunks.instanceMatrix.needsUpdate = true;
    fronds.instanceMatrix.needsUpdate = true;
    if (fronds.instanceColor) fronds.instanceColor.needsUpdate = true;
    if (placed > 0) {
      this.group.add(trunks, fronds);
    }
  }

  private buildRocks(rng: Rng): void {
    const n = 5 + Math.floor(this.radius / 26);
    const geo = new THREE.IcosahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({ color: '#6e675e', roughness: 1, flatShading: true });
    const inst = new THREE.InstancedMesh(geo, mat, n);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const s = new THREE.Vector3();
    let placed = 0;
    for (let i = 0; i < n * 12 && placed < n; i++) {
      const a = rng.float(0, Math.PI * 2);
      const r = this.radius * rng.float(0.7, 1.25);
      const lx = Math.cos(a) * r;
      const lz = Math.sin(a) * r;
      const h = this.heightAtLocal(lx, lz);
      if (h < -3.5 || h > 8) continue;
      q.setFromEuler(new THREE.Euler(rng.float(0, 3), rng.float(0, 3), rng.float(0, 3)));
      v.set(lx, h + rng.float(-0.5, 1.4), lz);
      s.set(rng.float(1.6, 5.2), rng.float(1.2, 3.4), rng.float(1.6, 5.2));
      m.compose(v, q, s);
      inst.setMatrixAt(placed++, m);
    }
    inst.count = placed;
    inst.instanceMatrix.needsUpdate = true;
    if (placed) this.group.add(inst);
  }

  /** A cluster of colonial houses and a stone jetty — this is where you trade. */
  private buildTown(rng: Rng): void {
    const wallMat = new THREE.MeshStandardMaterial({ color: '#ddd0b4', roughness: 0.9, flatShading: true });
    const roofMat = new THREE.MeshStandardMaterial({ color: '#9c4b32', roughness: 0.85, flatShading: true });
    const woodMat = new THREE.MeshStandardMaterial({ color: '#6b5334', roughness: 1, flatShading: true });
    const lampMat = new THREE.MeshStandardMaterial({
      color: '#ffd489',
      emissive: new THREE.Color('#ffb63c'),
      emissiveIntensity: 2.2,
      roughness: 0.5,
    });

    // find a gentle patch facing outward for the settlement
    let bestA = 0;
    let bestScore = -1e9;
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const h = this.heightAtLocal(Math.cos(a) * this.radius * 0.62, Math.sin(a) * this.radius * 0.62);
      const hOut = this.heightAtLocal(Math.cos(a) * this.radius * 1.05, Math.sin(a) * this.radius * 1.05);
      const score = -Math.abs(h - 5) - Math.abs(hOut + 1) * 0.6;
      if (score > bestScore) {
        bestScore = score;
        bestA = a;
      }
    }
    this.dockAngle = bestA;

    const cx = Math.cos(bestA);
    const cz = Math.sin(bestA);
    for (let i = 0; i < 14; i++) {
      const rr = this.radius * rng.float(0.35, 0.85);
      const aa = bestA + rng.float(-0.55, 0.55);
      const lx = Math.cos(aa) * rr;
      const lz = Math.sin(aa) * rr;
      const h = this.heightAtLocal(lx, lz);
      if (h < 1.2) continue;
      const w = rng.float(5, 9);
      const d = rng.float(5, 8);
      const hh = rng.float(4, 7);
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, hh, d), wallMat);
      body.position.y = hh / 2;
      const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.78, 3.4, 4), roofMat);
      roof.position.y = hh + 1.5;
      roof.rotation.y = Math.PI / 4;
      g.add(body, roof);
      g.position.set(lx, h - 0.4, lz);
      g.rotation.y = rng.float(0, Math.PI * 2);
      this.group.add(g);
    }

    // jetty running out into the water
    const jettyLen = this.radius * 0.75 + 34;
    const jetty = new THREE.Group();
    const deck = new THREE.Mesh(new THREE.BoxGeometry(jettyLen, 1.1, 9), woodMat);
    deck.position.set(jettyLen / 2, 1.6, 0);
    jetty.add(deck);
    for (let i = 0; i < 9; i++) {
      const pile = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 9, 6), woodMat);
      pile.position.set((i / 8) * jettyLen, -2.4, i % 2 === 0 ? 3.4 : -3.4);
      jetty.add(pile);
    }
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(1.05, 8, 6), lampMat);
    lamp.position.set(jettyLen - 1, 4.6, 0);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 4, 5), woodMat);
    post.position.set(jettyLen - 1, 2.6, 0);
    jetty.add(lamp, post);
    jetty.position.set(cx * this.radius * 0.45, 0, cz * this.radius * 0.45);
    jetty.rotation.y = -bestA;
    this.group.add(jetty);

    this.anchorage = new THREE.Vector3(
      this.x + cx * (this.radius * 0.45 + jettyLen + 16),
      0,
      this.z + cz * (this.radius * 0.45 + jettyLen + 16),
    );
  }

  dockAngle = 0;
  /** Where a ship must sit to trade. Only ports have one. */
  anchorage: THREE.Vector3 | null = null;

  /** Stone battery that shells anything flying the wrong colours. */
  private buildFort(rng: Rng): void {
    const stone = new THREE.MeshStandardMaterial({ color: '#9a927f', roughness: 0.95, flatShading: true });
    const dark = new THREE.MeshStandardMaterial({ color: '#3a3730', roughness: 0.9, flatShading: true });

    // highest point on the seaward side
    let bestA = 0;
    let bestH = -1e9;
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      const h = this.heightAtLocal(Math.cos(a) * this.radius * 0.55, Math.sin(a) * this.radius * 0.55);
      if (h > bestH) {
        bestH = h;
        bestA = a;
      }
    }
    const lx = Math.cos(bestA) * this.radius * 0.55;
    const lz = Math.sin(bestA) * this.radius * 0.55;
    const base = this.heightAtLocal(lx, lz);

    const fort = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(14, 16.5, 11, 8), stone);
    wall.position.y = 5.5;
    fort.add(wall);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const merlon = new THREE.Mesh(new THREE.BoxGeometry(4.5, 3, 3), stone);
      merlon.position.set(Math.cos(a) * 14.5, 12, Math.sin(a) * 14.5);
      merlon.rotation.y = -a;
      fort.add(merlon);
      const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.75, 5, 6), dark);
      gun.rotation.z = Math.PI / 2;
      gun.rotation.y = -a;
      gun.position.set(Math.cos(a) * 17, 10.5, Math.sin(a) * 17);
      fort.add(gun);
    }
    const keep = new THREE.Mesh(new THREE.BoxGeometry(13, 9, 13), stone);
    keep.position.y = 12;
    keep.rotation.y = rng.float(0, 1);
    fort.add(keep);

    // flagpole with the King's colours
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 14, 5), dark);
    pole.position.y = 23;
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 4.2),
      new THREE.MeshStandardMaterial({ color: '#c9332f', side: THREE.DoubleSide, roughness: 0.9 }),
    );
    flag.position.set(3.6, 27.5, 0);
    fort.add(pole, flag);

    fort.position.set(lx, base - 1, lz);
    this.group.add(fort);

    this.batteries.push({
      pos: new THREE.Vector3(this.x + lx, base + 11, this.z + lz),
      cooldown: 3,
      hp: 260,
      island: this,
    });
  }
}

/** All the land in the world, plus the queries the rest of the game asks of it. */
export class IslandField {
  readonly islands: Island[] = [];
  readonly group = new THREE.Group();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  add(isle: Island): void {
    this.islands.push(isle);
    this.group.add(isle.group);
  }

  /** Highest land under a point; negative when there is only water. */
  heightAt(x: number, z: number): number {
    let h = -100;
    for (const i of this.islands) {
      const d = Math.hypot(x - i.x, z - i.z);
      if (d > i.radius * 1.9) continue;
      h = Math.max(h, i.heightAt(x, z));
    }
    return h;
  }

  shallowsFor(): { x: number; z: number; radius: number; beach: number }[] {
    return this.islands.map((i) => ({ x: i.x, z: i.z, radius: i.radius * 0.92, beach: i.beach }));
  }

  ports(): Island[] {
    return this.islands.filter((i) => i.kind === 'port' && i.anchorage);
  }

  batteries(): ShoreBattery[] {
    return this.islands.flatMap((i) => i.batteries);
  }

  /** Distance from (x,z) to the nearest land, negative if aground. */
  clearance(x: number, z: number): number {
    let best = 1e9;
    for (const i of this.islands) {
      const d = Math.hypot(x - i.x, z - i.z) - i.radius * 1.06;
      best = Math.min(best, d);
    }
    return best;
  }
}

/** Lay out the archipelago: one port, some forts, plenty of cover. */
export function generateArchipelago(scene: THREE.Scene, seed: number): IslandField {
  const rng = new Rng(seed);
  const field = new IslandField(scene);

  const NAMES = [
    'Isla Corazón', 'Cayo Perdido', 'Tortuga Chica', 'Punta Sombría', 'Isla del Cuervo',
    'Roca Sirena', 'Cayo Trueno', 'Isla Bruma',
  ];

  // Port Royal sits at the middle of the map — home, repairs, and rum.
  field.add(new Island(0, -260, 130, 'port', 'Port Royal', rng));

  const placed: { x: number; z: number; r: number }[] = [{ x: 0, z: -260, r: 130 }];
  const kinds: IslandKind[] = ['jungle', 'jungle', 'fort', 'rock', 'jungle', 'fort', 'rock'];

  for (let i = 0; i < kinds.length; i++) {
    for (let attempt = 0; attempt < 90; attempt++) {
      const a = rng.float(0, Math.PI * 2);
      const r = rng.float(260, 760);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const rad = rng.float(48, 118);
      const clash = placed.some((p) => Math.hypot(p.x - x, p.z - z) < p.r + rad + 190);
      if (clash) continue;
      field.add(new Island(x, z, rad, kinds[i], NAMES[i % NAMES.length], rng));
      placed.push({ x, z, r: rad });
      break;
    }
  }
  return field;
}
