# Particle effects

Save named kinds and effects in one set. Times are ticks at 60 Hz. Positions inside the table are millimetres, speeds mm/s and fractions thousandths. A scene position uses metres.

```sh
catkit effects save mist --kinds '{"puff":{"shape":"ball","colors":["AAAAAA","DDDDDD"],"life":[30,55],"radius":[25,125],"rise":600,"wind":1000,"fade":1000}}' --effects '{"steam":{"loop":60,"emit":[{"kind":"puff","every":4,"for":60,"speed":[300,600]}]}}'
catkit effects preview mist --effects steam --wind 500 0 0 --images frames
catkit scene arrange Playground --effects '[{"set":"mist","effect":"steam","position":[0,1,0]}]'
catkit review start --set mist --effects steam
```

Use `read_effects` for sets, pass set for rows and effect for emitters. Each page holds 20 rows. Increase offset for more. `save_effects` replaces only the named rows. Remove rows with `remove: {effects:["steam"]}` or restore an earlier version with restore. A set cannot remove an effect a scene uses.

Kinds require shape (lit ball, tumbling shard, unlit glow, streak or ribbon), 2–4 colors (hex or tint), life [min,max] and radius [start,end]. Optional grow is linear, early or late. vary adjusts radius, fade controls the last fraction that thins, rise accelerates up, drag cuts velocity each tick and wind adds drift. stretch sets streak length in ticks. A streak points along its motion in the world, so sparks that inherit a fast mount's velocity all point the same way. Give them motion own and they burst outward around it. becomes names a successor. leaves gives a kind and every interval for new births along the way.

An effect has an emit array, optional loop ticks and seed. Each emitter needs kind. Set at, for, every and count for timing. Omit for to burst once. Set offset, area (box half-sizes), dir, spread (degrees), speed [min,max] and inherit (mount velocity fraction). Use space local for a head that rides its mount. Keep ribbon knots in world space. Emit through the entire loop for a connected strip.

On a moving mount, births of one tick spread along the path it covered, so a fast bolt leaves a line and not a clump per tick. That needs `for` above 0. For separate puffs, such as footsteps, use bursts without `for`. A trail is as long as its life in ticks × speed / 60: 6 ticks is 6 m at 60 m/s and 62 m at 620 m/s.

Put `tint` in colors to choose a color per placement, such as one for each side. It is white when nobody sets it, so check that too.

Use `preview_effects` with mount moving for a trail or spray. For a fast mount give its speed in m/s instead: it flies straight, seen from beside it. `distance` is the camera's, in metres. The default suits the size, so step back to see a long trail. Check the dark and light strips and clips, peak counts, fraction of pixels covered and gzip bytes. Try plain for hard edges and skyFade for players that cannot blend. Use `review` with set and effects, then `submit_review` with each effect name in model and defects for revise. Editing the set clears its verdicts.

In `arrange_playground`, effects replaces the list. Give each row a set, effect and position or `attach: {to: objectId, spot: "socket_top"}`. For a scene edit keep the existing rows you want. In the studio open Scene → World → Pack effects to place one at the camera target, move it or replay it.

## Starter set

Run `catkit effects save starter --starter` or call `save_effects` with set and starter true. Use a new set name to keep your own rows separate. Read the [starter table](examples/starter.fx.json) with `catkit guide effects examples/starter.fx.json`. Try energy_bolt, homing_trail and bow_spray moving, and torch, fireball, steam, hit_sparks and block_dust still.

Read the set with `read_effects` before placing a starter. Each effect’s `mount` line gives the origin and axes, what it fits at size 1000, and the sizes that suit a person, a vehicle and something 100 m long. Size goes from 0 to 100000, in thousandths, and doesn't change the timing. The release README includes these lines too. For bow spray, drive amount from forward speed. Use 0 at rest, 500 at 4 m/s and 1000 at 8 m/s or faster.

Select an object with a socket before opening Pack effects to attach an effect directly to it. Deleting the object also removes its attached effects. Scene summaries show the first 20 placements. Call `read_effects` with sceneId and offset for the rest.

## Play a release in Godot 4

Copy the whole `effects/` folder anywhere in your project. Drag a set’s `.tscn` into your scene. Make it a child of the moving object or its socket, with +Y up and +Z forward. Trail points stay in the world. Set `fx.velocity` to the mount's velocity in world mm/s each frame: births spread along the path it gives, and a fast mount without it leaves clumps.

Toggle Playing off to stop emission and on to fire again, or call `fx.stop()` and `fx.start()`. Set Size and Amount in the Inspector or use `fx.size = 1500` for 150% size and `fx.amount = 500` for half the emission. Size restarts a playing effect. Amount affects new births only.

Near the camera, particles shrink to a share of the picture's height in thousandths. Change `streak_width_limit` (25), `ribbon_width_limit` (70) and `body_width_limit` (500, for balls, glows and shards), or set 0 for no limit.
