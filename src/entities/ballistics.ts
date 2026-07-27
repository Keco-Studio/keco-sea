/**
 * Gunnery tables.
 *
 * The textbook `R = v² sin(2θ) / g` is wrong for these shot, because the
 * integrator that actually flies them also applies air drag. Rather than
 * fudge a correction factor, the range table below is built by running the
 * *same* integration the projectile system uses, then inverted. Elevations
 * taken from it put the ball where the gunner intended.
 */

export const MUZZLE_SPEED = 72;
export const GRAVITY = 9.81;

export type ShotKind = 'round' | 'chain' | 'grape';

/** Velocity lost per second, per shot type. Must match Projectiles.update. */
export const SHOT_DRAG: Record<ShotKind, number> = {
  round: 0.015,
  chain: 0.06,
  grape: 0.55,
};

const STEPS = 160;
const MAX_ELEV = Math.PI / 4;
const SIM_DT = 1 / 120;

/** Flat range for one elevation, integrated exactly as the ball will fly. */
function simulateRange(elev: number, drag: number): number {
  let x = 0;
  let y = 0;
  let vx = MUZZLE_SPEED * Math.cos(elev);
  let vy = MUZZLE_SPEED * Math.sin(elev);
  for (let i = 0; i < 2400; i++) {
    vy -= GRAVITY * SIM_DT;
    const k = Math.max(0, 1 - drag * SIM_DT);
    vx *= k;
    vy *= k;
    const prevY = y;
    x += vx * SIM_DT;
    y += vy * SIM_DT;
    // `prevY >= 0` and not `> 0`: at zero elevation the ball leaves the muzzle
    // already falling, and that case must resolve to zero range rather than
    // running to the end of the loop and reporting a flat shot as unlimited.
    if (vy < 0 && y <= 0 && prevY >= 0) {
      // land between the last two samples
      const t = prevY / (prevY - y);
      return x - vx * SIM_DT * (1 - t);
    }
  }
  return x;
}

interface Table {
  /** range in metres at each of STEPS elevations */
  ranges: Float64Array;
  max: number;
}

const tables = new Map<ShotKind, Table>();

function tableFor(kind: ShotKind): Table {
  let t = tables.get(kind);
  if (t) return t;
  const ranges = new Float64Array(STEPS);
  let max = 0;
  for (let i = 0; i < STEPS; i++) {
    const elev = (i / (STEPS - 1)) * MAX_ELEV;
    ranges[i] = simulateRange(elev, SHOT_DRAG[kind]);
    if (ranges[i] > max) max = ranges[i];
  }
  t = { ranges, max };
  tables.set(kind, t);
  return t;
}

/**
 * Barrel elevation, in radians, that lands a shot `dist` metres away.
 * Beyond the piece's reach it returns the elevation for maximum range.
 */
export function elevationFor(dist: number, kind: ShotKind = 'round'): number {
  const { ranges } = tableFor(kind);
  if (dist <= ranges[0]) return 0;
  for (let i = 1; i < STEPS; i++) {
    if (ranges[i] >= dist) {
      const span = ranges[i] - ranges[i - 1];
      const f = span > 1e-6 ? (dist - ranges[i - 1]) / span : 0;
      return ((i - 1 + f) / (STEPS - 1)) * MAX_ELEV;
    }
    // past the crest of the table the range starts falling again
    if (ranges[i] < ranges[i - 1]) break;
  }
  return maxRangeElevation(kind);
}

/** The elevation that throws the shot furthest. */
export function maxRangeElevation(kind: ShotKind = 'round'): number {
  const { ranges } = tableFor(kind);
  let best = 0;
  let bestI = 0;
  for (let i = 0; i < STEPS; i++) {
    if (ranges[i] > best) {
      best = ranges[i];
      bestI = i;
    }
  }
  return (bestI / (STEPS - 1)) * MAX_ELEV;
}

/** Greatest distance this shot can be thrown. */
export function maxRange(kind: ShotKind = 'round'): number {
  return tableFor(kind).max;
}
