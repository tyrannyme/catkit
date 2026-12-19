# CatKit effects, version 1

An effect set is UTF-8 JSON in `effects/<set>.fx.json`. Each named effect plays independently. This complete file doubles as a test case.

```json
{
  "format": "particle-effects",
  "version": 1,
  "kinds": {
    "dot": { "shape": "glow", "colors": ["FFFFFF", "000000"], "life": [2, 2], "radius": [10, 0], "leaves": { "kind": "dust", "every": 1 }, "becomes": "dust" },
    "dust": { "shape": "ball", "colors": ["888888", "tint"], "life": [2, 2], "radius": [5, 5] }
  },
  "effects": {
    "pulse": { "loop": 4, "emit": [{ "kind": "dot", "for": 4, "every": 2, "speed": [600, 600] }] }
  }
}
```

All four top-level fields are required. Readers also take `"format": "catkit-effects"`, the same format under an earlier name, and CatKit writes it back as `particle-effects`. Names match `^[a-z][a-z0-9_]{0,63}$`. Avoid reserved device names for filenames. Reject unknown fields, unsupported versions, missing kind references and cycles through either child field, even in unused rows. All table numbers are integers. Ranges include both ends. Units are millimetres, seconds for rates, ticks (1/60 s) for times, degrees for angles and thousandths (‰) for fractions. Use a right-handed frame with +Y up and +Z out. Keep fractions during simulation.

## Kinds

| Field | Values and default |
| --- | --- |
| shape | Required. See drawing below. |
| colors | Required. 2–4 six-digit sRGB hex strings without #, or the word `tint` in any slot. |
| life | Required [minimum, maximum] ticks, 1–3600. Minimum ≤ maximum here and for speed. |
| radius | Required [birth, death] in mm, 0–10000. Half-width for streaks and ribbons. |
| grow | Radius curve, linear (default), early or late. |
| vary | 0–500, default 0. One random radius adjustment ± this many ‰ for the whole life. |
| fade | 0–1000, default 0. Last ‰ of life spent fading linearly to transparent. |
| rise | −30000 to 30000 mm/s² along world Y, default 0. Gravity is −9800. |
| drag | 0–1000, default 0. Fraction of own velocity lost each tick. |
| wind | 0–1000, default 0. Fraction of world wind added to motion. |
| stretch | 1–30, default 3. Streak length in ticks of current world motion. |
| motion | What a streak follows: world (default) is its world motion, own leaves out the mount's velocity. Use own for sparks of a hit on something fast. Other shapes ignore it. |
| becomes | Optional name of a non-ribbon kind born on death, keeping velocity. |
| leaves | Optional object with required kind and every (1–600). Give birth at rest at ages 0, every, twice every and so on below life. |

## Effects and emitters

An effect has a required nonempty `emit` array of emitter objects, optional `loop` (0–3600 ticks, default 0 plays once) and optional `seed` (0–65535, default 1).

| Emitter field | Values and default |
| --- | --- |
| kind | Required kind name. |
| at | 0–3600, default 0. First birth tick. |
| for | 0–3600, default 0 for a single burst at at. Otherwise emit while tick < at + for. |
| every | 1–600, default 1. Emit at at + n × every for n starting at 0. |
| count | 1–200, default 1. Births each time. Must be 1 for ribbons. |
| offset | XYZ position, each −10000 to 10000, default [0,0,0]. |
| area | XYZ box half-sizes, each 0–10000, default [0,0,0]. |
| dir | Nonzero XYZ axis, each −1000 to 1000, default [0,1000,0]. Normalize it. |
| spread | 0–180, default 0. Cone half-angle around dir. |
| speed | [minimum, maximum] 0–50000 mm/s, default [0,0]. |
| inherit | 0–1000, default 0. Fraction of mount velocity added once at birth. |
| space | world (default) or local. Local rides the mount and ignores inherit and wind. |

For loops use tick modulo loop for scheduling only. Require at < loop and at + for ≤ loop. Living particles, credit and birth numbers carry over.

## Starting and ticking

Start at tick 0. At start and each tick supply the mount pose (origin and orientation) **and** its world velocity in mm/s, even at tick 0. Never infer velocity from poses. Defaults are identity pose, zero velocity and wind (mm/s), white tint and amount 1000 (0–1000). At start only, mix a play number (default 0) into the seed and set size (0–100000 ‰, default 1000). Multiply offset, area, speed, rise and radii by size/1000 once. External motion, time and angles stay unchanged.

1. Move all previously living particles. Add rise/60 to vertical velocity, multiply velocity by (1 − drag/1000), then add (velocity + wind × kind.wind/1000)/60 to position. Wind never accumulates. For local particles transform world up into the current mount frame before applying rise. Transform local positions and velocities by the current pose for drawing. World speed for a local streak or conversion includes the supplied mount velocity.
2. Increment age. At age = life remove the particle after this last move and spawn becomes there with its own world velocity (exclude wind drift). Otherwise check leaves. Both children are world particles at the parent's current world position. Multiply the inherited radius variation factor by the child's own. Each birth takes the current tint and keeps it. Process age-zero leaves recursively, including on emitter births. No newborn moves or ages this tick.
3. Unless stopped, at each scheduled time add count × amount to that emitter's initially zero credit. Emit once per 1000 and retain the remainder. Thus a single count-1 burst at amount 999 emits nothing. Stop disables emitters only. Children continue until all particles die.

   A fast mount moves several metres in a tick, so the births of one tick spread along its path instead of bunching at its end. When n births come from an emitter on a tick, birth i, counting from 0, starts behind its usual place by

   mount velocity / 60 × every × (n − 1 − i) / n × (1000 − inherit) / 1000

   - The last birth is always at the mount, so nothing changes for n = 1, ribbons included, or for a mount at rest.
   - n is the number of births on that tick after `amount` is applied, not `count`.
   - A birth that inherits all the velocity moves along with the mount, so it isn't placed behind it.
   - Only world emitters with `for` above 0 spread. Local emitters and bursts don't. For separate puffs from a moving mount, use bursts.
   - Births spread only where a ribbon from the same emitter would be unbroken. Otherwise they would land behind the place the mount started from. So nothing spreads on an emitter's first scheduled tick after the start, after a tick with amount 0, or in a new pass of the loop. With `at` 0 and `for` equal to `loop` the passes join, so there it spreads. A scheduled tick counts even when its credit gives no birth.
