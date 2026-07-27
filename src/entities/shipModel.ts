import * as THREE from 'three';
import { Rng, clamp } from '../core/rng';

export type ShipClass = 'sloop' | 'brig' | 'frigate' | 'galleon' | 'manowar' | 'ghost';

export interface ShipSpec {
  cls: ShipClass;
  label: string;
  length: number;
  beam: number;
  draft: number;
  freeboard: number;
  masts: number;
  gunsPerSide: number;
  hull: number;
  crew: number;
  /** metres/second at full canvas on a beam reach */
  topSpeed: number;
  /** radians/second of yaw at full rudder and cruising speed */
  turnRate: number;
  reload: number;
  gunDamage: number;
  range: number;
  bounty: number;
  hullColor: string;
  trimColor: string;
  sailColor: string;
}

export const SHIP_SPECS: Record<ShipClass, ShipSpec> = {
  sloop: {
    cls: 'sloop', label: 'Sloop', length: 21, beam: 6.4, draft: 2.0, freeboard: 1.9,
    masts: 1, gunsPerSide: 4, hull: 90, crew: 22, topSpeed: 10.5, turnRate: 0.62,
    reload: 4.2, gunDamage: 8, range: 175, bounty: 120,
    hullColor: '#5d4426', trimColor: '#c9a24a', sailColor: '#efe6cf',
  },
  brig: {
    cls: 'brig', label: 'Brig', length: 30, beam: 8.6, draft: 2.8, freeboard: 2.3,
    masts: 2, gunsPerSide: 7, hull: 165, crew: 42, topSpeed: 9.2, turnRate: 0.44,
    reload: 5.4, gunDamage: 10, range: 205, bounty: 260,
    hullColor: '#4c3a24', trimColor: '#b8863a', sailColor: '#e8dcc2',
  },
  frigate: {
    cls: 'frigate', label: 'Frigate', length: 41, beam: 11.2, draft: 3.6, freeboard: 2.9,
    masts: 3, gunsPerSide: 11, hull: 300, crew: 78, topSpeed: 8.6, turnRate: 0.33,
    reload: 6.6, gunDamage: 12, range: 240, bounty: 520,
    hullColor: '#3f3323', trimColor: '#d8b25a', sailColor: '#efe8d4',
  },
  galleon: {
    cls: 'galleon', label: 'Galleon', length: 46, beam: 14.0, draft: 4.2, freeboard: 3.6,
    masts: 3, gunsPerSide: 12, hull: 400, crew: 96, topSpeed: 7.4, turnRate: 0.26,
    reload: 7.4, gunDamage: 13, range: 235, bounty: 780,
    hullColor: '#4a3520', trimColor: '#e0bb63', sailColor: '#f0e4c6',
  },
  manowar: {
    cls: 'manowar', label: 'Ship of the Line', length: 58, beam: 16.5, draft: 5.0, freeboard: 4.2,
    masts: 3, gunsPerSide: 16, hull: 640, crew: 150, topSpeed: 7.0, turnRate: 0.2,
    reload: 8.6, gunDamage: 15, range: 275, bounty: 1500,
    hullColor: '#2f2a22', trimColor: '#e8c76a', sailColor: '#f2ecdc',
  },
  ghost: {
    cls: 'ghost', label: 'Spectre', length: 50, beam: 13.5, draft: 4.0, freeboard: 3.4,
    masts: 3, gunsPerSide: 13, hull: 900, crew: 120, topSpeed: 9.6, turnRate: 0.34,
    reload: 5.2, gunDamage: 17, range: 300, bounty: 4000,
    hullColor: '#243028', trimColor: '#5f8f6a', sailColor: '#8fae94',
  },
};

export interface SailRef {
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  uniforms: { uTime: { value: number }; uBillow: { value: number }; uTatter: { value: number } };
  /** 0 = course (lowest), higher = topsail etc. */
  tier: number;
  /** the spar this canvas hangs from, braced round with the sail */
  yard?: THREE.Mesh;
  /** height of the spar, so furling can keep the head of the sail on it */
  headY: number;
  /** full drop of the sail when fully set */
  drop: number;
  /** true for fore-and-aft canvas, which is sheeted rather than braced */
  foreAndAft: boolean;
}

