# Jig UI — a local control center for Jig projects

Depth: normal — the shape was set by the concept; the irreversible decisions (where planning data
lives, columns as derived state) were taken with the maintainer.

Origin: this specification was split out of the Jig repository (fapost-lab/jig, PR #232) on
2026-10-14. What Jig itself has to provide moved into Jig's own spec `contract-extensions`; what
is built here depends on it.

## Idea

From the concept document (`jig-ui-concept.md`, written by the maintainer, translated):

Jig UI is a separate repository and installable package. Frontend and backend are one local
application: the backend reads projects and serves an API, the frontend shows them in a
browser. Jig Core stays an independent shell framework that works without the UI. One Jig UI
instance connects many local projects and shows both one project's state and the whole
workspace. First version is local-first. The goal is to make the state, order and progress of
Jig tasks visible in one interface.

Later, from the maintainer: a full kanban board with all the information in one place across all
projects; setting priority and order of tasks and epics; possibly filing new tasks; later, a
hosted version to manage tasks remotely. It is a different level, an add-on; it is optional, and
Jig works as usual without it.

Principles stated in the concept:

- Task files and artifacts are the source of truth; the UI keeps no parallel task database.
- The UI keeps only a registry of connected projects and interface settings.
- Changes go through Jig's commands.
- Priority (importance) and rank (order inside a queue) are visible to agents through project
  files.
- `jig init` optionally and idempotently registers the project in an installed UI; a UI
  failure never fails `init`.
- Starting hypotheses: Node.js + Vue, SSE for updates. Screens: workspace dashboard, project
  dashboard, project kanban, task details, activity/attention.

## Goal and problem

- Who is worse off without this, and how: a person running several agents across several
  projects cannot see, in one place, what is running, what waits for them and in what order
  work should go. `jig status` is a text report per clone and `jig status --html` a read-only
  page per clone.
- What is true when the work is done: one local page shows every task and epic of every
  connected project, lets a person order and prioritise them and file new tasks, and stopping
  it changes nothing in any project.

## Stress test

Findings from checking the concept against Jig 0.26.0:

- **The status page is a neighbour, not a rival.** `jig status --html` is a read-only,
  serverless, per-clone page. Jig UI is many projects, an interactive board, ordering and task
  creation. The UI may take its "needs you" signals from Jig as data instead of recomputing them.
- **One clone, one place for its tasks.** A task started in a worktree borrows its task
  directory from the main checkout by link (Jig ADR-0029), so the main checkout lists every task
  of the clone. The registry points at a clone's main checkout, never at a worktree.
- **Jig had no machine-readable output and no planning fields.** Jig 0.29.0 made it readable
  (`contract-extensions`: `--json` in one envelope with a clone revision); Jig 0.31.0 adds the
  planning contract (`contract-queue`: the queue, pause requests, `jig task new --json`).
- **Board state can already be derived** from a task's status, gate, autopilot state, pull
  request and housekeeping flags.
- **The audience.** Jig itself needs only git, and is aimed partly at non-developers on Windows.
  "Install Node, run a server, open a port" is the opposite of zero-config for them.
- **Specs and epics** are tracked by Jig with phased roadmaps; a board that ignores them
  duplicates them by hand.
- Weakest point: the UI cannot be more than a prototype until Jig's contracts exist.

Independent failure hunt (2026-10-14), against the decisions in `stack.md` and
`architecture.md`; the sharpest findings, ranked by likelihood times cost:

- **Lost updates.** Jig writes `state` last-write-wins (Jig ADR-0008). A UI write and an agent's
  write to the same task race; the loser's change vanishes silently. Holds only if every UI write
  goes through a Jig command that checks a revision — Jig's queue (`contract-queue`, Jig 0.31.0)
  does: every `jig queue` write takes `--revision <n>` and refuses a stale one as
  `stale-revision`; a write to `state` would not.
- **Windows writes.** `execFile` of `jig.cmd` fails since Node's fix for CVE-2024-27980; fixed in
  `stack.md` by running Jig through Git's bash.
- **Remote state is not under `.ai/`.** A pull request merged or CI failed on GitHub fires no
  file event; only the rescan sees it, and a rescan that calls `gh` in every project runs into
  rate limits.
- **Process churn.** Every change, debounced, runs a bash `jig` per project; with several agents
  in several projects that is near-constant forking, slowest on Windows.
- **Torn reads.** `jig` may read a file mid-write by an agent and return a partial answer; the page
  must show the last good read, not an error, for one refresh.
- **Sticky requests ignored.** A request that no agent reads piles up with a growing age.
- **The token does not keep out the user's own processes**; corrected in `stack.md`.
- **Stale instance file** after a crash; the second start now checks the instance answers.
- **Contract shape.** The SSE signal and stale-write guard assume Jig reports a revision per
  project; if it does not, the UI would invent one from mtimes — the parsing this spec rejected.

Checked against Jig 1.0 on 2026-12-09, from Jig's epic `epic/stack-migration` at `d7493166`, and again
on 2026-12-14 at `95d3dfb2`, the epic with its planned work done (Jig's spec `stack-migration`; 1.0 is
not released yet). Jig 1.0 is the same Jig
rewritten from bash in TypeScript on Node. It is the next release after 0.51.2. Jig's `main` stays
frozen until then, and 0.51.x gets no fixes. Jig's spec keeps the two projects apart: Jig UI reads
`jig … --json` as it does today, and Jig rejected Jig UI importing Jig's core as a package.

Kept as they are. Each command was ported against replays of 0.51.2's recorded tests; the replays are
retired now, and Jig's own tests hold the answers. On 2026-12-14 seven of Jig UI's reads — `status`,
`task list`, `queue list`, `spec list`, `config keys`, `knowledge proposed`, `knowledge sources` — were
run with both versions in four real projects, all of them installed from 0.51.2: the same fields and
values, but for times read off the clock and the grouped kept worktrees, below. Writes were not
compared this way:

- The envelope: one line on stdout, `{"schema":1,"revision":<n>,"generated_at":"…","data":{…}}`.
  A refusal prints `error: {code, message}` in place of `data` and exits non-zero. `schema` stays
  `1`, and new fields may appear without raising it. Jig now also has a JSON Schema of the
  envelope, `next/ts/schemas/json-envelope.schema.json`, in its own repository; it is not shipped
  into a project's `.ai/`.
- The failure codes: a closed list, kept in one place in Jig's code (`next/ts/src/core/errors.ts`).
  A test keeps it equal to the "Failure codes" table of Jig's `schemas/json.md`. It is Jig UI's
  `CODES` list plus two codes of `jig init` and `jig upgrade` in copy mode, which Jig UI reads as
  `failed`: `unreleased-source`, already in 0.51.2 (the source is not at its release tag), and
  `source-without-bundle`, new (the source has no `scripts/jig.mjs`, so the project's Jig would not
  start; nothing was changed).
- Every command Jig UI runs, with the same arguments and answers:
  - Reads: `status`, `task list [--all | --status <s>]`, `task artifacts`, `task artifact read`,
    `task pr-status`, `spec list`, `spec read`, `queue list`, `config keys`,
    `knowledge proposed|sources [--diff <id>]|read`, `pr reviewers`, `--version`, and
    `version --json` (`{installed, latest, checked_at}`).
  - Writes: `queue move|set|request|cancel|depend|undepend`, `task new|pause|resume|gate|abandon|archive|unarchive`,
    `task set <id> status consolidated`, `task land|promote|request-review|merge-pr --by human`,
    `spec item …`, `spec drop`, `knowledge decide|accept|reject|reviewed`, `config set|unset --local`,
    `refresh`, and `upgrade [--dry-run | --land]`.
  - Each write keeps `--revision <n>` and its refusals.
- How Jig UI starts Jig, on every system. In 1.0, `.ai/scripts/jig` is a launcher, one file that
  is both a sh script and JavaScript, which starts Node on `jig.mjs` beside it.
  - Sourcing keeps working in bash and Git Bash, as Jig UI does on Windows: `ran()` as
    `bash -c '. "$JIG_UI_ARG_0" …'`, and `readMachineJig()` as `. "$(command -v jig)" version --json`.
    Sourced, the launcher finds itself by `BASH_SOURCE` and runs in a subshell. It gives the run's
    exit as the status of the source and leaves nothing in the caller's shell. Sourcing from a shell
    other than bash is not supported, as in 0.51.2.
  - Running it keeps working too: `bash .ai/scripts/jig <args>` on macOS and Linux.
  - Also possible, not needed: `node .ai/scripts/jig <args>` with any Node 22.18 or later, such as
    the Node 24 Jig UI runs on (`process.execPath`). Node skips the `#!` line, the shell part is a
    comment to it, and Jig's own `jig.cmd` starts it this way. On Windows this keeps Git Bash out of
    the run. It works only on a 1.0 launcher: a 0.51.2 `.ai/scripts/jig` is a bash script.
- A `--json` read still never touches the network. `jig pr reviewers` and `jig task pr-status` are
  still the only two exceptions.
- The revision lives where it did: `.ai/runtime/revision/` in the main checkout, or
  `<git-common-dir>/jig/revision`. A read still writes only under `.ai/runtime/`, so `writtenByReads`
  holds. The cache Node keeps of the compiled bundle (`module.enableCompileCache`) is outside every
  project: `~/.local/share/jig/cache` for the machine's Jig, and `~/.cache/jig/compile-cache` (or
  `$XDG_CACHE_HOME/jig/compile-cache`) for a project's copy. The watcher never sees it.
