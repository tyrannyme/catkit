<p align="center"><a href="https://catkit.tyranny.me"><img alt="CatKit. A studio for 3D asset packs. Five little tabbies stacked like toy blocks." src=".github/banner.png"></a></p>

<p align="center">
  <a href="https://github.com/tyrannyme/catkit/actions/workflows/ci.yml"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/ci/tyrannyme/catkit.svg?workflow=ci.yml&amp;branch=main&amp;variant=outline&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="CI status" src="https://shieldcn.dev/github/ci/tyrannyme/catkit.svg?workflow=ci.yml&amp;branch=main&amp;variant=outline&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
  <a href="https://catkit.tyranny.me"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/site-catkit.tyranny.me.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="CatKit website" src="https://shieldcn.dev/badge/site-catkit.tyranny.me.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
  <a href="https://github.com/tyrannyme/catkit/releases"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/github/release/tyrannyme/catkit.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="Latest release" src="https://shieldcn.dev/github/release/tyrannyme/catkit.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
  <a href="LICENSE"><picture><source media="(prefers-color-scheme: dark)" srcset="https://shieldcn.dev/badge/license-MIT.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=dark"><img alt="MIT license" src="https://shieldcn.dev/badge/license-MIT.svg?variant=outline&amp;size=sm&amp;font=geist&amp;mode=light"></picture></a>
</p>

CatKit is a free app for making 3D asset packs on Linux and Windows. The studio, command line and MCP server all run locally without an account or API key.

Keep models, palettes, references and notes in one pack. You or your agent can build in Blender, review each version, arrange a scene and export a ZIP with previews and a license.

![The five cats in CatKit’s playground. Pop is selected, with position, rotation, scale and six material colours on the left, the model tray below and chat on the right.](.github/readme/studio.webp)

## Try it with the cats