export interface ShipModel {
  root: THREE.Group;
  /** yaws/pitches with the sea; guns and masts hang off this */
  hull: THREE.Group;
  sails: SailRef[];
  flags: SailRef[];
  /** local-space muzzle positions, port and starboard, bow-to-stern */
  portGuns: THREE.Vector3[];
  starGuns: THREE.Vector3[];
  /** local-space anchor for the wake ribbon */
  sternPoint: THREE.Vector3;
  bowPoint: THREE.Vector3;
  mastTop: THREE.Vector3;
  dispose(): void;
}

// ---------------------------------------------------------------- hull loft

/** Half-beam multiplier along the hull, 0 at the stern post to 1 at the bow. */
function beamProfile(s: number): number {
  if (s >= 0.44) {
    const t = (s - 0.44) / 0.56;
    return Math.pow(Math.max(0, 1 - t * t), 0.62) * (1 - 0.02 * t);
  }
  const t = (0.44 - s) / 0.44;
  return 1 - 0.4 * t * t;
}

/** Keel line: deepest amidships, sweeping up at both ends. */
function keelProfile(s: number, draft: number): number {
  const t = Math.abs(s - 0.5) * 2;
  return -draft * (1 - Math.pow(t, 2.7) * 0.82);
}

/** Sheer: the deck rises toward bow and stern, more so aft. */
function deckProfile(s: number, freeboard: number): number {
  const fwd = Math.pow(clamp((s - 0.5) * 2, 0, 1), 2.1);
  const aft = Math.pow(clamp((0.5 - s) * 2, 0, 1), 1.9);
  return freeboard * (1 + fwd * 0.42 + aft * 0.85);
}