- `jig --version` still prints `jig X.Y.Z`. On unreleased code it prints `X.Y.Z+<sha>`, as before.
  `.ai/scripts/jig` is still the path of Jig in a project, so `hasJig` and Find projects need no
  change.
- File formats do not change in 1.0, and going back to 0.51.2 is supported. A connected project may
  therefore move from 0.51.2 to 1.0 and back again. `MIN_JIG_VERSION` 0.48.0 covers both.
- Text Jig UI reads without a contract is kept by the same replays, but Jig does not promise it:
  - the `jig: error: <command>: ` prefix that `said()` cuts;
  - `upgrade-blocked`'s `  - <reason>` lines;
  - housekeeping's report and its exit 3;
  - `staging ack`'s `… now, not <n>; …`.

  On an error path where bash printed the shell's own diagnostics (a directory it could not write),
  1.0 prints only Jig's own refusal.

Changed:

- **Jig needs Node.**
  - Jig 1.0 runs on Node 22.18 or later. "Jig itself needs only git", found against 0.26.0 above,
    no longer holds.
  - Jig's installer uses the system's Node when it is new enough. Otherwise it places Node 24 LTS
    in `~/.local/share/jig/runtime/` (`runtime\node.exe` on Windows) and checks it against
    nodejs.org's SHA256 sums. Jig's launchers look there before `PATH`.
  - A Node older than 22.18 that stands first on `PATH` is passed over when a newer one stands later.
  - There is no bash Jig to fall back to. In a project on a machine with no such Node anywhere, every
    command but the plain `jig version` exits 1 with one line on stderr and nothing on stdout,
    `jig --version` too. Jig UI then shows the project as unreadable and cannot say why.
  - Jig UI runs on Node 24 or later itself, so it can always give Jig one: the folder of
    `process.execPath` added at the end of `PATH` for a Jig run, at the end so that a project's hooks
    keep the Node the person chose. Checked with Node 14 first on `PATH` and a newer one last: Jig
    answers. It matters most for `team-board`'s background client, which a service manager may start
    with a short `PATH`.
