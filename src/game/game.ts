import * as THREE from 'three';
import { Ocean } from '../world/ocean';
import { Sky, WEATHER } from '../world/sky';
import { generateArchipelago, type IslandField } from '../world/islands';
import { seaState, updateSeaState, waveHeight } from '../world/waves';
import { Ship, type Wind, type AmmoKind, type Faction, MUZZLE_SPEED } from '../entities/ship';
import { SHIP_SPECS, type ShipClass } from '../entities/shipModel';
import { Captain } from '../entities/ai';
import { Projectiles, type HitReport } from '../entities/projectiles';
import { Particles } from '../fx/particles';
import { Wake } from '../fx/wake';
import { Audio } from '../audio/audio';
import { Hud } from '../ui/hud';
import { Input } from './input';
import { ShipCamera } from './camera';
import { Rng, clamp, angleDelta } from '../core/rng';
import { openShop, closeShop, type Upgrades, UPGRADE_DEFS, SHIP_PRICES } from '../ui/shop';

export type GameState = 'title' | 'playing' | 'paused' | 'port' | 'over';

const ENEMY_NAMES = [
  'HMS Reprisal', 'HMS Vigilant', 'HMS Ardent', 'HMS Thunderer', 'HMS Colossus',
  'HMS Bellona', 'HMS Sparrowhawk', 'HMS Intrepid', 'La Concorde', 'El Cazador',
  'HMS Warspite', 'HMS Tempest', 'HMS Redoubt',
];
const PIRATE_NAMES = [
  'Black Kestrel', 'Widow\'s Mite', 'Salt Wolf', 'Gallows Rose', 'Iron Nan',
  'Crimson Tide', 'Bone Lantern', 'Sea Adder',
];
const MERCHANT_NAMES = [
  'Providence', 'Fair Margaret', 'Santa Ursula', 'Golden Bough', 'Amity',
];

export class Game {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(58, 1, 0.5, 6000);
  readonly rig: ShipCamera;
  readonly ocean: Ocean;
  readonly sky: Sky;
  readonly field: IslandField;
  readonly fx: Particles;
  readonly shots: Projectiles;
  readonly audio = new Audio();
  readonly hud = new Hud();

  state: GameState = 'title';
  player!: Ship;
  ships: Ship[] = [];
  private captains = new Map<Ship, Captain>();
  private wakes = new Map<Ship, Wake>();

  wind: Wind = { dir: 0.7, speed: 9, targetDir: 0.7, targetSpeed: 9 };
  gold = 0;
  renown = 0;
  waveNo = 0;
  ammo: AmmoKind = 'round';
  target: Ship | null = null;

  upgrades: Upgrades = { gunnery: 0, hull: 0, powder: 0, canvas: 0, longGuns: 0 };
  playerClass: ShipClass = 'brig';

  private time = 0;
  private betweenWaves = 0;
  private weatherTimer = 70;
  private gullTimer = 8;
  private creakTimer = 3;
  private rng = new Rng(0xc0ffee);
  private shipsSunk = 0;
  private shotsFired = 0;
  private startedAt = 0;
  private boardingCooldown = 0;

  constructor(readonly input: Input, seed = 20260727) {
    this.scene.fog = new THREE.FogExp2(0xc3dbe4, 0.0016);
    this.rig = new ShipCamera(this.camera);
    this.ocean = new Ocean();
    this.scene.add(this.ocean.mesh);
    this.sky = new Sky(this.scene, 1);
    this.field = generateArchipelago(this.scene, seed);
    this.ocean.setIslands(this.field.shallowsFor());
    this.fx = new Particles(this.scene);
    this.shots = new Projectiles(this.scene);
  }

  // ------------------------------------------------------------ lifecycle

