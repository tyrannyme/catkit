# Tripo in CatKit

CatKit's agent can generate a textured 3D model with [Tripo](https://www.tripo3d.ai/)
from a prompt, one pack reference image or several views of the same object, then
retexture, retopologize, convert and rig it. Each result is a new revision of a pack
model, with the Tripo task ID, model version, inputs and cost kept on it.

This page records the API facts the integration relies on. Re-read the pages below before
changing it; Tripo changes its API often.

## What CatKit does

| Piece                    | Where                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Key and status light     | `src/shared/providers.ts` (`tripo`, prefix `tsk_`), Settings → Connections, `TRIPO_API_KEY` as an override             |
| HTTP client              | `agent/lib/tripo.ts`: a small `fetch` client (no SDK), polling, capped downloads, uploads                              |
| Saving results           | `agent/lib/tripo-model.ts`: GLB download, FBX→GLB through headless Blender, revision with provenance, checks, render   |
| Generate                 | `agent/tools/generate_3d_model.ts`: `text`, `image`, `multiview`, or `collectTaskId` for a task that outlived its wait |
| Follow-ups               | `agent/tools/process_3d_model.ts`: `texture`, `convert`, `retopology`, `rig` (with optional preset animations)         |
| Prices and approval text | `src/shared/tripo.ts`, `src/renderer/chat-approval-card.tsx`, `src/engine/paid.ts`                                     |
| Spend                    | `ThreadSpend.models3d` (credits and dollars), a "3D models (Tripo)" row and bar segment in the usage popover           |
| Provenance               | `ModelRevision.tripo`, shown in the model's version panel                                                              |
| When to use it           | `agent/skills/tripo-3d/SKILL.md` and a paragraph in `agent/instructions.md`                                            |