- **The machine's Jig is installed one folder per version.**
  - Each version is a folder of its own, `~/.local/share/jig/versions/<X.Y.Z>/`. `~/.local/bin/jig`
    is a link to one version's `scripts/jig`. On Windows without links, that version's `scripts\`
    is on `PATH` instead.
  - The previous version is kept.
  - A machine that reached 1.0 through 0.51.2's `jig self-update` keeps the single folder
    `~/.local/share/jig` until Jig's installer is run again (below).
  - Otherwise `~/.local/share/jig/scripts/` no longer exists. Jig UI names no such path; it finds the
    machine's Jig as `jig` on `PATH`, which still works.
- **Update Jig on this machine** (`jig self-update`, run through a project's Jig):
  - On a machine still on 0.51.2, the button runs 0.51.2's own `self-update`.
    - It moves the folder `~/.local/share/jig` to the newest release in place, and asks the new
      release `jig version`.
    - The 1.0 launcher answers that from `scripts/VERSION` as `jig X.Y.Z`, even without Node.
    - Where the system has no Node 22.18 or later, the release then places Node in
      `~/.local/share/jig/runtime/`, once. It changes nothing else: no `versions/`, no new link and
      no new `PATH` entry.
    - Later updates, now run by 1.0, keep updating that folder in place and never move it into
      `versions/`.
  - On a machine installed by 1.0's installer, the update runs the target release's installer
    (`install.sh`, or `install.ps1` on Windows) into `versions/`.
  - Its last line is one of three. Lines from git or the installer may come before it.
    - `self-update: updated <from> -> <to>`, without the `(<sha>)` a release used to carry;
    - `self-update: already current at <version>`;
    - `self-update: moved back <from> -> <to>`, which is new.
  - **Time.** The first update on a machine without Node downloads one: nodejs.org's
    `SHASUMS256.txt` and a Node 24 archive of a few tens of megabytes. Jig UI gives `self-update`
    2 minutes (`SELF_UPDATE_TIMEOUT_MS` in `server/jig/client.ts`), so the run fits on an ordinary
    connection but not on a slow one.
  - **What a cut-off run leaves.** The update is already done when the download starts. When Jig UI
    stops the run there, or the network fails, the release is in place but has no Node. Such a Jig
    answers only `jig version` until Node is placed, and the header's `jig version --json` falls
    silent. The machine's launcher places the missing Node itself on the next `jig` command, and says so
    on stderr; the installer, run again, does it too (Jig's `docs/upgrading.mdx`). A project's copy
    never downloads: it names the installer.
- **Upgrade from the page.**
  - `jig upgrade --json` now ends its `data` with
    `branches: [{branch, base, version, worktree, conflicts}]`: the open task branches, and the
    staging branch, still on an older Jig. Jig UI's `Upgrade` shape drops this key today.
  - The upgrade copies `scripts/jig.mjs` into the project's `.ai/scripts/`. It is about 3 MB
    (about 0.5 MB packed), never minified.
  - Jig's spec asks that 0.51.2 reaches 1.0 with no steps by hand, so `manual_steps` should come
    back empty.
  - While the machine is still on 0.51.2, its `jig upgrade` takes a project on 1.0 back to 0.51.2
    without a warning (seen on a copy of a project). The machine goes first, and the page should never
    offer an upgrade of a project whose Jig is newer than the machine's.
- **Kept worktrees are grouped.** Two or more tasks whose worktrees housekeeping kept for one reason are
  one attention item, `worktrees-kept`: its `subject` is the project (`id` `null`), and `tasks` names
  them all. A single one is still `worktree-kept`. Both carry `kept: {reason, cause, worktrees}`, and
  `title` and `todo` now say the reason and the step that helps. Jig UI's shape of an attention item
  accepts the new kind and shows it by its texts. `kept.worktrees[].path` is an absolute path: Jig UI
  drops `kept` today, and must keep it off the page if it ever reads it.
- **On the staging flow:**
  - Work that a squash or rebase merge brought into staging counts as being there, by its content: in a
    task's `staging`, and behind the bell (`staging-unowned`), which may go dark after the upgrade with
    nothing marked as known.
  - An epic reaches the base through staging as one ordinary task, started with
    `jig task start <id> --finish-epic`. `jig task promote` refuses a task of an epic by itself.
- **Cost of a run.**
  - What changes: each run is one Node process (with the compile cache), not bash and its forks.
    The "process churn" finding and the "bash `jig` per project" above describe 0.51.2.
  - Jig's own measurements, not Jig UI's reads: Jig's pilot ran its tests at least 13× faster than
    bash on Windows, and started a hook about 4× faster.
  - Jig UI's reads, one run each on 2026-12-14 on a Mac just restarted: in the two largest projects at
    hand `task list` went from 41 s to 4.5 s and from 28 s to 3.8 s, and `status` from 33 s to 6 s and
    from 19 s to 6 s; the other reads take under a second. The read limits (`TIMEOUT_MS` and the others)
    and the four reads at a time (`READS_AT_ONCE`) were sized for bash. They stay while projects on
    0.51.2 are connected.

New, for Jig UI to use or leave:

- `jig upgrade --branches [--dry-run] [--by human] --json` merges the base into each branch that
  `branches` names, one local commit each. It never pushes.
  - It answers `{mode: "branches", dry_run, to, outcome, branches: [{branch, base, from, to,
    worktree, action, commit, code, reason}]}`.
  - `outcome` is one of `nothing-to-do`, `planned`, `merged`, `skipped`.
  - `action` is one of `merged`, `would-merge`, `skipped`.
  - A skip is data, not a refusal, and exits 0. Its `code` is one of `base-behind`,
    `behind-origin`, `checked-out-elsewhere`, `dirty`, `in-progress`, `busy`, `conflict`,
    `merge-refused`, `merge-left`, `write-busy`, `tree-in-the-way`, `failed`.
  - Refusals: `usage`, and `git-level` when `agent.git` is below `commit` and `--by human` is not
    given.
  - `worktree` here, like the one in `jig upgrade --json`'s `branches`, is an absolute path.
- `jig self-update --version X.Y.Z` installs any release beside the others, 0.51.2 included. This is
  how a person goes back.
- `.ai/scripts/VERSION`, one line `X.Y.Z`, is what a release declares. Jig documents it as the
  release's own record, not as something for programs to read; `jig --version` remains the read.
- `jig doctor` says which engine ran, as `ok engine: port (bundle: <path>)`. It is text only, with
  paths; `jig doctor` has no `--json`.
- Jig's own Node 24 LTS in `~/.local/share/jig/runtime/` sits on the same machines Jig UI's
  installer serves. Jig places it only where the system's Node is missing or older than 22.18.
- Nothing that team-board asks of Jig is in 1.0: no task owner's login in a task's JSON, no
  `give`/`take`, and no port for a service.

## Scope and non-goals

- In scope: registry and connection of local projects; workspace dashboard; project board;
  task details; live updates; ordering, priority and dependencies through Jig; pause and resume
  requests; filing a minimal task.
- Not doing in the first version: remote or hosted access, running agents from the UI, desktop
  packaging, automatic next-task selection.

## Decisions

- Jig UI is a separate, optional package on top of Jig; Jig works exactly as before without it
  (maintainer, 2026-10-14). Rejected: widening `jig status --html`, which cannot be an
  interactive multi-project board without a server.
- Everything the UI shows or changes lives in Jig; the UI stores only the project registry and
  interface settings (maintainer, 2026-10-14). Rejected: a UI-side store of priority and order.
  The data contract is designed in Jig's `contract-extensions` spec, not here.
- Board columns are derived from Jig's state and never stored (maintainer, 2026-10-14). A drop
  on another column is a request, not a state change: the card stays where Jig says it is, shows
  "requested" with its age and a cancel, and moves when Jig's state changes. A request is sticky:
  it holds until honoured or cancelled, whatever stage the task reached in between. Which drops
  are offered comes from the legal actions Jig reports for that state. Rejected: a stored board
  column the agent has to keep in step.
- Resume is not a request (Jig's `contract-queue` decision, 2026-10-19): while a task is paused no
  agent works on it, so a drop out of the paused column calls `jig task resume` directly, a legal
  action Jig already offers. Only a pause is written as a request.
- A task nobody started is paused directly (Jig's `pause-not-started-directly`, 2026-11-12): a
  request is honoured where a stage begins, and such a task enters none, so a request dropped on it
  showed "requested" for good. Jig withholds `request-pause` from it and offers `pause`; the drop
  follows the actions — a request when `request-pause` is offered, `jig task pause` when only
  `pause` is.
- The UI never runs agents; it reads and writes through Jig's commands (from research.md: running
  agents from the UI is aif-handoff's largest cost).
- The repository is `fapost-lab/jig-ui` (maintainer, 2026-10-14).
- The first version is for a developer with a terminal. Node.js installed on the machine is a
  documented requirement, not something Jig UI bundles (maintainer, 2026-10-14). Rejected for
  now: a single self-contained binary for people without a development environment — it was
  the Phase 3 fog item on installation, lifted below (2026-10-29).
- Installing and starting Jig UI is one command, `npx @fapost/jig-ui`; what matters is that
  installation is very simple, not that a separate installer exists (maintainer, 2026-10-14).
  The package is scoped because `jig-ui` on npm belongs to an unrelated project; the `@fapost`
  scope is the maintainer's, and `@jig` is held by someone else (checked 2026-10-14). Rejected: a
  git-clone installer like Jig's own, which builds on the user's machine and adds a script to
  maintain on two platforms; it comes back only if `npx` proves not simple enough.
- A person without Node.js installs Jig UI with one line in a terminal — Git Bash on Windows,
  which Jig needs anyway — that puts the official Node.js in Jig UI's own folder, no system
  install and no administrator, and a `jig-ui` command that starts Jig UI with it (maintainer,
  2026-10-29). What stops that person is Node.js alone: they already run Jig, from Git Bash or
  through an agent, and can paste a line, but do not install a runtime for one page. Rejected: one
  executable built with Node's SEA — ~90 MB per platform, a code-signing certificate or
  SmartScreen's "Windows protected your PC", Apple's notarization on macOS, and an update path of
  its own. Rejected: a documentation page with `winget install` or a request for the agent —
  Node.js still lands system-wide, behind an administrator prompt, so the barrier stays.
  The shape (maintainer, 2026-10-29): `jig-ui` runs `npx @fapost/jig-ui` with that Node.js, so Jig
  UI updates as it does for everyone, and running the line again updates Node.js — rejected: a
  pinned Jig UI in the folder, a second update path to keep. A Node.js 24 or later already on the
  machine is used and nothing is downloaded — rejected: a portable copy always, ~30 MB for nothing.
  The line takes the script from the latest stable release
  (`https://github.com/fapost-lab/jig-ui/releases/latest/download/install.sh`), so what people run
  changes with a release, as `latest` on npm does — rejected: the script on `main`, changed by every
  merge. One bash script serves Windows (Git Bash), checked first, and macOS and Linux.
