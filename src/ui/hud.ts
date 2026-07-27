import type { Ship, Wind, AmmoKind } from '../entities/ship';
import type { IslandField } from '../world/islands';
import { clamp } from '../core/rng';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export interface HudModel {
  player: Ship;
  wind: Wind;
  gold: number;
  waveNo: number;
  enemiesLeft: number;
  renown: number;
  ammo: AmmoKind;
  ships: Ship[];
  field: IslandField;
  target: Ship | null;
}

/** Everything painted over the 3D view. */
export class Hud {
  private compass = $<HTMLCanvasElement>('compass');
  private cctx = this.compass.getContext('2d')!;
  private minimap = $<HTMLCanvasElement>('minimap');
  private mctx = this.minimap.getContext('2d')!;
  private sailPips = $('sailPips');
  private toasts = $('toasts');
  private promptEl = $('prompt');
  private targetEl = $('targetInfo');
  private vignette = $('vignette');
  private lastHull = 1;
  private hurtT = 0;

  constructor() {
    for (let i = 0; i < 5; i++) this.sailPips.appendChild(document.createElement('i'));
  }

  toast(text: string, kind: 'good' | 'bad' | 'plain' = 'plain', big = false): void {
    const el = document.createElement('div');
    el.className = `toast ${kind === 'plain' ? '' : kind} ${big ? 'big' : ''}`;
    el.textContent = text;
    this.toasts.appendChild(el);
    setTimeout(() => el.remove(), 3200);
    while (this.toasts.children.length > 5) this.toasts.firstChild?.remove();
  }

  prompt(text: string | null): void {
    if (!text) {
      this.promptEl.classList.add('hidden');
      return;
    }
    this.promptEl.classList.remove('hidden');
    this.promptEl.innerHTML = text;
  }

  update(dt: number, m: HudModel): void {
    const p = m.player;

    const hullFrac = clamp(p.hull / p.maxHull, 0, 1);
    if (hullFrac < this.lastHull - 0.001) this.hurtT = 0.45;
    this.lastHull = hullFrac;
    this.hurtT = Math.max(0, this.hurtT - dt);
    this.vignette.classList.toggle('hurt', this.hurtT > 0 || hullFrac < 0.25);

    setBar('barHull', 'txtHull', hullFrac, Math.ceil(p.hull));
    setBar('barSail', 'txtSail', p.sailHp / 100, Math.ceil(p.sailHp));
    setBar('barCrew', 'txtCrew', p.crew / p.maxCrew, Math.ceil(p.crew));

    $('shipName').textContent = p.name;
    $('gold').textContent = String(Math.floor(m.gold));
    $('wave').textContent = `Wave ${m.waveNo}`;
    $('fleet').textContent = `${m.enemiesLeft} sail`;
    $('renown').textContent = `Renown ${m.renown}`;
    $('speed').textContent = (p.speed * 1.9438).toFixed(1);
    $('point').textContent = p.pointOfSailName(m.wind);

    const pips = this.sailPips.children;
    for (let i = 0; i < pips.length; i++) {
      pips[i].classList.toggle('on', p.sailTrim > (i + 0.5) / pips.length);
    }

    setReload('bsPort', p.portReload, p.reloadTime);
    setReload('bsStar', p.starReload, p.reloadTime);

    for (const b of document.querySelectorAll<HTMLElement>('.ammo-btn')) {
      b.classList.toggle('selected', b.dataset.ammo === m.ammo);
    }

    this.drawCompass(p, m.wind);
    this.drawMinimap(m);
    this.drawTarget(m);
  }

  private drawTarget(m: HudModel): void {
    const t = m.target;
    if (!t || !t.alive) {
      this.targetEl.classList.add('hidden');
      return;
    }
    const d = m.player.pos.distanceTo(t.pos);
    this.targetEl.classList.remove('hidden');
    this.targetEl.innerHTML =
      `<div class="tname">${t.name}</div>` +
      `<div class="tbar"><i style="width:${clamp(t.hull / t.maxHull, 0, 1) * 100}%"></i></div>` +
      `<div class="tdist">${Math.round(d)} m · ${t.spec.label}${t.boardable ? ' · STRUCK' : ''}</div>`;
  }

