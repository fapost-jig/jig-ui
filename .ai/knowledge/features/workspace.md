---
id: feature-workspace
type: feature
status: active
domains: []
paths:
  - web/views/WorkspaceView.vue
  - web/components/ProjectCard.vue
  - web/lib/upgrade.ts
  - server/jig/fixtures/status-upgrade.json
  - web/components/UpgradePanel.vue
  - "server/jig/fixtures/upgrade-*.json"
  - web/components/ProjectList.vue
  - web/components/ProjectSwitcher.vue
  - web/components/ProjectMark.vue
  - web/lib/projects.ts
  - web/components/FoundProjects.vue
  - web/lib/scan.ts
  - web/components/ConnectForm.vue
  - web/components/AttentionItem.vue
  - web/components/MachineJig.vue
  - web/components/StagingWork.vue
  - web/lib/staging.ts
summary: "The workspace page: a list of the connected projects with search and the chosen one's card — Jig's attention items, the mark and count of projects whose Jig is older than the machine's, their upgrade from the card — and Find projects, which lists the Jig projects in a folder not connected yet"
reviewed_at: 2026-12-18
---
# Workspace — every connected project on one page

## What

The page at `/` (`web/views/WorkspaceView.vue`): a list of the connected projects by id, A–Z
(`byName` in `web/lib/projects.ts`, as the header's dropdown is too), with a search over their ids (`web/components/ProjectList.vue`) and, beside it, one project's card
(`web/components/ProjectCard.vue`). The card is the project `?project=<id>` names, else the first
that needs the person — not readable, or with an attention item — else the first
(`web/lib/projects.ts`); a click in the list sets `?project=`, and a project just connected is
shown. The card has its Jig version, its live tasks counted, what needs the person there — Jig's
attention items as `jig status --json` lists them, less a `gate-waiting` or `gate-changed` item of a gate Jig does not offer
the person (an unattended autopilot run that is on approves it; `personsAttention` in `server/source/attention.ts`), `knowledge-proposed` and `sources-changed` with a link to the
project's Knowledge view (`AttentionItem.vue`, feature-knowledge), and `needs-consolidation` ("Merged: the task can be
closed") with **Close task** for a task the board's card could close (`closableTask` in `web/lib/projects.ts`, the task it
gives being the item's `closes`;
adr-20261029-close-a-ready-task-from-the-board) — and the housekeeping note. **Housekeeping**, left
of Board, runs `jig housekeeping` in the project and reports in a toast — what it changed in a few words, its whole
report in a dialog from the toast (adr-20261110-housekeeping-runs-from-the-project-card, adr-20261125-the-page-opens-tasks-and-questions-over-the-board). **Refresh**, on Jig's `base-behind-origin` item and beside a
line saying the clone last fetched more than a day ago, runs `jig refresh` and says what came of it in the page's
words in a toast, only when pressed (adr-20261113-refresh-brings-the-clone-up-from-the-card). A result that went well goes by itself
after 8 s; one that needs a look, or an error, stays until closed (adr-20261126-every-press-reports-in-a-toast); a toast closed is its report dismissed, and it goes with the view that holds it. Both are on the
project's page too, beside its name, and **↻** above the projects reads every project again at once (adr-20261120-a-projects-page-has-refresh-housekeeping-and-read-again-beside-its-name). On Jig's staging
flow a bell beside the project's name is lit while Jig's `staging-unowned` item lists the person's own commits on staging
that the base does not have and no live task's branch holds, and dark with none (`bellOf` in `web/lib/staging.ts`);
a press opens them on the card — subject, how long ago, short sha, Jig's newest 20 of the exact count
(`web/components/StagingWork.vue`) — with **Mark as known**, which runs `jig staging ack --expect <n>` with the count
shown, and the item leaves the card's list (adr-20261118-mark-as-known-carries-the-count-the-person-saw). While its list is
closed the lit bell swings for about 0.7 s every 6 s (`--animate-bell` in `web/style.css`), never with reduced motion.
A mark that did not happen is the card's toast, not the list's: the list may be closed by then, and the bell is gone when
the project cannot be read; a bell read dark takes the toast away (`ackOutcome`). A readable project's
name on its card opens its board, and so does **Board** in the card's corner, beside two icons,
**Settings…** (feature-settings) and **Disconnect** (task `project-card-actions`), which asks nothing: the project's
files stay and it connects again by its path. They sit beside Board, not in a menu, since the page's other actions are
icons too (adr-20261125-the-page-opens-tasks-and-questions-over-the-board). The icons are not offered while the project's Jig upgrades. Every page's header
holds a dropdown with search over the projects (`web/components/ProjectSwitcher.vue`, in
`App.vue`) that opens a project's board; the list and the dropdown mark each project with its
count of attention items, or *!* when it cannot be read, its reason on hover (`web/components/ProjectMark.vue`). Beside Jig UI's version
it shows this machine's Jig and, when a newer one is released, that one marked with **Update…**, which asks and then
runs the self-update the upgrade panel runs (`web/components/MachineJig.vue`, adr-20261118-the-header-shows-the-machines-jig).
**Find projects** beside Connect looks for Jig projects in the folder typed, or the home folder, and
lists the ones not connected yet by path, each with **Connect** (`web/components/FoundProjects.vue`,
worded by `web/lib/scan.ts`; adr-20261029-finding-projects-shows-their-paths).
The first load lists the connected ids at once (`GET /api/projects`) and reads each project on its
own (`GET /api/projects/:id`), so each fills in as Jig answers for it — `…` until then — under a bar
counting the projects read (`readProgress` in `web/lib/projects.ts`); later loads read the whole
workspace, as before.
A project whose Jig is older than the machine's is marked with both versions
(*0.34.0 → 0.35.0 on this machine*) and counted in a line above the projects; `web/lib/upgrade.ts`
decides both. Its **Upgrade…** opens a dialog (`web/components/UpgradePanel.vue`, adr-20261125-the-page-opens-tasks-and-questions-over-the-board): Jig's
dry run — the reasons it would not start, or the steps by hand and **Upgrade**; closing it is Cancel. The run and its
result, worded by `web/lib/upgrade.ts`, are a toast that stays when the run needs a look, until closed, which is the Dismiss; its **Steps** open a
dialog with the steps by hand and a request to copy for the person's agent (adr-20261027-upgrading-a-project-runs-in-the-background,
adr-20261126-every-press-reports-in-a-toast).
While Upgrade all runs, the line above the projects gives way to its progress — the projects it is on, how many wait and how
many are done, a bar (`upgradeAllProgress`). Up to 3 projects are upgraded at once, the rest wait their turn. Beside each
project's name the list shows where its upgrade stands (`upgradeStep`, drawn by `ProjectMark`, in the header's dropdown too): queued,
upgrading (a spinner), PR (the pull request waits for a merge), merged (not brought here yet), needs you, failed, ✓ — the
sentence on hover. The steps that wait for the person are amber; the words of needs you, failed and ✓ are the card's own
(`upgradeResult`). The mark shows for an upgrade started from a card too, and goes the way its result does: closing the
toast, or Check merge finishing the upgrade. A card whose **Upgrade…** or **Check merge** a run of the machine holds
(`machineBusy`) says which run it waits for in their place (`heldLine`).