  newGame(): void {
    for (const s of [...this.ships]) this.removeShip(s);
    this.ships = [];
    this.captains.clear();
    this.gold = 240;
    this.renown = 0;
    this.waveNo = 0;
    this.betweenWaves = 4;
    this.shipsSunk = 0;
    this.shotsFired = 0;
    this.ammo = 'round';
    this.upgrades = { gunnery: 0, hull: 0, powder: 0, canvas: 0, longGuns: 0 };
    this.playerClass = 'brig';
    this.startedAt = this.time;

    this.player = this.makeShip('brig', 'player', 'The Wayward Gull');
    this.player.pos.set(0, 0, 60);
    this.player.yaw = Math.PI;
    this.player.sailTrim = 0.6;
    this.applyUpgrades();
    this.rig.snapTo(this.player);

    this.state = 'playing';
    this.audio.start();
    this.audio.resume();
    this.hud.toast('Make sail — the King\'s ships are hunting you', 'plain', true);
  }

  private makeShip(cls: ShipClass, faction: Faction, name: string): Ship {
    const s = new Ship(cls, faction, this.scene, name, Math.floor(this.rng.float(0, 1e6)));
    this.ships.push(s);
    this.wakes.set(s, new Wake(this.scene, s.spec.beam * 0.55));
    if (faction !== 'player') this.captains.set(s, new Captain(s, () => this.rng.float(0, 1)));
    return s;
  }

  private removeShip(s: Ship): void {
    s.removeFrom(this.scene);
    this.wakes.get(s)?.dispose(this.scene);
    this.wakes.delete(s);
    this.captains.delete(s);
    const i = this.ships.indexOf(s);
    if (i >= 0) this.ships.splice(i, 1);
  }

  /** Re-derive the player's stats from the upgrade levels. */
  applyUpgrades(): void {
    const p = this.player;
    const spec = SHIP_SPECS[p.cls];
    const hullFrac = p.maxHull > 0 ? p.hull / p.maxHull : 1;
    p.maxHull = Math.round(spec.hull * (1 + this.upgrades.hull * 0.14));
    p.hull = Math.min(p.maxHull, hullFrac * p.maxHull);
    p.reloadTime = spec.reload * Math.pow(0.9, this.upgrades.gunnery);
    p.gunDamage = spec.gunDamage * (1 + this.upgrades.powder * 0.13);
    p.range = spec.range * (1 + this.upgrades.longGuns * 0.11);
  }

  private get canvasBonus(): number {
    return 1 + this.upgrades.canvas * 0.055;
  }

  // ------------------------------------------------------------ main loop

  update(dtRaw: number): void {
    const dt = Math.min(dtRaw, 1 / 20);
    this.time += dt;

    this.audio.tick(dt);
    updateSeaState(dt);

    if (this.state === 'title') {
      this.updateAtmosphere(dt);
      this.orbitTitleCamera();
      this.fx.update(dt, this.time);
      return;
    }
    if (this.state === 'paused' || this.state === 'port' || this.state === 'over') {
      this.updateAtmosphere(dt);
      if (this.state !== 'over') {
        // keep the world alive but frozen behind the overlay
        this.rig.update(0.016, this.time, this.player, 0, 0, this.input.zoom);
      }
      this.fx.update(dt, this.time);
      return;
    }

    this.updateAtmosphere(dt);
    this.updateWind(dt);
    this.handleInput(dt);

    const ground = (x: number, z: number) => this.field.heightAt(x, z);

    for (const s of this.ships) s.update(dt, this.time, this.wind, ground);

    const aiCtx = {
      wind: this.wind,
      ships: this.ships,
      field: this.field,
      fire: (ship: Ship, side: 'port' | 'starboard', ammo: AmmoKind, dist: number, aimY: number) =>
        this.fireBroadside(ship, side, ammo, dist, aimY),
    };
    for (const [ship, captain] of this.captains) {
      if (ship.alive) captain.update(dt, aiCtx);
    }

    this.updateBatteries(dt);

    this.shots.update(dt, this.time, this.ships, this.fx, (h) => this.onHit(h));

    this.updateWakesAndSpray(dt);
    this.reapDead();
    this.updateDirector(dt);
    this.pickTarget();
    this.updateBoardingAndPort(dt);

    this.rig.update(dt, this.time, this.player, this.input.lookX, this.input.lookY, this.input.zoom);
    this.ocean.update(this.time, this.camera);
    this.fx.update(dt, this.time);

    this.hud.update(dt, {
      player: this.player,
      wind: this.wind,
      gold: this.gold,
      waveNo: Math.max(1, this.waveNo),
      enemiesLeft: this.ships.filter((s) => s.faction !== 'player' && s.faction !== 'merchant' && s.alive).length,
      renown: this.renown,
      ammo: this.ammo,
      ships: this.ships,
      field: this.field,
      target: this.target,
    });

    // music heat: how many guns are pointed at you and how close they are
    let heat = 0;
    for (const s of this.ships) {
      if (!s.alive || s.faction === 'player' || s.faction === 'merchant') continue;
      const d = s.pos.distanceTo(this.player.pos);
      heat += clamp(1 - d / 520, 0, 1);
    }
    this.audio.intensity = clamp(heat * 0.55, 0, 1);

    if (!this.player.alive && this.state === 'playing') {
      this.state = 'over';
      this.onGameOver(false);
    }
  }

