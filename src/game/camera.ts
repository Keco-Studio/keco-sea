import * as THREE from 'three';
import type { Ship } from '../entities/ship';
import { waveHeight } from '../world/waves';
import { clamp } from '../core/rng';

export type CamMode = 'chase' | 'quarterdeck' | 'broadside' | 'masthead';
export const CAM_MODES: CamMode[] = ['chase', 'quarterdeck', 'broadside', 'masthead'];
export const CAM_LABELS: Record<CamMode, string> = {
  chase: 'Following sea',
  quarterdeck: 'Quarterdeck',
  broadside: 'Beam on',
  masthead: 'Masthead',
};

/** Chase camera with a bit of swell in it, plus a shake channel for gunnery. */
export class ShipCamera {
  mode: CamMode = 'chase';
  private pos = new THREE.Vector3(0, 30, -60);
  private look = new THREE.Vector3();
  private shake = 0;
  private shakeSeed = Math.random() * 100;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  cycle(): CamMode {
    this.mode = CAM_MODES[(CAM_MODES.indexOf(this.mode) + 1) % CAM_MODES.length];
    return this.mode;
  }

  kick(amount: number): void {
    this.shake = Math.min(2.2, this.shake + amount);
  }

  update(dt: number, time: number, ship: Ship, lookX: number, lookY: number, zoom: number): void {
    const L = ship.spec.length;
    const fwd = ship.forward;
    const right = ship.right;
    const base = ship.model.root.position;

    // where the camera wants to be, in ship-relative terms
    let offset: THREE.Vector3;
    let target: THREE.Vector3;
    switch (this.mode) {
      case 'quarterdeck':
        offset = new THREE.Vector3()
          .addScaledVector(fwd, -L * 0.34)
          .add(new THREE.Vector3(0, ship.spec.freeboard + 4.6, 0));
        target = new THREE.Vector3().copy(base).addScaledVector(fwd, L * 1.4).setY(base.y + 6);
        break;
      case 'broadside':
        offset = new THREE.Vector3()
          .addScaledVector(right, L * 2.2 * zoom)
          .addScaledVector(fwd, -L * 0.1)
          .add(new THREE.Vector3(0, L * 0.42, 0));
        target = new THREE.Vector3().copy(base).setY(base.y + L * 0.24);
        break;
      case 'masthead':
        offset = new THREE.Vector3()
          .addScaledVector(fwd, -L * 0.55 * zoom)
          .add(new THREE.Vector3(0, L * 1.5 * zoom, 0));
        target = new THREE.Vector3().copy(base).addScaledVector(fwd, L * 0.9);
        break;
      default:
        offset = new THREE.Vector3()
          .addScaledVector(fwd, -L * 2.05 * zoom)
          .add(new THREE.Vector3(0, L * 0.66 * zoom, 0));
        target = new THREE.Vector3().copy(base).addScaledVector(fwd, L * 0.75).setY(base.y + L * 0.3);
    }

    // swing the view with the mouse — you are conning the ship, not the camera
    const swing = lookX * 0.85;
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), -swing);
    target.sub(base).applyAxisAngle(new THREE.Vector3(0, 1, 0), -swing * 0.55).add(base);
    target.y -= lookY * L * 0.5;

    const want = new THREE.Vector3().copy(base).add(offset);
    // keep the lens out of the water
    const sea = waveHeight(want.x, want.z, time) + 3.2;
    want.y = Math.max(want.y, sea);

    const k = 1 - Math.pow(0.0016, dt);
    this.pos.lerp(want, clamp(k * (this.mode === 'quarterdeck' ? 1.6 : 1), 0, 1));
    this.look.lerp(target, clamp(k * 1.5, 0, 1));

    // recoil
    if (this.shake > 0.001) {
      this.shake *= Math.pow(0.02, dt);
      const s = this.shake;
      const t = time * 34 + this.shakeSeed;
      this.pos.x += Math.sin(t * 1.7) * s * 0.9;
      this.pos.y += Math.sin(t * 2.3) * s * 0.7;
      this.pos.z += Math.cos(t * 1.9) * s * 0.9;
    }

    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
    // a slow roll on the horizon sells the swell
    this.camera.rotateZ(Math.sin(time * 0.42) * 0.012 + ship.model.hull.rotation.z * 0.18);
  }

  snapTo(ship: Ship): void {
    const L = ship.spec.length;
    this.pos.copy(ship.model.root.position).addScaledVector(ship.forward, -L * 1.35).add(new THREE.Vector3(0, L * 0.5, 0));
    this.look.copy(ship.model.root.position);
  }
}
