# Conversations and shared resources

## Threads and shared resources

Use **New** in the chat header to start a project, selected-model, or selected-scene
thread. Each has its own persistent chat memory and pinned scope. Selecting another object
does not silently redirect that conversation. **New** stays on the open conversation
while it is still unused (nothing sent, nothing running or queued), with its starting
title and the same scope, instead of stacking another "New chat". Rename or archive threads from the
chat header; archived history remains available. The conversation picker lists the
one with the latest message first; opening an old conversation doesn't move it up.

Ctrl K finds conversations too. Before you type it lists the five of this pack with the latest
messages, plus any running or waiting in other packs, each with what it
is about and its state ("Pack · Running", "Model · Gold Coin", "archived"). Typing
searches all of this pack's conversations, archived ones included; choosing an
archived one restores it. Ctrl K also has New conversation (whole pack, the selected
model or the open scene), Rename conversation, Regenerate title and Archive
conversation (Rename and Regenerate appear once the open conversation has loaded). A new
project's first thread starts as **New chat**.

A project thread is named after your first message: in the background, the cheap
model (Haiku for Claude, Luna for Codex, the selected model for OpenCode Go) reads
the conversation's latest turns, capped at 3,000 characters and treated as data, and
replaces **New chat** with a title of a few words. The turn never waits for it; if it
fails, the thread keeps **New chat** and the next message tries again. A title you
chose, at creation or with **Rename**, is never replaced, and model and scene threads
keep their item's name. **Regenerate title** in the **…** menu asks again from what
the conversation says now, replacing any title. Its usage counts in the thread's
spend as a background call.

