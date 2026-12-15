# Providers and generating by hand

None of these is needed to make packs: without a provider you can import models, arrange scenes
and export, or work through [your own agent](mcp.md).

## What CatKit connects to

You can make and export packs offline. The studio, agent, engine, Blender and drawing page
communicate on your computer through local files, pipes and loopback connections.

- **Updates.** The installed Windows app and a writable AppImage check GitHub Releases at
  startup and hourly. Choosing **Update** downloads the update from GitHub. ZIP installs,
  development builds and the standalone command skip these checks.
- **Chat and reviews.** CatKit sends conversation context, including relevant images and tool
  results, to the provider you choose (Codex through your ChatGPT login, Anthropic, OpenCode Go
  or your own server). Conversation titles and suggested replies can also use recent messages.
  Opening the model list or testing a server asks configured servers for their models.
- **Generation.** With a key, CatKit asks OpenRouter for image models and Tripo for your
  balance when those are shown. Approved jobs send prompts and any input images or models,
  check progress and transfer files through the provider and its storage hosts.
- **Assets.** Poly Haven searches, previews and imports use its API and file servers when
  requested. The optional reference library installer downloads from `catkit-library.tyranny.me`.
  The optional Blender generator installer downloads from `extensions.blender.org`.
- **External links** open in your browser when you follow them. Your own agents, Blender
  scripts and other programs you run can make their own connections.

## Choosing models