  private drawCompass(p: Ship, wind: Wind): void {
    const c = this.cctx;
    const W = this.compass.width;
    const H = this.compass.height;
    const cx = W / 2;
    const cy = H / 2 + 4;
    const R = 44;
    c.clearRect(0, 0, W, H);

    // rose body
    c.save();
    c.translate(cx, cy);

    c.beginPath();
    c.arc(0, 0, R + 8, 0, Math.PI * 2);
    c.fillStyle = 'rgba(8,6,3,0.55)';
    c.fill();
    c.strokeStyle = 'rgba(216,166,60,0.55)';
    c.lineWidth = 1.5;
    c.stroke();

    // the wind's eye and the no-go cone, drawn in the ship's frame
    const rel = wind.dir + Math.PI - p.yaw; // bearing to where the wind comes from
    c.save();
    c.rotate(rel);
    c.beginPath();
    c.moveTo(0, 0);
    c.arc(0, 0, R, -Math.PI / 2 - 0.68, -Math.PI / 2 + 0.68);
    c.closePath();
    c.fillStyle = 'rgba(190,60,40,0.3)';
    c.fill();
    // good sailing arcs
    for (const s of [-1, 1]) {
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, R, -Math.PI / 2 + s * 0.72, -Math.PI / 2 + s * 1.95, s < 0);
      c.closePath();
      c.fillStyle = 'rgba(90,190,130,0.18)';
      c.fill();
    }
    // wind arrow
    c.beginPath();
    c.moveTo(0, -R - 2);
    c.lineTo(-5, -R + 11);
    c.lineTo(0, -R + 7);
    c.lineTo(5, -R + 11);
    c.closePath();
    c.fillStyle = '#9fdcff';
    c.fill();
    c.restore();