  private updateAtmosphere(dt: number): void {
    this.sky.update(dt, this.time, this.camera, this.scene);
    const c = this.sky.current;
    this.ocean.setSun(c.sun, c.sunCol);
    this.ocean.setFog(c.fog, c.fogDensity);
    this.fx.setFog(c.fog, c.fogDensity);
    this.audio.setEnvironment(this.wind.speed, seaState.amp);

    this.weatherTimer -= dt;
    if (this.weatherTimer <= 0) {
      this.weatherTimer = 95 + Math.random() * 90;
      const next = Math.floor(Math.random() * WEATHER.length);
      this.sky.transitionTo(next, 18);
      if (this.state === 'playing') this.hud.toast(`The weather turns — ${WEATHER[next].name}`, 'plain');
    }

    this.gullTimer -= dt;
    if (this.gullTimer <= 0) {
      this.gullTimer = 7 + Math.random() * 16;
      if (this.state === 'playing' && this.field.clearance(this.player.pos.x, this.player.pos.z) < 320) {
        this.audio.gull();
      }
    }
  }

  private updateWind(dt: number): void {
    // the wind wanders; squalls bring more of it
    if (Math.random() < dt * 0.06) {
      this.wind.targetDir += (Math.random() - 0.5) * 1.6;
      this.wind.targetSpeed = 5 + Math.random() * 9 + (seaState.amp - 1) * 6;
    }
    this.wind.dir += angleDelta(this.wind.dir, this.wind.targetDir) * Math.min(1, dt * 0.12);
    this.wind.speed += (this.wind.targetSpeed - this.wind.speed) * Math.min(1, dt * 0.1);
  }

  private handleInput(dt: number): void {
    const p = this.player;
    const i = this.input;
    if (!p.alive) return;

    if (i.held('w', 'arrowup')) p.sailTrim = clamp(p.sailTrim + dt * 0.7, 0, 1);
    if (i.held('s', 'arrowdown')) p.sailTrim = clamp(p.sailTrim - dt * 0.7, 0, 1);

    const steer = (i.held('d', 'arrowright') ? 1 : 0) - (i.held('a', 'arrowleft') ? 1 : 0);
    p.rudder += (steer - p.rudder) * Math.min(1, dt * 5);
    if (steer === 0) p.rudder *= Math.pow(0.02, dt);

    p.anchored = i.held(' ');
    // the extra canvas upgrade shows up as a straight speed bonus
    p.sailTrim = clamp(p.sailTrim, 0, 1);
    (p as unknown as { spec: { topSpeed: number } }).spec.topSpeed =
      SHIP_SPECS[p.cls].topSpeed * this.canvasBonus;

    if (i.pressed('1')) this.setAmmo('round');
    if (i.pressed('2')) this.setAmmo('chain');
    if (i.pressed('3')) this.setAmmo('grape');

    if (i.pressed('q')) this.playerFire('port');
    if (i.pressed('e', 'mouse-left')) this.playerFire('starboard');
  }

