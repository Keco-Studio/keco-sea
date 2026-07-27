import * as THREE from 'three';
import { buildShip, SHIP_SPECS, type ShipClass, type ShipModel, type ShipSpec } from './shipModel';
import { waveHeight } from '../world/waves';
import { clamp, smoothstep, angleDelta } from '../core/rng';
import { MUZZLE_SPEED, elevationFor, type ShotKind } from './ballistics';

export { MUZZLE_SPEED };

export type Faction = 'player' | 'navy' | 'pirate' | 'merchant' | 'ghost';

export const FACTION_COLOURS: Record<Faction, string> = {
  player: '#1a1a1a',
  navy: '#c9332f',
  pirate: '#2f2f2f',
  merchant: '#e0d3b0',
  ghost: '#6ad2a4',
};

export interface Wind {
  /** direction the wind blows *towards*, radians (0 = +Z) */
  dir: number;
  /** metres per second */
  speed: number;
  /** slow drift target */
  targetDir: number;
  targetSpeed: number;
}

export type AmmoKind = 'round' | 'chain' | 'grape';

/** Muzzle event handed to the projectile system. */
export interface GunShot {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
}

/**
 * A sailing ship: hull state, wind-driven motion, gunnery, and the slow
 * business of going down by the head.
 */
export class Ship {
  readonly model: ShipModel;
  readonly spec: ShipSpec;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();

  yaw = 0;
  /** -1 hard a-port .. +1 hard a-starboard */
  rudder = 0;
  /** 0..1 canvas set */
  sailTrim = 0.6;
  anchored = false;

  speed = 0;
  hull: number;
  maxHull: number;
  sailHp = 100;
  crew: number;
  maxCrew: number;

  portReload = 0;
  starReload = 0;
  reloadTime: number;
  gunDamage: number;
  range: number;

  sinking = false;
  sinkT = 0;
  dead = false;
  aground = 0;

  /** cosmetic heel, radians */
  private heel = 0;
  private heelTarget = 0;
  private roll = 0;
  private pitch = 0;
  /** rolling burn state; set by fire damage */
  ablaze = 0;

  /** last frame's forward vector, cached for the AI and camera */
  readonly forward = new THREE.Vector3(0, 0, 1);
  readonly right = new THREE.Vector3(1, 0, 0);

  name: string;

  constructor(
    readonly cls: ShipClass,
    readonly faction: Faction,
    scene: THREE.Scene,
    name: string,
    seed = Math.floor(Math.random() * 1e6),
  ) {
    this.spec = SHIP_SPECS[cls];
    this.name = name;
    this.model = buildShip(this.spec, seed, { colours: undefined });
    scene.add(this.model.root);
    this.hull = this.spec.hull;
    this.maxHull = this.spec.hull;
    this.crew = this.spec.crew;
    this.maxCrew = this.spec.crew;
    this.reloadTime = this.spec.reload;
    this.gunDamage = this.spec.gunDamage;
    this.range = this.spec.range;

    // colours at the masthead identify the faction at a glance
    const col = new THREE.Color(FACTION_COLOURS[faction]);
    for (const f of this.model.flags) f.mat.color.copy(col);
  }

  get alive(): boolean {
    return !this.dead && !this.sinking;
  }

  /** Fraction of rig still drawing. */
  get rigEfficiency(): number {
    return clamp(this.sailHp / 100, 0, 1);
  }

  /** Fraction of the gun crews still on their feet. */
  get crewEfficiency(): number {
    return clamp(0.3 + 0.7 * (this.crew / this.maxCrew), 0, 1);
  }

  /**
   * How well the rig draws at a given angle off the wind.
   * 0 rad = wind dead ahead (in irons), π = dead downwind.
   */
  static pointOfSail(angleOffWind: number): number {
    const a = Math.abs(angleOffWind);
    const close = smoothstep(0.58, 1.2, a); // no-go cone out to a close reach
    const broad = 1 - 0.32 * smoothstep(1.85, Math.PI, a); // blanketed running downwind
    return close * broad;
  }

