---
id: feature-board
type: feature
status: active
domains: []
paths:
  - "server/board/**"
  - web/views/BoardView.vue
  - "web/components/Board*.vue"
  - web/components/NewTaskForm.vue
  - web/lib/conflict.ts
  - web/components/FinishedList.vue
  - web/lib/finished.ts
  - web/lib/refusal.ts
  - web/lib/sift.ts
  - web/components/SpecMark.vue
  - web/lib/fold.ts
summary: Board columns from Jig's task state, first rule wins, shown Needs you first; Board and List views; why Needs you is read from state, not attention
reviewed_at: 2026-12-24
---
# Board

## What

A connected project's live tasks in five columns, shown in the order of `COLUMNS` — Needs you,
In progress, Ready, Backlog, Paused — or seven on Jig's staging flow, Review and On staging between In progress and
Ready (adr-20261117-on-the-staging-flow-review-and-on-staging-are-columns) — the flow told by the project's tasks, or,
with none listed, by its setting `git.flow` — worked out from Jig's task list on every
read by `server/board/columns.ts` (`columnOf`, first rule that fits wins: Paused, Backlog, Needs you, Review, On
staging, Ready, In progress) and served by `GET /api/projects/:id/board`. Cards are light: id, class, priority, goal,
and what the task waits for (gate, autopilot run, pull request — `web/lib/waits.ts`), its status line an icon and a note
(`TaskNote`), its pull request a chip with its CI as a dot (`PullChip`, `web/lib/pull.ts`) and the day Jig last changed it
(adr-20261125-the-page-opens-tasks-and-questions-over-the-board). A closed card with a goal names a
task whose id starts with a tracker's key by that key alone (`SRD-2598`, `cardKey` in `web/lib/task-key.ts`), the goal
saying the rest, so a long id is not squeezed beside the badges in a narrow column; any other id is broken at its
hyphens. A task filed from a spec names it under its card or row, from the `spec` on `jig task list`
(`web/components/SpecMark.vue`): the spec's title, else its id, the phase, and *epic* when the task goes into the spec's
epic — for a task nobody started, only while `jig spec list` says that epic is open, since Jig names a finished one too
and cuts nothing from it (`readProject` in `server/source/local.ts`). A press on its text, not the space beside
it, opens that spec on the Specs view as a press on Specs and a choice in its list would, the sort and filters kept in the address;
a spec the project's spec list does not name (not in the checkout) is named with nothing to press, since the Specs
view would show another (`specOpens` in `web/lib/sift.ts`). Finished
tasks are not on the board: a button above it with their count opens the list of them
in a dialog with a search (`web/components/FinishedList.vue`, rows in `FinishedRows.vue`, its words from
`web/lib/finished.ts`). Beside the project's name, in every
view, **Refresh** and **Housekeeping** run the card's writes: a spinner on the button while one runs, its report a toast
(`web/components/ChoreReports.vue`; a result goes by itself, an error stays until closed, and Housekeeping's toast
opens its whole report in a dialog), and **↻** reads the project again at any time, not only where a
read failed; each reads what the page shows again afterwards, the knowledge too in its view. They are shown whatever
the project's Jig and its upgrade, the server's refusal being the guard (adr-20261120-a-projects-page-has-refresh-housekeeping-and-read-again-beside-its-name).