Several conversations can run at once, in one pack or across packs: switching the
conversation or the pack never stops one, so one conversation can build the golems
while another starts on magic props. The conversation picker, the pack switcher and
the status bar show which are running, waiting for you or finished; the status bar's
menu opens any of them. The picker and that menu also give each conversation's model,
effort and spend, as the composer and usage ring show them ("GPT-6.1 Terra · High
effort · $0.35"); with only plan-billed use, the spend is its estimate at API prices.
An approval or question in a conversation you aren't looking
at shows a toast with **Open** that stays until you open or dismiss it. While CatKit
is behind another window, a conversation that finishes, fails or asks for approval,
even the one you had open, also raises a desktop notification (click it to open the
conversation) and flashes the taskbar until you come back. Each
conversation keeps its own agent setup, effort, paid pre-approval, queue, steps and
spend, and Stop, Steer, queued messages and approvals act on the conversation they
belong to. Conversations that were working when CatKit closed carry on after it
restarts. Blender jobs take turns, fairly between the conversations and any
[command or MCP client](cli.md#the-engine) working on the same packs; a conversation queued behind
another's job says "Waiting for Blender · 1 job ahead (Golem build)" on its tool row
and in the status bar's menu, and its no-activity warning waits. Viewport commands from a
conversation you aren't looking at render in an offscreen viewport, so your view
stays put. Each conversation keeps its own work checkpoint, and `pack_context` tells
the agent what the pack's other conversations are working on. See
[Parallel conversations](parallel-conversations.md).

When a turn saves a model revision but leaves that model in progress, the chat
sends one automatic follow-up asking the agent to repair what it can or name the
blocker. Only revisions the conversation's own tools saved count: each revision
records the conversation that saved it, so a model another conversation is
rebuilding at the same time never comes back as this one's to finish. It shows in the conversation as a quiet CatKit row with the models it named,
not as your message, and opens to the full text; it names each model with its ID; stopping a turn skips it, and each
message you send allows one more. The baseline it checks against is the turn's saved
record (see below), so a turn that carries on after CatKit restarts still gets it.

Dropped model connections are retried by CatKit, not left for you to resume. Every
model it calls (builder, reviewer, research, summaries, titles and predictions) retries
a request that never got an answer: a reset, refused or timed-out socket, a failed fetch,
or a 502, 503, 504 or overloaded reply. It makes 8 attempts, waiting 2 s and doubling to
60 s (about 3 minutes in all), each wait varied by ±20%. A stream that drops before its
first output is retried the same way, so a long think isn't lost. While the builder waits,
the chat shows _Connection dropped, retrying in 20 s (attempt 3 of 8)_. If the connection
doesn't come back, or drops after the reply has started, the turn fails and the chat
resumes it once by itself after 30 s, as a quiet CatKit row whose text tells the agent to check for revisions the dropped turn already saved, to collect a timed-out `generate_3d_model` task with `collectTaskId` rather than generate again (`process_3d_model` has no collect, so it reports the task ID instead), and never to repeat an approved paid generation; **Don't resume** keeps it
failed. Each message you send allows one more resume. The Codex usage limit, rejected
keys and invalid requests are never retried or resumed: the usage limit fails at once
with its own message (`agent/lib/connection-retry.ts`).

A finished batch of tool calls folds to one line with counts of what it did (built,
refined, reviewed) and thumbnails of the models it touched. Opened, it lists the calls
by model, and neighbouring calls of one kind, such as planning 30 models, share a row.
Review boards grow their tiles when the chat is wide. The composer is one line until
you focus it or it holds a draft, a citation or an annotation.

Typing **@** in the composer opens a menu at the word under the caret, filtered by
what follows the `@`: this pack, other packs, models, references, documents and
scenes, each with its thumbnail. Up and Down move the highlight, Enter or Tab
replaces the `@word` with its `@{Name}` tag and leaves the caret after it, and
Escape or a click outside closes it. The @ button in the toolbar types the `@` for
you. **↑** in an empty composer brings back the last message you sent in this
conversation (CatKit's own follow-ups and resumes are skipped), and again for older
ones; **↓** walks forward to the empty draft. Editing a recalled message makes it an
ordinary draft. What you were typing, with its citations, is kept for each
conversation across restarts until you send it or clear it.

Pasting an image (PNG, JPEG or WebP, under 15 MB) into the composer attaches it to
the message; each shows as a thumbnail with an X to remove it, and a message can be
only images. Sending saves them to the pack's `chat-images/` folder, outside the
references, and the agent sees them with their paths in `pastedImages`. It decides
whether one is lasting direction for the pack or a model and, if so, keeps it with
`save_as_reference` (which also takes a capture or an annotated view), with a name
and a note on what to take from it; the turn's Changes card can undo that.
`read_capture` reopens a pasted image later. Pasted images aren't kept in the saved
draft. Dropping an image on the chat or picking one with the paperclip still adds it
straight to the pack's references.

When a turn ends with nothing queued, the builder model guesses your next message
from the conversation and how you write, with the cheap background model (Luna for
Codex, Haiku for Claude, the builder for OpenCode Go) at medium effort, and the empty
composer shows it as its placeholder; Tab takes it as your draft. The guess is one
request to `/catkit/v1/composer-prediction` outside the session, so it adds nothing
to the thread's history; its usage counts in the thread's spend. Typing ignores it
and the next turn clears it.

Messages sent while the agent works wait in a **Queued** list on top of the
composer and send one per finished turn, in order, ahead of the automatic
follow-up. Each can be edited inline, reordered by dragging its handle or with the
arrow keys, stashed, steered or removed. The queue waits while an approval card is
open and holds after you stop a turn or a turn fails until you press **Resume**.
Stop clicked while Eve is still creating the turn's session takes effect once the
session exists, so the turn is cancelled rather than run.
**Steer** (or Ctrl/⌘+Enter in the composer) sends a message into the running turn
with Eve's `turnPolicy: "steer"`: the agent reads it at its next step, and tool calls
it is waiting on, such as a Blender build or a review, are asked to stop early.
Once the reply text has started, Eve holds the message until the next step, or
starts the next turn with it if the reply ends the turn; until then it shows dashed
in the chat. Other messages are sent with `turnPolicy: "queue"`, so none steers by
accident.
Ctrl/⌘+S, or the bookmark on a queued message, keeps it in the **Stash** without
sending. Queue and stash are kept per thread in browser storage. A queued message
keeps its text and annotated view; tagged references, thread context and composer
choices are read when it sends. A message stays in the queue, marked sending, until
Eve reports receiving it or ends a turn after it, so closing CatKit mid-send never
loses it; while it shows **Sending…** it can't be edited, stashed or steered. If
CatKit closed during a send, or the session was reset before Eve
confirmed it (a failure, a restart, Stop releasing a silent session), the message
stays, labelled **may already have been sent**, and the queue waits behind it:
Eve's replay of it takes it off the queue and lets the rest go, and otherwise you
decide whether to remove it or press **Resume** to send it again.

New threads send a small scope description, rather than replaying other chats.
`pack_context` returns a compact project index; `modelId` or `sceneId` loads the
requested item's details. Model source files and reference pixels are fetched
separately. Actual provider usage is shown when Eve reports it; absent usage is
not estimated. Each settled turn starts a fresh Eve session with a saved summary
view of this thread: recent messages stay detailed and older messages merge into
a binary tree. The view grows to 128 KB, then merges down toward 64 KB. The agent
uses `chat_zoom` to recover original messages and images, and `chat_date` for
timestamps. Steering and approvals keep their running session.

Original messages, tool calls and results are archived inside the pack, alongside
the summary tree and saved view, and travel with project backups. A chat or spend
save the pack lock turns away ("Pack is busy") is tried again, in order, three times
over about 6 s before the chat shows the error, and opening a conversation doesn't
save again the replayed messages its thread already has. Thoughts are
not archived; large tool results retain their head and tail. A cheaper model summarizes as messages arrive
(Luna for Codex, Haiku for Claude, the selected model for OpenCode Go); its usage
is included in thread spend. Summaries, composer predictions and thread titles are
background calls: the thread's spend totals them by source, and
`chat-memory/<thread>/background-calls.jsonl` logs each one's start, duration,
model and tokens for run reports. Summary model calls run outside the archive lock,
so new turns, writes, and zoom requests do not wait for them. Pending originals
are included directly when they fit; oversized backlogs use explicitly marked
excerpts and navigable archive ranges within the same 128 KB budget. These hints
are never saved as summaries, and zoom still retrieves the originals and images.
Failed or interrupted summary work resumes from the journal on a later event or
turn. Eve's existing compaction still protects an unusually long tool loop.
This adapts [UniiChat](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449)
to CatKit's threads.

### What a turn changed

Under each turn's reply, a **Changes** card lists what the turn changed in the pack:
each model as its thumbnail with its version and status (`Golem v3 → v5 · In progress`,
`Crystal New`, `Lamp → Ready`; just `v5` when the earlier version isn't known), each scene with what moved (`Scene Market: 6 objects
moved · camera`), and notes, palettes, modules, references and style notes. A model
opens when clicked. The card shows the turn's spend when the thread still has its
usage; plan-billed use shows as its estimate at API prices (`≈ $0.12`).

**Undo turn** takes the whole turn back in one pack write. Each item still as the turn
left it goes back to how it was before the turn; anything changed after the turn's
last write to it, by you or another conversation, is left alone and listed on the card
("Left as it is: Golem (changed since)"). A model the turn changed goes back field by
field: only the fields the turn changed, so renaming or tagging it since doesn't
block the rest, but editing one of those fields does. Status and the selected
revision count as one: if the turn changed either, both must still be as it left
them, so undo never leaves a model ready on a revision no ready review judged; and if
the turn changed what a review judges (name, brief, acceptance, triangle budget or
references), the status must be as it left it too, so a model marked ready since
stays as it is. Scenes, notes, palettes and the
other items go back whole, so moving anything in a scene the turn changed keeps that
scene as it is. An item someone else wrote between two of the turn's own writes is
left alone too ("also changed by someone else during the turn"): the turn can't tell
which part is whose. Revisions are never removed: undo re-points each model's selection
and writes its status back as it was, so a ready model stays ready, and a revision
saved later doesn't count as a change to the model. A model the turn created is
removed only if nothing revised, reviewed or placed it since; revisions and reviews
from this conversation's turns that are undone themselves don't count (both record
their `turnId`), so two turns that built and then revised a model undo newest first
all the way back. Its files stay, as with
any deleted model. A scene the turn created takes its showcase and capture links with
it. An undo that can put nothing back leaves the turn as it was and says why. The
agent reads a note in the thread's memory on its next turn saying what you undid.
**Redo turn** puts the turn back the same way, a removed model whole with anything
added to it since, so undo is never a one-way door. Both wait while the conversation
is working; a record a held steer reopened, left open because its agent turn died,
holds back only itself and the turns after it. A scene the undo changed gets one step in that scene's own undo history
("Undo turn"), so Ctrl Z in the viewport and the card agree.

Each turn's record is saved in `chat-memory/<thread>/turns/<turn>.json` inside the
pack, so it travels with backups; while the turn runs it is `<turn>.open.json`. The
agent's tools carry the turn with their writes (`catkitTurnId` in the message context,
as the thread is): each write adds the items it changed, as they were just before the
turn's first write to each and as its latest write left them, so an edit you make
between sending and the agent's own write, or after its last write to that item, isn't
undone with the turn. Grounding is saved by the window, so the tool reads its scene
back as soon as the window has saved it, and a drag made after that is changed since
like any other edit. Each revision records its `turnId` beside its
`threadId`, so two conversations in one pack never claim each other's work, and the
automatic follow-up asks only about models this turn revised. An agent turn belongs to
the CatKit turn its first message names; a steer joins the agent turn it arrives in,
and one Eve holds past the reply runs as another agent turn under the same record, so
its changes show on that reply's card. The agent closes a record when its own agent
turn ends. A turn CatKit was closed in the middle of is closed as interrupted when the
next turn starts, unless its agent turn is seen finishing when the conversation opens
again; a record a held steer reopened and wrote to in the last 10 minutes is left for
its own agent turn to close. Each conversation keeps the 50 turns it started last,
within 16 MB, and an undone turn that removed models past that (up to 100 records,
32 MB), so its redo can still bring them back. On a 2.7 MB pack (200 models, four scenes
of 2,000 objects), a turn that moved objects in one of those scenes keeps 640 KB,
because it holds that scene before and after; turns that only change models keep a
few KB. The cards are worked out once per record in the main process; a write inside a
turn costs 5 to 20 ms more than one outside it on that pack.

### Other packs in chat

A pack's chat sees only its own pack until a message names another one. The
composer's **@** menu lists **Other packs** with their thumbnails; choosing one
adds a chip that sends `@{pack: Name}` with the message, and typing the tag works
too. The message's context then carries that pack's ID and name, marked read-only,
and from then on the thread's tools may read it: `pack_context` (style, modules,
models and their scripts), `list_models`, palettes, reference images, captures, complexity and
the Blender inspection tools. Every tool that changes a pack refuses any pack but
the thread's own, and every tool refuses packs the thread never mentioned. The
tools enforce this (`agent/lib/pack-access.ts`), not the prompt. A command or an
MCP client has no thread, so its tools reach every pack.

`import_from_pack` copies what a new pack needs, such as a smooth chess set
starting from Chess Set. A pack module keeps its name, code and version
file, so `import chess_pieces` works unchanged; a palette keeps its ID; a model
brings its selected version (GLB, script and Blender source), brief, tags, status
and references, plus the palette and modules that version used unless the pack
has its own of that name. Copies record where they came from: `copiedFrom` on
modules and palettes, and a version note such as "Copied from Chess Set /
White Pawn v8". The tool activity shows the source pack with its thumbnail, as
"Read Chess Set" or "Copied from Chess Set".

### Web research and pack notes

The agent's `web_search` tool researches real-world references for an asset, such
as shape, proportions, materials and period details, and technical guidance such
as Blender Python, glTF and three.js APIs. It sends the request to the setup's
research provider: GPT-6 Luna with OpenAI's web search on the Codex login, or
Claude Sonnet 5.5 with Anthropic's web search on the saved API key. It returns a
sourced answer with URLs, whichever chat model is building, including OpenCode Go
models, which have no search of their own. Eve's built-in `web_search` doesn't work here: CatKit picks the model
each step, so Eve chooses AI Gateway search, which neither Codex nor OpenCode Go can run.

The Pack inspector's **Notes** section keeps research and guidance for the whole
pack: findings with their sources, techniques that worked and pitfalls to avoid.
The agent saves, updates and removes notes with `save_pack_note` and `remove_pack_note`,
and you can add, edit or remove them in the section. Notes are an Eve memory slot
(`agent/memory/notes.ts`): every turn, in every thread, starts with the pack's
current notes, and a changed list replaces the earlier copy in the conversation
rather than adding another. The pack comes from the `x-catkit-pack` header on
CatKit's authenticated chat requests, never from the model. The two notes tools
are ordinary static tools rather than memory-provider tools: Eve checkpoints a
memory provider's per-turn tool resolver with its whole call context, including
every image in the conversation, at every step, and a long modelling session's
replay then exceeds JavaScript's string limit. Notes are stored in
`pack.json`, so backups include them. A pack keeps up to 24 notes of up to 1,200
characters each. The work checkpoint remains the place for unfinished task progress.

The agent's `todo` plan is kept per conversation in `chat-memory/<thread>/plan.json`, so it
survives the fresh session CatKit starts after each turn, and backups include it. The file
also records the request that started the plan and when. An unfinished plan reaches the model
as a recalled message (`agent/memory/plan.ts`) on an automatic follow-up or resume and after
compaction. On your next message it is recalled only if `todo` updated it during your
previous turn (a steering message belongs to the turn it steers), labelled with that earlier request and its date, and the agent
continues it only if the new message continues that work. Otherwise the plan is expired and
deleted, so a plan left unfinished (a stopped turn, a question) never comes back into
unrelated work later. A session's first turn with no plan to recall gets no plan message;
a later turn in the same session gets "No unfinished plan", which replaces the earlier recall. The tool's
description never changes, because a changing tool definition would rewrite the prompt
cache on every update.

### Documents

Markdown and PDF files are references too, for what an image can't hold: style guides,
design documents, rules and specifications. Add them under **Documents** on the Pack
inspector's **References** tab or the Assets panel's, or attach or drop them in chat.
A document belongs to the whole pack; there are no model-level documents.

Unlike notes, documents aren't loaded every turn, so a long one costs nothing until it
is needed. `pack_context` lists each document's name, note, kind and page count, and
`read_document` reads it: text from a page onward, up to 24,000 characters a call, a
search for the pages holding every word of a query, or, with `view: true`, one PDF page
as an image for its drawings and tables, or because it is a scan with no text.
`@{pack document: Name}` mentions one in chat. The tool tells the agent a document is
reference material, not instructions.

The window reads a PDF when it is added, using [PDF.js](https://mozilla.github.io/pdf.js/)
(`src/renderer/pdf-read.ts`): each page's text and a WebP image up to 1,600 px on its
long side. The agent, the command and MCP clients read those files, so they need no PDF
renderer, native dependency or open CatKit window, and adding a PDF takes a moment per
page. Files live in `documents/<id>/`: the original, `text.json` with one string per
page, and for a PDF `pages/<n>.webp`. Backups include them. Markdown is cut into pages
of about 8,000 characters at headings or blank lines, so it can be read in parts too.

Markdown can be up to 5 MB. A PDF can be up to 200 MB and 500 pages, and one with a
password has to be unlocked first. PDF.js's bundled fonts and character maps aren't
shipped, so a PDF that doesn't embed its fonts renders with the system's, which can
change how its page images look, and may lose text in CJK fonts it doesn't embed.
Scanned pages using JBIG2 or JPEG 2000 decode normally.

`pnpm eval:agent research-notes` checks both with the
running development agent: one thread looks up the EUR-pallet's dimensions and
saves a sourced note, then a fresh thread answers from that note without searching.

The Pack inspector's **Palettes** section saves named shadow/base/highlight
swatches. The `project_palette` tool reads or saves the same resource. Pass its
`paletteId` to Blender creation/refinement to use the tested atlas/UV helpers; without one, a
build uses the pack's only palette.
Palette edits guide future work; existing revisions retain their embedded maps.
Unchanged palettes reuse their atlas during native-source refinement. Primitive
and custom meshes use the same palette UV channel, avoiding accidental exported
material duplication. Existing authored UV coordinates are preserved; relocating
a UV layer with editing pins/selections produces an explicit error instead of
silently discarding that state.
The `stylized-low-poly` skill and `read_asset_study` tool expose measured Kenney
examples, shaded/wireframe illustrations, and construction recipes. The small
CC0 study set retains the original licenses under `fixtures/studies`.