The builder, the reviewer and [`review.model`](cli.md#settings-reviews-and-money) each take any
model. In the app, open the setup beside the composer's effort button, choose **Advanced…** and click
the role's model: the list has the models CatKit is tested with and the ones your own servers
report, and the search field takes any other name.

A model ID is one of the listed models or `provider/name`:

| ID                        | Runs on                                                                          |
| ------------------------- | -------------------------------------------------------------------------------- |
| `codex/NAME`              | Your Codex login                                                                 |
| `anthropic/NAME`          | Your Anthropic API key                                                           |
| `opencode-go/NAME`        | Your OpenCode Go key                                                             |
| `SERVER/NAME`             | [Your own model server](#your-own-model-server), by the name you gave it         |

- Building and reviewing need **vision and tool calling**, because the agent works with tools and
  looks at its renders. When a model can't do one of them, or the provider doesn't know it, the chat says
  so with the provider's own words.
- CatKit hasn't tested a model outside its list, and says that where you choose it. It has no price
  for one either, so its use shows tokens and no cost.
- CatKit counts on a 200,000-token context from a model it doesn't know, and summarises older turns
  at 150,000. A Claude of generation 5 or later gets its 1M.

### Your own model server

Any server with OpenAI's Chat Completions API works: Ollama, LM Studio, llama.cpp, vLLM, a router or
a hosted service. It needs no account, and a key only if the server asks for one.

Under **Settings → Connections → Your own model server**, choose **Add server…** and give it a name
and an address. Or, from a shell:

```sh
catkit settings set endpoints.ollama http://localhost:11434/v1
catkit settings set review.model ollama/NAME
```

| Server    | Its usual address           |
| --------- | --------------------------- |
| Ollama    | `http://localhost:11434/v1` |
| LM Studio | `http://localhost:1234/v1`  |
| llama.cpp | `http://localhost:8080/v1`  |

Start the server with a large context. CatKit's instructions, tools and pictures take tens of
thousands of tokens before the work begins. Many local servers start with less, and some drop what
doesn't fit without saying so. llama.cpp needs the model's `--mmproj` file for pictures.

The address and key are saved in `providers.json` in the data folder, and a key is sent only to the
address it was saved with.

## Agent setup

Choose a setup beside the chat effort button. The builder chats and builds models.
The reviewer checks them before they’re marked ready.

| Setup | Builder | Reviewer | Web research |
| --- | --- | --- | --- |
| Codex budget (default) | Sol | Sol | Codex |
| Codex frontier | Astra | Astra | Codex |
| Claude budget | Sonnet 5.5 | Opus 5.5 | Claude |
| Claude frontier | Opus 5.5 | Opus 5.5 | Claude |
| Mixed budget | Sol | Opus 5.5 | Codex |
| Mixed frontier | Astra | Opus 5.5 | Codex |

Connect the listed providers to use a setup. **Advanced…** lets you change roles and
effort and save a setup locally. **Concept images** defaults to GPT Image 2.5 Sunburst.
Choose another OpenRouter model there. The list shows which accept reference images.
The agent can’t change your choice.

**Skip review** skips blockout and model reviews across setups. Models that pass automatic
checks show as _Ready, unreviewed_. Turn review back on to have them reviewed.

**If the reviewer can’t run**, your setup decides whether the model stays in progress
or becomes ready. Without setup details in a message, the agent uses Astra for review,
Codex for search and Sunburst for images, and leaves unreviewed models in progress.

## Providers

- **Codex:** Eve uses your local Codex login. CatKit tests GPT-6.1 Sol, GPT-6.3 Astra, GPT-6.1 Terra and GPT-6 Luna. Reviews and usage show which model ran.
- **Claude chat models:** Claude Opus 5.5, Sonnet 5.5, Fable 5.1 and Haiku 5.5 are available as builder and reviewer after adding an Anthropic API key under **Settings → Connections**. Requests use that key only, never a Claude subscription login, and are billed to the Anthropic API account. They run with adaptive thinking (summaries shown in chat), `high` effort and the server-side refusal fallback; Eve adds Anthropic prompt-cache breakpoints itself. Anthropic's server-side compaction summarizes older turns at 400K tokens for Opus, Sonnet and Fable, which are priced flat across their 1M window, and at 80K for Haiku, which costs 5x past 100K and also clears old tool results from 50K. Claude models use Sol's guidance until they have been evaluated.
- **OpenCode Go chat models:** Kimi K3, Qwen3.8 Max, MiMo V2.6 Pro and GLM-5.3 Flash are available as builder and reviewer after adding an OpenCode Go API key under **Settings → Connections**. Only vision models with tool calling are listed, because the agent reviews tool-returned previews and captures. OpenCode's Chat Completions endpoint accepts text-only tool results, so CatKit moves those images into a following user message. Requests identify as `CatKit` and send the Eve session ID as `x-opencode-session`. These models use Sol's guidance until they have been evaluated, and usage counts toward the Go plan's limits.
- **Blender:** Install it, and [the engine](cli.md#the-engine) starts it by itself, without a window, when there is something to build, and stops it after 10 idle minutes. `CATKIT_BLENDER` picks the executable when CatKit doesn't find it. **Open Blender** under **Settings → Connections** opens a separate Blender window to look at or edit models yourself. Chat can create a planned model from scratch, refine a selected model revision, and inspect an exported revision through rendered views and geometry reports. [How CatKit drives Blender](blender.md) has the details.
- **Images:** OpenRouter is available for concept references. Add a key under **Settings → Connections** or set `OPENROUTER_API_KEY`. Every paid generation requires approval in chat, unless you pre-approved them and [the daily limit](cli.md#settings-reviews-and-money) covers it. An environment variable wins over a saved key.
- **Text and image to 3D:** [Tripo](https://www.tripo3d.ai/). Add a key (`tsk_…`) under **Settings → Connections** or set `TRIPO_API_KEY`. `generate_3d_model` makes a textured GLB from a prompt, a pack reference image or several views and saves it as a new model revision with its Tripo task ID, version, inputs and cost; `process_3d_model` retextures, retopologizes, converts and rigs a revision. Both ask for approval like concept images, showing the credits ($0.01 each) and dollars, and honour pre-approved paid generations. Spend appears in the usage popover as "3D models (Tripo)", and the version panel shows each revision's provenance. A Tripo GLB goes through the same checks and reviews as any model; the `tripo-3d` skill teaches the agent to treat it as a starting point and fix scale, pivot and orientation with Blender. API facts, prices and limits are in [Tripo](tripo.md).
- **Poly Haven textures, HDRIs and models:** `polyhaven_search` and `polyhaven_download` find and fetch [Poly Haven](https://polyhaven.com) CC0 photo-scanned PBR textures, HDRI skies and models into a shared cache (`polyhaven/` beside the packs; no key, nothing paid). In Blender jobs, `catkit_polyhaven_material(asset_id, tile)` builds a Principled material from a downloaded texture, tiled in metres with `catkit_detail_uvs` and exported as three embedded maps (colour, normal and a packed occlusion/roughness/metal map). The `polyhaven` skill says when to use it (realistic surfaces, not palette or stylized looks) and how to size tiling and the GLB. A revision records each texture's id, URL, authors and licence, shown in its version panel. `polyhaven_import_model` brings a Poly Haven model into a pack as a new import revision (the glTF with its `.bin` and textures at a chosen texture resolution, converted to one GLB in headless Blender) with the same record, and the skill says when a ready-made realistic scan fits and when to build. Terms, cache layout and the HDRI download format are in [Poly Haven](polyhaven.md).

## Generating by hand

You can draw a concept image or make a Tripo model yourself, without the agent.

- **Generate image…** (Assets → Add, on Models and References) asks for a prompt, the image
  model (the same searchable list as the agent setup's Concept images, defaulting to the
  open conversation's choice), optional reference images from the pack and its models
  (as many as the model accepts, up to four), an aspect ratio when the model lists any, and
  where the image goes: the pack's references or a model's. OpenRouter publishes no price
  before the call, so the dialog says so and the cost appears when the image is saved.
- **Generate with Tripo…** (the model view's Versions section, and Assets → Add → **New
  model with Tripo…**) asks for a text prompt, one reference image or a multiview set (front
  plus at least one other), the Tripo version, texture on or off and its quality, and the
  triangle limit. The limit starts at the model's effective triangle budget, held within the
  version's range, as the agent's tool does. The footer shows the credits and dollars and the
  live balance; **Generate** is off when the balance is short or Tripo isn't connected.
- **Generate is the approval.** Click it, or press Ctrl+Enter; Enter in a field never starts a
  paid run. The dialog closes and a card at the bottom left of the window shows the stage,
  Tripo's percentage, the elapsed time and **Cancel**, then the result: **Show** opens it, a
  Tripo model reports its automatic checks. Cancelling only stops waiting, since Tripo can't
  cancel a task and OpenRouter may still bill a request it has received. A cancelled or
  timed-out Tripo task (and one whose save failed after it finished) offers **Save finished
  task**, which collects it without paying again; a task that failed at Tripo offers nothing,
  since nothing was charged. Once Tripo has finished a task, cancelling stops only the checks:
  the revision is saved, shown, and its cost recorded, with the checks left to run later.
  Errors are shown on the card in plain words. The agent keeps jobs for half an hour, so a
  reloaded window gets its running jobs and collectable tasks back.
- **One implementation.** `agent/lib/image-generation.ts` and `agent/lib/tripo-generation.ts`
  hold what `generate_reference_image` and `generate_3d_model` do (validation, references,
  grounding, budgets, provenance, the checks and render); both the tools and the dialogs call
  them. `agent/lib/manual-generations.ts` runs a dialog's request in the engine,
  behind the token-protected routes in `agent/channels/manual-generation.ts` under
  `/catkit/v1/generations`, which the window starts and polls. That keeps the API keys out of
  the window and puts the render on the same Blender queue as the conversations' jobs. The
  window never sees a key, and a job outlives its dialog.
- **Results reach the agent through the pack.** A manual image's note says it was
  "Generated by hand in CatKit", and a manual Tripo revision's note ends in "manual" with
  `manual: true` in its provenance options. Nothing is added to any conversation. The cost
  is recorded in the usage of the open conversation (concept images, "3D models (Tripo)"),
  once per generation (a Tripo task counts once however many times it is collected, and as
  soon as Tripo reports it, before the save or the checks); a thread with only manual spend still shows the usage ring.
- **Trying it without paying.** `scripts/fake-providers.cjs` answers OpenRouter's Images
  API and Tripo's apiv3 locally: start CatKit with
  `NODE_OPTIONS="--require $PWD/scripts/fake-providers.cjs"`, save any well-formed keys, and
  nothing leaves the machine. The follow-up operations (retexture, convert, retopology, rig)
  are still agent-only.

GLB imports must include their textures and buffers. FBX imports are converted to
GLB revisions by a headless Blender process of their own. Textures in the FBX's folder or
below it, or embedded in it, are carried over. One elsewhere is left out, even where the
FBX gives its path, so a file from someone else can't bring in a picture of yours. The
revision note lists those and any Blender cannot find. A `.blend` follows the same rule,
and one that links a library or reads its shapes from outside its folder is refused. MagicaVoxel `.vox` files convert the
same way (see [Voxel models](modeling.md#voxel-models)). Models can be dragged into the
playground, while models and references can be dragged into chat to insert tags.
