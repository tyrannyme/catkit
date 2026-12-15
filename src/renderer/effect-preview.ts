import * as T from "three";
import type { PreviewRequest, PreviewResult } from "../shared/effects.ts";
import { playEffect } from "../shared/effect-player.ts";
import { recordVideo } from "./clip-video.ts";
import { effectDrawing } from "./effect-drawing.ts";
import { canvasFrame, createRenderer } from "./viewport-renderer.ts";

const distances: Record<string, number> = {
  torch: 1.65,
  steam: 2.4,
  fireball: 8,
  bow_spray: 7,
  homing_trail: 5,
  energy_bolt: 4,
  hit_sparks: 4,
  block_dust: 4,
};
function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c.getContext("2d", { willReadFrequently: true })!;
}

export async function previewEffect(
  req: PreviewRequest,
  signal: AbortSignal,
): Promise<{ video: Blob; result: PreviewResult }> {
  const { table, effect, light, seed, size, amount, tint, speed } = req;
  const row = table.effects[effect]!,
    loop = row.loop ?? 0;
  const spans = new Map<string, number>();
  function span(name: string): number {
    if (spans.has(name)) return spans.get(name)!;
    const k = table.kinds[name]!;
    const n =
      k.life[1] + Math.max(k.becomes ? span(k.becomes) : 0, k.leaves ? span(k.leaves.kind) : 0);
    spans.set(name, n);
    return n;
  }
  const tail = Math.max(...row.emit.map((e) => span(e.kind)));
  const end = Math.max(
    ...row.emit.map((e) => (e.at ?? 0) + Math.max(1, e.for ?? 0) + span(e.kind)),
  );
  const period = loop || Math.max(30, end);
  const warm = loop ? Math.ceil(tail / loop) * loop : 0;
  const stop = warm + period;
  const distance = req.distance ?? ((distances[effect] ?? 5) * Math.max(size, 1)) / 1000;
  const wind = new T.Vector3(...req.wind);
  const flown = (tick: number) => ((speed ?? 0) * tick) / 60;
  const mount = (tick: number) => {
    if (speed)
      return {
        amount,
        tint,
        wind,
        position: new T.Vector3(0, 0, flown(tick) * 1000),
        velocity: new T.Vector3(0, 0, speed * 1000),
      };
    const a = (2 * Math.PI * (tick % period)) / period,
      r = req.mount === "moving" ? Math.min(distance * 420, period * 22) : 0;
    const w = (2 * Math.PI * 60) / period;
    return {
      amount,
      tint,
      wind,
      position: new T.Vector3(r * Math.sin(a), r * 0.3 * Math.sin(2 * a), r * 0.5 * Math.cos(a)),
      velocity: new T.Vector3(
        r * w * Math.cos(a),
        r * w * 0.6 * Math.cos(2 * a),
        -r * w * 0.5 * Math.sin(a),
      ),
    };
  };
  const make = () =>
    playEffect(table, effect, { size, seed, repeatSamples: amount === 1000, limit: 4096 });
  const measure = make(),
    peak: Record<string, number> = {};
  let peakTick = 0,
    max = 0;
  for (let tick = 0; tick < stop; tick++) {
    const counts: Record<string, number> = {};
    const frame = measure.step(mount(tick));
    if (frame.length > max) {
      max = frame.length;
      peakTick = tick;
    }
    for (const p of frame) {
      const key = p.kind.shape;
      counts[key] = (counts[key] ?? 0) + 1;
      peak[key] = Math.max(peak[key] ?? 0, counts[key]);
    }
  }
  const warnings: string[] = [];
  if (peak.ball! > 300) warnings.push("Over 300 balls");
  if (peak.streak! > 1500) warnings.push("Over 1500 streaks");
  if (measure.dropped) warnings.push("Particle pool full");
  if (!max) warnings.push("No births at this amount");
  const ticks = loop
    ? [0, peakTick, warm, stop - 1, stop + Math.floor(tail / 4)]
    : [
        0,
        Math.floor(end * 0.1),
        Math.floor(end * 0.3),
        Math.floor(end * 0.55),
        Math.floor(end * 0.8),
      ];
  const renderer = createRenderer({ alpha: true, antialias: true });
  renderer.setSize(640, 360);
  renderer.setClearColor(0, 0);
  renderer.toneMapping = T.NoToneMapping;
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(
      (2 * Math.atan(9 / 16) * 180) / Math.PI,
      16 / 9,
      0.01,
      Math.max(1000, distance * 4),
    );
  const height = effect === "torch" || effect === "steam" ? distance * 0.2 : distance * 0.09;
  camera.position.set(0, height, distance);
  // Beside a mount that flies to the right, with room behind it for a trail.
  if (speed) camera.rotation.y = -Math.PI / 2;
  const sun = new T.DirectionalLight(0xffffff, 2.1);
  sun.position.set(-2, 4, 3);
  scene.add(sun, new T.AmbientLight(0xffffff, 1.05));
  const drawing = effectDrawing(scene);
  const strip = canvas(1600, 180),
    view = canvas(640, 360);
  const sky = light ? 0xe3eaf0 : 0x172035;
  let coverage = 0;
  const draw = async (player: ReturnType<typeof make>, tick: number, check = false) => {
    if (speed) camera.position.set(-distance, height, flown(tick) - distance * 0.6);
    drawing.draw(player.particles, camera, req.skyFade ? sky : undefined, req.plain);
    renderer.render(scene, camera);
    view.clearRect(0, 0, 640, 360);
    const frame = await canvasFrame(renderer);
    view.drawImage(frame, 0, 0);
    frame.close();
    if (check) {
      const pixels = view.getImageData(0, 0, 640, 360).data;
      let count = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! > 0) count++;
      coverage = Math.max(coverage, count);
    }
    view.globalCompositeOperation = "destination-over";
    view.fillStyle = light ? "#c6c2b8" : "#30343a";
    view.fillRect(0, 208, 640, 152);
    view.fillStyle = light ? "#e3eaf0" : "#172035";
    view.fillRect(0, 0, 640, 360);
    view.globalCompositeOperation = "source-over";
    return view.canvas;
  };
  try {
    await renderer.init();
    const still = make();
    for (let t = 0; t <= Math.max(...ticks); t++) {
      if (t === stop) still.stop();
      still.step(mount(t));
      if (ticks.includes(t)) {
        await draw(still, t, true);
        ticks.forEach((tick, i) => {
          if (tick === t) strip.drawImage(view.canvas, 320 * i, 0, 320, 180);
        });
      }
    }
    const player = make();
    for (let t = 0; t < warm; t++) player.step(mount(t));
    const video = await recordVideo({
      width: 640,
      height: 360,
      fps: 60,
      times: Array.from({ length: period }, (_, i) => i + warm),
      signal,
      draw(t) {
        player.step(mount(t));
        return draw(player, t, true);
      },
    });
    return {
      video,
      result: {
        strip: strip.canvas.toDataURL().split(",")[1]!,
        peak,
        coverage: coverage / (640 * 360),
        warnings,
        ticks,
        distance,
      },
    };
  } finally {
    drawing.dispose();
    renderer.dispose();
  }
}
