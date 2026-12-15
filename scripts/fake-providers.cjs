/**
 * Stands in for OpenRouter's Images API and Tripo's apiv3 so CatKit's generation UI can be
 * tried without spending anything. Preload it into CatKit and the agent it starts:
 *
 *     NODE_OPTIONS="--require $PWD/scripts/fake-providers.cjs" pnpm dev
 *
 * and save any well-formed keys in Settings → Connections (sk-or-v1-… and tsk_…). Only
 * requests to those providers are answered here; everything else goes out as usual.
 * FAKE_TRIPO_SECONDS (default 12) sets how long a task takes, FAKE_TRIPO_BALANCE (default
 * 1000) the credits, FAKE_IMAGE_SECONDS (default 3) the image delay.
 */
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const real = globalThis.fetch;
const tripoSeconds = Number(process.env.FAKE_TRIPO_SECONDS ?? 12);
const imageSeconds = Number(process.env.FAKE_IMAGE_SECONDS ?? 3);
const balance = Number(process.env.FAKE_TRIPO_BALANCE ?? 1000);
const tasks = new Map();
let counter = 0;

function crc(buffer) {
  return zlib.crc32(buffer);
}
function png(size, seed) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = [];
  const hue = seed % 3;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      const base = 1 + x * 3;
      const r = (x * 255) / size;
      const g = (y * 255) / size;
      const b = 180 - ((x + y) * 90) / size;
      [row[base], row[base + 1], row[base + 2]] = [[r, g, b][hue], [g, b, r][hue], [b, r, g][hue]];
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ok = (data) => Response.json({ code: 0, data });

const imageModels = [
  {
    id: "black-forest-labs/flux-3-image",
    name: "FLUX.3 Image",
    architecture: { input_modalities: ["text", "image"] },
    supported_parameters: {
      input_references: { type: "range", min: 0, max: 4 },
      aspect_ratio: { type: "enum", values: ["1:1", "4:3", "16:9", "9:16"] },
    },
  },
  {
    id: "openai/gpt-image-2.5-sunburst",
    name: "GPT Image 2.5 Sunburst",
    architecture: { input_modalities: ["text", "image"] },
    supported_parameters: { input_references: { type: "range", min: 0, max: 16 } },
  },
  {
    id: "recraft/recraft-v4.1-flash",
    name: "Recraft V4.1 Flash",
    architecture: { input_modalities: ["text"] },
    supported_parameters: {},
  },
];

const credits = {
  text_to_model: 20,
  image_to_model: 30,
  multiview_to_model: 30,
};

async function openrouter(url, init) {
  if (url.pathname.endsWith("/images/models")) return Response.json({ data: imageModels });
  if (url.pathname.endsWith("/images") && init?.method === "POST") {
    const body = JSON.parse(String(init.body));
    await wait(imageSeconds * 1000);
    const seed = [...String(body.prompt)].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    return Response.json({
      data: [{ b64_json: png(256, seed).toString("base64"), media_type: "image/png" }],
      usage: { cost: 0.04 },
    });
  }
  return Response.json({ error: { message: "Not found" } }, { status: 404 });
}

async function tripo(url, init) {
  const route = url.pathname.replace(/^\/v3/, "");
  const method = init?.method ?? "GET";
  if (route === "/account/balance") return ok({ balance, frozen: 0 });
  if (route === "/files" || route === "/files/presign")
    return ok({ file_token: `file_${++counter}` });
  const task = route.match(/^\/tasks\/(.+)$/);
  if (task && method === "GET") {
    const entry = tasks.get(task[1]);
    if (!entry) return Response.json({ code: 2001, message: "No such task" }, { status: 404 });
    const done = Math.min(1, (Date.now() - entry.started) / (tripoSeconds * 1000));
    const finished = done >= 1;
    return ok({
      task_id: task[1],
      type: entry.type,
      status: finished ? "success" : done < 0.1 ? "queued" : "running",
      progress: Math.round(done * 100),
      ...(finished
        ? {
            credits_consumed: entry.credits,
            output: {
              model_url: "https://cdn.tripo3d.ai/out/model.glb",
              rendered_image_url: "https://cdn.tripo3d.ai/out/preview.png",
            },
          }
        : {}),
    });
  }
  if (method === "POST") {
    const type = route.startsWith("/generation/text")
      ? "text_to_model"
      : route.startsWith("/generation/image")
        ? "image_to_model"
        : "multiview_to_model";
    const id = `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;
    tasks.set(id, { type, credits: credits[type] ?? 20, started: Date.now() });
    return ok({ task_id: id });
  }
  return Response.json({ code: 4001, message: "No endpoint" }, { status: 404 });
}

globalThis.fetch = async function fetch(input, init) {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? String(input) : input.url,
  );
  if (url.host === "openrouter.ai") return openrouter(url, init);
  if (url.host === "openapi.tripo3d.ai") return tripo(url, init);
  if (url.host === "cdn.tripo3d.ai") {
    if (url.pathname.endsWith(".glb"))
      return new Response(fs.readFileSync(path.join(__dirname, "..", "fixtures", "tree.glb")));
    return new Response(png(256, 7));
  }
  return real(input, init);
};
