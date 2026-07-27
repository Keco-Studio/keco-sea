import type { Game } from '../game/game';
import { SHIP_SPECS, type ShipClass } from '../entities/shipModel';

export interface Upgrades {
  gunnery: number;
  hull: number;
  powder: number;
  canvas: number;
  longGuns: number;
}

export interface UpgradeDef {
  name: string;
  desc: string;
  max: number;
  cost: (level: number) => number;
}

export const UPGRADE_DEFS: Record<keyof Upgrades, UpgradeDef> = {
  gunnery: {
    name: 'Drilled gun crews',
    desc: 'Run out and reload a tenth quicker at every level.',
    max: 5,
    cost: (l) => 320 + l * 260,
  },
  powder: {
    name: 'Corned powder',
    desc: 'Coarser grain, harder hitting. +13% shot damage.',
    max: 5,
    cost: (l) => 380 + l * 300,
  },
  longGuns: {
    name: 'Long nines',
    desc: 'Slimmer barrels that reach further out. +11% range.',
    max: 4,
    cost: (l) => 420 + l * 340,
  },
  hull: {
    name: 'Doubled planking',
    desc: 'Oak over oak below the waterline. +14% hull.',
    max: 5,
    cost: (l) => 360 + l * 290,
  },
  canvas: {
    name: 'Fine Dutch canvas',
    desc: 'Holds its shape in light airs. +5.5% top speed.',
    max: 5,
    cost: (l) => 300 + l * 240,
  },
};

export const SHIP_PRICES: Partial<Record<ShipClass, number>> = {
  sloop: 400,
  brig: 1100,
  frigate: 3200,
  galleon: 5400,
  manowar: 9800,
};

const ORDER: ShipClass[] = ['sloop', 'brig', 'frigate', 'galleon', 'manowar'];

let rebuild: (() => void) | null = null;

export function openShop(game: Game, toast: (msg: string) => void): void {
  const overlay = document.getElementById('port')!;
  const list = document.getElementById('shopList')!;
  overlay.classList.remove('hidden');

  rebuild = () => {
    (document.getElementById('portGold') as HTMLElement).textContent = String(Math.floor(game.gold));
    list.innerHTML = '';
    const p = game.player;

    // --- repairs and hands
    const services: [string, string, 'hull' | 'rig' | 'crew', number][] = [
      [
        'Careen and re-plank',
        `Hull ${Math.ceil(p.hull)} / ${Math.round(p.maxHull)}`,
        'hull',
        Math.ceil((p.maxHull - p.hull) * 1.5),
      ],
      ['Bend on new canvas', `Rigging at ${Math.ceil(p.sailHp)}%`, 'rig', Math.ceil((100 - p.sailHp) * 2.4)],
      [
        'Press more hands',
        `${Math.ceil(p.crew)} / ${p.maxCrew} aboard`,
        'crew',
        Math.ceil((p.maxCrew - p.crew) * 9),
      ],
    ];
    for (const [name, desc, kind, cost] of services) {
      list.appendChild(
        row(name, desc, cost <= 0 ? 'Nothing to do' : `${cost} ◉`, cost > 0 && game.gold >= cost, () => {
          if (game.buyService(kind)) {
            toast(`${name} — done`);
            rebuild?.();
          }
        }),
      );
    }

    // --- permanent upgrades
    for (const key of Object.keys(UPGRADE_DEFS) as (keyof Upgrades)[]) {
      const def = UPGRADE_DEFS[key];
      const lvl = game.upgrades[key];
      const maxed = lvl >= def.max;
      const cost = def.cost(lvl);
      list.appendChild(
        row(
          def.name,
          def.desc,
          maxed ? 'Best there is' : `${cost} ◉`,
          !maxed && game.gold >= cost,
          () => {
            if (game.buyUpgrade(key)) {
              toast(`${def.name} — level ${game.upgrades[key]}`);
              rebuild?.();
            }
          },
          `Level ${lvl} / ${def.max}`,
        ),
      );
    }

    // --- hulls for sale
    for (const cls of ORDER) {
      const price = SHIP_PRICES[cls]!;
      const spec = SHIP_SPECS[cls];
      const owned = game.player.cls === cls;
      list.appendChild(
        row(
          `Buy a ${spec.label}`,
          `${spec.gunsPerSide} guns a side · ${spec.crew} hands · ${(spec.topSpeed * 1.9438).toFixed(1)} kn`,
          owned ? 'Your ship' : `${price} ◉`,
          !owned && game.gold >= price,
          () => {
            if (game.buyShip(cls)) {
              toast(`She's yours — a ${spec.label}`);
              rebuild?.();
            }
          },
          owned ? 'Under your feet' : undefined,
        ),
      );
    }
  };
  rebuild();
}

export function closeShop(): void {
  document.getElementById('port')!.classList.add('hidden');
  rebuild = null;
}

function row(
  name: string,
  desc: string,
  buttonLabel: string,
  enabled: boolean,
  onClick: () => void,
  lvl?: string,
): HTMLElement {
  const el = document.createElement('div');
  el.className = 'shop-item';
  const main = document.createElement('div');
  main.className = 'si-main';
  main.innerHTML =
    `<div class="si-name">${name}</div>` +
    `<div class="si-desc">${desc}</div>` +
    (lvl ? `<div class="si-lvl">${lvl}</div>` : '');
  const btn = document.createElement('button');
  btn.textContent = buttonLabel;
  btn.disabled = !enabled;
  btn.addEventListener('click', onClick);
  el.append(main, btn);
  return el;
}