function buildHullGeometry(spec: ShipSpec, railHeight: number): THREE.BufferGeometry {
  const STATIONS = 30;
  const SECT = 9; // per side
  const L = spec.length;
  const halfBeam = spec.beam / 2;

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const hullCol = new THREE.Color(spec.hullColor);
  const trimCol = new THREE.Color(spec.trimColor);
  const bottomCol = new THREE.Color(spec.cls === 'ghost' ? '#1d2a22' : '#7a4a34');

  const cols = SECT * 2 + 1; // port edge .. keel .. starboard edge
  const c = new THREE.Color();

  for (let i = 0; i < STATIONS; i++) {
    const s = i / (STATIONS - 1);
    const z = (s - 0.5) * L;
    const b = beamProfile(s) * halfBeam;
    const keel = keelProfile(s, spec.draft);
    const deck = deckProfile(s, spec.freeboard);
    const top = deck + railHeight;

    for (let j = 0; j < cols; j++) {
      // u from -1 (port rail) through 0 (keel) to +1 (starboard rail)
      const u = (j / (cols - 1)) * 2 - 1;
      const au = Math.abs(u);
      const sign = u < 0 ? -1 : 1;
      // rounded bilge: full beam is reached before the rail
      const x = sign * b * Math.pow(Math.sin(au * Math.PI * 0.5), 0.7);
      const y = keel + (top - keel) * Math.pow(au, 1.35);
      positions.push(x, y, z);
      normals.push(0, 0, 0);

      if (y < -spec.draft * 0.15) c.copy(bottomCol);
      else if (y > deck - 0.25) c.copy(trimCol);
      else c.copy(hullCol);
      // subtle plank striping
      const plank = 0.88 + 0.12 * (Math.floor(y * 2.2) % 2);
      colors.push(c.r * plank, c.g * plank, c.b * plank);
    }
  }

  for (let i = 0; i < STATIONS - 1; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j;
      const b2 = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b2, b2, d, e);
    }
  }

  // ---- deck: a strip spanning the rails, slightly below the rail top
  const deckStart = positions.length / 3;
  for (let i = 0; i < STATIONS; i++) {
    const s = i / (STATIONS - 1);
    const z = (s - 0.5) * L;
    const b = beamProfile(s) * halfBeam * 0.965;
    const y = deckProfile(s, spec.freeboard);
    for (let k = 0; k < 2; k++) {
      const x = k === 0 ? -b : b;
      positions.push(x, y, z);
      normals.push(0, 1, 0);
      const shade = 0.82 + 0.18 * ((i * 7) % 3) / 2;
      const dc = new THREE.Color('#8a6b41').multiplyScalar(shade);
      colors.push(dc.r, dc.g, dc.b);
    }
  }
  for (let i = 0; i < STATIONS - 1; i++) {
    const a = deckStart + i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }

  // ---- transom: close the stern
  const transomStart = positions.length / 3;
  {
    const s = 0;
    const b = beamProfile(s) * halfBeam;
    const keel = keelProfile(s, spec.draft);
    const top = deckProfile(s, spec.freeboard) + railHeight;
    const z = -L / 2;
    for (let j = 0; j < cols; j++) {
      const u = (j / (cols - 1)) * 2 - 1;
      const au = Math.abs(u);
      const x = (u < 0 ? -1 : 1) * b * Math.pow(Math.sin(au * Math.PI * 0.5), 0.7);
      const y = keel + (top - keel) * Math.pow(au, 1.35);
      positions.push(x, y, z);
      normals.push(0, 0, -1);
      c.copy(trimCol).multiplyScalar(0.75 + 0.25 * au);
      colors.push(c.r, c.g, c.b);
    }
    positions.push(0, top, z);
    normals.push(0, 0, -1);
    colors.push(trimCol.r, trimCol.g, trimCol.b);
    const apex = transomStart + cols;
    for (let j = 0; j < cols - 1; j++) {
      indices.push(transomStart + j, apex, transomStart + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------- materials

const SAIL_VERT_HEAD = /* glsl */ `
uniform float uTime;
uniform float uBillow;
varying vec2 vSailUv;
`;

const SAIL_VERT_BODY = /* glsl */ `
  vSailUv = uv;
  float bu = sin(vSailUv.x * 3.14159265);
  float bv = sin(vSailUv.y * 3.14159265 * 0.82 + 0.32);
  float bell = bu * bv;
  float flutter = sin(vSailUv.x * 11.0 + uTime * 5.5) * 0.05 * (1.0 - vSailUv.y);
  transformed.z += (bell + flutter) * uBillow;
  // tilt the normal to match the billow so the canvas catches light
  objectNormal = normalize(vec3(
    -cos(vSailUv.x * 3.14159265) * bv * uBillow * 0.55,
    -bu * cos(vSailUv.y * 3.14159265 * 0.82 + 0.32) * uBillow * 0.4,
    1.0));
  vNormal = normalize(normalMatrix * objectNormal);
`;

const SAIL_FRAG_HEAD = /* glsl */ `
uniform float uTatter;
varying vec2 vSailUv;
float sailHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}
float sailNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sailHash(i), sailHash(i + vec2(1,0)), f.x),
             mix(sailHash(i + vec2(0,1)), sailHash(i + vec2(1,1)), f.x), f.y);
}
`;

const SAIL_FRAG_BODY = /* glsl */ `
  if (uTatter > 0.001) {
    float n = sailNoise(vSailUv * 7.0) * 0.6 + sailNoise(vSailUv * 19.0) * 0.4;
    // shot damage starts at the leech and eats inward
    float bias = 0.25 + 0.75 * (1.0 - vSailUv.y);
    if (n < uTatter * bias * 1.35) discard;
  }
`;

export function makeSailMaterial(color: string, opts: { canvasSeams?: boolean } = {}): {
  mat: THREE.MeshStandardMaterial;
  uniforms: SailRef['uniforms'];
} {
  const uniforms: SailRef['uniforms'] = {
    uTime: { value: 0 },
    uBillow: { value: 0.4 },
    uTatter: { value: 0 },
  };
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    side: THREE.DoubleSide,
    roughness: 0.92,
    metalness: 0,
    // canvas is thin: it glows a little when the sun is on the far side
    emissive: new THREE.Color(color).multiplyScalar(0.22),
    emissiveIntensity: 1,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uBillow = uniforms.uBillow;
    shader.uniforms.uTatter = uniforms.uTatter;
    shader.vertexShader = SAIL_VERT_HEAD + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n' + SAIL_VERT_BODY,
    );
    shader.fragmentShader = SAIL_FRAG_HEAD + shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      SAIL_FRAG_BODY + '\n#include <normal_fragment_begin>',
    );
    if (opts.canvasSeams) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
         float seam = smoothstep(0.46, 0.5, abs(fract(vSailUv.x * 5.0) - 0.5));
         gl_FragColor.rgb *= 1.0 - seam * 0.13;`,
      );
    }
  };
  mat.customProgramCacheKey = () => (opts.canvasSeams ? 'sail-seam' : 'sail');
  return { mat, uniforms };
}

// ---------------------------------------------------------------- assembly

const WOOD = (c: string, rough = 0.95) =>
  new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: 0, flatShading: true });

export function buildShip(spec: ShipSpec, seed = 1, opts: { colours?: string } = {}): ShipModel {
  const rng = new Rng(seed);
  const root = new THREE.Group();
  const hull = new THREE.Group();
  root.add(hull);

  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  const L = spec.length;
  const halfBeam = spec.beam / 2;
  const railHeight = spec.freeboard * 0.42 + 0.5;
  const ghost = spec.cls === 'ghost';

  // --- hull
  const hullGeo = track(buildHullGeometry(spec, railHeight));
  const hullMat = track(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0,
      flatShading: false,
      emissive: new THREE.Color(ghost ? '#0d2a1e' : '#000000'),
      emissiveIntensity: ghost ? 1.2 : 0,
    }),
  );
  hull.add(new THREE.Mesh(hullGeo, hullMat));

  const woodDark = track(WOOD(ghost ? '#1f2a23' : '#3a2c1c'));
  const woodMid = track(WOOD(ghost ? '#2b3a30' : '#6b5334'));
  const trimMat = track(WOOD(spec.trimColor, 0.6));
  const ironMat = track(new THREE.MeshStandardMaterial({ color: '#26241f', roughness: 0.55, metalness: 0.65 }));

  // --- stern castle: a raised quarterdeck with a rail
  const castleLen = L * 0.26;
  const castleH = spec.freeboard * 0.78;
  {
    const s0 = 0.02;
    const w = beamProfile(s0 + 0.1) * halfBeam * 1.86;
    const box = new THREE.Mesh(new THREE.BoxGeometry(w, castleH, castleLen), woodMid);
    box.position.set(0, deckProfile(0.14, spec.freeboard) + castleH / 2, -L / 2 + castleLen / 2 + L * 0.03);
    hull.add(box);
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(w * 1.02, 0.42, castleLen * 1.02),
      trimMat,
    );
    rail.position.copy(box.position).setY(box.position.y + castleH / 2 + 0.2);
    hull.add(rail);
    // stern windows
    const glass = track(
      new THREE.MeshStandardMaterial({
        color: ghost ? '#2f6b4c' : '#3c2f1c',
        emissive: new THREE.Color(ghost ? '#4fd8a0' : '#ffbe63'),
        emissiveIntensity: ghost ? 2.2 : 0.9,
        roughness: 0.4,
      }),
    );
    for (let i = 0; i < 4; i++) {
      const win = new THREE.Mesh(new THREE.BoxGeometry(w * 0.15, castleH * 0.42, 0.3), glass);
      win.position.set((i - 1.5) * w * 0.21, box.position.y + castleH * 0.06, box.position.z - castleLen / 2 - 0.1);
      hull.add(win);
    }
  }

  // --- forecastle
  {
    const w = beamProfile(0.86) * halfBeam * 1.7;
    const fc = new THREE.Mesh(new THREE.BoxGeometry(w, spec.freeboard * 0.42, L * 0.14), woodMid);
    fc.position.set(0, deckProfile(0.86, spec.freeboard) + spec.freeboard * 0.21, L * 0.36);
    hull.add(fc);
  }

  // --- rudder
  {
    const rud = new THREE.Mesh(new THREE.BoxGeometry(0.35, spec.draft * 1.25, L * 0.075), woodDark);
    rud.position.set(0, -spec.draft * 0.42, -L / 2 - L * 0.02);
    hull.add(rud);
  }

  // --- bowsprit
  const bowspritLen = L * 0.32;
  {
    const bs = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.3, bowspritLen, 6),
      woodMid,
    );
    bs.rotation.x = Math.PI / 2 - 0.28;
    bs.position.set(0, deckProfile(1, spec.freeboard) + 0.7, L / 2 + bowspritLen * 0.42);
    hull.add(bs);
  }

  // --- figurehead
  {
    const fig = new THREE.Mesh(new THREE.ConeGeometry(0.55, 2.2, 5), trimMat);
    fig.rotation.x = Math.PI / 2 + 0.35;
    fig.position.set(0, deckProfile(1, spec.freeboard) - 0.2, L / 2 + 0.6);
    hull.add(fig);
  }

  // --- guns
  const portGuns: THREE.Vector3[] = [];
  const starGuns: THREE.Vector3[] = [];
  {
    const barrelGeo = track(new THREE.CylinderGeometry(0.17, 0.24, 1.9, 6));
    barrelGeo.rotateZ(Math.PI / 2);
    const portGeo = track(new THREE.BoxGeometry(0.22, 1.05, 1.05));
    const n = spec.gunsPerSide;
    const inst = new THREE.InstancedMesh(barrelGeo, ironMat, n * 2);
    const portInst = new THREE.InstancedMesh(portGeo, woodDark, n * 2);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    let idx = 0;
    for (let i = 0; i < n; i++) {
      const s = 0.16 + (i / Math.max(1, n - 1)) * 0.66;
      const z = (s - 0.5) * L;
      const b = beamProfile(s) * halfBeam;
      const y = deckProfile(s, spec.freeboard) - 0.34;
      for (const side of [-1, 1] as const) {
        const muzzle = new THREE.Vector3(side * (b + 0.85), y, z);
        // with the bow at local +Z, starboard is local -X
        (side < 0 ? starGuns : portGuns).push(muzzle);
        m.compose(new THREE.Vector3(side * (b + 0.35), y, z), q, one);
        inst.setMatrixAt(idx, m);
        m.compose(new THREE.Vector3(side * (b + 0.02), y, z), q, one);
        portInst.setMatrixAt(idx, m);
        idx++;
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    portInst.instanceMatrix.needsUpdate = true;
    hull.add(inst, portInst);
    portGuns.sort((a, b) => b.z - a.z);
    starGuns.sort((a, b) => b.z - a.z);
  }

  // --- masts, yards, sails, rigging
  const sails: SailRef[] = [];
  const flags: SailRef[] = [];
  const mastHeight = L * (spec.masts === 1 ? 1.15 : 0.95);
  let tallestTop = new THREE.Vector3();

  const shroudPts: number[] = [];

  for (let mi = 0; mi < spec.masts; mi++) {
    // mi 0 is the foremast; the last one is the mizzen, right aft
    const frac = spec.masts === 1 ? 0.52 : 0.76 - (mi / (spec.masts - 1)) * 0.52;
    const s = frac;
    const z = (s - 0.5) * L;
    const base = deckProfile(s, spec.freeboard);
    // the main mast (middle) is the tallest
    const rel = spec.masts === 1 ? 1 : mi === Math.floor(spec.masts / 2) ? 1 : mi === 0 ? 0.88 : 0.78;
    const h = mastHeight * rel;

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.22 * rel, 0.42 * rel, h, 7), woodMid);
    mast.position.set(0, base + h / 2, z);
    hull.add(mast);

    const top = new THREE.Vector3(0, base + h, z);
    if (top.y > tallestTop.y) tallestTop = top.clone();

    // shrouds down to the rail
    const bWidth = beamProfile(s) * halfBeam;
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < 4; k++) {
        const sx = side * bWidth * (0.55 + k * 0.14);
        shroudPts.push(0, base + h * 0.72, z, sx, base + 0.4, z + (k - 1.5) * 0.7);
      }
    }
    // forestay
    if (mi === 0) shroudPts.push(0, base + h * 0.9, z, 0, deckProfile(1, spec.freeboard) + 1.2, L / 2 + bowspritLen * 0.8);
    if (mi > 0) {
      const pf = spec.masts === 1 ? 0.52 : 0.76 - ((mi - 1) / (spec.masts - 1)) * 0.52;
      const pz = (pf - 0.5) * L;
      shroudPts.push(0, base + h * 0.86, z, 0, deckProfile(pf, spec.freeboard) + mastHeight * 0.5, pz);
    }

    // square sails on 2-3 yards
    const tiers = spec.masts === 1 ? 2 : rel > 0.85 ? 3 : 2;
    for (let t = 0; t < tiers; t++) {
      const sw = spec.beam * (1.42 - t * 0.16) * (rel * 0.55 + 0.45);
      const sh = h * (0.2 - t * 0.018);
      // the spar the canvas is bent to; the sail hangs below it
      const headY = base + h * (0.34 + t * 0.24) + sh / 2;

      const yardGroup = new THREE.Group();
      const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, sw * 1.12, 5), woodDark);
      yard.rotation.z = Math.PI / 2;
      yardGroup.add(yard);
      yardGroup.position.set(0, headY, z);
      hull.add(yardGroup);

      const { mat, uniforms } = makeSailMaterial(opts.colours ?? spec.sailColor, { canvasSeams: true });
      track(mat);
      if (ghost) {
        mat.transparent = true;
        mat.opacity = 0.62;
        mat.emissive = new THREE.Color('#39705a');
        mat.emissiveIntensity = 0.9;
      }
      const geo = track(new THREE.PlaneGeometry(sw, sh, 10, 8));
      const sail = new THREE.Mesh(geo, mat);
      sail.position.set(0, headY - sh / 2, z);
      hull.add(sail);
      sails.push({ mesh: sail, mat, uniforms, tier: t, yard: yardGroup as unknown as THREE.Mesh, headY, drop: sh, foreAndAft: false });
    }

    // lateen mizzen for the aftmost mast on multi-masted ships
    if (spec.masts > 1 && mi === spec.masts - 1) {
      const { mat, uniforms } = makeSailMaterial(opts.colours ?? spec.sailColor);
      track(mat);
      if (ghost) {
        mat.transparent = true;
        mat.opacity = 0.6;
      }
      const g = track(new THREE.PlaneGeometry(h * 0.3, h * 0.28, 8, 8));
      const m2 = new THREE.Mesh(g, mat);
      m2.rotation.y = Math.PI / 2;
      m2.position.set(0, base + h * 0.3, z - h * 0.16);
      hull.add(m2);
      sails.push({ mesh: m2, mat, uniforms, tier: 0, headY: base + h * 0.3, drop: h * 0.28, foreAndAft: true });
    }
  }

  // jib
  {
    const { mat, uniforms } = makeSailMaterial(opts.colours ?? spec.sailColor);
    track(mat);
    if (ghost) {
      mat.transparent = true;
      mat.opacity = 0.6;
    }
    const jibGeo = track(new THREE.PlaneGeometry(L * 0.2, L * 0.2, 8, 8));
    const jib = new THREE.Mesh(jibGeo, mat);
    jib.rotation.y = Math.PI / 2;
    jib.position.set(0, deckProfile(1, spec.freeboard) + L * 0.14, L * 0.42);
    hull.add(jib);
    sails.push({
      mesh: jib, mat, uniforms, tier: 1,
      headY: deckProfile(1, spec.freeboard) + L * 0.14, drop: L * 0.2, foreAndAft: true,
    });
  }

  if (shroudPts.length) {
    const g = track(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(shroudPts, 3));
    const lm = track(
      new THREE.LineBasicMaterial({ color: ghost ? '#4a6b58' : '#1d1710', transparent: true, opacity: 0.75 }),
    );
    hull.add(new THREE.LineSegments(g, lm));
  }

  // --- colours at the masthead
  {
    const flagCol = opts.colours ?? (ghost ? '#6ad2a4' : '#141414');
    const { mat, uniforms } = makeSailMaterial(flagCol);
    track(mat);
    const g = track(new THREE.PlaneGeometry(L * 0.14, L * 0.085, 10, 4));
    g.translate(L * 0.07, 0, 0);
    const flag = new THREE.Mesh(g, mat);
    flag.position.copy(tallestTop).add(new THREE.Vector3(0, -L * 0.05, 0));
    hull.add(flag);
    flags.push({ mesh: flag, mat, uniforms, tier: 0, headY: flag.position.y, drop: L * 0.085, foreAndAft: true });
    uniforms.uBillow.value = 0.55;
  }

  // --- stern lanterns
  {
    const lampMat = track(
      new THREE.MeshStandardMaterial({
        color: ghost ? '#8ff0c4' : '#ffcf85',
        emissive: new THREE.Color(ghost ? '#3ff0a8' : '#ff9c2a'),
        emissiveIntensity: 2.4,
        roughness: 0.4,
      }),
    );
    const g = track(new THREE.SphereGeometry(0.34, 8, 6));
    for (const side of [-1, 1] as const) {
      const lamp = new THREE.Mesh(g, lampMat);
      lamp.position.set(side * halfBeam * 0.45, deckProfile(0.03, spec.freeboard) + castleH + 0.9, -L / 2 + 1.6);
      hull.add(lamp);
    }
  }

  // --- a little clutter so decks don't read as empty
  {
    const barrelGeo = track(new THREE.CylinderGeometry(0.42, 0.42, 0.95, 7));
    const n = 4 + Math.floor(L / 14);
    const inst = new THREE.InstancedMesh(barrelGeo, woodDark, n);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < n; i++) {
      const s = rng.float(0.3, 0.82);
      const b = beamProfile(s) * halfBeam;
      m.compose(
        new THREE.Vector3(rng.float(-b * 0.6, b * 0.6), deckProfile(s, spec.freeboard) + 0.48, (s - 0.5) * L),
        q,
        one,
      );
      inst.setMatrixAt(i, m);
    }
    inst.instanceMatrix.needsUpdate = true;
    hull.add(inst);
  }

  return {
    root,
    hull,
    sails,
    flags,
    portGuns,
    starGuns,
    sternPoint: new THREE.Vector3(0, 0, -L / 2 - 1),
    bowPoint: new THREE.Vector3(0, 0, L / 2),
    mastTop: tallestTop,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