4. Draw the result. Repeat at 60 Hz.

Sample offset plus a uniform point in the area box and a velocity uniformly distributed in direction over the cone's solid angle (uniform azimuth and cosine), times sampled speed. Both turn with the mount at birth. Sample life, speed, each area coordinate and variation independently and uniformly over inclusive integer ranges. Randomness must repeat for identical inputs within a player. Derive samples from the mixed seed, emitter index and actual birth number starting at zero, and for children from parent randomness and parent age. Skipped births consume no numbers. Generators may differ between players.

## Drawing

Use t = age/life, starting at zero. Death endpoints are approached but never drawn. Interpolate consecutive evenly spaced colors linearly in sRGB bytes. Interpolate radius using t for linear, 1 − (1 − t)² for early or t² for late. Opacity is 1 for zero fade, otherwise min(1, (1 − t) × 1000/fade). Blend over what is behind. Players without blending may mix toward sky or fog instead.

- **ball** is a lit sphere. The fully lit part shows the given color. A fading ball may soften toward its rim.
- **glow** is unlit with the given center color. A player may darken the rim a little, to no less than 90% of the color in sRGB: white that gets darker turns grey against a bright sky.
- **shard** is a tumbling lit flat triangle.
- **streak** is unlit and extends back from the center by world velocity × stretch/60, including wind drift. The tail may darken as little as a glow's rim. With motion own, first take away what is left of the mount's velocity: for a world particle the part it inherited, reduced by drag each tick like the rest, and for a local one the mount's velocity now. A particle born through becomes keeps its parent's part.
- **ribbon** joins successive living knots of one emitter as a continuous unlit strip, using each knot's width and color. Each leaves parent gets its own strip. Break on stop or zero amount. Break at every loop boundary unless `at` is 0 and `for` equals `loop`. Ordinary intervals and fractional skips keep the connection. The newest knot is the end, even when the mount has moved on.

Near the eye a particle can fill the picture, and sparks turn into flat planks. Players limit the width on screen by shrinking a particle for drawing only, and let the game set the limits. CatKit's players limit twice the radius, at the particle's distance from the eye, to these shares of the picture's height: 25 ‰ for streaks, 70 ‰ for ribbons and 500 ‰ for balls, glows and shards. Each knot of a ribbon and each end of a streak has its own limit. Length doesn't change. A fast game whose bolts pass close to the eye looks better with far less, such as 8, 14 and 400 ‰.

Players may drop particles near the eye and decide what to do beyond their own capacity.

## Test traces

Play pulse above at defaults, stopping before tick 2. All X and Z centers are zero. Bounds are minimum and maximum Y of living **centers**, in mm, after each tick.

| Tick | New dot | New dust | Living dot | Living dust | Y bounds |
| --- | --- | --- | --- | --- | --- |
| 0 | 1 | 1 | 1 | 1 | 0..0 |
| 1 | 0 | 1 | 1 | 2 | 0..10 |
| 2 | 0 | 1 | 0 | 2 | 10..20 |
| 3 | 0 | 0 | 0 | 1 | 30..30 |
| 4 | 0 | 0 | 0 | 0 | empty |

Without stopping, dot births through tick 11 fall on 0,2,4,6,8,10. With amount 500 they fall on 2,6,10. With size 2000 double the Y bounds. For a motion check replace dot's children with rise 3600, drag 500 and wind 500, set inherit to 500, mount velocity [120,0,0] and wind [0,0,120]. The dot center on tick 1 is [0.5,5.5,1].

For streaks, make dot a streak with drag 500, motion own and no children. Emit it once, without for or loop, with speed [600,600] and inherit 1000, from a mount with velocity [120,0,0]. On tick 1 the center is at [1,5,0], and the streak follows [0,300,0]. With motion world it follows [60,300,0].

For births along the path, give pulse only dots without children, set every to 1 and count to 5, and play it at amount 500. The mount moves 150 mm along X each tick: on tick t it is at [150 × t,0,0] with velocity [9000,0,0]. These are the X centers of the newborn dots, in order of birth. Each other column changes one field.

| Tick | As above | every 2 | inherit 1000 | for 3 |
| --- | --- | --- | --- | --- |
| 0 | 0, 0 | 0, 0 | 0, 0 | 0, 0 |
| 1 | 50, 100, 150 | none | 150, 150, 150 | 50, 100, 150 |
| 2 | 225, 300 | 100, 200, 300 | 300, 300 | 225, 300 |
| 3 | 350, 400, 450 | none | 450, 450, 450 | none |
| 4 | 525, 600 | 450, 600 | 600, 600 | 600, 600, 600 |
| 5 | 650, 700, 750 | none | 750, 750, 750 | 675, 750 |

Tick 0 is the start, so nothing spreads. With for 3, tick 4 starts a new pass of the loop and nothing spreads there either.