1. Run the [Windows installer](https://github.com/tyrannyme/catkit/releases/latest/download/CatKit-Setup.exe) or download the [Linux AppImage](https://github.com/tyrannyme/catkit/releases/latest/download/CatKit-x86_64.AppImage), make it executable and open it. Both support updates. The Windows installer is unsigned, so Windows may warn you. ZIP installs need manual updates. To check where a download came from, run `gh attestation verify <file> --repo tyrannyme/catkit`.
2. [Download Stackable cats](https://catkit.tyranny.me/stackable-cats.catkit.zip). In CatKit, choose **Pack → Restore from backup…** and open the ZIP as it is.
3. Drag a second Pop from the tray into the scene. Select the copy, open the panel on the left with **[** if it’s closed, and change **Rose** to another colour. The original stays pink. Use **Capture** to save the picture.

Backups include conversations, references and every version. Use **Releases** to share assets. Restoring runs no code. Rebuilding runs the pack’s Python with your permissions.

| To do this | You need |
| --- | --- |
| Try the cats, import GLBs or arrange scenes | Just the studio |
| Build models or convert FBX files | [Blender 4.5 or newer](https://www.blender.org/download/) |
| Draw scenes, clips or release previews outside the studio | [Chrome, Chromium, Edge or Brave](docs/headless-renderer.md#which-browser) |
| Check models in Godot (optional) | [Godot 4.7.2](https://github.com/godotengine/godot-builds/releases/tag/4.7.2-stable) |
| Chat in the studio | A local or hosted language model |

## Make a sixth cat

Try this in the studio chat or [connect your own agent](#connect-an-agent).

> Read the style and palette in Stackable cats, then inspect Pip and Bean. Make a sixth cat in Blender. Use Pip for scale and Bean for the eyes. Give it a lilac coat and a tail that curls to the left.

> Show me the underside. Do all four paws touch the ground? Review the new cat next to Pip and fix anything that looks out of place.

> Put the new cat on Pop in Family portrait. Frame all six and take a picture.

To ask for a change, circle the paw with **Annotate**. Your next message includes the marked-up view and camera angle.

For chat on your own computer, choose **Settings → Connections → Your own model server**. Add [Ollama, LM Studio, llama.cpp or another server](docs/providers.md#your-own-model-server) that supports the OpenAI Chat Completions API. Pick a model that can see images and call tools to build and review. Online providers receive the work you send them. [Paid services for generating images and 3D models](docs/providers.md) are optional.

## Connect an agent

The [installed app includes the command](docs/cli.md#from-the-installed-app). Put it on your PATH as `catkit`. To install just the command, use Node.js 24 or newer and [pnpm](https://pnpm.io/installation). [Pin the command](docs/cli.md#pin-an-install) to keep a specific build.

```sh
pnpm add -g github:tyrannyme/catkit#cli
catkit doctor
```

Only connect clients you trust. They can run Python through Blender. An agent with shell access has your permissions. It can [approve charges and change settings](docs/cli.md#settings-reviews-and-money).

Run setup in your project folder.

- **Claude Code** · `catkit setup claude --write` adds CatKit to `.mcp.json`.
- **Cursor** · `catkit setup cursor --write` adds it to `.cursor/mcp.json`.
- **Codex** · Run `catkit setup codex` and paste the entry into `~/.codex/config.toml`.
- **Other MCP clients** · Use `catkit mcp` as a [stdio server](docs/mcp.md).

Try the [command line](docs/cli.md) in your downloads folder. Skip the first command if you already restored the cats.

```sh
catkit pack restore stackable-cats.catkit.zip
catkit model inspect Pip --pack "Stackable cats" --view review --images pictures
catkit scene capture "Family portrait" --pack "Stackable cats" --images pictures
```

Open `pictures` for Pip’s inspection sheet and the family portrait. Run `catkit guide` for instructions on building, reviewing and exporting models.

## From a model to a release

![CatKit inspection views of Pip’s exported GLB, from the front, side, back and below, then in wireframe.](.github/readme/inspection.webp)

Pip’s wireframe shows where the 17,084 triangles went.

- **Reuse Blender code.** Define the shape of a paw in a shared module. Change it once, then rebuild the cats that use it. A Blender revision keeps its script, editable scene and exported GLB.
- **Check the export.** Look at the GLB from several angles, inspect the wireframe and check it against the brief and triangle budget. Play animation clips and check how the feet meet the ground.
- **Set up a scene.** Arrange copies in the real-time playground. Set the light, frame a shot and switch to path tracing for a still. Hidden objects and models marked as scene support stay out of the exported scene.
- **Check pack** imports ready models into Godot to check scale, pivots, collision and animation.
- **Export the pack.** Choose the version, license and showcase scene in **Releases**. CatKit lists what changed since the last release and builds a ZIP with GLB and FBX files, Blender sources, turnaround sheets, the scene and a manifest. Whoever uses the pack can open the models without CatKit.

Try a draft with `catkit pack release "Stackable cats" --wip --to out`. For a [final release](docs/releases.md#releases), each imported cat needs a Blender revision and a review. Run `catkit pack check "Stackable cats"` to see what’s left.

## Inside CatKit

- [Run from source](docs/running.md) · [What CatKit connects to](docs/providers.md#what-catkit-connects-to) · [Guide for agents](guide/start.md)
- [The interface](docs/interface.md) · [Conversations and shared resources](docs/conversations.md) · [Design](DESIGN.md)
- [Modeling](docs/modeling.md) · [Animation](docs/animation.md) · [Agent skills](agent/skills/)
- [Scenes and the playground](docs/scenes-and-playground.md) · [Rendering and lighting](docs/rendering-and-lighting.md) · [Poly Haven](docs/polyhaven.md)
- [The `catkit` command](docs/cli.md) · [CatKit over MCP](docs/mcp.md)
- [Review and checks](docs/review-and-checks.md) · [Releases and backups](docs/releases.md) · [Agent evaluation](docs/agent-evaluation.md)

[Contribute to CatKit](CONTRIBUTING.md) or [report a security issue](SECURITY.md).

[MIT](LICENSE) · Made by [Tyranny](https://tyranny.me)
