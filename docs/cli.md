# The `catkit` command

The standalone command needs Node.js 24 or newer. [The app](#from-the-installed-app) includes
its own runtime. Use Blender 4.5 or newer for modeling and FBX conversion and a
[Chromium-based browser](headless-renderer.md#which-browser) for scenes, clips and release previews.

```sh
catkit doctor                # what is there and what is missing
catkit guide                 # how to work with CatKit, for you or your agent
catkit --help                # every command; `catkit model build --help` shows one
catkit open Market           # the app on that pack, if it is installed
```

In a checkout, run `node bin/catkit.mjs`. It runs the sources, or the bundle in `cli/` once
`pnpm build:cli` has made one: delete `cli/` to go back to the sources. A checkout's command uses
the checkout's `.catkit-data/`, as its app does, unless `CATKIT_USER_DATA` says otherwise.

## From the installed app

| System             | Run                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------- |
| AppImage           | `./CatKit-x86_64.AppImage doctor`                                                     |
| Linux ZIP          | `resources/bin/catkit doctor`                                                         |
| Windows            | `& "$env:LOCALAPPDATA\Programs\catkit\resources\bin\catkit.cmd" doctor` in PowerShell |

To have it as `catkit`, link to the AppImage or to `resources/bin/catkit` from a folder on your
PATH, or on Windows put `resources\bin` there. `catkit.exe` is the app's window and prints nothing to
a shell.

The standalone command shares the app’s library and engine.

## Pin an install

In `pnpm add -g github:tyrannyme/catkit#cli`, replace `cli` after the `#` with the full
commit ID from the built `cli` branch. Save a copy of the bundle too. Each release replaces
the branch, so older commits may disappear. Source tags don’t include the bundle.

## A small pack

```sh
export CATKIT_PACK=Market
catkit pack create Market --style @style.md
catkit model plan --models '[{"name":"Crate","brief":"A wooden crate, 0.6 m wide"}]'
catkit model build Crate --code @crate.py --note "First build"
catkit review start Crate
catkit review submit review-1a2b3c4d --verdicts '[{"model":"Crate","verdict":"ready"}]'
catkit model export Crate --to out --format fbx
```

In PowerShell, put JSON in a file and quotes around `"@plan.json"`. PowerShell reads a bare `@` as its
own, and takes the quotes out of JSON it passes to a `.cmd` file:

```powershell
$env:CATKIT_PACK = "Market"
catkit.cmd pack create Market
'[{"name":"Crate","brief":"A wooden crate, 0.6 m wide"}]' > plan.json
catkit.cmd model plan --models "@plan.json"
catkit.cmd model build Crate --code "@crate.py" --note "First build"
```

## Delete a pack

`catkit pack delete Market --confirm "Market"` saves a full backup ZIP in the library's
`deleted-packs` folder before removing the pack. The result's `file` is the path to use
with `catkit pack restore`. Give the exact pack name after `--confirm`, even when you
select the pack by ID. Release any claims and wait for running jobs and releases to finish.
In the studio, choose **Pack → Delete pack…**.

`catkit pack forget` removes only a note.

## Input

- Packs, models, scenes, palettes and references go by name, `folder/name`, ID or the start of an
  ID. A name that fits several items fails with the candidates.
- Flags come from the operation's fields: `triangleBudget` is `--triangle-budget`, and `modelId` is
  `--model`. A list takes its flag several times, or one JSON array. Numbers such as a position
  follow one flag: `--position 3.6 2.9 6.6`.
- `--help` shows the shape of every JSON flag, with an example. An ID inside one can be left out:
  CatKit makes it.
- `@file` is a file's text, for any flag: `--code @crate.py`. `@-` reads stdin, and `@@` starts a
  value with a real @.
- Files are UTF-8, or UTF-16 with a byte order mark, as Windows' own PowerShell writes.
- `--input FILE` reads the whole input as JSON, with or without an `@` before the file, or
  `--input -` from stdin. Fields go by their names or their flags' (`reviewId` or `review`), and
  words and flags beside it add to it or replace what it says, `--pack` too. `CATKIT_PACK` counts
  only when neither names a pack. `catkit tool NAME` runs an operation by the name MCP clients use.
- A misspelt flag or field is an error, also inside JSON. So is a flag where a value belongs:
  write `--brief=--help` if a value looks like one.

| Variable                          | Flag             | What it sets                                      |
| --------------------------------- | ---------------- | ------------------------------------------------- |
| `CATKIT_PACK`                     | `--pack`         | The pack                                          |
| `CATKIT_AGENT`                    | `--as`           | Who you are, for claims and fair turns            |
| `CATKIT_LIBRARY`                  | `--library`      | The library folder; the app's own if neither is set |
| `CATKIT_BLENDER_PORT`             | `--blender-port` | A Blender that already runs, instead of CatKit's own |
| `CATKIT_BLENDER`, `CATKIT_GODOT`  |                  | Those programs, when they aren't found by themselves |
| `CATKIT_BROWSER`                  |                  | The browser that draws, and no other              |
| `CATKIT_GRAPHICS`                 |                  | `software` or `gpu`, when the browser picks wrongly |
| `CATKIT_USER_DATA`                |                  | The folder with the settings and the default library |

## Output

A terminal gets text. A pipe gets exactly one JSON value on stdout, and errors are one too:
`{"error":{"code","message","next"}}`. `--json` and `--text` choose. Three things are text in a pipe
too: `catkit guide` and `catkit version`, unless you add `--json`, and any `--help`. The job's ID and its progress,
such as `2 of 7: Daymark`, go to stderr. Pictures are files, listed under `images`, and
`--images FOLDER` copies them where you want them.

Work that isn't done yet comes back as its `jobId` and `state` (`queued` or `running`), never as a
`status`, which is a model's.

Everything the command prints speaks in commands. The same messages name tools over MCP:
`src/cli/wording.ts` translates them from the operations when they are shown, in errors and in the
fields it lists as CatKit's own explanations, such as `next`. Names, paths, code and what people wrote
stay as they are. A new field that names a tool goes in that list.

| Exit code | Meaning                                                        |
| --------- | -------------------------------------------------------------- |
| 0         | Done, or started with `--no-wait`                              |
| 1         | It failed                                                      |
| 2         | Wrong usage                                                    |
| 3         | Not found, or the name fits more than one                      |
| 4         | It needs the person: a paid request or a review to decide      |
| 5         | Blender, a browser, Godot or a provider is missing, the engine can't be reached, or a file is damaged or from a newer CatKit |
| 6         | Claimed by someone else, changed since you read it, or busy    |
| 7         | Still running when `--wait SECONDS` ran out                    |
| 8         | It ran and the answer is no: checks, a review, a release check. A build is saved all the same; of several, one failed is enough |

A command waits until its work is done. `--no-wait` prints a job ID instead. `catkit job show ID`
says at once how the job stands, `catkit job wait ID` waits for its result, and
`catkit job cancel ID` stops it. A command that is cut off leaves its job running, so the ID it
printed at the start still works. Results last a day. Output that can't be written, as on a full
disk, ends with 1, also after the work was saved.

`catkit tools WORDS` searches the commands, the [Blender helpers](../guide/helpers.md), the skills
and the guide.

## The engine

The first command starts an engine in the background, and every command, MCP client and agent on
the same library shares it, the app's chat included. It queues the work fairly between them, runs its own headless
Blender and browser, and ends after 30 minutes without use (Blender after 10, the browser after 5).

It draws scenes and plays clips in the studio's window while the app is open on the same library,
so that you can watch, and in a headless browser otherwise. `catkit doctor` names the browser and
says whether it draws on the GPU. Without one, results carry a `pictures` note: shapes, colours and
framing are right, the light is plain.

- `catkit status` shows it, `catkit stop` ends it once it has no work, and `catkit stop --force`
  ends it now. `catkit daemon` runs it in the foreground.
- If it can't start, the first command that needs it says why. Where nothing may connect to
  127.0.0.1, the engine ends by itself and the error suggests `--standalone`.
- There is one engine per library. A newer CatKit replaces an older one that is idle, and works with
  one that is busy. An older command uses a newer engine. A field that only one of them has is
  refused by name, with both versions, and when they can no longer work together
  (`protocol` in `src/engine/protocol.ts`) the call is refused before anything runs.
- Closing the app stops the engine too, unless it has work. The next command starts it again.
- If it dies, the next command starts another. The job it was running is `interrupted` and says
  what it had saved.
- If a job's record or its pictures can't be saved, as on a full disk, its result still comes back, with a
  `warning`. The engine goes on, and writes the record when it can.
- `--standalone` runs the engine inside the command, for sandboxes that allow no local connection
  or background process. It is slower, as each command starts its own Blender, and can't be used
  while the library has an engine. The engine ends with the command, so `--no-wait` and
  `--wait SECONDS` are refused: they would end the job too.
- It listens on 127.0.0.1 only. Each request needs the token in `engine.json`, in the library folder,
  and requests from web pages are refused. Its log is `engine.log` beside it.

`catkit blender serve --port 9877` runs a standing Blender for other scripts, or for an engine
started with `--blender-port 9877`.

## Settings, reviews and money

`catkit settings` shows the settings and `catkit settings set NAME VALUE` changes one; `null` clears
it. The app's chat has choices of its own, beside its composer, and shares the model servers.

| Setting               | Values                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `review.by`           | `agent`: the calling agent judges (the default). `model`: the one in `review.model`. `person`: you. `off`: automatic checks alone |
| `paid.mode`           | `ask`: you approve each request (the default). `allow`: what fits in `paid.dailyLimitUsd` runs without asking. `off` |
| `review.model`        | [Any model](providers.md#choosing-models) with vision and tool calling, as `provider/name`                                         |
| `endpoints.NAME`      | The address of [your own model server](providers.md#your-own-model-server), such as `http://localhost:11434/v1`                    |
| `images.model`        | The model for reference images                                                                                                      |
| `blender.workers`     | How many Blenders build at once. Without a number: 2 on a computer with room, else 1                                                                              |

`catkit approvals` lists the paid requests waiting for you, and `catkit approve ID` allows one, once.

The chat, the command and MCP clients follow one rule for paid work you allowed ahead of time, with
`paid.mode` `allow` or with **Pre-approve paid generations** in a chat:

- It covers work whose price is known beforehand, as Tripo's is, and fits in what is left of
  `paid.dailyLimitUsd` today (UTC). Work that is running counts. At the limit nothing more runs by
  itself, and a limit of 0 allows nothing.
- An image has no price beforehand, so with a limit set CatKit asks for each one. Without a limit,
  which only a chat can go without, pre-approved images run too.
- Your yes to one request runs it, whatever the limit says. `off` refuses that too.

Each request is written down in `paid.json` before it starts, and its cost when it is known. If that
cost never came, as when the engine was killed, the disk was full or the provider didn't say, the
request stays under `unsettled` in `catkit approvals`. While there is one from today, CatKit asks
each time and says why. Look up its cost at the provider and run `catkit approvals settle ID USD`, with
0 if it wasn't charged. A Tripo request that may still finish there counts at its listed price.

A shell agent has your permissions. It can approve charges and change `paid.mode` itself.
To prevent paid generation, keep provider keys out of CatKit and the agent’s environment.