- Jig UI reads and writes Jig only through the contracts of Jig's `contract-extensions` spec,
  and development does not start before those contracts are in a Jig release (maintainer,
  2026-10-14). The wait is per phase: Phase 1 here starts once Phase 1 of `contract-extensions`
  (machine-readable Jig) is released, Phase 2 here once its Phase 2 (queue and requests) is.
  Jig moved that second half into its own spec, `contract-queue`, released in Jig 0.31.0
  (2026-10-21): Phase 2 here starts on Jig 0.31.0.
  Work that reads nothing of Jig — the package and its release pipeline — does not wait
  (maintainer, 2026-10-14): every merge should reach the maintainer's machine from the start.
- Every merge to the default branch publishes a prerelease under npm's `next` tag, started with
  `npx @fapost/jig-ui@next`; a `v*` tag publishes a stable version under `latest`. Publishing
  runs only in CI, through npm trusted publishing (no token in secrets) with provenance
  (maintainer, 2026-10-14). Rejected: publishing on tags only — a person is needed for every
  version the maintainer wants to try. Rejected: parsing Jig's `state` files behind an adapter until the contracts land
  — it ties the UI to a format Jig never promised, and the adapter would be thrown away.
- Each phase is released on its own from the default branch; there is no epic branch
  (maintainer, 2026-10-14). Phase 1 alone — a read-only board — is worth a release.
