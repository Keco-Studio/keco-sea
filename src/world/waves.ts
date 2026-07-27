/**
 * Gerstner wave field — the single source of truth for the sea surface.
 *
 * The same wave train drives the ocean vertex shader (GPU) and the buoyancy
 * sampler (CPU), so hulls sit exactly in the water they appear to sit in.
 * The GLSL is generated from the constants below, which is the only way to
 * guarantee the two never drift apart.
 */

export interface Wave {
  /** direction of travel, normalised at construction */
  dx: number;
  dz: number;
  /** crest-to-crest distance, metres */
  length: number;
  /** 0..1; sum across waves must stay below 1 or crests self-intersect */
  steepness: number;
}

const G = 9.81;

function norm(dx: number, dz: number): [number, number] {
  const m = Math.hypot(dx, dz) || 1;
  return [dx / m, dz / m];
}

function mk(dx: number, dz: number, length: number, steepness: number): Wave {
  const [nx, nz] = norm(dx, dz);
  return { dx: nx, dz: nz, length, steepness };
}

/** The swell. Ordered long-to-short so the big rollers dominate. */
export const WAVES: Wave[] = [
  mk(1.0, 0.34, 63, 0.22),
  mk(-0.7, 0.92, 31, 0.17),
  mk(0.42, -1.0, 17.5, 0.14),
  mk(-1.0, -0.28, 9.5, 0.09),
];

/** Global amplitude multiplier — weather turns this up, calms turn it down. */
export const seaState = { amp: 1.0, target: 1.0 };

export function updateSeaState(dt: number): void {
  seaState.amp += (seaState.target - seaState.amp) * Math.min(1, dt * 0.35);
}

/** Wavenumber k = 2π/L. */
const k = (w: Wave) => (Math.PI * 2) / w.length;
/** Phase speed of a deep-water gravity wave. */
const c = (w: Wave) => Math.sqrt(G / k(w));
/** Gerstner amplitude for a given steepness. */
const amp = (w: Wave) => w.steepness / k(w);

/**
 * Displace a rest-position point by the wave field.
 * Writes into `out` as [x, y, z].
 */
export function gerstner(x0: number, z0: number, t: number, out: number[]): void {
  let x = x0;
  let y = 0;
  let z = z0;
  const A = seaState.amp;
  for (const w of WAVES) {
    const kk = k(w);
    const a = amp(w) * A;
    const f = kk * (w.dx * x0 + w.dz * z0 - c(w) * t);
    const cf = Math.cos(f);
    x += w.dx * a * cf;
    z += w.dz * a * cf;
    y += a * Math.sin(f);
  }
  out[0] = x;
  out[1] = y;
  out[2] = z;
}

const _tmp: number[] = [0, 0, 0];

/**
 * Height of the surface directly above/below a world XZ position.
 *
 * Gerstner waves displace horizontally, so the rest position that lands on a
 * given world XZ has to be recovered. Two fixed-point iterations get within a
 * few centimetres, which is far below what a rolling hull can show.
 */
export function waveHeight(x: number, z: number, t: number): number {
  let px = x;
  let pz = z;
  for (let i = 0; i < 2; i++) {
    gerstner(px, pz, t, _tmp);
    px += x - _tmp[0];
    pz += z - _tmp[2];
  }
  gerstner(px, pz, t, _tmp);
  return _tmp[1];
}

/** Surface normal, from finite differences of the height field. */
export function waveNormal(x: number, z: number, t: number, out: { x: number; y: number; z: number }): void {
  const e = 1.2;
  const hL = waveHeight(x - e, z, t);
  const hR = waveHeight(x + e, z, t);
  const hD = waveHeight(x, z - e, t);
  const hU = waveHeight(x, z + e, t);
  const nx = hL - hR;
  const nz = hD - hU;
  const ny = 2 * e;
  const m = Math.hypot(nx, ny, nz) || 1;
  out.x = nx / m;
  out.y = ny / m;
  out.z = nz / m;
}

/**
 * GLSL twin of `gerstner`, unrolled from WAVES so the GPU surface and the CPU
 * surface are the same surface.
 */
export function waveGLSL(): string {
  const body = WAVES.map((w) => {
    const kk = k(w).toFixed(6);
    const cc = c(w).toFixed(6);
    const aa = amp(w).toFixed(6);
    return `  {
    float f = ${kk} * (${w.dx.toFixed(6)} * p.x + ${w.dz.toFixed(6)} * p.y - ${cc} * t);
    float a = ${aa} * ampScale;
    d.x += ${w.dx.toFixed(6)} * a * cos(f);
    d.z += ${w.dz.toFixed(6)} * a * cos(f);
    d.y += a * sin(f);
  }`;
  }).join('\n');

  return `
vec3 gerstnerDisplace(vec2 p, float t, float ampScale) {
  vec3 d = vec3(p.x, 0.0, p.y);
${body}
  return d;
}
`;
}

/** Peak-to-trough amplitude of the whole train — used for camera clearance. */
export function waveMaxAmplitude(): number {
  return WAVES.reduce((s, w) => s + amp(w), 0) * seaState.amp;
}
