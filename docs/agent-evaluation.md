# Agent evaluation

Four kinds of evaluation answer different questions:

| Command              | Question                                                              | Costs               |
| -------------------- | --------------------------------------------------------------------- | ------------------- |
| `pnpm eval:tool-use` | Does the agent call the right tools with the right arguments?         | Model tokens        |
| `pnpm eval:review`   | Does the reviewer reach the expected verdict on saved renders?        | Model tokens        |
| `pnpm eval:agent`    | Does a whole task work in a running CatKit?                           | Tokens, some images |
| `pnpm benchmark`     | Which models build well, and which review well, on one fixed subject? | Many full runs      |

Judge results by eye as well: automated verdicts tend to be lenient, and a leaner run that uses
fewer calls can produce worse art.

## Agent evals

`pnpm eval:agent <name>` runs one of `evals/*.eval.ts` against the running development app,
each in a fresh pack. `model-benchmark` builds one subject from scratch:
`CATKIT_BENCHMARK_SUBJECT` picks it, `CATKIT_BENCHMARK_MODEL` the chat model and
`CATKIT_BENCHMARK_OUT` where the GLB, review sheet and run summary go. It approves the agent's
concept images, which are paid, as a person would in chat. `pnpm benchmark` runs it over several
builders and trials, then makes a blind scoring board and a report; the header of
`scripts/benchmark.ts` lists its steps.

Every run records its numbers per eval: a line beside each verdict and `efficiency.json` in the
run's `.eve/evals/<time>/` folder.

## Review evals

Each folder in `evals/review` holds a `case.json`, the renders the reviewer would see and the
verdict it should reach. `pnpm eval:review` runs the reviewer on them without Blender or the
modeling agent. The `cat-scout-*` cases show a character made for them: one good version, one with
a badly built face and one with three deliberate construction defects.
`evals/review/cat-scout-source/make_cat_scout.py` builds the models and says how to render the
pictures again. To add a case, render a saved GLB into a new folder with
`pnpm eval:review --render <model.glb> <folder>` and write its `case.json`.

## Tool-use evals and context size

`evals/tool-use` runs the real agent, with its instructions, skills, tool schemas
and model, against **stubbed tools** and grades which tools it calls and with what
arguments. Nothing runs in Blender, no CatKit window is needed and nothing paid is
called; the only cost is the model's tokens. Each case sends one message in
several fresh sessions and fails when half or more of the samples fail. A case
cites the failure it guards and is one of `bad` (a known failure the text must
prevent), `guard` (behaviour the text already gets right) or `control` (ordinary
work that a rule meant for something else must not catch). The stubs return the
shapes the real tools return, built in `evals/tool-use/world.ts`; every tool a case
does not stub answers that it is unavailable.

```sh
pnpm eval:tool-use                     # every case, 3 samples, GPT-6 Luna
pnpm eval:tool-use --case refine-edits-for-local-change --samples 1
pnpm eval:tool-use --model gpt-6.1-sol --samples 5
```

The script starts its own agent on a scratch data folder with stubs allowed
(`CATKIT_EVAL_TOOL_STUBS`, which only it sets), so it leaves your packs alone. Eve
runs one dev server per agent folder, so while CatKit runs from a checkout, run the
evals from another one, such as a git worktree. Codex models use the login in `~/.codex`; a Claude model uses the
keys in this checkout's `.catkit-data/providers.json`. It prints each sample's tool
calls and a pass table at the end.

`eval:context` prints how many bytes of model-facing text the agent reads on every
step: the instructions, the model's guidance, each listed tool's description and
JSON schema, and the skill catalog, largest first, with a total; deferred tools are
listed apart and left out of it, since the agent finds them with `eve__search` (`--model` picks the
guidance, `--json` prints it for a script). Use it to see what a trim saves.

**The rule:** change model-facing text (instructions, model guidance, tool
descriptions, skills) only with a case that fails before the change and passes after
it, and keep the `control` cases passing. Run the cases the change touches, then all
of them once, on the same model before and after.

## Run reports: speed and cost

`run-report` measures one run in a pack thread: wall clock split into model
calls (and thinking), tools by kind (Blender builds, previews, review renders,
review judge calls, images, web research, playground), compaction and waiting;
steps, tool calls and failures; tokens and the largest, mean and smallest prompt
per step; cost; background chat memory summaries, composer predictions and titles;
reviews by verdict and reviewer,
reviewer judge calls and verdicts carried over unchanged;
models ready at the end; and how much script the agent sent to Blender. Each
settled turn runs in a fresh Eve session, so by default the report covers every
session the thread recorded usage for (its last 30 turns). Narrow it with a time
range, or with `--session` and that session's `--turns`:

```sh
pnpm run-report "Chess Set" --thread "New chat" \
  --from 2026-01-30T14:00:00Z --out /tmp/after.json
pnpm run-report --compare /tmp/before.json /tmp/after.json
```

It reads Eve's session events and traces in this checkout's `.eve` (`EVE_DIR` for
another) and falls back to the usage the app saved in the thread. `--events`
reads an eval's captured `.events.ndjson` instead. Billed cost uses the Anthropic
API prices in `src/shared/model-pricing.ts` plus OpenRouter's reported image
cost; Codex models are plan-billed and shown at their OpenAI API prices as an
API-equivalent cost, as are review and research calls that report usage.
Compaction summary calls are kept out of step usage; the report estimates them separately. Background calls come from the thread's call log and count toward a
run from its start until the thread's next turn starts, or for ten minutes after
its last turn, since summaries drain after a turn ends. The smallest prompt approximates the fixed cost every step
resends: instructions, tool schemas, chat memory and the user's message.

`python3 scripts/summarize_agent_run.py --since <ISO time>` summarizes Eve's local traces
without exporting prompts, images or tool payloads.

## Eve

CatKit carries a pinned Eve patch; [patches/README.md](../patches/README.md)
lists what it changes and what to recheck when upgrading Eve. Pack context is sent
as durable message content so that Eve's ephemeral context insertion can't split
tool-call/result pairs during compaction. Eve hands session history between Workflow steps
by reference and stores only what each step changed, so a step doesn't keep another copy of
every preview PNG.

The sources behind the agent's skills are in [agent/SKILL_SOURCES.md](../agent/SKILL_SOURCES.md).
