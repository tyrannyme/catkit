# Packages, updates and publishing

## Building

`pnpm make` builds the `catkit` command, the agent, the app and the packages for the system it runs on:

| System  | File in `out/make/`                     | Updates itself |
| ------- | --------------------------------------- | -------------- |
| Linux   | `CatKit-x86_64.AppImage`                | yes            |
| Windows | `CatKit-Setup.exe`, per user, no admin  | yes            |
| Both    | `zip/…/CatKit-<system>-x64-<version>.zip` | no           |

`latest*.yml` and the installer's `.blockmap` are what installed apps read to update.

The package holds the [`catkit` command](cli.md#from-the-installed-app) and the engine: `pnpm package`
and `pnpm make` run `pnpm build:cli` first. The app's own chat tools run through them.

`eve build` runs without `--skip-sandbox-prewarm`: the package needs the record it writes of
[where pictures are kept](parallel-conversations.md#eve), or the agent never sees one.

The installed folder is read-only to CatKit. Everything it writes, the agent's state included,
goes to the user data directory. [forge/resources.ts](../forge/resources.ts) lists the files
shipped beside `app.asar`, because Blender, Godot and the agent read them from disk: add a new
script or fixture there if the installed app needs it. Any `scripts/blender_*.py` ships by itself,
and so does everything `pnpm build:cli` writes to `cli/`.
The patches in `patches/` are already applied to the code that is bundled. Blender, Godot and
the Codex login are not included.

Electron almost alone decides the size. CatKit's own code, agent and resources are about 25 MB
of the 290 MB installed.

## Checking a package

`--smoke` starts CatKit hidden, on a new data folder in the system's temp folder, waits until the
window shows the sample pack, the agent answers, a picture sent to it reaches its model (a stand-in,
so no login is needed) and the engine runs, prints the times and exits. The exit code is 1 if one
isn't ready within two minutes, and the agent's log is printed.

```sh
./out/make/CatKit-x86_64.AppImage --smoke
./out/make/CatKit-x86_64.AppImage doctor
```

## Updates

The AppImage and the Windows installation ask GitHub for a newer release when CatKit starts and
every hour. A newer one shows **Update** in the app bar. Clicking it downloads only the blocks
that changed, then it says **Restart**. Nothing downloads or restarts without a click, and
**Restart** waits while conversations are working. A downloaded update is also installed when
CatKit closes. Offline, nothing shows, and a failed or damaged download leaves the installed
version as it was.

An AppImage in a folder CatKit can't write to doesn't look for updates. The code is in
`src/main/updates.ts` and `src/main/app-image.ts`.

## CI

- [ci.yml](../.github/workflows/ci.yml) runs `pnpm check` and `pnpm test` on Linux unless
  only `site/`, `docs/` or top-level Markdown changed.
- [blender.yml](../.github/workflows/blender.yml) runs every test on Windows with real Blender and
  Godot, and the command with Blender on both systems. It is slow, so it runs only when something
  Blender or Godot could notice changes, or by hand.
- [packages.yml](../.github/workflows/packages.yml) builds, installs and starts the packages on both
  systems, when something they hold changes, or by hand. It runs no tests.

## Releasing

Push a `vX.Y.Z` tag on a commit that all three passed on `main`. The tag is the version; `package.json`'s stays `0.0.0`.

[release.yml](../.github/workflows/release.yml) builds the packages and the command, then publishes
the GitHub release in one step. It doesn't run the tests again. If anything fails before that, nothing is public. To look at the
packages first, give the repository's `release` environment a required reviewer: the run then
waits for approval, with the files under its artifacts. Last, it pushes
the `catkit` command, bundled, to the `cli` branch for `pnpx github:tyrannyme/catkit#cli`. The
workflow says what it expects of the command.

What `catkit setup` saved stays in people's own files, where no release can correct it. So these keep
working in every version: `catkit mcp` from pnpm, npm and the AppImage, and in the installed app
`resources/cli/catkit.mjs mcp`, run by the app's program with `ELECTRON_RUN_AS_NODE=1`.
`.github/scripts/test-setup.mjs` installs the command, saves the entries, updates it, moves Node and
starts the entries as they were. CI runs it on Linux.

`.github/scripts/test-installer.ps1` installs, updates and uninstalls CatKit on Windows: silently, for
one user, without touching their packs. It refuses to start if CatKit is installed or `%APPDATA%\CatKit`
exists, which holds your packs and stays after an uninstall, and at the end removes only what it made.
If it fails halfway, uninstall CatKit and delete that folder before you run it again.

The Windows installer is unsigned, so SmartScreen may warn you.