  /** Angle between the bow and the wind's origin, 0 = head to wind. */
  angleOffWind(wind: Wind): number {
    // wind.dir is where it blows to; it comes from the opposite bearing
    const from = wind.dir + Math.PI;
    return Math.abs(angleDelta(this.yaw, from));
  }

  pointOfSailName(wind: Wind): string {
    const a = this.angleOffWind(wind);
    if (a < 0.62) return 'In irons';
    if (a < 0.95) return 'Pinching';
    if (a < 1.35) return 'Close haul';
    if (a < 1.85) return 'Beam reach';
    if (a < 2.6) return 'Broad reach';
    return 'Running';
  }

  update(dt: number, time: number, wind: Wind, groundHeight: (x: number, z: number) => number): void {
    if (this.dead) return;

    if (this.sinking) {
      this.updateSinking(dt, time);
      return;
    }

    // ---------- rig force
    const off = this.angleOffWind(wind);
    const eff = Ship.pointOfSail(off) * this.rigEfficiency;
    const windScale = clamp(wind.speed / 9, 0.35, 1.45);
    const target = this.anchored ? 0 : this.spec.topSpeed * eff * this.sailTrim * windScale;

    // sluggish acceleration, brisk deceleration; anchors bite hard
    const accel = this.anchored ? 1.6 : target > this.speed ? 0.36 : 0.55;
    this.speed += (target - this.speed) * clamp(accel * dt, 0, 1);
    if (this.aground > 0) {
      this.aground -= dt;
      this.speed *= Math.pow(0.06, dt);
    }
    this.speed = Math.max(this.speed, 0);

    // ---------- steering: rudders need water flowing past them, but a little
    // authority always remains — sweeps, boats, and the set of the sea
    const authority = clamp(0.16 + this.speed / 2.6, 0, 1) * (0.55 + 0.45 * this.crewEfficiency);
    const yawRate = this.rudder * this.spec.turnRate * authority;
    this.yaw += yawRate * dt;

    // Caught in irons with no way on, the rig acts as a weathervane and the
    // bow falls off. Without this a stalled ship could never escape.
    if (eff < 0.06 && this.speed < 1.2 && !this.anchored) {
      const d = angleDelta(this.yaw, wind.dir + Math.PI);
      this.yaw -= Math.sign(d || 1) * dt * 0.3 * clamp(wind.speed / 8, 0.4, 1.5);
    }

    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    // starboard = forward x up, with the bow along local +Z
    this.right.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));

    // ---------- leeway: everything under sail slides a little to leeward
    this.vel.copy(this.forward).multiplyScalar(this.speed);
    const drift = windScale * 0.5 * (this.anchored ? 0.12 : 0.35 + 0.65 * this.sailTrim);
    this.vel.x += Math.sin(wind.dir) * drift;
    this.vel.z += Math.cos(wind.dir) * drift;
    this.pos.addScaledVector(this.vel, dt);

    // ---------- grounding
    const g = groundHeight(this.pos.x, this.pos.z);
    if (g > -this.spec.draft * 0.8) {
      if (this.aground <= 0) {
        this.damage(Math.min(28, 6 + this.speed * 3), 'round', null);
        this.aground = 2.4;
      }
      // shove back out to sea
      const push = new THREE.Vector3(this.pos.x, 0, this.pos.z).normalize();
      this.pos.addScaledVector(push, dt * 6);
    }

    // ---------- reloading
    const rate = dt * this.crewEfficiency;
    this.portReload = Math.max(0, this.portReload - rate);
    this.starReload = Math.max(0, this.starReload - rate);

    // ---------- fire
    if (this.ablaze > 0) {
      this.ablaze -= dt * 0.12;
      this.hull -= dt * 2.4 * this.ablaze;
      if (this.hull <= 0) this.beginSinking();
    }

    this.placeOnWater(time, wind, eff);
    this.animateRig(time, wind, off);
  }

  /** Sit the hull in the wave field: heave, pitch, roll and wind heel. */
  private placeOnWater(time: number, wind: Wind, eff: number): void {
    const L = this.spec.length * 0.42;
    const B = this.spec.beam * 0.5;
    const f = this.forward;
    const r = this.right;

    const hC = waveHeight(this.pos.x, this.pos.z, time);
    const hF = waveHeight(this.pos.x + f.x * L, this.pos.z + f.z * L, time);
    const hA = waveHeight(this.pos.x - f.x * L, this.pos.z - f.z * L, time);
    const hS = waveHeight(this.pos.x + r.x * B, this.pos.z + r.z * B, time);
    const hP = waveHeight(this.pos.x - r.x * B, this.pos.z - r.z * B, time);

    // negated: a rotation about +X drops the bow, about +Z drops local +X
    const targetPitch = -Math.atan2(hF - hA, L * 2);
    // A hull is stiffer than the water surface: it does not simply lie on the
    // local slope, or a beam sea would roll her rails under.
    const targetRoll = -Math.atan2(hS - hP, B * 2) * 0.5;
    // large hulls average the sea out instead of following every ripple
    const inertia = clamp(1 - this.spec.length / 90, 0.25, 0.8);
    this.pitch += (targetPitch * inertia - this.pitch) * Math.min(1, 4 * 0.016);
    this.roll += (clamp(targetRoll * inertia, -0.22, 0.22) - this.roll) * Math.min(1, 4 * 0.016);

    // heel away from the wind, proportional to press of sail
    const side = Math.sin(angleDelta(this.yaw, wind.dir + Math.PI));
    this.heelTarget = side * eff * this.sailTrim * 0.13 * clamp(wind.speed / 9, 0.4, 1.4);
    this.heel += (this.heelTarget - this.heel) * 0.03;

    const y = (hC + (hF + hA + hS + hP) * 0.25) * 0.5;
    this.model.root.position.set(this.pos.x, y - this.spec.draft * 0.08, this.pos.z);
    this.model.root.rotation.set(0, this.yaw, 0, 'YXZ');
    this.model.hull.rotation.set(this.pitch, 0, this.roll + this.heel, 'ZXY');
  }

  private animateRig(time: number, wind: Wind, off: number): void {
    const draw = Ship.pointOfSail(off) * this.sailTrim * this.rigEfficiency;
    const billowSign = Math.sin(angleDelta(this.yaw, wind.dir + Math.PI)) >= 0 ? -1 : 1;
    const tatter = clamp(1 - this.sailHp / 100, 0, 0.85);
    // yards are braced round to catch the wind on whichever quarter it sits
    const brace = clamp(angleDelta(this.yaw, wind.dir) * 0.42, -0.75, 0.75);
    const set = clamp(this.sailTrim, 0, 1);
    for (const s of this.model.sails) {
      s.uniforms.uTime.value = time;
      s.uniforms.uBillow.value = billowSign * (0.12 + draw * 1.5) * this.spec.beam * 0.06;
      s.uniforms.uTatter.value = tatter;
      s.mesh.visible = set > 0.02;
      if (!s.foreAndAft) {
        s.mesh.rotation.y = brace;
        if (s.yard) s.yard.rotation.y = brace;
        // furling rolls the canvas up to the spar rather than shrinking it in place
        const drop = s.drop * (0.18 + set * 0.82);
        s.mesh.scale.y = 0.18 + set * 0.82;
        s.mesh.position.y = s.headY - drop / 2;
      } else {
        s.mesh.scale.set(1, 0.35 + set * 0.65, 1);
      }
    }
    for (const f of this.model.flags) {
      f.uniforms.uTime.value = time;
      f.uniforms.uBillow.value = 0.5;
      f.mesh.rotation.y = wind.dir - this.yaw + Math.PI / 2;
    }
  }

  private updateSinking(dt: number, time: number): void {
    this.sinkT += dt;
    const t = this.sinkT / 9;
    const h = waveHeight(this.pos.x, this.pos.z, time);
    this.speed *= Math.pow(0.4, dt);
    this.pos.addScaledVector(this.forward, this.speed * dt);
    this.model.root.position.set(this.pos.x, h - t * t * 26, this.pos.z);
    this.model.root.rotation.set(0, this.yaw, 0, 'YXZ');
    // heel over and go down by the bow
    this.model.hull.rotation.set(-0.5 * t, 0, Math.sign(this.sinkSide) * 1.15 * t, 'ZXY');
    for (const s of this.model.sails) s.uniforms.uTatter.value = Math.min(0.9, 0.3 + t);
    if (this.sinkT > 9) this.dead = true;
  }

  private sinkSide = 1;

  beginSinking(): void {
    if (this.sinking) return;
    this.sinking = true;
    this.sinkT = 0;
    this.hull = 0;
    this.sailTrim = 0;
    this.sinkSide = Math.random() < 0.5 ? -1 : 1;
  }

  /** Returns true when this blow put the ship under. */
  damage(amount: number, kind: AmmoKind, _from: THREE.Vector3 | null): boolean {
    if (!this.alive) return false;
    switch (kind) {
      case 'round':
        this.hull -= amount;
        this.sailHp -= amount * 0.12;
        this.crew -= amount * 0.06;
        break;
      case 'chain':
        this.sailHp -= amount * 1.35;
        this.hull -= amount * 0.22;
        break;
      case 'grape':
        this.crew -= amount * 0.9;
        this.hull -= amount * 0.18;
        this.sailHp -= amount * 0.25;
        break;
    }
    this.sailHp = clamp(this.sailHp, 0, 100);
    this.crew = Math.max(0, this.crew);
    // A ship with nobody left to work her can neither fight nor swim: she is
    // lost as surely as one with a hole in her bottom.
    if (this.hull <= 0 || this.crew <= 0) {
      this.beginSinking();
      return true;
    }
    return false;
  }

  /** True when the ship is beaten enough to be taken by boarding. */
  get boardable(): boolean {
    return this.alive && (this.hull / this.maxHull < 0.38 || this.crew / this.maxCrew < 0.35);
  }

  canFire(side: 'port' | 'starboard'): boolean {
    return this.alive && (side === 'port' ? this.portReload : this.starReload) <= 0 && this.crew > 3;
  }

  /**
   * Run out and fire a broadside at a target `dist` metres away.
   *
   * Each piece is laid individually: the range table sets the elevation, then
   * a small correction accounts for the target riding higher or lower on the
   * swell than this gun's muzzle.
   */
  fire(side: 'port' | 'starboard', dist: number, kind: ShotKind, aimY?: number): GunShot[] {
    if (!this.canFire(side)) return [];
    if (side === 'port') this.portReload = this.reloadTime;
    else this.starReload = this.reloadTime;

    const local = side === 'port' ? this.model.portGuns : this.model.starGuns;
    const sign = side === 'port' ? -1 : 1;
    const out: GunShot[] = [];
    // muzzles must follow the roll, so use the hull's orientation, not the root's
    const q = new THREE.Quaternion();
    this.model.root.getWorldQuaternion(q);
    q.multiply(this.model.hull.quaternion);

    const flatElevation = elevationFor(dist, kind);
    // guns are worked in a rolling volley from forward to aft
    const activeGuns = Math.max(1, Math.round(local.length * clamp(this.crew / this.maxCrew, 0.25, 1)));
    for (let i = 0; i < activeGuns; i++) {
      const lp = local[i];
      const world = lp.clone().applyQuaternion(q).add(this.model.root.position);
      const dir = this.right.clone().multiplyScalar(sign).normalize();
      // spread in train, then cock the barrel up for the range
      const spread = (Math.random() - 0.5) * 0.045;
      dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), spread);
      const rise = aimY === undefined ? 0 : clamp((aimY - world.y) / Math.max(dist, 20), -0.3, 0.3);
      // dir x up is the axis about which a positive angle raises the muzzle
      const axis = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
      dir.applyAxisAngle(axis, flatElevation + rise + (Math.random() - 0.5) * 0.012);
      out.push({ pos: world, dir, speed: MUZZLE_SPEED * (0.97 + Math.random() * 0.06) });
    }
    return out;
  }

  /** Barrel elevation that drops a shot at `dist` metres. */
  static elevationFor(dist: number, kind: ShotKind = 'round'): number {
    return elevationFor(dist, kind);
  }

  removeFrom(scene: THREE.Scene): void {
    scene.remove(this.model.root);
    this.model.dispose();
  }
}
