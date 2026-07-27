import * as THREE from 'three';
import { Ship, type Wind, type AmmoKind, MUZZLE_SPEED } from './ship';
import type { IslandField } from '../world/islands';
import { angleDelta, clamp } from '../core/rng';

export interface AIContext {
  wind: Wind;
  ships: Ship[];
  field: IslandField;
  /** ask the game to actually fire; the game owns projectile spawning */
  fire: (ship: Ship, side: 'port' | 'starboard', ammo: AmmoKind, targetDist: number, aimY: number) => void;
}

type Mood = 'hunt' | 'engage' | 'reposition' | 'flee';

/**
 * How close to the wind a captain will actually try to lie. A square rig
 * cannot point higher than about 65°, and steering to the theoretical edge of
 * the no-go cone leaves the ship with no drive at all.
 */
const CLOSE_HAULED = 1.12;

/**
 * A ship's captain. Keeps station on a target, works the guns when the arc
 * comes on, tacks out of the wind's eye, and runs when the day is lost.
 */
export class Captain {
  private mood: Mood = 'hunt';
  private preferSide: 'port' | 'starboard' = 'starboard';
  private decisionT = 0;
  private tackHold = 0;
  private aggression: number;
  private standoff: number;
  target: Ship | null = null;

  constructor(readonly ship: Ship, seedRandom = Math.random) {
    this.aggression = 0.6 + seedRandom() * 0.5;
    this.standoff = 0.42 + seedRandom() * 0.28;
    this.preferSide = seedRandom() < 0.5 ? 'port' : 'starboard';
  }

  update(dt: number, ctx: AIContext): void {
    const me = this.ship;
    if (!me.alive) return;

    this.decisionT -= dt;
    this.tackHold = Math.max(-1, this.tackHold - dt);

    if (this.decisionT <= 0) {
      this.decisionT = 0.45 + Math.random() * 0.4;
      this.retarget(ctx);
      this.reassess();
    }

    const tgt = this.target;
    if (!tgt || !tgt.alive) {
      this.loiter(dt, ctx);
      return;
    }

    const toT = new THREE.Vector3().subVectors(tgt.pos, me.pos);
    const dist = toT.length();
    const bearing = Math.atan2(toT.x, toT.z);

    let desired = bearing;
    let trim = 1;

    const engageRange = me.range * this.standoff + tgt.spec.beam;

    switch (this.mood) {
      case 'hunt': {
        // Close, but come in on a slant so the guns bear sooner.
        const slant = 0.5 * (this.preferSide === 'starboard' ? -1 : 1);
        desired = bearing + slant * clamp((dist - engageRange) / 260, 0, 1);
        trim = 1;
        break;
      }
      case 'engage': {
        // Hold a beam-on aspect at fighting range: steer perpendicular to the
        // bearing, biased in or out to correct the range.
        const perp = bearing + (this.preferSide === 'starboard' ? -Math.PI / 2 : Math.PI / 2);
        const err = clamp((dist - engageRange) / (engageRange + 1), -1, 1);
        desired = perp + err * 0.85 * (this.preferSide === 'starboard' ? 1 : -1);
        trim = dist < engageRange * 0.55 ? 0.45 : 0.9;
        break;
      }
      case 'reposition': {
        // Broken off to reload; open the range and come back round.
        desired = bearing + Math.PI * 0.72 * (this.preferSide === 'starboard' ? 1 : -1);
        trim = 1;
        break;
      }
      case 'flee': {
        desired = bearing + Math.PI;
        trim = 1;
        break;
      }
    }

    desired = this.avoidLand(desired, ctx);
    desired = this.avoidCollision(desired, ctx);
    desired = this.sailable(desired, ctx.wind);

    const turn = angleDelta(me.yaw, desired);
    me.rudder = clamp(turn * 2.4, -1, 1);
    me.sailTrim = clamp(trim * (me.rigEfficiency * 0.5 + 0.5), 0.15, 1);
    me.anchored = false;

    this.workTheGuns(ctx, tgt, dist);
  }

  /** Wander when nobody is worth chasing. */
  private loiter(_dt: number, ctx: AIContext): void {
    const me = this.ship;
    let desired = me.yaw + Math.sin(performance.now() * 0.0002 + me.pos.x * 0.01) * 0.5;
    desired = this.avoidLand(desired, ctx);
    desired = this.sailable(desired, ctx.wind);
    me.rudder = clamp(angleDelta(me.yaw, desired) * 2, -1, 1);
    me.sailTrim = 0.55;
  }