  setAmmo(a: AmmoKind): void {
    if (this.ammo === a) return;
    this.ammo = a;
    const label = a === 'round' ? 'Round shot' : a === 'chain' ? 'Chain shot' : 'Grape shot';
    this.hud.toast(`${label} at the guns`, 'plain');
  }

  private playerFire(side: 'port' | 'starboard'): void {
    const p = this.player;
    if (!p.canFire(side)) return;
    // aim at whatever is on that beam, leading the target for time of flight
    const sign = side === 'port' ? -1 : 1;
    let dist = p.range * 0.6;
    let best: Ship | null = null;
    let bestScore = -Infinity;
    for (const s of this.ships) {
      if (s === p || !s.alive || s.faction === 'player') continue;
      const to = new THREE.Vector3().subVectors(s.pos, p.pos);
      const d = to.length();
      if (d > p.range * 1.15) continue;
      to.normalize();
      const lateral = to.dot(p.right) * sign;
      if (lateral < 0.35) continue;
      const score = lateral * 200 - d;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    let aimY: number | undefined;
    if (best) {
      const flat = new THREE.Vector3().subVectors(best.pos, p.pos);
      const tof = flat.length() / MUZZLE_SPEED;
      const lead = best.vel.clone().multiplyScalar(tof);
      dist = flat.add(lead).length();
      // lay the guns for where her deck will be, not where ours is
      aimY = best.model.root.position.y + best.spec.freeboard * 0.5;
    }
    this.fireBroadside(p, side, this.ammo, dist, aimY);
  }

  /** Run out, elevate, and let fly. Shared by the player and every AI. */
  private fireBroadside(
    ship: Ship,
    side: 'port' | 'starboard',
    ammo: AmmoKind,
    dist: number,
    aimY?: number,
  ): void {
    const shotsOut = ship.fire(side, clamp(dist, 25, ship.range * 1.2), ammo, aimY);
    if (!shotsOut.length) return;

    const isPlayer = ship === this.player;
    const dmgBase = ship.gunDamage;
    for (const g of shotsOut) {
      const vel = g.dir.clone().multiplyScalar(g.speed);
      if (ammo === 'grape') {
        for (let k = 0; k < 5; k++) {
          const v = vel.clone();
          v.x += (Math.random() - 0.5) * 9;
          v.y += (Math.random() - 0.5) * 5;
          v.z += (Math.random() - 0.5) * 9;
          this.shots.spawn(g.pos, v.multiplyScalar(0.86), 'grape', dmgBase * 0.34, ship.faction, ship);
        }
      } else if (ammo === 'chain') {
        this.shots.spawn(g.pos, vel.multiplyScalar(0.94), 'chain', dmgBase * 0.8, ship.faction, ship);
      } else {
        this.shots.spawn(g.pos, vel, 'round', dmgBase, ship.faction, ship);
      }
      this.fx.gunSmoke(g.pos, g.dir, isPlayer ? 1 : 0.85);
    }

    this.shotsFired += isPlayer ? shotsOut.length : 0;
    const d = ship.pos.distanceTo(this.player.pos);
    this.audio.cannon(clamp(d / 620, 0, 1), ship.spec.length / 34);
    if (isPlayer) this.rig.kick(0.5 + shotsOut.length * 0.045);
    else if (d < 140) this.rig.kick(0.1);
  }

  private onHit(h: HitReport): void {
    const d = h.point.distanceTo(this.player.pos);
    this.audio.hitWood(clamp(d / 500, 0, 1));

    if (h.ship === this.player) {
      this.rig.kick(0.55);
      if (h.shot.kind === 'chain' && Math.random() < 0.3) this.hud.toast('Chain shot in the rigging!', 'bad');
      if (h.shot.kind === 'grape' && Math.random() < 0.3) this.hud.toast('Grape sweeps the deck!', 'bad');
      if (Math.random() < 0.14) this.player.ablaze = Math.min(1, this.player.ablaze + 0.35);
    } else if (h.shot.owner === this.player && Math.random() < 0.1) {
      this.hud.toast(`A hit on ${h.ship.name}`, 'good');
    }

    if (h.sunk) this.onSunk(h.ship, h.shot.owner);
  }

  private onSunk(ship: Ship, by: Ship | null): void {
    this.fx.explosion(ship.pos.clone().setY(waveHeight(ship.pos.x, ship.pos.z, this.time) + 4), 1.4);
    this.fx.debris(ship.pos.clone().setY(waveHeight(ship.pos.x, ship.pos.z, this.time)));
    this.audio.explosion(clamp(ship.pos.distanceTo(this.player.pos) / 700, 0, 1));

    if (ship === this.player) return;
    if (by === this.player) {
      const prize = Math.round(ship.spec.bounty * (0.8 + Math.random() * 0.5));
      this.gold += prize;
      this.renown += Math.round(ship.spec.bounty / 100);
      this.shipsSunk++;
      this.hud.toast(`${ship.name} goes down — ${prize} doubloons`, 'good', true);
      this.audio.coins();
    } else {
      this.hud.toast(`${ship.name} founders`, 'plain');
    }
  }

  // ------------------------------------------------------------ world bits

  private updateBatteries(dt: number): void {
    const p = this.player;
    for (const b of this.field.batteries()) {
      if (b.hp <= 0) continue;
      const d = b.pos.distanceTo(p.pos);
      if (d > 340 || !p.alive) continue;
      b.cooldown -= dt;
      if (b.cooldown > 0) continue;
      b.cooldown = 4.5 + Math.random() * 2.5;

      const tof = d / MUZZLE_SPEED;
      const aim = p.pos.clone().addScaledVector(p.vel, tof);
      const flat = new THREE.Vector3(aim.x - b.pos.x, 0, aim.z - b.pos.z);
      const horiz = flat.length();
      const dir = flat.normalize();
      const elev = Ship.elevationFor(clamp(horiz, 30, 400));
      const axis = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
      for (let i = 0; i < 3; i++) {
        const v = dir.clone().applyAxisAngle(axis, elev);
        v.applyAxisAngle(new THREE.Vector3(0, 1, 0), (Math.random() - 0.5) * 0.05);
        this.shots.spawn(b.pos, v.multiplyScalar(MUZZLE_SPEED), 'round', 14, 'navy', null);
        this.fx.gunSmoke(b.pos, dir, 1.2);
      }
      this.audio.cannon(clamp(d / 620, 0, 1), 1.3);
      if (Math.random() < 0.4) this.hud.toast('The fort has our range!', 'bad');
    }
  }

  private updateWakesAndSpray(dt: number): void {
    for (const s of this.ships) {
      const w = this.wakes.get(s);
      if (!w) continue;
      const stern = s.model.sternPoint.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw).add(s.pos);
      w.update(dt, this.time, stern.x, stern.z, s.forward.x, s.forward.z, s.speed);

      if (s.alive && s.speed > 2.4) {
        const bow = s.model.bowPoint.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw).add(s.pos);
        bow.y = waveHeight(bow.x, bow.z, this.time) + 0.4;
        this.fx.bowSpray(bow, s.forward, clamp((s.speed - 2) / 7, 0, 0.85) * (0.5 + seaState.amp * 0.4));
      }
      if (s.ablaze > 0.05 && s.alive) {
        const p = s.pos.clone();
        p.y = s.model.root.position.y + s.spec.freeboard + 1;
        this.fx.fire(p, s.ablaze);
      }
      if (s.faction === 'ghost') {
        const p = s.pos.clone();
        p.y = s.model.root.position.y + 2;
        this.fx.spectral(p);
      }
    }

