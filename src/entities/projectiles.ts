import * as THREE from 'three';
import type { Ship, AmmoKind, Faction } from './ship';
import type { Particles } from '../fx/particles';
import { waveHeight } from '../world/waves';
import { GRAVITY as G, SHOT_DRAG } from './ballistics';

const MAX_SHOT = 520;

interface Shot {
  alive: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  kind: AmmoKind;
  damage: number;
  faction: Faction;
  owner: Ship | null;
  life: number;
  spin: number;
  /** seconds before the sea can claim it — a ball leaving a gunport is
   *  briefly lower than the crest it is about to clear */
  grace: number;
}

export interface HitReport {
  ship: Ship;
  shot: { kind: AmmoKind; damage: number; owner: Ship | null; faction: Faction };
  point: THREE.Vector3;
  sunk: boolean;
}

/** Every ball in the air, integrated ballistically and tested against hulls. */
export class Projectiles {
  private shots: Shot[] = [];
  private mesh: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < MAX_SHOT; i++) {
      this.shots.push({
        alive: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        kind: 'round',
        damage: 0,
        faction: 'navy',
        owner: null,
        life: 0,
        spin: 0,
        grace: 0,
      });
    }
    const geo = new THREE.SphereGeometry(0.42, 8, 6);
    const mat = new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.6, metalness: 0.4 });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_SHOT);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);
  }

  spawn(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    kind: AmmoKind,
    damage: number,
    faction: Faction,
    owner: Ship | null,
  ): void {
    for (const s of this.shots) {
      if (s.alive) continue;
      s.alive = true;
      s.pos.copy(pos);
      s.vel.copy(vel);
      s.kind = kind;
      s.damage = damage;
      s.faction = faction;
      s.owner = owner;
      s.life = kind === 'grape' ? 3.2 : 9;
      s.spin = Math.random() * 10;
      s.grace = 0.4;
      return;
    }
  }

  update(dt: number, time: number, ships: Ship[], fx: Particles, onHit: (h: HitReport) => void): void {
    let n = 0;
    for (const s of this.shots) {
      if (!s.alive) continue;
      s.life -= dt;
      s.grace -= dt;
      s.vel.y -= G * dt;
      // grape sheds speed fast and falls short; round shot carries
      s.vel.multiplyScalar(Math.max(0, 1 - SHOT_DRAG[s.kind] * dt));
      s.pos.addScaledVector(s.vel, dt);

      if (s.life <= 0) {
        s.alive = false;
        continue;
      }

      // ---- hull tests
      let hit = false;
      for (const ship of ships) {
        if (!ship.alive) continue;
        if (ship.faction === s.faction) continue;
        const dx = s.pos.x - ship.pos.x;
        const dz = s.pos.z - ship.pos.z;
        const rough = ship.spec.length * 0.6;
        if (dx * dx + dz * dz > rough * rough) continue;

        // rotate into the ship's frame
        const c = Math.cos(-ship.yaw);
        const sn = Math.sin(-ship.yaw);
        const lz = dx * -sn + dz * c;
        const lx = dx * c + dz * sn;
        const ly = s.pos.y - ship.model.root.position.y;

        const halfL = ship.spec.length * 0.5;
        const halfB = ship.spec.beam * 0.62;
        if (Math.abs(lz) > halfL || Math.abs(lx) > halfB) continue;

        const rigTop = ship.spec.length * 0.95;
        // generous below the waterline: a ball that low is a hole in her side
        const inHull = ly > -ship.spec.draft - 2 && ly < ship.spec.freeboard + 4;
        const inRig = ly >= ship.spec.freeboard + 4 && ly < rigTop;
        if (!inHull && !inRig) continue;
        // only chain shot does real work aloft
        if (inRig && s.kind !== 'chain') continue;

        const point = s.pos.clone();
        const dmg = s.damage * (inRig ? 1.35 : 1);
        const sunk = ship.damage(dmg, s.kind, s.owner ? s.owner.pos : null);
        if (inHull) {
          const nrm = new THREE.Vector3(dx, 0, dz).normalize();
          fx.hullHit(point, nrm);
        }
        onHit({ ship, shot: { kind: s.kind, damage: dmg, owner: s.owner, faction: s.faction }, point, sunk });
        s.alive = false;
        hit = true;
        break;
      }
      if (hit) continue;

      // ---- the sea
      //
      // Shot is only stopped once it is well down into the swell. Testing
      // against every passing crest would eat most of a flat trajectory and
      // make gunnery a lottery, so the collision surface sits nearer the mean
      // water line while the splash is still drawn on the real one.
      const surface = waveHeight(s.pos.x, s.pos.z, time);
      const stopAt = s.grace > 0 ? -1e9 : surface * 0.4;
      if (s.pos.y <= stopAt) {
        s.pos.y = surface;
        fx.splash(s.pos, s.kind === 'grape' ? 0.4 : 1);
        s.alive = false;
        continue;
      }

      this.dummy.position.copy(s.pos);
      this.dummy.rotation.set(time * 6 + s.spin, time * 4 + s.spin, 0);
      const sc = s.kind === 'grape' ? 0.45 : s.kind === 'chain' ? 1.25 : 1;
      this.dummy.scale.setScalar(sc);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(n, this.dummy.matrix);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  get liveCount(): number {
    return this.mesh.count;
  }
}
