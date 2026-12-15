// What the studio's interactions cost on the pack open in a running CatKit, driven by real
// input over the DevTools protocol. Run it on the real GPU, in a normal window.
//
//   pnpm ui-bench [out.json] [--only=a,b] [--profile] [--trace]
//
// --profile writes a .cpuprofile per scenario beside out.json; --trace adds where the main
// thread's time went (script, layout, paint). Open the biggest scene first: scenarios edit
// the scene and a model's tags. Use a copy of a pack, never your real one. Reload scenarios
// need a development build, which has the renderer's modules to import.
import fs from "node:fs";
import path from "node:path";

const flag = (name) => process.argv.find((item) => item.startsWith(`--${name}`));
const out = process.argv.slice(2).find((item) => !item.startsWith("--")) ?? "ui-bench.json";
const only = flag("only")?.split("=")[1]?.split(",");
const profile = !!flag("profile");
const trace = !!flag("trace");
const app = path.join(import.meta.dirname, "..");
const port = fs
  .readFileSync(
    path.join(process.env.CATKIT_USER_DATA ?? path.join(app, ".catkit-data"), "DevToolsActivePort"),
    "utf8",
  )
  .split("\n")[0];

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((item) => item.type === "page" && !item.url.startsWith("devtools"));
if (!page) throw new Error("CatKit has no window open.");
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => (socket.onopen = resolve));
let lastId = 0;
const replies = new Map();
let traceEvents = [];
let traceDone = () => {};
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (message.method === "Tracing.dataCollected") traceEvents.push(...message.params.value);
  else if (message.method === "Tracing.tracingComplete") traceDone();
  else if (message.id) {
    const { resolve, reject } = replies.get(message.id);
    replies.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
  }
};
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++lastId;
    replies.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = async (expression) => {
  const reply = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (reply.exceptionDetails)
    throw new Error(reply.exceptionDetails.exception?.description ?? "Evaluation failed.");
  return reply.result.value;
};

await send("Page.bringToFront");
await run(`(() => {
  if (window.__uiBench) return;
  const bench = (window.__uiBench = { events: [], tasks: [], gaps: [], last: 0 });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) bench.events.push(entry.duration);
  }).observe({ type: "event", durationThreshold: 16 });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) bench.tasks.push(entry.duration);
  }).observe({ type: "longtask" });
  const tick = (time) => {
    if (bench.last) bench.gaps.push(time - bench.last);
    bench.last = time;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`);

const packId = await run(
  `Object.keys(localStorage).find((key) => key.startsWith("catkit.active-scene:"))?.split(":")[1]`,
);
const point = (selector, index = 0) =>
  run(`(() => {
    const element = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    if (!element) return null;
    element.scrollIntoView({ block: "nearest" });
    const box = element.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
  })()`);