    this.creakTimer -= dt;
    if (this.creakTimer <= 0) {
      this.creakTimer = 2.5 + Math.random() * 5;
      if (this.player.alive && this.player.speed > 1) this.audio.creak();
    }
  }

  private reapDead(): void {
    for (const s of [...this.ships]) {
      if (s.dead && s !== this.player) this.removeShip(s);
      // ships that wander to the ends of the earth are struck from the list
      if (s !== this.player && s.pos.distanceTo(this.player.pos) > 2600) this.removeShip(s);
    }
  }

  private pickTarget(): void {
    let best: Ship | null = null;
    let bestD = 620;
    for (const s of this.ships) {
      if (s === this.player || !s.alive || s.faction === 'player') continue;
      const d = s.pos.distanceTo(this.player.pos);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    this.target = best;
  }

  // ------------------------------------------------------------ director

  private updateDirector(dt: number): void {
    const hostiles = this.ships.filter(
      (s) => s.alive && (s.faction === 'navy' || s.faction === 'pirate' || s.faction === 'ghost'),
    );
    if (hostiles.length > 0) return;

    this.betweenWaves -= dt;
    if (this.betweenWaves > 0) {
      return;
    }
    this.spawnWave();
  }

  private spawnWave(): void {
    this.waveNo++;
    const n = this.waveNo;
    this.betweenWaves = 26;

    const fleet: { cls: ShipClass; faction: Faction }[] = [];
    if (n % 5 === 0) {
      fleet.push({ cls: 'ghost', faction: 'ghost' });
      for (let i = 0; i < Math.min(3, Math.floor(n / 5)); i++) {
        fleet.push({ cls: 'frigate', faction: 'navy' });
      }
      this.hud.toast('The sea goes cold... something out of the deep answers your guns', 'bad', true);
      this.sky.transitionTo(3, 8);
      this.weatherTimer = 150;
      this.audio.bell();
    } else {
      // Wave 1 is a single sloop: the first fight should teach, not drown.
      const budget = 0.6 + n * 1.35;
      let spent = 0;
      const pool: [ShipClass, number][] = [
        ['sloop', 1],
        ['brig', 2],
        ['frigate', 3.5],
        ['galleon', 4.5],
        ['manowar', 6.5],
      ];
      // bigger ships unlock as the campaign wears on
      const allowed = pool.filter(([, cost]) => cost <= 0.4 + n * 0.8);
      let guard = 0;
      while (spent < budget && fleet.length < 7 && guard++ < 40) {
        const [cls, cost] = allowed[Math.floor(this.rng.float(0, allowed.length))];
        if (spent + cost > budget + 1) break;
        spent += cost;
        fleet.push({ cls, faction: this.rng.bool(0.72) ? 'navy' : 'pirate' });
      }
      if (!fleet.length) fleet.push({ cls: 'sloop', faction: 'navy' });
      this.hud.toast(`Sail ho! ${fleet.length} hostile${fleet.length > 1 ? 's' : ''} bearing down`, 'bad', true);
    }

    // a fat merchant now and then, worth boarding
    if (n > 1 && this.rng.bool(0.45)) fleet.push({ cls: 'galleon', faction: 'merchant' });

    const centre = this.rng.float(0, Math.PI * 2);
    fleet.forEach((entry, i) => {
      const a = centre + (i - fleet.length / 2) * 0.16 + this.rng.float(-0.06, 0.06);
      const r = this.rng.float(430, 640);
      let x = this.player.pos.x + Math.sin(a) * r;
      let z = this.player.pos.z + Math.cos(a) * r;
      // never drop a ship on top of an island
      for (let k = 0; k < 12 && this.field.heightAt(x, z) > -12; k++) {
        x += this.rng.float(-120, 120);
        z += this.rng.float(-120, 120);
      }
      const names =
        entry.faction === 'navy' ? ENEMY_NAMES : entry.faction === 'pirate' ? PIRATE_NAMES : MERCHANT_NAMES;
      const name =
        entry.faction === 'ghost'
          ? 'The Drowned Herald'
          : names[Math.floor(this.rng.float(0, names.length))];
      const s = this.makeShip(entry.cls, entry.faction, name);
      s.pos.set(x, 0, z);
      s.yaw = Math.atan2(this.player.pos.x - x, this.player.pos.z - z);
      s.sailTrim = 0.9;
      // Early captains are green and shoot badly; later ones are veterans.
      const scale = 1 + Math.max(0, this.waveNo - 3) * 0.06;
      s.maxHull *= scale;
      s.hull = s.maxHull;
      s.gunDamage *= scale * clamp(0.55 + this.waveNo * 0.11, 0.55, 1);
      s.reloadTime *= clamp(1.5 - this.waveNo * 0.09, 1, 1.5);
    });
  }

  // ------------------------------------------------------------ boarding & port

  private updateBoardingAndPort(dt: number): void {
    this.boardingCooldown = Math.max(0, this.boardingCooldown - dt);
    const p = this.player;
    if (!p.alive) {
      this.hud.prompt(null);
      return;
    }

    // port first — trading beats fighting
    for (const isle of this.field.ports()) {
      const a = isle.anchorage!;
      const d = Math.hypot(a.x - p.pos.x, a.z - p.pos.z);
      if (d < 90) {
        if (p.speed < 2.2) {
          this.hud.prompt('<kbd>F</kbd> put in at Port Royal');
          if (this.input.pressed('f')) this.enterPort();
          return;
        }
        this.hud.prompt('Take in sail to put in at Port Royal');
        return;
      }
    }

    // a beaten ship close alongside can be boarded
    let prize: Ship | null = null;
    let bestD = 46;
    for (const s of this.ships) {
      if (s === p || !s.alive || s.faction === 'player') continue;
      if (!s.boardable && s.faction !== 'merchant') continue;
      const d = s.pos.distanceTo(p.pos);
      if (d < bestD) {
        bestD = d;
        prize = s;
      }
    }
    if (prize && this.boardingCooldown <= 0) {
      this.hud.prompt(`<kbd>F</kbd> board <b>${prize.name}</b> — ${Math.ceil(prize.crew)} hands aboard her`);
      if (this.input.pressed('f')) this.board(prize);
      return;
    }
    this.hud.prompt(null);
  }

  private board(prize: Ship): void {
    const p = this.player;
    this.boardingCooldown = 2;
    const mine = p.crew * (1.15 + this.renown * 0.002);
    const theirs = prize.crew * (prize.faction === 'merchant' ? 0.55 : 1);
    const total = mine + theirs;
    const win = Math.random() < mine / total;

    const myLoss = Math.min(p.crew - 1, theirs * (win ? 0.32 : 0.6) * (0.7 + Math.random() * 0.6));
    p.crew = Math.max(1, p.crew - myLoss);

    if (win) {
      const haul = Math.round(
        prize.spec.bounty * (prize.faction === 'merchant' ? 1.9 : 1.25) * (0.85 + Math.random() * 0.4),
      );
      this.gold += haul;
      this.renown += Math.round(prize.spec.bounty / 80);
      this.shipsSunk++;
      this.hud.toast(`${prize.name} struck her colours — ${haul} doubloons, ${Math.round(myLoss)} hands lost`, 'good', true);
      this.audio.coins();
      // a few hands come over to your side
      p.crew = Math.min(p.maxCrew, p.crew + prize.crew * 0.25);
      prize.crew = 0;
      prize.beginSinking();
    } else {
      this.hud.toast(`Beaten back off ${prize.name} — ${Math.round(myLoss)} hands lost`, 'bad', true);
      prize.crew = Math.max(1, prize.crew - mine * 0.3);
    }
  }

  private enterPort(): void {
    this.state = 'port';
    this.player.sailTrim = 0;
    this.player.anchored = true;
    this.audio.bell();
    openShop(this, (msg) => this.hud.toast(msg, 'good'));
  }

  leavePort(): void {
    closeShop();
    this.state = 'playing';
    this.player.anchored = false;
    this.player.sailTrim = 0.5;
  }

  /** Called by the shop. */
  buyUpgrade(key: keyof Upgrades): boolean {
    const def = UPGRADE_DEFS[key];
    const lvl = this.upgrades[key];
    if (lvl >= def.max) return false;
    const cost = def.cost(lvl);
    if (this.gold < cost) return false;
    this.gold -= cost;
    this.upgrades[key] = lvl + 1;
    this.applyUpgrades();
    this.audio.coins();
    return true;
  }

  buyService(kind: 'hull' | 'rig' | 'crew'): boolean {
    const p = this.player;
    let cost = 0;
    if (kind === 'hull') cost = Math.ceil((p.maxHull - p.hull) * 1.5);
    if (kind === 'rig') cost = Math.ceil((100 - p.sailHp) * 2.4);
    if (kind === 'crew') cost = Math.ceil((p.maxCrew - p.crew) * 9);
    if (cost <= 0 || this.gold < cost) return false;
    this.gold -= cost;
    if (kind === 'hull') {
      p.hull = p.maxHull;
      p.ablaze = 0;
    }
    if (kind === 'rig') p.sailHp = 100;
    if (kind === 'crew') p.crew = p.maxCrew;
    this.audio.coins();
    return true;
  }

  buyShip(cls: ShipClass): boolean {
    const price = SHIP_PRICES[cls];
    if (price === undefined || this.gold < price || cls === this.player.cls) return false;
    this.gold -= price;

    const old = this.player;
    const pos = old.pos.clone();
    const yaw = old.yaw;
    const name = old.name;
    this.removeShip(old);

    this.player = this.makeShip(cls, 'player', name);
    this.playerClass = cls;
    this.player.pos.copy(pos);
    this.player.yaw = yaw;
    this.applyUpgrades();
    this.player.hull = this.player.maxHull;
    this.player.sailHp = 100;
    this.player.crew = this.player.maxCrew;
    this.rig.snapTo(this.player);
    this.audio.bell();
    return true;
  }

  renameShip(name: string): void {
    this.player.name = name.slice(0, 28) || this.player.name;
  }

  // ------------------------------------------------------------ end states

  private onGameOver(won: boolean): void {
    const mins = Math.max(1, Math.round((this.time - this.startedAt) / 60));
    const el = document.getElementById('gameover')!;
    (document.getElementById('goTitle') as HTMLElement).textContent = won
      ? 'The Account is Settled'
      : "Davy Jones' Locker";
    (document.getElementById('goSub') as HTMLElement).textContent = won
      ? 'You died rich, which is the best a pirate can hope for.'
      : 'Your colours went down with the ship.';
    (document.getElementById('goStats') as HTMLElement).innerHTML =
      `Waves weathered: <b>${this.waveNo}</b><br>` +
      `Ships taken: <b>${this.shipsSunk}</b><br>` +
      `Doubloons in the hold: <b>${Math.floor(this.gold)}</b><br>` +
      `Renown: <b>${this.renown}</b><br>` +
      `Shots fired: <b>${this.shotsFired}</b><br>` +
      `Time at sea: <b>${mins} min</b>`;
    el.classList.remove('hidden');
    this.hud.prompt(null);
  }

  private orbitTitleCamera(): void {
    // a slow drift over the water while the menu is up
    const t = this.time * 0.06;
    const r = 190;
    this.camera.position.set(Math.sin(t) * r, 34 + Math.sin(t * 1.7) * 6, -260 + Math.cos(t) * r);
    this.camera.lookAt(0, 6, -260);
    this.ocean.update(this.time, this.camera);
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
