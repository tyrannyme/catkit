# Parallel conversations

Several conversations can run at once, in one pack or across packs. Switching the
visible conversation or pack never stops or blocks a running one.

## Renderer: runners outside the panel

A conversation's live state (its Eve stream, queue, step list, follow-up, steering,
approvals, spend recording and agent setup) lives in a **runner**, a component that
renders nothing and is mounted at the App level (`conversation-runner.tsx`), not inside
the chat panel. The chat panel is a view: it reads its thread's runner from the
registry and calls it to send, queue, steer, stop and approve, so every action goes
to the conversation it belongs to.

A runner is mounted while its conversation is visible, or while it is busy: a turn
running or resuming, an approval waiting, queued messages still to send, or a turn
that just ended and whose automatic follow-up hasn't been checked yet (a turn that
leaves a model in progress sends one, from the same runner). When a background
runner settles it is released and its conversation is marked **finished** (or
**failed**) until the user opens it or dismisses its toast. A released runner's Eve
hook refuses to send and never opens another stream, and only the visible
conversation asks for a composer prediction. The registry also keeps the
in-flight set in browser storage, so after a restart every conversation that was
mid-turn gets a runner again and resumes from its Eve session or settles with the
usual "send a message to start a fresh session" error.

Eve's dev server (`eve dev --resume`) does not always pick a run back up: a turn
interrupted mid-step can stay "running" in Eve after a restart, with no new events, and
Eve accepts a cancel without acting on it. Its runner then shows the conversation as
running. Stop releases such a conversation when its session has sent no event for 30 seconds since the
stop: its saved chat stays, and the next message starts a fresh session. A session
that is still sending events is stopping, so it gets another 30 seconds, and so on;
releasing it would leave a second writer on the thread.