const pointWithText = (selector, text) =>
  run(`(() => {
    const element = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((item) => item.textContent.trim().startsWith(${JSON.stringify(text)}));
    if (!element) return null;
    element.scrollIntoView({ block: "nearest" });
    const box = element.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
const mouse = (type, { x, y }, extra = {}) =>
  send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "left",
    clickCount: type === "mouseMoved" ? 0 : 1,
    ...extra,
  });
const click = async (target, modifiers = 0) => {
  if (!target) throw new Error("The element to click isn't there.");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
  await mouse("mousePressed", target, { modifiers, buttons: 1 });
  await mouse("mouseReleased", target, { modifiers });
};
const type = async (text) => {
  for (const key of text) {
    await send("Input.dispatchKeyEvent", { type: "keyDown", text: key, key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key });
    await sleep(80);
  }
};
const press = async (key, code = 0, modifiers = 0) => {
  const event = { key, code: key, modifiers, windowsVirtualKeyCode: code };
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
};
const erase = async (count) => {
  for (let index = 0; index < count; index++) {
    await press("Backspace", 8);
    await sleep(40);
  }
};
const settle = async (quiet = 250) => {
  await sleep(quiet);
  for (const start = Date.now(); Date.now() - start < 20000; await sleep(50)) {
    const waited = await run(`new Promise((resolve) => {
      const start = performance.now();
      requestIdleCallback(() => resolve(performance.now() - start), { timeout: 400 });
    })`);
    if (waited < 60) break;
  }
};

const percentile = (values, share) =>
  [...values].sort((a, b) => a - b)[Math.floor(share * (values.length - 1))] ?? 0;
const round = (value) => Math.round(value * 10) / 10;
const thread = (name) =>
  new Set(
    traceEvents
      .filter((event) => event.name === "thread_name" && event.args?.name === name)
      .map((event) => `${event.pid}:${event.tid}`),
  );
const traced = () => {
  const main = thread("CrRendererMain");
  const kept = new Map();
  for (const event of traceEvents) {
    if (event.ph !== "X" || !main.has(`${event.pid}:${event.tid}`)) continue;
    if (["FunctionCall", "UpdateLayoutTree", "Layout", "PrePaint", "Paint"].includes(event.name))
      kept.set(event.name, (kept.get(event.name) ?? 0) + event.dur / 1000);
  }
  return Object.fromEntries([...kept].map(([name, ms]) => [name, Math.round(ms)]));
};

const results = {};
async function scenario(name, steps) {
  if (only && !only.includes(name)) return;
  await settle();
  await run(`Object.assign(window.__uiBench, { events: [], tasks: [], gaps: [] }), 0`);
  if (profile) {
    await send("Profiler.enable");
    await send("Profiler.setSamplingInterval", { interval: 500 });
    await send("Profiler.start");
  }
  if (trace) {
    traceEvents = [];
    await send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: { includedCategories: ["devtools.timeline", "__metadata"] },
    });
  }
  await steps();
  await settle();
  const done = new Promise((resolve) => (traceDone = resolve));
  const spent = trace ? (await send("Tracing.end"), await done, traced()) : undefined;
  if (profile) {
    const { profile: cpu } = await send("Profiler.stop");
    fs.writeFileSync(`${out}.${name}.cpuprofile`, JSON.stringify(cpu));
  }
  const { events, tasks, gaps } = await run(
    `(({ events, tasks, gaps }) => ({ events, tasks, gaps }))(window.__uiBench)`,
  );
  results[name] = {
    inputP50: round(percentile(events, 0.5)),
    inputP95: round(percentile(events, 0.95)),
    longTasks: tasks.length,
    longTaskMs: round(tasks.reduce((sum, ms) => sum + ms, 0)),
    worstFrame: round(Math.max(0, ...gaps)),
    framesOver50: gaps.filter((ms) => ms > 50).length,
    ...(spent ? { spent } : {}),
  };
  console.log(name.padEnd(24), JSON.stringify(results[name]));
}

const openFamilies = async () => {
  const heads = await run(`[...document.querySelectorAll('.outline-family-head')]
    .sort((a, b) => Number(b.querySelector("small").textContent) - Number(a.querySelector("small").textContent))
    .slice(0, 2).map((head) => head.textContent.trim().replace(/\\d+$/, ""))`);
  for (const head of heads) {
    const target = await pointWithText('.outline-family-head[aria-expanded="false"]', head);
    if (target) {
      await click(target);
      await sleep(200);
    }
  }
};
const innerTab = async (label) => {
  await click(await pointWithText('[role="tab"]', label));
  await sleep(150);
};
const railTab = (index) => point('nav [role="tab"]', index);
const packChanged = `import("/src/renderer/conversations.ts").then(({ conversations }) =>
  conversations.packChanged(${JSON.stringify(packId)}))`;
const readPack = `JSON.parse(await window.catkit.getPackText(${JSON.stringify(packId)}))`;

await scenario("idle", () => sleep(5000));
await scenario("orbit-camera", async () => {
  const canvas = await point(".viewport-canvas canvas");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: canvas.x, y: canvas.y });
  await mouse("mousePressed", canvas, { buttons: 1 });
  for (let step = 0; step < 90; step++) {
    await mouse(
      "mouseMoved",
      { x: canvas.x + Math.sin(step / 15) * 120, y: canvas.y + Math.cos(step / 15) * 40 },
      { buttons: 1 },
    );
    await sleep(16);
  }
  await mouse("mouseReleased", canvas);
});
await scenario("composer-typing", async () => {
  await click(await point("textarea"));
  await type("make the golem bigger please ");
  await erase(29);
});
await scenario("tray-search-typing", async () => {
  await click(await point('input[aria-label="Search models"]'));
  await type("golem");
  await erase(5);
});
await scenario("tray-size-drag", async () => {
  const slider = await point(".model-tray-size input");
  await click(slider);
  await mouse("mousePressed", slider, { buttons: 1 });
  for (let step = 0; step < 30; step++) {
    const x = slider.x + Math.sin(step / 5) * (slider.width / 2 - 2);
    await mouse("mouseMoved", { x, y: slider.y }, { buttons: 1 });
    await sleep(30);
  }
  await mouse("mouseReleased", slider);
});
await scenario("tray-status-chips", async () => {
  for (const label of ["Ready", "In progress", "All", "Ready", "All"]) {
    await click(await pointWithText(".model-tray-status button", label));
    await sleep(200);
  }
});
await scenario("tray-scroll", async () => {
  const tray = await point(".model-groups");
  for (let step = 0; step < 40; step++) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: tray.x,
      y: tray.y,
      deltaX: 0,
      deltaY: step < 20 ? 200 : -200,
    });
    await sleep(25);
  }
});
await scenario("open-models", async () => {
  for (let index = 0; index < 8; index++) {
    await click(await point(".model-card-main", index * 3));
    await sleep(500);
  }
});
await scenario("multi-select-cards", async () => {
  for (let index = 0; index < 10; index++) {
    await click(await point(".model-card-main", index * 2 + 1), 2);
    await sleep(120);
  }
  await click(await point(".model-card-main"));
});
await scenario("back-to-scene", async () => {
  await click(await railTab(0));
  await sleep(1500);
});
await scenario("select-objects", async () => {
  await innerTab("Scene");
  await openFamilies();
  for (let index = 0; index < 10; index++) {
    await click(await point(".outline-select", index));
    await sleep(250);
  }
});
await scenario("captures-tab", async () => {
  for (const label of ["Captures", "References", "Models"]) {
    await click(await pointWithText(".tray-tabs button", label));
    await sleep(600);
  }
});
await scenario("command-search", async () => {
  await press("k", 75, 2);
  await sleep(200);
  await type("golem");
  await press("Escape", 27);
});
if (page.url.startsWith("http")) {
  await scenario("reload-unchanged", async () => {
    for (let round = 0; round < 5; round++) {
      await run(packChanged);
      await sleep(400);
    }
  });
  // What an agent's step does: its usage is saved to the thread and the pack read again.
  await scenario("reload-thread-saved", async () => {
    for (let round = 0; round < 5; round++) {
      await run(`(async () => {
        const thread = ${readPack}.threads[0];
        await window.catkit.updateThread(${JSON.stringify(packId)}, thread.id, { title: thread.title });
        await ${packChanged};
      })()`);
      await sleep(400);
    }
  });
  // What a tool that edits a model does.
  await scenario("reload-model-saved", async () => {
    for (let round = 0; round < 6; round++) {
      await run(`(async () => {
        const model = ${readPack}.models[5];
        const tags = model.tags.filter((tag) => tag !== "ui-bench");
        await window.catkit.updateModel(${JSON.stringify(packId)}, model.id, {
          tags: ${round % 2 ? "tags" : '[...tags, "ui-bench"]'},
        });
        await ${packChanged};
      })()`);
      await sleep(400);
    }
  });
}
await scenario("scene-edit", async () => {
  await innerTab("Scene");
  await openFamilies();
  for (let round = 0; round < 6; round++) {
    await click(await point(".outline-row:not(.outline-group-row) .outline-visibility", 3));
    await sleep(500);
  }
});

results.heapMb = await run("Math.round(performance.memory.usedJSHeapSize / 1048576)");
fs.writeFileSync(out, JSON.stringify(results, null, 2));
console.log("heap", results.heapMb, "MB");
socket.close();