  private retarget(ctx: AIContext): void {
    const me = this.ship;
    let best: Ship | null = null;
    let bestScore = -Infinity;
    for (const s of ctx.ships) {
      if (s === me || !s.alive) continue;
      if (s.faction === me.faction) continue;
      if (me.faction === 'merchant') continue; // traders fight nobody
      const d = me.pos.distanceTo(s.pos);
      if (d > 1400) continue;
      // The player is the reason everyone is out here. Only pick a fight with
      // someone else when the player is a long way off.
      const priority = s.faction === 'player' ? 2500 : 0;
      const score = priority - d + (1 - s.hull / s.maxHull) * 220;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    this.target = best;
  }

  private reassess(): void {
    const me = this.ship;
    const tgt = this.target;
    if (!tgt) {
      this.mood = 'hunt';
      return;
    }
    const hullFrac = me.hull / me.maxHull;
    const crewFrac = me.crew / me.maxCrew;
    if (hullFrac < 0.2 * this.aggression || crewFrac < 0.16) {
      this.mood = 'flee';
      return;
    }
    const d = me.pos.distanceTo(tgt.pos);
    const engageRange = me.range * this.standoff + tgt.spec.beam;
    const bothCold = me.portReload > me.reloadTime * 0.45 && me.starReload > me.reloadTime * 0.45;

    if (d > engageRange * 1.7) this.mood = 'hunt';
    else if (bothCold && d < engageRange * 0.8) this.mood = 'reposition';
    else this.mood = 'engage';

    // fight with whichever battery is loaded
    if (me.portReload <= 0.1 && me.starReload > 0.4) this.preferSide = 'port';
    else if (me.starReload <= 0.1 && me.portReload > 0.4) this.preferSide = 'starboard';
  }

  /** Nudge a heading away from the no-go zone so the ship keeps way on. */
  private sailable(desired: number, wind: Wind): number {
    if (this.tackHold > 0) return this.lastSailable;
    const from = wind.dir + Math.PI;
    const off = angleDelta(from, desired);
    if (Math.abs(off) < CLOSE_HAULED) {
      // pick the tack that costs the least turning
      const a = from + CLOSE_HAULED;
      const b = from - CLOSE_HAULED;
      const pick = Math.abs(angleDelta(this.ship.yaw, a)) < Math.abs(angleDelta(this.ship.yaw, b)) ? a : b;
      this.tackHold = 2.2;
      this.lastSailable = pick;
      return pick;
    }
    this.lastSailable = desired;
    return desired;
  }
  private lastSailable = 0;

  /** Steer around anything solid within a few ship lengths. */
  private avoidLand(desired: number, ctx: AIContext): number {
    const me = this.ship;
    const look = 70 + me.speed * 9;
    for (const probe of [0, 0.5, -0.5]) {
      const a = me.yaw + probe;
      const px = me.pos.x + Math.sin(a) * look;
      const pz = me.pos.z + Math.cos(a) * look;
      if (ctx.field.heightAt(px, pz) > -me.spec.draft * 1.6) {
        // turn away from the nearest island centre
        let nearest = ctx.field.islands[0];
        let nd = Infinity;
        for (const isle of ctx.field.islands) {
          const d = Math.hypot(isle.x - me.pos.x, isle.z - me.pos.z);
          if (d < nd) {
            nd = d;
            nearest = isle;
          }
        }
        if (nearest) {
          const away = Math.atan2(me.pos.x - nearest.x, me.pos.z - nearest.z);
          return away;
        }
      }
    }
    return desired;
  }

  private avoidCollision(desired: number, ctx: AIContext): number {
    const me = this.ship;
    for (const other of ctx.ships) {
      if (other === me || !other.alive) continue;
      const dx = other.pos.x - me.pos.x;
      const dz = other.pos.z - me.pos.z;
      const d = Math.hypot(dx, dz);
      const min = (me.spec.length + other.spec.length) * 0.75;
      if (d > min) continue;
      const bearing = Math.atan2(dx, dz);
      const rel = angleDelta(me.yaw, bearing);
      if (Math.abs(rel) > 1.1) continue; // it's astern; not our problem
      return me.yaw - Math.sign(rel || 1) * 0.8;
    }
    return desired;
  }

  /** Fire whichever battery has the target in its arc. */
  private workTheGuns(ctx: AIContext, tgt: Ship, dist: number): void {
    const me = this.ship;
    if (this.mood === 'flee' && dist > me.range * 0.6) return;
    if (dist > me.range * 1.05) return;

    const toT = new THREE.Vector3().subVectors(tgt.pos, me.pos).normalize();
    const dot = toT.dot(me.right);
    const fore = toT.dot(me.forward);
    const arc = Math.abs(fore) < 0.72; // roughly abeam

    const ammo = this.chooseAmmo(tgt, dist);
    if (!arc) return;

    // lead the target through the shot's time of flight
    const tof = dist / MUZZLE_SPEED;
    const lead = new THREE.Vector3().copy(tgt.pos).addScaledVector(tgt.vel, tof);
    const aimDist = me.pos.distanceTo(lead);
    const aimY = tgt.model.root.position.y + tgt.spec.freeboard * 0.5;

    if (dot > 0.6 && me.canFire('starboard')) ctx.fire(me, 'starboard', ammo, aimDist, aimY);
    else if (dot < -0.6 && me.canFire('port')) ctx.fire(me, 'port', ammo, aimDist, aimY);
  }

  private chooseAmmo(tgt: Ship, dist: number): AmmoKind {
    // cripple a runner, sweep the deck of a wounded one, otherwise hull him
    if (tgt.sailHp > 55 && tgt.speed > 4.5 && dist > 90) return 'chain';
    if (dist < 70 && tgt.hull / tgt.maxHull < 0.5) return 'grape';
    return 'round';
  }
}