`web/views/BoardView.vue` reads the board and shows it two ways, switched by the person and
remembered by the browser (`localStorage` `jig-ui.board-view`), each view's choice with a quiet count: the live tasks
beside Board and List, the specs beside Specs, and beside Knowledge only above zero, in the attention colour, what Jig's
`knowledge-proposed` and `sources-changed` items count in their detail (`knowledgeWaiting` in `web/lib/projects.ts`),
from the project's held read, `GET /api/projects/:id` — never the knowledge itself, which is read only while its view
shows (feature-knowledge): Board (`BoardColumns`), the
columns side by side, a card naming its task and linking its page, where its facts are
(adr-20261125-the-page-opens-tasks-and-questions-over-the-board); List (`BoardList`), the
columns as folding groups of rows under a strip counting every column, a zero included. A row (`TaskRow`) is a
table line in the card's columns — the task's whole id, wrapped and never cut, its class and priority, its goal, or a
muted "no goal yet", and what it waits for — linking the task's page, so Board and List read alike (task
`list-view-sections`); narrower than `lg` the status takes a line of its own. Each
column, and each List group, is a tinted panel with the column's accent as a stripe along its top;
an empty column holds a dashed "nothing here" box, an empty group is its muted header alone — but In
progress, which keeps a dashed box saying a task from Backlog comes there once started; both
still take a drop, so Paused does (adr-20261110-the-page-speaks-a-quiet-design-language). The
two take the columns as props; the task's details are read on its page (feature-task-details). On Board an open
column is at least 17rem wide, so a card's footer — priority, class, pull request, its day — fits, and wraps rather than
clips where it does not; when the columns do not fit the window the board scrolls sideways. A person **folds** a column
into a strip 2.75rem wide (the arrow beside its title; the arrow on the strip unfolds it, one button that keeps its focus):
its count, its title written downwards, and a square for each card shown — a link to the task's page with a tooltip of its
key and goal, amber where the card changed since a refused change, pulsing while its change is on its way. A strip still
takes a drop from another column — pause, resume, land — but none within it: a square is not dragged and has no menu. Only
Paused starts folded; the person's choice wins, kept by the browser for each project (`localStorage`
`jig-ui.board-folds`, `{ project: { column: folded } }`, the decision in `web/lib/fold.ts`), and storage that refuses
leaves the defaults (task `wide-board-cards`, adr-20261117-on-the-staging-flow-review-and-on-staging-are-columns as
amended).
Specs (feature-specs) and Knowledge (feature-knowledge) are the third and fourth choices of the same switch; the sort
and filters show for Board and List only. `?view=` in the address (the workspace card's link to Knowledge) opens that
view as a press on it would, remembered, and is dropped from the address; `?spec=` names the spec
the Specs view shows, and the sort and filters keep it.

## Why

A person running agents in several projects wants to see where each task stands without reading
`jig task list`. The columns answer one question each: is it set aside, not begun, waiting for me,
done, or moving.

## Constraints

- Columns are derived and never stored (adr-20261014-board-columns-are-derived-from-jig-state);
  ProjectSource hands typed tasks and computes no column (convention-project-source).
- "Needs you" is read from the task's own state — a gate waiting or changed where Jig offers the
  person `approve-gate` (`gateApprovable`; under an unattended autopilot run that is on the gate is the agent's, so the task
  stays in In progress; Jig's gate attention items for it are left out on the server, its page says whose the gate is and offers to ask the
  agent to stop the run and hand the task over), an autopilot run
  stopped — so a task's column does not depend on the clone's `agent.git` or on housekeeping.
- Order inside a column is Jig's queue (`jig queue list`): queued tasks first, the top level
  before epics' levels, by position; then the unqueued in Jig's list order. The queue starts
  empty, so a first drag queues one card only.
- A person changes the order by dragging a card within its column, or with the card's "⋯" menu
  (To top, Up, Down, To bottom, priority P0–P5 or none). A drop is offered only where one
  `jig queue move` puts it (adr-20261022-native-drag-and-drop-with-a-card-menu). The card stays
  where Jig says, marked "sending to Jig…", until the board is read again; a stale write is said
  in one line above the board (adr-20261022-writes-carry-the-revision-of-their-read).
- A drop on Paused, or "Request pause" in the menu, asks Jig to pause the task at its next stage
  boundary (`jig queue request … pause`); it is offered only where Jig offers the `request-pause`
  action. The card stays in its column with "Pause requested <age>" and a cancel
  (`jig queue cancel`) until Jig pauses it — the drop as a request of
  adr-20261014-board-columns-are-derived-from-jig-state. The age moves on with a clock of the
  page (`web/lib/clock.ts`), once a minute, not with reads: an idle project is not read again.
- A task nobody started takes no request, Jig offers it `pause` instead: the card
  is `pausable`, and a drop on Paused, or **Pause** in the menu, runs `jig task pause` at once
  (adr-20261113-a-task-nobody-started-is-paused-at-once). **Pause** sits beside the cancel where a request nobody
  will take is there; a started task keeps the request. `already-paused` reads "Somebody paused <id> first."
- A paused card leaves Paused by a drop on the one column it will be in, or **Resume** in its
  menu: the page runs `jig task resume` at once — no request (adr-20261026-a-drop-out-of-paused-resumes-at-once).
  Offered only where Jig offers the `resume` action. Jig's refusals are said in Jig UI's own words
  (`web/lib/refusal.ts`), never Jig's message: `wrong-checkout` — the pause kept a stash and the
  main checkout is not on the task's branch — and `stash-conflict` — the stash did not apply, the
  task is still paused — both send the person to the terminal. A drop on another column does
  nothing else, except a Review card's on On staging, which lands it (below).
- A ready card carries a ✕ beside its menu where the task is `closable`: a press asks, **Close
  task** in the question — a dialog (adr-20261125-the-page-opens-tasks-and-questions-over-the-board) — runs `jig task set <id> status consolidated` (adr-20261029-close-a-ready-task-from-the-board). A close, merge or land
  turns a spinner on its button and reports in a toast, as Refresh does.
  Unlike the other refusals, a refused close is said in Jig's own words — its `jig: error:` lines with
  the paths cut out (`closeRefusal` in `web/lib/refusal.ts`) — because the reason (pull request not
  merged, knowledge decision not recorded) is what the person needs, and only Jig knows it.
- Off the staging flow **Merge…** is first in the menu of a card whose pull request Jig offers to
  merge (`mergeable`), and such a card has no ✕: after a question (`WriteConfirm`, a dialog) it runs `jig task merge-pr <id> --by
  human`, which closes the task once its knowledge decision is recorded; a toast says whether it
  closed, and a refusal says why, with **Status…** beside it where the forge can say more. A card that can be neither
  merged nor landed has **Status…** (`statusable`): a dialog that asks `jig task pr-status` only then — each
  check and how long it ran, the review, the base branch's rules, what holds the merge back
  (adr-20261119-a-person-merges-a-tasks-pull-request-and-asks-where-it-stands-from-the-card).
- On Jig's staging flow a task's pull request goes into a staging branch and the task waits
  there, parked, while it is tested (adr-20261113-a-task-parked-at-staging-is-not-done). A task parked for
  its review is in Review and says the review's state — whom it waits for, changes requested, approved and
  the person's to land —, one parked for "prepare for prod" in On staging
  (adr-20261117-on-the-staging-flow-review-and-on-staging-are-columns); a task on staging that is not
  parked stays in Ready and says whether its fix is there yet, or its promotion's state and CI, with a link
  to it. **Take back for a fix** in its menu, or a drop on In progress, is the resume above. The ✕ waits
  for housekeeping's `needs-consolidation`, the merge into the base: Jig's close command closes
  a task once its pull request into staging merged (fapost-lab/jig#509). The person's
  own steps are first in the card's menu, where Jig offers them: **Land on staging** on a Review card, one
  press — or a drop of the card on On staging, the same write, offered only where Jig offers `land` (task
  `drop-to-land`) —, and on Jig's `not-approved` **Land without review** beside its line; **Request review…**, a panel
  on the card with the reviewers `jig pr reviewers` offers, read only then; **Prepare for prod…** on an On
  staging card, after a question (`WriteConfirm`, the close's question made one for both), its line linking
  the promotion and saying who merges it
  (adr-20261119-a-person-lands-asks-review-and-prepares-for-prod-from-the-card).
- A change Jig refuses as `stale-revision` shows the conflict: the page compares the board the
  change was made on with the read the change itself started (`web/lib/conflict.ts`), marks each
  card that is new, in another column, moved within its own, or shows other facts — "Changed while
  you acted" — and says in one line above the board what became of the person's card and how many
  others changed or left. The marks live as long as that line, a toast (adr-20261126-every-press-reports-in-a-toast): closing it, or the next change, clears
  both. Jig's revision rises with every write in the clone, so "nothing on the board changed" is a
  common answer while agents work.
- "New task" above the board opens a dialog that files a task with an id and a one-line goal (`jig task new <id>
  --goal <goal>`, `POST /api/projects/:id/tasks`); it shows in Backlog once Jig wrote it. No
  revision: a new id overwrites nothing (adr-20261022-filing-a-task-carries-no-revision). An id
  Jig has — a finished task's too while its workspace is kept, which only the list of finished tasks shows; not one
  only the journal still names — is refused with a line saying so; the button waits while a request is on its way, so a double click files once. Class,
  domains and a longer description stay with the terminal or the agent that starts the task.
- A bar above Board and List sorts and filters every column at once (`web/components/BoardFilter.vue`,
  the decisions in `web/lib/sift.ts`): sort by the queue's order (the default), priority or class,
  ties in the queue's order; show only chosen classes or priorities, or the tasks whose id or goal
  holds a text, and, while a task names one, only the specs chosen (`specsOf`: by title, then None for a task of
  none; a spec the address chose is offered though no task names it, so a `?from=` link is never a filter with no
  control) — one epic's tasks at a glance. It is a view: nothing is written to Jig or stored; it lives in the board's address
  (`/projects/<id>?sort=priority&class=T1,T2&priority=P0,none&from=jig-ui,none&q=…`), so a reload or a link keeps
  it. Sorted other than by the queue, a card offers no move within its column — no drop, and no
  To top, Up, Down or To bottom in its menu — since its place there is not the queue's; a drop on
  another column, the priority and the pause stay. A filter keeps the moves: a drop or Up anchors on
  the nearest card shown, which is still one `jig queue move`, and To top and To bottom stay offered
  at either end of the cards shown, since hidden ones may stand beyond them (`ends` in
  `web/lib/placement.ts`).
- The order of the columns is not the order of the rules: what waits for the person comes first
  (maintainer, task `design-system`, 2026-10-18).
- The board's read holds only how many finished tasks there are (`hidden` of `jig task list`, less
  `archived`), which keeps the button's number, and a project's change signal, without reading them. To it the adapter adds the tasks
  of Jig's journal whose workspace is gone (`jig metrics --json`, Jig 1.1.0), read in the background so that the board never
  waits for them (`readPast` in `server/source/local.ts`): the number may follow the board by a second or two.
  The list holds what `jig task list --status consolidated` and `--status abandoned` return, and `--status archived` too, read
  through `GET /api/projects/:id/finished` when the person opens it and on each change while it is
  open, with the journal's tasks beside them, a workspace before the journal's line of the same task; it is kept nowhere,
  and its failure is the list's own (a line and Read again), never the
  project's `unreadable`. A refresh on a change keeps a shown list over one torn read
  (`unreadable` or `incompatible`) and believes the next, as the server holds the project's read
  (`settleFinished` in `web/lib/finished.ts`); opening the list and Read again are believed at once,
  being reads the person asked for. The journal's failure is not the list's: it shows what Jig keeps and says the older ones
  could not be listed (`older: 'unread'`), held once over a list that has them, as a torn read is. Jig keeps a workspace so: a closed task's until housekeeping sees its branch merged — a task of an epic, the epic on
  the default branch — and moves its workspace to trash (one with no branch, or none seen merged,
  stays), an abandoned one for `housekeeping.abandoned_ttl` (14 days by default). An archived task
  (an abandoned one past that time, one nobody touched for `housekeeping.stale_after`,
  or one put away by hand) is in the list, since the page can bring it back (adr-20261118-a-person-writes-on-a-task-from-its-page). A task whose workspace is gone has no goal in the journal: its row says the day it was filed and until which
  day Jig's trash has it, and offers nothing. Each row is the
  id, class, closed, abandoned or archived, the goal, the pull request and the day Jig last changed the task, the
  latest first; a finished task has no details. Its ⋯ menu holds what Jig offers on it —
  **Bring back**, **Close its roadmap item**, **Archive** — sent with the revision of the list's read; the
  toast says Jig's note or its refusal. A finished task's write reports in a toast above the dialog. The dialog starts closed on every
  visit, and closes when the last finished task leaves; nothing remembers it. An empty read under
  a count above zero — housekeeping between the two reads — says Jig lists none now.

## Decisions and rejected alternatives

- Column set and rules: task `project-board` (2026-10-17).
- "Needs you" from Jig's attention items — rejected: a ready task would sit there whenever the
  person's git level is `none` (the `git-step` item), and pull request items move with
  housekeeping, not with the task. Attention stays on the workspace page.
- vue-router for the board's address — rejected for two screens in `project-board`; adopted
  with the design system when the page reached four (adr-20261018-page-built-from-shadcn-vue-with-router-and-canvas). The address is
  `/projects/<id>` (a path since adr-20261125-the-page-opens-tasks-and-questions-over-the-board, history mode), with the bar's sort and filters as its query (task `board-sort-filter`).
- Resuming from the page (task `resume-from-page`, 2026-10-26). Waited for Jig: 0.31.0's
  `jig task resume` took no `--revision` and no `--json` (fapost-lab/jig#295, in 0.35.0), and the
  maintainer chose to show the command meanwhile (task `pause-request`, 2026-10-22). Built as a
  direct write; its alternatives are in adr-20261026-a-drop-out-of-paused-resumes-at-once. Two more
  choices of the maintainer at the gate: no line on the page when a resume applied a stash (it is
  applied only for the person who paused with `--stash` and checked the branch out again), and no
  ask of Jig to stop offering `resume` where it will refuse `wrong-checkout` (rare; the refusal's
  line says what to do).
- Closing from the board (task `close-ready-task`, 2026-10-29). Not waited for Jig, unlike the
  resume: `jig task set` takes no `--revision`, and the board checks the revision by a read before
  the write instead; Jig's own merge gate keeps the close safe. Asking Jig for `task set --revision`
  and for an offer of `close` that does not need housekeeping's cache are open.
- Conflict display (task `conflict-display`, 2026-10-25, the maintainer's choice of marking the
  changes over a list of them or the one line as before). A move within a column is the cards
  outside the longest run that kept its order — of equal runs, the one keeping most cards whose
  queue position did not change — not a changed index, which marks a whole column after one
  insert, nor a changed position, which Jig respaces for a whole level when there is no room.
  Marks that fade after a minute — rejected for a timer that tells nothing the line does not.
- Finished tasks (task `finished-list`, 2026-10-25). A Finished column — the maintainer's first
  wish, hidden by default — rejected for a toggle on the count that opens a list (the maintainer's
  choice): Jig forgets a closed task once housekeeping sees it merged (an epic's, once the epic
  lands), so a column would hold the latest closed tasks and the abandoned ones, which is no
  history; the merged pull requests are. *(Amended by task `finished-tasks-after-housekeeping`, 2026-12-24: the owner read the
  shrinking list as lost work — 3 of 47 closed tasks were left in it — so the list takes the rest from the journal Jig keeps
  for `housekeeping.extract_ttl`, 180 days. The count stays off the board's own reads: `jig metrics` took 0.3 to 1.7 s in the
  projects measured. It is read once for each time of the last housekeeping and number of kept tasks, not for each
  revision, which every Jig write raises; the number is in the key because Jig writes the time as housekeeping starts and moves
  the workspaces after. Opening a document from the trash is left out: Jig has no read of its trash.)* Reading
  them on demand, through a route of their own — first rejected for `--all` in the board's read (no
  new route and no Jig run of its own), then taken as the note below foresaw (task
  `closed-tasks-on-demand`, 2026-11-05, the maintainer's request): on a real project `--all` answered
  99 KB against 25 KB, about 0.4 s more in the read of four parallel runs whose single timeout makes the
  whole project `unreadable`. The count stayed on the toggle because Jig's plain list already says
  it. Each task Jig keeps adds about 0.06 s to the task list (0.26 s
  live only, 0.45 s with three finished, measured 2026-10-25), hidden while `jig status`, read
  beside it, takes longer (0.84 s): from about ten kept tasks — an epic's, kept until it lands — the
  board waits on the list, and the finished ones are worth a read of their own, on demand. A Collapsible
  for the list — rejected: the header already sits in the New task form's Collapsible, and a
  trigger binds to the nearest one.
- Board and List as two addresses — rejected: the switch is a way of looking at one board.
- Sorting and filtering (task `board-sort-filter`, 2026-10-30, a colleague's request through the
  maintainer). The view in the address, not in `localStorage` as Board or List is — a filter is
  something to send in a link, and a reload must not silently hide tasks it kept from a past visit.
  A sort written to the queue — rejected: the order is a person's decision, a sort a look at it. A
  sort per column — rejected: one bar for all was asked. A "needs me" filter — rejected: the Needs
  you column is that already. Moves kept on a sorted board — rejected: "after the card above" names
  a queue position the person cannot see there.
- A task's spec on its card (task `spec-on-card`, 2026-11-18): Jig names the spec on each task, so the
  page reads no roadmap to find it. Only whether the task goes into the epic reaches the page, never the epic's branch
  (feature-specs): a task nobody started is cut from the epic, a started one goes where its base is
  (`server/jig/client.ts`). The filter's parameter is `from`, not `spec` — `?spec=` names the spec the Specs view
  shows, and choosing one there must not hide tasks on the board. A spec's tasks taken from its roadmap's items —
  rejected: an item names a task, a task's `Spec:` line is what Jig reads, and a task linked outside the roadmap
  (`jig spec link`) has no item yet.
- The view remembered in Jig UI's settings file — rejected: a preference of one browser need
  not survive it.
- Folding columns with a sideways scroll (task `wide-board-cards`, 2026-12-18, the maintainer's choice from a YouTrack
  board and screenshots of ours): seven columns of 11.5rem cut a card's date ("11 da") and wrapped goals into short
  lines. A wider minimum alone — rejected: at 1440px most columns leave the window and the person scrolls for every one.
  Folding an empty column by itself — rejected: a card that arrives later would hide in a strip, worst of all in Needs
  you; only Paused, work set aside, starts folded. The fold kept in the settings file — rejected, as the view is: a
  preference of one browser. Hiding a folded column's drop — rejected, as hiding an empty List group was: Paused would
  lose its drop.
