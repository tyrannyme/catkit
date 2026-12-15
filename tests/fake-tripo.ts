import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import type { TestContext } from "node:test";

export const testKey = "tsk_test_not_a_real_key_0123456789";

export const treeGlb = () => fs.readFileSync(new URL("../fixtures/tree.glb", import.meta.url));

export type TaskScript = {
  /** Statuses returned by successive polls; the last repeats. */
  polls?: Array<Record<string, unknown>>;
};

export type Call = { method: string; path: string; body: unknown; headers: Headers };

/**
 * A fake Tripo apiv3 and result CDN on global fetch. Tasks are created by POST and
 * answer polls from `script`; downloads come from `files`.
 */
export function fakeTripo(t: TestContext) {
  const calls: Call[] = [];
  const tasks = new Map<
    string,
    { type: string; polls: Array<Record<string, unknown>>; index: number }
  >();
  const files = new Map<string, () => Response>();
  const state = {
    balance: 1000,
    /** Next created task's polls. */
    next: undefined as TaskScript | undefined,
    createError: undefined as Response | undefined,
    rateLimitPolls: 0,
    counter: 0,
  };
  const ok = (data: unknown) => Response.json({ code: 0, data });
  const success = (type: string, credits: number, extra: Record<string, unknown> = {}) => ({
    type,
    status: "success",
    progress: 100,
    credits_consumed: credits,
    output: {
      model_url: "https://cdn.tripo3d.ai/out/model.glb",
      rendered_image_url: "https://cdn.tripo3d.ai/out/preview.png",
      ...extra,
    },
  });
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? String(input) : input.url,
    );
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (url.host === "cdn.tripo3d.ai" || url.host === "storage.example.com") {
      calls.push({ method, path: url.href, body: undefined, headers });
      // Result links carry no API key.
      assert.equal(headers.get("authorization"), null);
      if (method === "PUT") return new Response(null, { status: 200 });
      const file = files.get(url.href);
      return file ? file() : new Response("missing", { status: 403 });
    }
    assert.equal(url.origin, "https://openapi.tripo3d.ai");
    assert.equal(headers.get("authorization"), `Bearer ${testKey}`);
    const path = url.pathname.replace(/^\/v3/, "");
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    else if (body instanceof FormData) body = { form: [...body.keys()] };
    calls.push({ method, path, body, headers });
    if (path === "/account/balance") return ok({ balance: state.balance, frozen: 0 });
    if (path === "/files" && method === "POST")
      return ok({ file_token: `file_${++state.counter}` });
    if (path === "/files/presign")
      return ok({
        presigned_url: "https://storage.example.com/put",
        file_token: `file_${++state.counter}`,
        expires_in: 300,
      });
    if (url.host === "storage.example.com") return new Response(null, { status: 200 });
    const task = path.match(/^\/tasks\/(.+)$/);
    if (task && method === "GET") {
      if (state.rateLimitPolls > 0) {
        state.rateLimitPolls--;
        return Response.json(
          { code: 1007, message: "Rate limit exceeded" },
          { status: 429, headers: { "Retry-After": "0" } },
        );
      }
      const entry = tasks.get(task[1]!);
      if (!entry)
        return Response.json({ code: 2001, message: "The task is not found" }, { status: 404 });
      const poll = entry.polls[Math.min(entry.index++, entry.polls.length - 1)]!;
      return ok({ task_id: task[1], type: entry.type, ...poll });
    }
    if (method === "POST") {
      if (state.createError) return state.createError;
      const id = `00000000-0000-4000-8000-${String(++state.counter).padStart(12, "0")}`;
      const type = path.startsWith("/generation/text")
        ? "text_to_model"
        : path.startsWith("/generation/image")
          ? "image_to_model"
          : path.startsWith("/generation/multiview")
            ? "multiview_to_model"
            : path === "/models/texture"
              ? "texture_model"
              : path === "/models/convert"
                ? "convert_model"
                : path === "/mesh/decimate"
                  ? "highpoly_to_lowpoly"
                  : path === "/animations/rig-check"
                    ? "animate_prerigcheck"
                    : path === "/animations/rig"
                      ? "animate_rig"
                      : "animate_retarget";
      const credits = {
        text_to_model: 20,
        image_to_model: 30,
        multiview_to_model: 30,
        texture_model: 10,
        convert_model: 5,
        highpoly_to_lowpoly: 35,
        animate_prerigcheck: 0,
        animate_rig: 25,
        animate_retarget: 10,
      }[type]!;
      tasks.set(id, {
        type,
        polls: state.next?.polls ?? [
          { status: "queued", progress: 0 },
          { status: "running", progress: 50 },
          success(
            type,
            credits,
            type === "animate_prerigcheck"
              ? {
                  model_url: undefined,
                  rendered_image_url: undefined,
                  riggable: true,
                  rig_type: "biped",
                }
              : {},
          ),
        ],
        index: 0,
      });
      state.next = undefined;
      return ok({ task_id: id });
    }
    return Response.json({ code: 4001, message: "No endpoint found" }, { status: 404 });
  });
  files.set("https://cdn.tripo3d.ai/out/model.glb", () => new Response(treeGlb()));
  files.set(
    "https://cdn.tripo3d.ai/out/preview.png",
    () =>
      new Response(
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
          "base64",
        ),
      ),
  );
  return { calls, tasks, files, state, success };
}

/** A 1x1 PNG of the given colour, as base64, so references differ in content. */
export function pngBase64(red: number, green = 0, blue = 0): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(Buffer.from([0, red, green, blue]))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
