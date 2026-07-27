# Tides of Fortune

A naval warfare game in the browser — Caribbean, age of sail, black powder and
plunder. Built with Three.js and TypeScript. Every asset is generated at
runtime: no models, no textures, no audio files, no network requests.

```bash
npm install
npm run dev      # http://localhost:5300
```

## Sailing her

| Key | |
|---|---|
| `W` `S` | let out / take in canvas |
| `A` `D` | put the helm over |
| `Q` `E` | fire the port / starboard broadside |
| `1` `2` `3` | round · chain · grape shot |
| `F` | board a crippled prize · put in at Port Royal |
| `Space` | drop anchor (crash stop) |
| `C` | change view · `M` mute · `P` pause |
| mouse | swing the view · wheel to zoom |

The wind is the whole game. You cannot sail within about 35° of the wind's
eye — try and you go into irons and lose steerage. A beam reach is fastest;
running dead downwind blankets the fore canvas and costs you a third of your
speed. The compass rose shows the wind's bearing, the red no-go cone, and the
green arcs where the rig actually draws.

Guns fire abeam, so a fight is about geometry: get your broadside onto her
while keeping her guns off you. Elevation is laid automatically for the range,
but the shot takes three or four seconds to arrive, so a turning target will
be somewhere else by then.

- **Round shot** holes the hull.
- **Chain shot** is for the rigging — cripple a runner before she is over the horizon.
- **Grape** sweeps the deck. Kill enough of her crew and she cannot work her guns, reload, or steer.

A ship beaten below about a third of her hull or crew has *struck*, and can be
boarded with `F` for far more gold than sinking her is worth. Boarding is
resolved on crew numbers, so soften her with grape first.

Port Royal sits in the middle of the map, marked ⚓ on the minimap. Take in
sail, close the jetty, and `F` to careen, re-rig, press more hands, buy
permanent upgrades, or trade up through sloop → brig → frigate → galleon →
ship of the line.

Waves of the King's navy and rival pirates come at you continuously, and every
fifth wave something older comes up from below.

## How it is put together

```
src/
  world/waves.ts       Gerstner wave field — the single source of truth
  world/ocean.ts       the sea surface (vertex displacement, foam, shallows)
  world/sky.ts         sky dome, weather presets, sun/moon rig, rain
  world/islands.ts     procedural islands, palms, Port Royal, shore forts
  entities/ballistics.ts   numerically-solved gunnery range tables
  entities/shipModel.ts    lofted hulls, masts, sails, guns, rigging
  entities/ship.ts         sailing physics, gunnery, damage, sinking
  entities/ai.ts           enemy captains
  entities/projectiles.ts  shot in flight and what it hits
  fx/particles.ts      powder smoke, spray, splinters, fire
  fx/wake.ts           the foam ribbon astern
  game/game.ts         the game itself: waves, economy, boarding
  audio/audio.ts       synthesised guns, sea, wind, and an original shanty
  ui/                  HUD, compass, minimap, chandlery
```

Three details worth calling out:

**One sea, two consumers.** `waves.ts` defines the wave train once and emits
both the CPU sampler used for buoyancy and the GLSL used by the ocean shader,
generated from the same constants. Hulls sit in exactly the water you can see.

**The guns are laid from a solved table, not a formula.** The textbook
`R = v² sin(2θ)/g` is wrong here, because the projectile integrator also
applies drag. `ballistics.ts` builds its range table by running the same
integration the shot will actually fly, then inverts it — so the elevation is
right by construction rather than by fudge factor.

**Shot is not stopped by every passing crest.** Collision with the sea is
tested against a surface nearer the mean water line than the real one. Testing
the true surface eats most of a flat trajectory and turns gunnery into a
lottery; the splash is still drawn on the real wave.

## Audio

Everything is synthesised through the Web Audio API at runtime — guns are
filtered noise bursts over a pitch-swept sine, the sea is pink noise through a
slowly swept lowpass, gulls are bent sawtooths. The music is an original tune
in D minor with a 6/8 lilt, scheduled a beat at a time, with a drum layer that
fades up as enemy guns come within range.