A run Eve's restart left behind doesn't wait for Stop. Eve's session status route
also reports when Eve's server process started, and a run counts as left behind
only when Eve still calls it running, its newest event is older than that start
(it has sent nothing since Eve restarted), and the stream has been connected and
quiet for 45 seconds since Eve started (any event pushes the deadline back; an open
approval pauses it; time with the stream down doesn't count). The runner's status
check, every 10 seconds while a turn works, makes that call. CatKit then cancels
the run and releases the session the way Stop's release does; a cancel Eve doesn't
answer within five seconds is tried again at the next check. The chat says
"Interrupted by restart", the calls that had started without a result show as
failed, and CatKit sends one automatic continuation: it names those calls and tells
the agent to confirm what already took effect before it repeats anything that
changes state (revisions saved since the turn began, an approved paid generation,
a Tripo task that can be collected). A conversation gets at most three automatic
continuations or connection resumes in five minutes, counted in browser storage so
a crash loop doesn't keep spending; past that the chat asks you to send the next
message yourself.

Only an Eve restart counts. Eve runs outside the renderer, so a renderer reload
(Vite's full reload, Ctrl+R) leaves runs going: a run inside a long Blender job, one
waiting behind another conversation's job for Blender, or a slow model
step has a newest event newer than Eve's start and is never cancelled, however
long it stays silent. Limitation: a run that sent anything after the restart, such
as the `step.started` a partly resumed run sends, is left alone for good, even if
it stalls after that. Eve gives a silent tool or model step no heartbeat (a tool
could only report progress by becoming a generator that yields `action.partial`
snapshots), so later silence can't be told from work; Stop releases such a run.

A session Eve reports as `completed` on two status checks in a row while the chat
still shows it working (a handoff that cut the turn short, so its end never reached
the stream) settles the chat: it says the session ended without reporting how the
turn finished, and the next message starts a fresh session.

Each runner keeps its own:

- **Agent setup** (`catkit.agent-roles:<pack>:<thread>`), seeded from the last
  setup chosen anywhere and saved under the conversation on its first mount, so a
  setup chosen later in another conversation doesn't change what this one sends,
  follow-ups and queued messages included. Effort is per conversation too, and so is
  paid pre-approval (`catkit.paidPreApproval.<pack>.<thread>`), which a reload or
  restart keeps. Threads are archived, never deleted, so the keys stay with them.
- **Queue and stash** (already per thread in browser storage).
- **Step list, spend and approvals**: the runner's own Eve session and its own
  `recordThread*` calls.

Status shows in three places: a dot or count beside each conversation in the
picker, a badge on each pack in the pack switcher, and a status bar item that lists
every running or waiting conversation. An approval in a conversation the user isn't
looking at shows a toast with **Open**, which stays until it is opened or
dismissed, so a paid request never waits unseen. Leaving a conversation (or its
pack) while it waits for an approval raises the toast too.

The same goes for the conversation in view when CatKit isn't: the registry treats a
conversation as unseen when the window is unfocused or hidden (`io.seen`), not only
when another conversation is shown. Then a desktop notification (title: the
conversation; body: "Finished", "Failed" or "Needs your approval" · the pack, tagged
per conversation so repeats replace each other) goes out, the taskbar entry flashes
(`windowAction("flash")`, `BrowserWindow.flashFrame`), and clicking the notification
focuses CatKit and opens the conversation. Focusing the window stops the flash,
closes the notifications and clears the finished mark of the visible conversation.
In a focused window nothing is raised for what is on screen.

## Blender: one line for everyone, jobs already isolated

The studio's tools run in the library's [engine](cli.md#the-engine), not in Eve. A tool file in
`agent/tools/` describes its tool, and `defineTool` sends the call to the engine with
its conversation: the agent setup, the review request, what was approved
(`agent/lib/engine-call.ts`). So conversations, `catkit` commands and MCP clients share
one line for Blender (`src/engine/scheduler.ts`), served in turn across those that wait:
one conversation's fifty builds don't hold up another's single one. The engine runs one
or two [Blenders](blender.md#the-server), or as many as `blender.workers` says, and one job
writes a model at a time.

A job is isolated in Blender (`run_catkit_job` builds in its own scene and removes only
the data it created), so the line is there for timing: a job's 3-minute timeout starts
when it reaches Blender, not while it waits. A cancelled job leaves the line without
touching Blender. One cancelled or timed out while running is interrupted, and its
Blender is replaced if it doesn't answer, so the next job never starts behind it.

Every call carries its Eve call ID, and the engine does a call once: when Eve restarts and
repeats a step, it gets the first run's result. If the engine dies, the call fails with
what was saved and what to do next, and the next call starts a new engine.

A conversation queued behind another's job doesn't look busy or quiet. Each job carries its
owner (the conversation, command or client that asked) and a short label ("Golem build", from
the model's name). `GET /catkit/v1/session/:id/status` asks the engine and returns
`blender: { ahead, running, label }` for the session: how many turns come before its earliest
job, whether it is running now, and the label of the job at the front.
While `ahead > 0`, the chat shows "Waiting for Blender · 1 job ahead (Golem build)"
on the tool row, and the status bar's conversation menu shows it in place of
"Running". The five-minute no-activity warning pauses while a conversation waits, so
a long job in front never reads as a stuck assistant. The status is polled every ten
seconds, so it appears within that.

`catkit job list` lists the jobs of every conversation, command and client, and how each ended.

Trade-off: two conversations building at once take turns in Blender. Model calls
dominate a turn (tens of seconds per step), and Blender jobs are seconds to a
minute, so the queue costs a conversation the length of the other's job at worst.

## Viewport: background requests render offscreen

The playground bridge sends a tool's viewport command (inspect, capture, camera,
ground, clip playback) to the renderer. Requests now carry the thread they came
from, and the main process queues them. The renderer routes each request:

- From the **visible conversation** in the **open pack** (or from a command or
  MCP client, which has no thread): the main viewport. The user watches the agent move the view.
- From **any other conversation**: an offscreen agent viewport, mounted on demand
  at the App level, sized 1280 × 800, and released after a minute idle. It loads
  the requested pack and scene itself, so a conversation in another pack can still
  capture, and the user's view never jumps. One renderer serves every pack: moving to
  another pack frees the previous pack's asset templates once nothing shows them,
  instead of a new GPU device per pack. It draws only when a request captures, and
  only final captures wait for the path tracer; inspections and camera previews are
  raster.

Trade-off: while a background conversation uses the viewport, a second WebGPU
renderer exists, which costs GPU memory and some CPU for the time it renders. A
saved scene change (a camera the agent set and saved, an arrangement) still shows
in the user's view when they are on that scene, like any other edit.

## Whose work a turn did

Two conversations in one pack each change models, so nothing that asks "what did
this turn do" may read it from the pack alone. Each revision records the
conversation whose tools saved it (`ModelRevision.threadId`, from the session's
pack access): Blender builds and refinements, Tripo saves and copies from another
pack. Imports, commands and MCP clients name no conversation.

- **The automatic follow-up** asks only about models this conversation revised in
  its turn and left in progress, so it never asks one conversation to finish a model
  another is rebuilding.
- **Run reports** count a revision in the run's time range only for the conversation
  that saved it; revisions that name none always count.
- **`pack_context`** marks an in-progress model whose latest revision another
  conversation saved with `lastRevisedIn`, its title, beside `otherConversations`.
- Also per conversation: the step list and its models (the conversation's own
  tool calls), spend (its own stream) and review carry-over (keyed by revision, so
  another conversation's revision starts a new review).

Status changes are not attributed: a model another conversation marks ready isn't in
progress, so no follow-up asks about it either way.

- **The Changes card and Undo turn** read a turn's saved record
  (`chat-memory/<thread>/turns/<turn>.json`, `<turn>.open.json` while it runs). In
  Eve, every pack write made while a tool of that turn runs (the store's turn origin,
  from the `catkitTurnId` of the agent turn's first message) adds the items it changed
  to the record, inside the pack lock, each as it was before the turn's first write to
  it, and as the turn's latest write left it. Nothing is saved when the message is
  sent, so an edit the user or another conversation makes between sending and the turn's
  own write to that item stays through an undo. The turn's after is that latest write,
  not the pack when it closes, so an edit made after the turn's last write to an item
  (the user moving objects in a scene the agent arranged) makes undo skip it as changed
  since; a model goes back field by field, so only an edit to a field the turn changed
  blocks it, with status and selection checked as a pair (and the status too when the
  turn changed a review input), so undo never leaves a model ready on a revision or
  inputs no ready review judged. When an item is no longer as the turn's previous write left it, someone
  else wrote it in between: the record marks it contested and undo leaves it alone.
  Grounding is saved by the window, so the tool marks its scene before it asks and
  reads it back from the pack once the window has saved it (`recordTurnSaved`); a drag
  after that is changed since like any other edit. Revisions record their `turnId` too, which is what the
  automatic follow-up checks: models this turn revised and left in progress.
- **Which agent turn is which CatKit turn.** A steer that reaches Eve after the reply
  started can start the next agent turn, carrying the turn it steered. The agent binds
  each agent turn to the CatKit turn its first message names, and a later steer in the
  same agent turn doesn't move it; the window does the same for the chat, so the steer
  shows on its turn's card. A write naming a closed turn reopens its record (an undone
  one stays shut), each item as the turn left it, and the agent closes it when that
  agent turn ends. The window's next turn can start before then; it leaves a reopened
  record written to in the last 10 minutes open and closes any other open record as
  interrupted. A steer that runs longer than that without writing gets its record
  closed as interrupted, and reopened by its next write. The runner closes
  its own turn only when its own agent turn ends, so a message queued behind such a
  steer keeps its record open until it has run.

## Pack store

Every manifest edit already locks the pack (`pack-lock.ts`) and reads the manifest
inside the lock, so two turns saving models, revisions, notes, palettes or chat
don't lose each other's writes; revision IDs are UUIDs and versions are their
order. Changes that cover more than one field are made inside the lock too:

- **Scene edits.** Agent scene tools (`arrange_playground`, `set_playground_camera`,
  `manage_playground_scene`) edit through `updateScene`, which reads and writes inside
  the lock.
- **Grounding** reads the scene, inspects it in the viewport and saves it whole
  through `replaceScene`, which checks inside the lock that the scene
  is still the one inspected.
- **The work checkpoint** is kept per thread (`ChatThread.workCheckpoint`).
  `pack_context` returns the thread's own, or until it saves one the pack's older
  checkpoint, marked as saved for the whole pack, and names the other
  conversations' objectives, so a conversation knows what the other is working on.

The user's own scene edits in the viewport still save the whole scene from a fresh read;
an agent edit landing in the few milliseconds between that read and the save would
be overwritten.

## Eve

Each conversation has its own Eve session. Agent state (model, effort,
roles, pack access, paid pre-approval, review requests) is Eve session
state, so sessions don't share it. The `todo` plan is kept per conversation in
`chat-memory/<thread>/plan.json`; it is recalled to the model on automatic follow-ups
and after compaction, and on the next message only if it was updated in the turn before. Prompt caches are keyed per session (Codex
`session-id` is a hash of the session ID; OpenCode Go sends it; Anthropic caches by
prefix), compaction is per session, and spend is recorded per thread by its runner.
Eve has no session concurrency limit in CatKit's setup.

A session's history only refers to the pictures its tools return and you attach. The files are in
`chat-attachments/` in the data folder, a folder for each session, until Eve ends a session
after 30 days without a message. Eve asks a sandbox to hold them; `agent/sandbox.ts` gives it that
folder, without a shell, so the installed app needs no Docker for pictures to reach the model.

Chromium allows six HTTP/1.1 connections to one origin, and each live runner holds an open
event stream. So conversations reach Eve through 12 local relay ports (`src/main/eve-relays.ts`),
each an origin with six connections of its own, and a conversation always uses the same one.
Without the relays, all would share Eve's own six.

## CPU

Hidden conversations render nothing: a background runner is a stream reader and
its state, with no DOM. The offscreen viewport exists only while background
conversations use it, and draws no frames between their requests. Idle
conversations have no runner and no open stream.