    // cardinal ring
    c.rotate(-p.yaw);
    const marks: [string, number][] = [['N', 0], ['E', Math.PI / 2], ['S', Math.PI], ['W', -Math.PI / 2]];
    c.font = '11px Georgia, serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const [label, a] of marks) {
      const x = Math.sin(a) * (R - 9);
      const y = -Math.cos(a) * (R - 9);
      c.fillStyle = label === 'N' ? '#e8d5a8' : 'rgba(200,180,140,0.75)';
      c.fillText(label, x, y);
    }
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      c.beginPath();
      c.moveTo(Math.sin(a) * (R - 2), -Math.cos(a) * (R - 2));
      c.lineTo(Math.sin(a) * (R - (i % 4 === 0 ? 6 : 4)), -Math.cos(a) * (R - (i % 4 === 0 ? 6 : 4)));
      c.strokeStyle = 'rgba(216,166,60,0.5)';
      c.lineWidth = i % 4 === 0 ? 1.6 : 0.8;
      c.stroke();
    }
    c.restore();

    // the ship, always pointing up
    c.save();
    c.translate(cx, cy);
    c.beginPath();
    c.moveTo(0, -13);
    c.lineTo(6, 10);
    c.lineTo(0, 6);
    c.lineTo(-6, 10);
    c.closePath();
    c.fillStyle = '#f0e2bd';
    c.fill();
    c.restore();

    c.fillStyle = '#c9b489';
    c.font = '10px Georgia, serif';
    c.textAlign = 'center';
    const deg = ((p.yaw * 180) / Math.PI + 360) % 360;
    c.fillText(`${deg.toFixed(0).padStart(3, '0')}°   ·   ${(wind.speed * 1.9438).toFixed(0)} kn`, cx, H - 4);
  }

  private drawMinimap(m: HudModel): void {
    const c = this.mctx;
    const S = this.minimap.width;
    const half = S / 2;
    const RANGE = 900;
    const k = half / RANGE;
    const p = m.player;

    c.clearRect(0, 0, S, S);
    c.save();
    c.beginPath();
    c.arc(half, half, half - 2, 0, Math.PI * 2);
    c.clip();

    c.fillStyle = '#0b2b38';
    c.fillRect(0, 0, S, S);

    const wx = (x: number) => half + (x - p.pos.x) * k;
    const wz = (z: number) => half + (z - p.pos.z) * k;

    // islands
    for (const isle of m.field.islands) {
      c.beginPath();
      c.arc(wx(isle.x), wz(isle.z), isle.radius * k * 1.05, 0, Math.PI * 2);
      c.fillStyle = isle.kind === 'port' ? '#6d7a4a' : '#5c5f42';
      c.fill();
      c.strokeStyle = 'rgba(232,213,168,0.35)';
      c.lineWidth = 1;
      c.stroke();
      if (isle.kind === 'port') {
        c.fillStyle = '#ffd97a';
        c.font = 'bold 12px Georgia, serif';
        c.textAlign = 'center';
        c.fillText('⚓', wx(isle.x), wz(isle.z) + 4);
      } else if (isle.kind === 'fort' && isle.batteries.some((b) => b.hp > 0)) {
        c.fillStyle = '#ff8a6a';
        c.font = 'bold 11px Georgia, serif';
        c.textAlign = 'center';
        c.fillText('✜', wx(isle.x), wz(isle.z) + 4);
      }
    }

    // gun range ring
    c.beginPath();
    c.arc(half, half, p.range * k, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(216,166,60,0.35)';
    c.setLineDash([3, 4]);
    c.lineWidth = 1;
    c.stroke();
    c.setLineDash([]);

    // other ships
    for (const s of m.ships) {
      if (s === p || !s.alive) continue;
      const x = wx(s.pos.x);
      const z = wz(s.pos.z);
      c.save();
      c.translate(x, z);
      c.rotate(s.yaw);
      c.beginPath();
      c.moveTo(0, -6);
      c.lineTo(3.4, 5);
      c.lineTo(0, 3);
      c.lineTo(-3.4, 5);
      c.closePath();
      c.fillStyle =
        s.faction === 'ghost' ? '#7bf0bd' : s.faction === 'merchant' ? '#e0d3b0' : s.faction === 'navy' ? '#ff6a56' : '#ffa0d6';
      c.fill();
      c.restore();
    }

    // wind streaks
    c.save();
    c.translate(half, half);
    c.rotate(m.wind.dir);
    c.strokeStyle = 'rgba(159,220,255,0.4)';
    c.lineWidth = 1;
    for (let i = -2; i <= 2; i++) {
      c.beginPath();
      c.moveTo(i * 14, -half + 12);
      c.lineTo(i * 14, -half + 30);
      c.stroke();
    }
    c.restore();

    // the player
    c.save();
    c.translate(half, half);
    c.rotate(p.yaw);
    c.beginPath();
    c.moveTo(0, -9);
    c.lineTo(5, 7);
    c.lineTo(0, 4);
    c.lineTo(-5, 7);
    c.closePath();
    c.fillStyle = '#ffffff';
    c.fill();
    c.strokeStyle = '#2a1a0c';
    c.lineWidth = 1;
    c.stroke();
    c.restore();

    c.restore();

    // bezel
    c.beginPath();
    c.arc(half, half, half - 2, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(216,166,60,0.6)';
    c.lineWidth = 2;
    c.stroke();
    c.fillStyle = 'rgba(232,213,168,0.75)';
    c.font = '9px Georgia, serif';
    c.textAlign = 'center';
    c.fillText('N', half, 12);
  }
}

function setBar(barId: string, txtId: string, frac: number, value: number): void {
  const bar = document.getElementById(barId) as HTMLElement;
  bar.style.width = `${clamp(frac, 0, 1) * 100}%`;
  (document.getElementById(txtId) as HTMLElement).textContent = String(Math.max(0, value));
}

function setReload(id: string, remaining: number, total: number): void {
  const el = document.getElementById(id) as HTMLElement;
  const ready = remaining <= 0;
  el.classList.toggle('ready', ready);
  const fill = el.querySelector('i') as HTMLElement;
  fill.style.width = `${clamp(1 - remaining / total, 0, 1) * 100}%`;
}