## Why

The person keeps several projects and needs to see at a glance which one waits for them. Jig's
attention items already say what and why; the page shows them as Jig ordered them, an unknown kind
by its texts. One card per project made a long page once a person kept many (a maintainer's
colleague, task `card-fields-and-artifacts`): a list scans at any length, and the card shown first
is the one most likely to need them. The choice is in the address, so a reload or a shared link
keeps it. The page read every project before it showed any, so one slow project — up to Jig's 30 s
limit — left *Reading projects…* on the whole page (a colleague, task `read-progress`); listed
before they are read, the projects a person came for are there in a second. Projects to upgrade get a mark on top of their item because across many cards a
version in the header and one count are quicker to scan than an item inside each card.

## Constraints

- A card knows the machine's Jig version only from the `upgrade-available` item: Jig UI never reads Jig's files
  (convention-jig-client), and runs Jig outside a project for one read only, the header's `jig version --json`
  (adr-20261118-the-header-shows-the-machines-jig), whose version a card does not compare. The project's own Jig
  computes the item, so a project below `MIN_JIG_VERSION` shows only its version;
  `docs/projects.mdx` says so.
- The mark shows the item's `versions.from` and `.to`, never the card's version beside `.to`: the
  card's version is the project's `jig --version`, and in a project installed with
  `jig init --link` the scripts move with Jig's source while the manifest, which Jig compares,
  stays until `jig upgrade`.
- The item stays in the card's list: it carries Jig's todo. The mark only repeats its versions.
- While projects are still read, no card is picked for the person (`chosen` waits): the one that needs
  them may be among the unread, and a card that jumps once it lands is worse than none. A project they
  chose shows *Reading <id>…* until it lands. **Upgrade all…** waits too: its plan is worked out over
  the projects read, and would leave the rest out.
