# Contributing to CatKit

## What fits

CatKit runs locally. You can make and export a pack without an account, a key or a paid service.

Good contributions:

- Bug fixes, especially ones that come with a pack or a model that shows the problem.
- Anything that holds up better on a big pack: hundreds of models, scenes of 500 objects, a dozen conversations.
- Better modeling guidance for agents, shown by an evaluation that fails before and passes after.
- Import, export and engine checks for more formats and engines.
- Making it work better on Linux and Windows.

Out of scope:

- A hosted service, accounts, or anything the core path would need a network for.
- Paid generation that runs without the person saying yes.
- A replacement for Blender. CatKit drives Blender and keeps its files; it doesn't edit meshes by hand.

If you aren't sure, open an issue and ask before you build.

## Setup

Use Node.js 24.15.0 or later in the 24.x series, or Node.js 26 or newer, and the pnpm version in [package.json](package.json).

```sh
git clone https://github.com/tyrannyme/catkit.git
cd catkit
pnpm install
pnpm dev
```

[Running CatKit](docs/running.md) covers Windows, ports, data folders and several checkouts at once. Read the file in `docs/` for the area you're changing, and [DESIGN.md](DESIGN.md) before changing how something looks. Agents should start with [AGENTS.md](AGENTS.md).

## The checks

Run these before you push. [CI](.github/workflows/ci.yml) skips pull requests that change only `site/`, `docs/` or top-level Markdown. Check links and try any examples you change on a fresh copy of the cats.

```sh
pnpm check   # exact versions, formatting, lint and types
pnpm test
```

`pnpm fmt` fixes formatting. Tests that need Blender or Godot are skipped when those aren't installed. [Blender](.github/workflows/blender.yml) runs the full suite with both on Windows, and [Packages](.github/workflows/packages.yml) builds and starts the app on Linux and Windows.

The [agent evaluations](docs/agent-evaluation.md) call models and cost tokens, so CI doesn't run them. For prompt, tool description or skill edits, include a case that fails before and passes after. If you lack model access, submit the case and ask a maintainer to run it before merging.

## Rules

- Nothing paid runs without approval, and nothing an agent does is irreversible.
- A tool's answer stays small however large the pack is. `tests/tool-scale.test.ts` measures it.
- Lint with oxlint and format with oxfmt. Controls are shadcn components on Base UI.
- Dependency versions are exact, and scripts don't download and run packages.
- Models, textures and pictures you add need a source and a license that allows redistribution. Record them in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Pull requests

Keep each one to a single change. Say what was wrong or missing, what you did and how you checked it. Add a test when a bug could come back, and before and after pictures when something looks different.

Report vulnerabilities through the [security policy](SECURITY.md), not a public issue or pull request.
