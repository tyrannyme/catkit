# CatKit design

How CatKit looks and behaves, and why. Read this before changing the renderer's UI.
Tokens live in `src/renderer/index.css` (`:root`); use them rather than raw values.

CatKit is a local studio that one person has open all day. Most of that time goes to the
same loop: talk to the agent, watch the viewport, check the tray. The design serves
that loop and stays out of its way.

## Screen priorities

The viewport, the Assets panel and the chat are always on screen. Everything else
opens on demand. The window is an Adobe-style shell: a 40px app bar, docked panels
rounded 10px on the app frame with 4px gutters (the gutters are the resize handles),
and a 22px status bar.

- **App bar and menus.** CatKit, its menu bar (Pack, Edit, View, Window, Help), the
  pack switcher with the pack's cover and the readiness meter on the left; connection
  lights, Check pack, Releases and Settings on the right. Rarely used actions (back up,
  restore, all packs, theme, shortcuts) live in the menus, which list their shortcuts,
  so no toolbar needs a second row.
- **Inspector on a rail.** Scene, Model and Pack live behind a 44px tool rail on the
  left, with a blue bar on the open view. The inspector opens beside the viewport
  and folds back to the rail with `[`, the rail's bottom toggle or Window ▸ Inspector.
  Its open state persists; with no saved state it starts folded below 1440px windows.
  The rail's tabs still choose what the viewport shows. The tab is **Scene**, not
  Playground, because Playground is also the default scene's name.
- **Status bar.** The open scene or model, its object or version count, the selection
  and the save state, in quiet 11px text, then the conversations at work in any pack
  ("2 running · 1 waiting for approval"), whose menu opens each.
- **Conversations run side by side.** A conversation's state sits beside its name in
  the picker and on its pack in the pack switcher: a spinner while it runs, a blue
  count when it waits for the user, a green or red mark once it ended out of sight. A
  background approval is a toast with **Open** that stays until answered or dismissed.
- **Chat can widen.** The conversation defaults to a quarter of the window (about
  390px at 1560) and can be dragged to 55%. Review boards and images use the extra width.
- **Pack status sits in the app bar.** The ready count (a segmented bar and `32 of
101 ready`, which filters the Assets panel to ready models) and the connections
  (status lights with names, one light below 1360px) are facts the user checks constantly,
  so they are visible, not buried in a panel footer.
- **Panels have tabs, sections are accordions.** The inspector splits into tabs per
  view (Scene, Lighting, World; Model, Brief, Details; Style, Palettes, References)
  instead of one long scroll. Sections are 32px accordion headers with the chevron
  first and a count or state at the right; transforms are X, Y, Z number fields with
  red, green and blue axis letters that scrub when dragged (one undo step per drag).
- **Assets is a browser.** The Assets panel (Models, Captures, References) has a
  folder tree beside the grid and status chips that filter, including Needs changes.
  Tiles sit on the tile grey with the name below; the open model has a blue frame.
- **Viewport chrome floats.** Bars over the viewport are dark glass (`--glass`, the
  elevated shadow) with 26px quiet buttons grouped by separators: transform tools,
  snap, world/local and undo at the top left; Annotate and Capture at the top right
  with the axis gizmo under them (click an axis end to look down it); the camera menu
  (projection, front/right/top, framing, each with its key, then the scene's saved
  shots, each with a submenu) at the bottom right; and
  for the selection, the contextual task bar centred above the bottom edge (open
  the model, duplicate, hide, group, align, array, frame, Ask agent), whose labels
  drop below 640px.
  Several selected objects share one gizmo at their centre and one task bar named
  after their group or their count. In the Model view an animated model's clips sit
  at the bottom left, with the chosen clip's timeline under them: transport, a
  scrubber with key ticks, the time and frame (and for a root-motion clip how far
  its Root has travelled of the whole), then speed, loop, ghosts and blend
  as quiet controls; toggles that are on (loop, ghosts) take Spectrum's inverted
  selected fill. Ghosts are neutral, since colour is kept for state: past frames a
  lighter grey, future ones darker. Above the clips, a model with expressions has a
  row of their names that turn on and off, and mix; playing a clip clears them.
- **Scene objects select like Assets.** Click, Ctrl-click and Shift-click in the
  Objects list; groups are named rows at its top that fold, with the members
  indented below, and the selection is blue on every row it covers.
  Quiet confirmations are Spectrum toasts with the way to the result (Capture saved
  ▸ Show).
- **The agent's work is a step list.** A running turn shows its steps as a card (done,
  running, waiting), open while it works; a finished batch folds to one line with its
  step count and the models it touched. An approval is the one blue card in the chat:
  the accent button for the user's decision, an outline button for the alternative. The
  chat header carries the thread, its scope, spend, **New**, archived threads and a
  **…** menu (rename, regenerate title, archive). The composer keeps two rows: the message, then attach,
  mention, effort, agent setup and Send (Stop while the agent works).