- `GET /api/workspace` stays the one read of the machine's state
  (adr-20261029-upgrade-all-and-self-update-from-the-page). On the first load it starts after the
  per-project reads: it waits for the slowest project anyway, and a browser opens six connections to a
  site, two of them held that long by the change stream and the header's own workspace read
  (feature-live-updates). The four left serve the per-project reads, so four projects Jig does not
  answer, read first, already hold the rest, up to 30 s; one streamed answer for the first load would lift it.
- A project's own read fills only a place still waiting for it (`landed` in `web/lib/projects.ts`):
  these reads do not go through `lastWins`, and a project a workspace read already put there is as
  new or newer.

## Decisions and rejected alternatives

- An `unsupported` project (older than `MIN_JIG_VERSION`) is not counted: Jig UI does not know the
  machine's version for it, and its card already says to run `jig upgrade`.
- `release-available` (the machine's own Jig is outdated) is not a project mark: it is about the
  machine, not a project.
- One project at a time at first (the maintainer, 2026-10-27); Upgrade all came later,
  adr-20261029-upgrade-all-and-self-update-from-the-page, and runs up to 3 projects side by side since 2026-12-18
  (adr-20261218-upgrade-all-runs-projects-side-by-side-with-each-step-by-its-name). The step of each project's upgrade is a mark
  beside its name, not a toast per project: the toasts report presses, the mark is the project's state, as the count of items is.
- A held card says why and Upgrade all shows its progress (the maintainer, task `upgrade-held-line`, 2026-12-16): a
  button that was simply gone read as a fault, and the only sign of the run was a toast. Upgrade all's run records only what
  it has done, so *N* is that plus the projects the page reads as still having an upgrade to make — no change to the run's
  shape for a count.
- Find projects shares the connect field rather than a field of its own (the maintainer, task
  `scan-projects`): the field already takes a folder and `~/`, and a found project is connected
  through the same route as a typed one.
- A tree of projects — rejected: projects have no hierarchy to show, so a flat list with search
  (the maintainer, task `card-fields-and-artifacts`). The header's tabs gave way to the dropdown on
  every page for the same reason: tabs stop fitting long before a list does.
- A stopped upgrade is said on the card only, not as an attention item (the maintainer): Jig's
  item is the todo, the result says why it is still there.
- **Close task** on a merged task's item (the maintainer, from a screenshot of the item with a button drawn
  beside it, task `close-from-attention`): Jig's todo there sends the person to an agent for one command the
  board already runs. It is the board's close — the same question, the same `POST …/tasks/close`, offered for
  the same tasks: a ready project's read carries the ids its cards would offer (`closable`) and the board's
  `revision`, from the one read, so the close carries the revision of what the card showed
  (adr-20261022-writes-carry-the-revision-of-their-read). Rejected: reading the board at the press for a
  revision — a revision of a read the person never saw; a link to the board — the drawing asked for a button.
  The item on a task's own page has no button.
- **Several closes queue** (task `close-merged-together`, adr-20261216-closes-are-queued-on-the-projects-card):
  a press queues its task ("Close queued", **Take back**) and the card's other Close task buttons stay usable;
  **Close all merged** asks once for every closable item. The closes go to Jig one at a time, the second and
  later with the revision of the read after the previous one — the one exception to the card's revision. A
  refusal about one task lets the rest go on; any other gives them back. The run reports in one toast that
  stays when anything was refused; Merge and Land wait while closes are queued.
- The items about a task's pull request (`pull-request-waiting`, `pull-request-was-open`) say it in
  words from the forge cache — CI, whether it merges, the review, as of when — and, off the staging flow, who merges
  it: the agent while its ship waits for CI (`shipping`), nobody at `agent.git: merge` without one, else the person
  (`whoMerges` in `web/lib/pr-status.ts`). On the card they carry **Merge…**, **Land on staging** and **Status…** from
  the item's `offers`, the board's writes with the card's revision; a landing refused `not-approved` points to the
  Board, where **Land without review** is. The task's own page shows the words without the buttons
  (adr-20261119-a-person-merges-a-tasks-pull-request-and-asks-where-it-stands-from-the-card).
- The agent's road is a copied request (*Upgrade Jig in <project>*), never an agent started:
  Jig UI runs no agents (adr-20261014-jig-ui-is-an-optional-layer-over-jig). It matters when the
  release asks for steps by hand, which the `jig-upgrade` skill does.
