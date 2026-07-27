import './style.css';
import * as THREE from 'three';
import { Game } from './game/game';
import { Input } from './game/input';
import { CAM_LABELS } from './game/camera';
import type { AmmoKind } from './entities/ship';

const viewport = document.getElementById('viewport')!;

const renderer = new THREE.WebGLRenderer({
  antialias: window.devicePixelRatio < 2,
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.85));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.appendChild(renderer.domElement);

const input = new Input(renderer.domElement);
const game = new Game(input);

function resize(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h);
  game.resize(w, h);
}
window.addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ UI wiring

const titleEl = document.getElementById('title')!;
const hudEl = document.getElementById('hud')!;
const pausedEl = document.getElementById('paused')!;
const gameoverEl = document.getElementById('gameover')!;

function startGame(): void {
  titleEl.classList.add('hidden');
  gameoverEl.classList.add('hidden');
  hudEl.classList.remove('hidden');
  game.newGame();
}

document.getElementById('btnStart')!.addEventListener('click', startGame);
document.getElementById('btnRestart')!.addEventListener('click', startGame);
document.getElementById('btnLeavePort')!.addEventListener('click', () => game.leavePort());

for (const b of document.querySelectorAll<HTMLElement>('.ammo-btn')) {
  b.addEventListener('click', () => game.setAmmo(b.dataset.ammo as AmmoKind));
}

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'enter' && game.state === 'title') startGame();
  if (k === 'm') game.audio.setMuted(!game.audio.muted);
  if (k === 'p' && (game.state === 'playing' || game.state === 'paused')) {
    game.state = game.state === 'playing' ? 'paused' : 'playing';
    pausedEl.classList.toggle('hidden', game.state !== 'paused');
  }
  if (k === 'escape' && game.state === 'port') game.leavePort();
  if (k === 'c' && game.state === 'playing') {
    const mode = game.rig.cycle();
    game.hud.toast(CAM_LABELS[mode]);
  }
});

// resume audio on the first real interaction — browsers insist
for (const ev of ['pointerdown', 'keydown'] as const) {
  window.addEventListener(ev, () => game.audio.resume(), { once: false });
}

// ------------------------------------------------------------------ loop

let last = performance.now();
let acc = 0;
let frames = 0;
let fps = 60;

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  acc += dt;
  frames++;
  if (acc > 1) {
    fps = frames / acc;
    acc = 0;
    frames = 0;
    // drop the resolution a notch on machines that are struggling
    if (fps < 34 && renderer.getPixelRatio() > 1) {
      renderer.setPixelRatio(Math.max(1, renderer.getPixelRatio() - 0.25));
    }
  }

  game.update(dt);
  input.endFrame(dt);
  renderer.render(game.scene, game.camera);
}

requestAnimationFrame(frame);

// expose a handle for debugging in the console
(window as unknown as { game: Game }).game = game;