- **Dialogs are Spectrum dialogs.** Gray-75 on a dim backdrop, 16px corners, 20px
  heavy titles, a close button at the top right, pill actions at the bottom right.
  Settings (Appearance, Connections, Shortcuts, Profile, About) and Releases share the
  left-navigation layout. Destructive actions use the alert: the title is the
  question, the model is shown, what else changes is counted from the scenes ("Used
  3 times in Market Square"), focus starts on Cancel, and the red button repeats the verb.
- **Generating by hand is one dialog and one card.** Generate image and Generate with Tripo
  are Spectrum dialogs whose footer states the price (credits, dollars and the live
  balance for Tripo) beside the blue **Generate**, which is the approval. The dialog
  closes at once and the run continues in a card above the status bar, with the stage,
  elapsed time and Cancel, and the result with its way to it (Show). Reference choices are
  thumbnails, badged with their number or view, never a list of names.
- **Everything is reachable by keyboard.** F6 and Shift F6 move between the app bar,
  inspector, viewport, Assets and chat; the focused panel carries a 2px blue
  ring. Ctrl K opens command search anywhere, over the chat too: actions, conversations,
  models, scenes, packs and settings by name, grouped, each with its shortcut so next
  time needs no search. Viewport keys stay scoped to the viewport.
- **Nothing important is cut.** Truncated text keeps a way back (a tooltip, a
  "Show all", a detail view). Long lists scroll in one place, never a scroller inside a
  scroller.

## Visual over text

Show the thing, then name it.

- A model is shown as its thumbnail wherever it is named: tray, objects list, tool
  activity, review boards, warnings, pack check results.
- Palettes are swatches, lighting presets are sky previews, the sun is a dial.
- Budgets are meters (`554 / 800` triangles with a bar), not sentences.
- Revisions are a filmstrip with review verdict dots.
- Usage is a context-per-step sparkline and a labelled stacked spend bar. Charts are
  neutral greys (hatched for estimates), since colour is kept for status and the user.
- Long lists of models group by family (White, Black, …) with a thumbnail strip per
  family, and fold instead of scrolling inside the inspector.
- Counts sit in chips (`36 Ready`) that double as filters.

Text stays for what pictures can't say: the brief, a reviewer's finding, the fix.

## Colour

CatKit wears Spectrum 2's dark gray set, like Adobe's 3D and video apps: the content
carries the colour, so the chrome stays out of its way. The app frame is `--frame`
(`gray-25`), panels `--background` (`gray-50`), cards, fields and popovers `--card`
(`gray-75`), borders `--border` (`gray-300`). A light set (`.theme-light`) is a
setting. Values are cited in `src/renderer/index.css`.

One colour, one meaning. The base UI is neutral grey; colour is reserved for state
and for the user.

| Token                                                              | Meaning                                                                                                                                      |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `--status-ready` (green), `--status-ready-ink`                     | Ready, approved, passed, connected                                                                                                           |
| `--status-warn` (orange), `--status-warn-ink` for its text         | Needs work: in progress, needs changes, a warning                                                                                            |
| `--status-failed` (`--destructive`, red)                           | Failed, blocked, destructive actions                                                                                                         |
| `--status-idle` (grey)                                             | Planned, not reviewed, not connected                                                                                                         |
| `--user-accent`, `--user-tint`, `--user-ink`, `--user-link` (blue) | The user: their messages, selection and keyboard focus, links they can open, and the one action they are about to take (Generate, Ask agent) |

Spectrum's accent blue belongs to the user. Blue never marks something the agent or CatKit
said. CatKit's automatic follow-up is a neutral system row, not a blue bubble. Status
colour always comes with an icon or a label, so it is never the only signal. Orange is
Spectrum 2's notice colour.

## Density and spacing

Dense, but grouped by space rather than lines.

- The gap between groups is at least twice the gap inside one (`8px` inside, `16px`
  or more between). Separator lines are for lists that would otherwise run together.
- One toolbar row per region. Rarely used controls go in a menu, not a second row.
- Ready models carry no badge; only exceptions are marked. Thirty-six identical green
  checks compete with the models themselves.
- Controls that look the same do the same thing: bordered buttons are actions,
  chips are filters or counts, plain text is content.

## Type, size and radius

Source Sans 3 throughout (Adobe Clean is proprietary; Source Sans 3 is Adobe's own
OFL humanist sans), Source Code Pro for code. Both are bundled in
`src/renderer/assets/fonts` with their licence. Sizes come from Spectrum's desktop
scale:

| Token          | Size | Use                                                 |
| -------------- | ---- | --------------------------------------------------- |
| `--text-micro` | 10px | Glyphs inside badges and dial labels only           |
| `--text-2xs`   | 11px | Captions, tile labels, metadata                     |
| `--text-xs`    | 12px | Panel text, toolbars, menus' shortcuts (Spectrum S) |
| `--text-md`    | 14px | Chat, dialogs and menus (Spectrum M)                |
| `--text-lg`    | 16px | Section titles in dialogs                           |
| `--text-xl`    | 18px | Big numbers                                         |
| `--text-2xl`   | 20px | Dialog titles                                       |

Controls in panels and toolbars are 24px (`--control-s`); dialog and composer
controls 32px (`--control-m`). Dialog actions are pill buttons (`.primary-button`,
`.secondary-button`, `.accent-button` for the user's one action, `.negative-button`);
panel actions are 24px round-rects (`.small-button`).

Radii: `--radius-sm` 4px (chips inside cards, small thumbnails), `--radius-md` 7px
(controls, tiles; Spectrum scales 8px by 1.125 per size), `--radius-lg` 10px (panels,
cards, popovers), `--radius-xl` 16px (dialogs). Pills use `999px`. A surface nested
with an even inset uses the next radius up, so corners stay concentric.

Icons are Spectrum 2 workflow icons (Apache-2.0, `src/renderer/assets/spectrum-icons`),
drawn by `src/renderer/icons.tsx`: 16px in toolbars, 20px on the rail. Controls are
shadcn components on Base UI (`src/renderer/components/ui`), never Radix.

## Images and numbers

- Every model thumbnail and content image gets a 1px outline inset by 1px:
  `outline: 1px solid var(--image-outline); outline-offset: -1px` (white at 8% in
  dark, black at 10% in light). It
  separates light models from light backgrounds without a tinted fringe.
- Numbers that change or line up (costs, token counts, triangle counts, slider values,
  counters) use `font-variant-numeric: tabular-nums`, so digits don't jitter.

## Motion

Motion only where state changes, and only when it explains the change.

| Moment                  | Motion                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------ |
| Popovers and menus open | `opacity` and `scale` from `0.97`, 150ms, origin at the trigger                      |
| Inspector and tray fold | 220ms, `--ease-out`                                                                  |
| A review verdict lands  | the badge cross-fades (scale `0.25` to `1`, blur `4px` to `0`), 300ms, `--ease-icon` |
| Progress bars           | segment widths, 240ms, `--ease-out`                                                  |

- Easing: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` for things entering or folding,
  `--ease-icon: cubic-bezier(0.2, 0, 0, 1)` for icon swaps. Never `ease-in`. Nothing
  starts from `scale(0)`.
- Transitions, not keyframes, for anything that can reverse mid-way. Name the
  properties; never `transition: all`.
- Under `prefers-reduced-motion: reduce`, movement, scale and blur are dropped; fades
  stay.
- **Never animated:** streaming chat text, new tool rows and messages, tab switches,
  hovers, keyboard-driven actions, scrolling, and data the user is reading (charts,
  boards). They happen too often, and motion would make them feel slow.

## Empty states and problems

- An empty region says what goes there and offers the first action ("Describe the
  visual direction", "Suggest a first model"). It never shows a blank panel.
- An empty pack has one starting point: the chat, which asks what we're making and
  offers suggestions that fill the composer without sending. Assets keeps only what
  belongs to it (import a model, add a reference), the inspector says only "No objects
  yet", and the viewport stays clear. An action is offered only once it can be done:
  "drag from Assets" appears when Assets has a model, as a hint in the viewport's
  glass where the selection's task bar sits.
- A problem is shown next to the thing it is about, with the fix: a failing pack rule
  under its model, a review finding beside the reviewer's images, a missing connection
  in the setup row that needs it, with a link to Settings.
- A problem that repeats is shown once. An identical warning on twelve models is one
  warning with twelve thumbnails, not twelve copies.
- Errors name a way out. "Send a message to start a fresh session" beats "Failed".

## Guidance not applied

- **RTL mirroring, logical properties and translated-string growth** (Krehel
  `better-layout`): CatKit is English-only. Layout uses
  physical properties where they are simpler.
- **320px and 200% zoom checks** (Krehel): CatKit's window has a 1000px minimum;
  the checks are 1280×800, 1560×940 and 1920×1080.
- **Press-scale on tray tiles** (Krehel `0.96`, Kowalski `0.97`): tiles are drag
  sources and a press scale fights the drag image.
- **Staggered entrances** (Krehel, Kowalski): decoration on dense screens the user is
  reading.
- **Shadows instead of borders everywhere** (Krehel `better-ui`): borders stay for
  structure; shadows only lift floating surfaces (popovers, viewport toolbars).
- **Findings pinned on images**: reviewers return text without coordinates, so the
  reviewer's images sit beside the finding instead.

## Sources

- [Jakub Krehel's skills](https://github.com/jakubkrehel/skills): layout and grouping
  by space, hidden-content cues, one colour one meaning, the type scale and tabular
  numbers, truncation with a way back, concentric radii, image outlines, icon
  cross-fades, exits shorter than entrances.
- [Emil Kowalski's skills](https://github.com/emilkowalski/skills): the gate for
  whether something should animate at all (frequency, purpose, speed, function), the
  easing curves and duration budgets, origin-aware popovers, never `scale(0)`,
  transitions over keyframes, reduced motion as "gentler, not none", and the list of
  things that never animate.