- Jig UI may later be hosted or self-hosted; Phase 1 builds none of it but keeps four seams open,
  listed in `architecture.md` (maintainer, 2026-10-14).
- Stack: Vue 3 + Vite + TypeScript in the browser, Hono on Node.js with Server-Sent Events for
  live updates, one process serving both the API and the built page (maintainer, 2026-10-14).
  Details and rejected options are in `stack.md`.
- Running `npx @fapost/jig-ui` inside a Jig project connects that project and opens its board;
  run anywhere else, it starts as before. Run from a worktree, it connects the clone's main
  checkout and says so in the terminal. Disconnecting stays on the page; the command has no
  `disconnect` (maintainer, 2026-10-18). Rejected: an explicit `connect [path]` subcommand — a
  second word for the common case, when the folder already says which project is meant.
  Rejected: refusing a worktree as the page does — the terminal can name the main checkout itself,
  and the page's refusal exists because a pasted path may be a mistake. This covers most of the
  `jig init` fog item without a hook on Jig's side.
- A project is registered by running `npx @fapost/jig-ui` in its folder, or by connecting its path
  on the page; `jig init` knows nothing of Jig UI, and the Phase 1 fog item on registration by
  `jig init` is closed (maintainer, on the agent's recommendation, 2026-10-28). A project
  initialised while Jig UI is closed is on the page after that one command. Rejected: an `init`
  hook in Jig with a `--connect-only` mode of Jig UI — a feature of Jig's own (`project-hooks`)
  for a rare moment, a second process writing the registry, `npx` and its network on every
  `init`, and it helps only new projects, not the ones already on the disk. Rejected for now:
  Jig UI finding the Jig projects under a folder the person names and offering each to connect —
  a setting, a scan wider than the registry and a screen; it is the way to go if one command per
  project proves too much, since it covers the projects already there and needs nothing of Jig.
- Planning epics and specs from the page is cut by what Jig's contract already carries
  (maintainer, 2026-10-28). Epics are ordered and prioritised through the queue, which holds them
  beside tasks (`epic:<spec-id>`) with the same writes and revision; filing a phase's tasks and
  continuing a spec go to the person's agent as a request to copy, as an upgrade's steps by hand
  do; editing a roadmap from the page stays a fog item until Jig has a command for it, lifted
  below (2026-10-30). Rejected:
  Jig UI editing `roadmap.md` itself — RULES let it write nothing in a project, and a spec lives
  on a branch of its own. Rejected: dropping the fog item — the maintainer keeps it for when Jig
  can carry it.
- Editing a roadmap from the page asks Jig for three writes (maintainer, 2026-10-30): add an item to
  a phase, move an item within its phase or to another, and file an item's task — `jig task new <id>
  --goal`, as the page already files a backlog task, after which the item names the task and
  `jig spec link` links it; the task is filed with no class, which the person's agent gives it. Each
  write carries the revision of the read the person saw, and names the item by a handle that
  `jig spec list --json` gives it, since an item has none today. The edit is committed on the spec's
  branch — `spec/<id>`, or the epic — in a tree of Jig's own, never moving the person's checkout, and
  shipped as far as `agent.git` allows, as `jig spec ship` does; edits in a row share one pull
  request, and until it reaches the default branch the spec shows the edit waiting in it. Asked of
  Jig in fapost-lab/jig#362. Rejected: adding and moving only, filing left to the agent's request —
  the fog item names all three, and Jig decides how to cut them. Rejected: filing only — adding an
  item is what a person thinks of while looking at the plan. Rejected: an edit only when the checkout
  is on the spec's branch — from the page it would refuse almost every time, the main checkout being
  on the default branch or a task's. Rejected: an uncommitted edit in the working tree — a dirty tree
  stops `jig task start`, and the edit is easily lost.
- Public documentation lives in `docs/` of this repository and is published with Mintlify
  (maintainer, 2026-10-14). The requirements page states the Node.js requirement the installer
  checks.
- Phase 4 comes from a colleague's use of 0.5.0, relayed by the maintainer (2026-10-30): sorting and
  filters, a settings dialog, deciding knowledge from the page, and the project card's buttons; the
  maintainer added search on the agent's proposal. The task documents the colleague also asked for
  shipped in 0.5.0. Phase 4 was cut at depth easy: the agent
  took the reversible decisions below as assumptions, and the maintainer accepted them.
- Sorting and filtering the board are a view: they change nothing in Jig and keep nothing but the
  page's address. The queue's order stays the default, being the order agents follow. Rejected: a sort
  written to the queue — the order is a person's decision, a sort is a look at it. Rejected: a sort
  per column — the colleague asked for one for all. Rejected (maintainer, 2026-10-30, task
  `board-sort-filter`): a "needs me" filter, which the agent proposed — the board's first column,
  Needs you, is that already, read from a task's state; from Jig's attention items, as first written
  here, a ready task would sit there whenever `agent.git` is `none`, the reason feature-board gives.
- Settings are read and written only through `jig config`. The project's part, `.ai/config.yaml`, is
  committed and shared, so it is read-only until Jig can change it the way fapost-lab/jig#362 asks for
  a roadmap — committed on a branch of its own, never in the person's checkout; the person's part,
  `.ai/config.local.yaml`, is theirs alone and gitignored, and changes in place, as `jig-setup` does.
  Both are per clone, as Jig keeps them. A secret is never sent to the page. Rejected: Jig UI writing
  either file — RULES let it write nothing in a project.
- Knowledge reaches the page as written, as a task's documents do
  (adr-20261030-a-task-document-is-shown-as-written); the invariant naming what reaches `web/` gains
  knowledge documents in that item's task, by an ADR. A decision is Jig's command; Jig UI never edits
  a document's frontmatter.
- A knowledge decision is queued, not waited for (the maintainer, 2026-11-12: each decision held the
  page through a fetch, a commit, a push and a pull request, so deciding ten documents meant ten waits).
  The page sends its queue as one `jig knowledge decide`, so ten decisions are one fetch, one commit and
  one push; Jig refuses the whole call when any one decision is refused, so the page never has to work
  out which part landed. Rejected: one `accept|reject|reviewed` per decision, run side by side — Jig
  holds a lock on its own tree per clone, so they would still run one after another, each paying for
  its own fetch, commit and push.
- `jig` runs without the GitHub token variables of the environment Jig UI was started in. Jig puts a
  token in the environment before `github.account` and the accounts `gh` holds, so a token a direnv
  `.envrc` set in one project's folder decided the account for every connected project (the
  maintainer, 2026-11-12: `must be a collaborator` on a knowledge decision). Rejected: keeping them —
  Jig UI serves many projects, and the folder it was started in says nothing about any of them.
- The page brings the clone up to origin through Jig, and says how old what it shows is (the
  maintainer, 2026-11-12: fapost-lab/core#346 was merged, yet the page went on showing its decisions
  as waiting, then offered to decide the same four sources again; the maintainer wants the page to
  help, not to send them to a terminal). Jig's reads never touch the network, so whether a write has
  landed is as of the last fetch; one Jig command fetches and fast-forwards the base without moving
  the person's checkout, and refuses with a reason when that would touch their work. Rejected: Jig UI
  running `git fetch` or `git pull` itself — RULES let it write nothing in a project but through
  Jig; reads that fetch on their own — every page refresh would then reach the forge; running that command when the
  page opens, once in a while (the maintainer, 2026-11-13: the fetch goes through `gh`'s token in the macOS keychain,
  and a run nobody pressed could put up its dialog) — it runs only when the person presses Refresh.
- A task parked at the staging branch is not finished (Jig 0.45.0's staging flow; the maintainer, 2026-11-13: "a new
  Jig release, a new flow"). Its pull request into staging, once merged, read on a card as a task done, and the close's
  fallback offered to close it on that merge; landing on staging does not close a task, so the page reads `parked`
  before the pull request, offers a parked task no close, and takes one back for a fix with Jig's `resume`. Rejected: a
  column of its own for parked tasks — a parked task is a `ready` one with a reason, and a column only some projects
  have would change the board's grid for all of them; Land and Prepare for prod buttons — Jig offers `land` only at
  `agent.git: merge`, answers neither `task land` nor `task promote` as JSON with a revision, and leaves "prepare for
  prod" to a person through their agent, or to CI.
- Closing a task from the page was proposed by the agent for Phase 4 and found built already: a ready
  card's ✕ (task `close-ready-task`, adr-20261029-close-a-ready-task-from-the-board), which checks the
  revision by a read before Jig's `task set`. The item narrows to passing the revision to Jig once
  fapost-lab/jig#365 is released (maintainer, 2026-10-30).
- The project's name on its card opens its board, and what a person does rarely — Settings,
  Disconnect — moves into a ⋯ menu (the colleague, 2026-10-30, who left the exact place open "to
  play with"); the Board button stays, as the action people look for.
- Three more Phase 4 items came from the same colleague (2026-10-31): Find projects missed a project
  kept inside another; the list of projects needs an order; nothing said a newer Jig UI was out. The
  maintainer's answers: walk into repositories; the list always by name, A–Z; a notice with the
  command. Rejected: a switch between by name and "needs you" first, the agent's proposal — one order
  is enough for the list, and the card shown first already goes to what needs the person. Rejected:
  updating Jig UI from the page — the server would replace and restart itself, for what is one line
  in a terminal.
- Find projects walks into a repository too; the "never walks into a repository" of
  adr-20261029-finding-projects-shows-their-paths is amended in that item's task. Typing the outer
  project's folder did not help either: the walk stopped at its `.git`. A submodule stays passed
  over: telling its `.git` file from a worktree's means opening the file, which the walk does not.
- The notice of a newer Jig UI is Jig UI's first request of its own to the internet: npm's registry,
  for one public version number, at most once a day, carrying nothing about the person or their
  projects; offline or refused, the page says nothing. It gets an ADR in that item's task. A running
  Jig UI keeps running when `npx @fapost/jig-ui` is run again — it opens the page — so without the
  notice a person may stay on an old version without knowing.

## Open questions

The first three were raised in Jig's `contract-extensions` spec (fapost-lab/jig#242) and are
answered by Jig 0.29.0 and 0.31.0 as noted; they stay here until this spec's next session moves
them to Decisions.

- Answered (Jig 0.29.0: a `--json` read never touches the network; housekeeping caches pull
  request and CI state with `fetched_at`). For Jig's `contract-extensions`: does reading Jig's JSON stay offline, with pull request and CI
  state refreshed by housekeeping, so a rescan never calls the network? Decides the rescan
  interval and whether the board can show remote state live.
- Answered (Jig 0.29.0: every `--json` envelope carries the clone `revision`; Jig 0.31.0: every
  queue write checks it). For Jig's `contract-extensions`: a revision per project in every read, which the SSE signal and
  every write carry. Without it the UI has no stale-write guard of its own.
- Answered (Jig 0.31.0: `jig queue move <ref> --before|--after <ref> | --top | --bottom` moves
  one item and respaces a level inside the same write only when no gap is left). For Jig's
  `contract-extensions`: a reorder is one command that moves one item (sparse position),
  never a renumbering the UI issues as several commands.
- For Jig, asked in fapost-lab/jig#362 (2026-10-30): roadmap writes — add an item, move it, file
  its task — with a revision and an item handle, committed on the spec's branch without moving the
  checkout. The roadmap item on editing a roadmap from the page waits for the commands Jig ships,
  and is shaped by them.
- For Jig, asked 2026-10-30, each shaping a Phase 4 item: settings as JSON — every key with its value,
  where it comes from, its allowed values and a description, and `config set` refusals as codes
  (fapost-lab/jig#363); knowledge proposals and changed linked sources as JSON, and a decision
  committed on a branch of its own without moving the checkout (fapost-lab/jig#364); closing a
  task with `--revision <n> --json` and its refusals as codes, as `jig task resume` has
  (fapost-lab/jig#365).

- Raised by Jig's maintainer (2026-10-25): a person with many projects does not follow each Jig
  upgrade by hand. Should the workspace show which projects run an older Jig than the machine's,
  and offer the upgrade — run through `jig upgrade --json`, or handed to an agent as a request to
  copy, since running agents from the UI is a non-goal? Jig's side is filed as three tasks in
  fapost-lab/jig: `status-json-upgrade-available` (the attention item), `upgrade-json` (the
  command's result as JSON) and `agent-runs-the-upgrade` (the agent's path, including the steps a
  release asks for by hand). The two roadmap items in Phase 3 wait for them. Open for this
  spec's maintainer: whether a batch "upgrade every marked project" belongs in the first form,
  and whether an upgrade that stopped is shown as attention or only in the result.

- Raised 2026-12-14: what Jig UI would need from `jig serve`, a local server over Jig's core with a
  stream of what changed, which Jig has set aside until after 1.0. It could take the place of watching
  `.ai/` and running four reads per change; worth saying before Jig designs it.

- For Jig, raised 2026-12-09: whether `.ai/scripts/VERSION` is promised to programs. Jig UI could
  then read a project's version without running Jig, at connect and in Find projects.

## Assumptions left untested

- That a file watcher over many repositories, and a `jig` run per change, stay cheap in one
  process — measured by the live updates item, with several agents in several projects.
- That a derived column is enough and no stored board column is ever needed — tested by use.
- That Git Bash on Windows can unpack Node.js's `.zip` (its `unzip`, or Windows' own `tar.exe`),
  and that a `jig-ui` in `~/bin` is on the PATH of Git Bash and of an agent's shell — checked by
  the installation item, on a Windows machine without Node.js.
- That a P0 under a P3 in Backlog asked for a sort by priority, not for a queue that orders itself by
  priority — tested by the colleague using the sort.
- That the colleague's project inside another is a clone of its own, with a `.git` folder, not a
  submodule: the item finds the first and passes over the second — checked by the colleague with
  Find projects once it ships.
- That a check once a day is soon enough to learn of a release — tested by use.
- That Jig 1.0 answers every JSON shape Jig UI pins in `server/jig/fixtures/` exactly as 0.51.2 did.
  Seven reads were compared in real projects (above); the rest rests on Jig's own tests. Jig UI's
  contract tests run against a 1.0 build, or the first project upgraded to 1.0, would show it.