Both tools use the same approval as concept images (`paidGenerationApproval`): the user
approves each call, or pre-approves paid generations in the message context, which holds as far as
[the daily limit](cli.md#settings-reviews-and-money) covers them. The approval
card shows Tripo, the model version, the estimated credits and dollars, the target model
and the input images. Over MCP the confirmation text carries the same estimate.

Nothing is stripped from Tripo's output: textures and PBR maps stay in the GLB.

## Tripo API facts used

CatKit uses Tripo's apiv3 only; the v2 API (`api.tripo3d.ai/v2/openapi`) has been shut down.

Official documentation: <https://developers.tripo3d.ai/en/docs/introduction>. The older
`platform.tripo3d.ai/docs` pages are a client-rendered shell with no readable content; read
`developers.tripo3d.ai` (its index is <https://developers.tripo3d.ai/llms.txt>) and, for
request shapes, the official Python SDK,
<https://github.com/Tripo-Developer/tripo-python-sdk>.

Pages used:

- Overview, auth, envelope: [introduction](https://developers.tripo3d.ai/en/docs/introduction),
  [authentication](https://developers.tripo3d.ai/en/docs/authentication),
  [task lifecycle](https://developers.tripo3d.ai/en/docs/task-lifecycle),
  [error handling](https://developers.tripo3d.ai/en/docs/error-handling)
- Generation: [text](https://developers.tripo3d.ai/en/docs/generation-text-to-model/standard),
  [image](https://developers.tripo3d.ai/en/docs/generation-image-to-model/standard),
  [multiview](https://developers.tripo3d.ai/en/docs/generation-multiview-to-model/standard) (H series) and the
  [P series](https://developers.tripo3d.ai/en/docs/generation-image-to-model/p) variants;
  [models and versions](https://developers.tripo3d.ai/en/docs/models-and-versions)
- Processing: [texture](https://developers.tripo3d.ai/en/docs/models-texture),
  [convert](https://developers.tripo3d.ai/en/docs/models-convert),
  [retopology](https://developers.tripo3d.ai/en/docs/mesh-decimate),
  [rig check](https://developers.tripo3d.ai/en/docs/animations-rig-check),
  [rig](https://developers.tripo3d.ai/en/docs/animations-rig),
  [retarget](https://developers.tripo3d.ai/en/docs/animations-retarget)
- Files and account: [upload](https://developers.tripo3d.ai/en/docs/files),
  [presigned upload](https://developers.tripo3d.ai/en/docs/files-presign),
  [task query](https://developers.tripo3d.ai/en/docs/task-query),
  [billing and balance](https://developers.tripo3d.ai/en/docs/billing),
  [rate limits](https://developers.tripo3d.ai/en/docs/rate-limits),
  [webhooks](https://developers.tripo3d.ai/en/docs/webhooks),
  [changelog](https://developers.tripo3d.ai/en/docs/changelog),
  [pricing](https://developers.tripo3d.ai/en/pricing)

### Transport

- Base URL `https://openapi.tripo3d.ai/v3` (China: `openapi.tripo3d.com`, not used).
  `Authorization: Bearer tsk_…`. Success is `{"code": 0, "data": {…}}`; failure is
  `{"code": n, "message", "suggestion", "request_id"}` with a 4xx/5xx status.
- A task is created with a `POST` to its own route and returns `data.task_id`. Poll
  `GET /tasks/{task_id}` (docs advise every 1–2 s, with a timeout of about 5 minutes).
  Statuses: `queued`, `running`, `success`, `failed`, `cancelled`; `banned` and `expired`
  are reported as `failed`; other values such as `unknown` are not terminal.
- On success, `output.model_url` (a single signed GLB link) and `output.rendered_image_url`;
  `credits_consumed` is the credits actually charged (a JSON number with up to two decimals).
  Result links are signed and expire, so CatKit downloads at once and sends no API key to them.
- **Webhooks** exist but need a public URL, which a local app lacks, so CatKit polls (2 s,
  growing to 5 s). **Cancelling:** the docs list a `cancelled` state but no call that cancels a
  running task, so cancelling or timing out in CatKit only stops waiting. The task may still
  finish and be charged; the error names its ID and `collectTaskId` saves it later. Tripo
  states that failed and cancelled tasks are not charged.
- Credits are frozen at creation, deducted on success and returned on failure.
  `GET /account/balance` returns `{balance, frozen}`; CatKit checks it before a paid call and
  refuses when it is below the estimate. `GET /account/usage` lists per-task credits.
- Limits: rate limits are per API key (HTTP 429, code `1007`; headers `X-RateLimit-*`);
  concurrency per account and category, default 10 for H series, 5 for P series, 5 for model
  processing, 10 for animation (HTTP 429, code `2000`, `Retry-After`). CatKit retries `GET`
  (polling) on 429/502/503/504 and never retries a `POST`, which would be charged twice.
- Error codes CatKit explains to the agent: `2`/`1002` bad key, `2010` no credits, `2008`
  content policy, `2018` model too complex, `2015` deprecated version, `2000`/`1007` limits,
  `1004` invalid parameter, `2001` task not found.

### Uploads

`POST /files` (multipart field `file`) returns `file_token`: images PNG/JPEG up to 20 MB,
models up to 150 MB. WebP and anything over 50 MB go through `POST /files/presign` (a
presigned `PUT` with no API key). Task inputs accept a `file_token`, a public URL, or a
previous task's ID. CatKit uploads pack reference images and non-Tripo revisions' GLBs; a
revision made by Tripo is processed by its task ID, falling back to an upload if Tripo has
forgotten the task (code `2001`).

### Task types

| Tool call                         | Route                                                              | Notes                                                                                      |
| --------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `generate_3d_model` source `text` | `POST /generation/text-to-model`                                   | `prompt` ≤ 1024 chars, `negative_prompt` ≤ 255                                             |
| source `image`                    | `POST /generation/image-to-model`                                  | `input` = file token; PNG/JPEG/WebP ≤ 20 MB                                                |
| source `multiview`                | `POST /generation/multiview-to-model`                              | `inputs: [{front: …}, {left: …}, …]` (view-key form); front required, at least 2 views     |
| `process_3d_model` `texture`      | `POST /models/texture`                                             | `texture_prompt` `{text}`, `{image}` or `{text, style_image}`; models v2.5/v3.0/v3.5       |
| `convert`                         | `POST /models/convert`                                             | `format` GLTF (or FBX for quad), `face_limit`, `texture_size`, `pivot_to_center_bottom`, … |
| `retopology`                      | `POST /mesh/decimate`                                              | `model` v3.0, `face_limit` 500–20,000 triangles / 500–10,000 quads, `quad`, `smart_uv`     |
| `rig`                             | `/animations/rig-check`, `/animations/rig`, `/animations/retarget` | check is free; rig versions per skeleton below; ≤ 5 preset animations                      |

Not used: refine and stylize (removed from Tripo; the SDK raises on them), image generation,
splat, segmentation, completion, Smart UV, import (a file token works directly as `input`).

Generation parameters CatKit exposes: `model` (`P2-20260801` default, `P1-20260311`, `v3.1-20260211`,
`v3.0-20250812`, `v2.5-20250123`), `texture`/`pbr`, `texture_quality`
(`standard`, `detailed`, `extreme`), `geometry_quality: detailed`, `face_limit`,
`smart_low_poly`, `auto_size`, `orientation: align_image`, `model_seed`, `texture_seed`.
The H-series options need v3.0 or later; P1 has no `smart_low_poly`/`geometry_quality`; P2
alone has `quad` (CatKit does not request quad on generation: it forces FBX output, and a GLB
holds triangles only). Face limits: v3.1 up to 1.5 M triangles (2 M ultra), v3.0 1 M, v2.5
500 K, P1 50–20,000, P2 48–50,000, `smart_low_poly` 500–20,000.

**Quad topology.** Quad output (`convert`/`retopology` with `topology: quad`) arrives as FBX.
CatKit converts it with its headless Blender FBX importer, which triangulates it: the benefit
is cleaner edge flow, not quads in the GLB.

Rig versions, by Tripo's compatibility table: `v3.0-20260909` rigs humanoids, serpentine and
aquatic; `v2.5-20260210` rigs quadruped, hexapod, octopod and avian; `v1.0-20240301`
(the API default) is biped only. CatKit picks by skeleton type from the free rig check.
Presets such as `preset:idle`, `preset:walk`, `preset:run`, `preset:jump` apply to bipeds;
`preset:quadruped:walk` and the other creature walks to their rigs.

### Credits and pricing

1 credit = $0.01 ([pricing](https://developers.tripo3d.ai/en/pricing)). CatKit estimates before
approval and records the `credits_consumed` Tripo reports afterwards.

| Task                                | Credits                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| Text to 3D (H series)               | 10 bare, 20 textured                                                                    |
| Image or multiview to 3D (H series) | 20 bare, 30 textured                                                                    |
| Add-ons                             | HD texture +10, 8K texture +20, HD geometry +20, quad +5, smart low-poly +10, parts +20 |
| P series (P1, P2)                   | 100 bare; 110/120/130 for standard/detailed/extreme texture (changelog, 2026-08)        |
| Texture                             | 10 standard (or fast), 20 HD, 30 8K                                                     |
| Convert                             | 5; 10 with any of quad, face limit, flatten, texture size/format, pivot, scale          |
| Retopology v3.0                     | 35 triangles, 40 quads                                                                  |
| Rig check / rig / retarget          | free / 25 / 10 per animation                                                            |

The P-series add-on for quad is not stated on the pricing page's visible tab; the estimate for
P series is therefore a lower bound if Tripo charges more. The reported cost is what is saved.

## Testing

The tests run against a mocked Tripo (`tests/tripo-client.test.ts`,
`tests/generate-3d-model.test.ts`, `tests/tripo-pricing.test.ts`, `tests/fake-tripo.ts`), and
`scripts/fake-providers.cjs` fakes it for the whole app (see
[Generating by hand](providers.md#generating-by-hand)). P-series credit estimates,
`texture_prompt` image shapes and the `GLTF` convert output come from Tripo's docs and SDK and
have not been checked with a live call. To try it live, a text-only barrel with texture off
costs about 10 credits ($0.10).

## Limits

- No Tripo cancel call exists in the docs, so a cancel only stops waiting.
- Webhooks, Smart UV, segmentation, mesh completion, image-to-multiview and Tripo's own image
  generation are not exposed.
- Quad meshes cannot be kept as quads in a GLB; FBX conversion needs a working Blender.
- The Blender preview and automatic checks run only when Blender is installed; without it the
  result carries Tripo's own render and the checks run at the ready review.
