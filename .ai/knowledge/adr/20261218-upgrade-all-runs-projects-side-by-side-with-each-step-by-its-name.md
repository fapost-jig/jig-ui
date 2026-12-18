---
id: adr-20261218-upgrade-all-runs-projects-side-by-side-with-each-step-by-its-name
type: adr
status: accepted
date: 2026-12-18
domains: []
paths:
  - server/source/local.ts
  - server/source/project-source.ts
  - web/lib/upgrade.ts
  - web/components/ProjectMark.vue
  - web/views/WorkspaceView.vue
summary: Upgrade all upgrades up to 3 projects side by side (a constant) and is done when every run ended; each project's step (queued, upgrading, PR, merged, needs you, failed, done) shows as a chip beside its name in the list; amends adr-20261029 (one at a time, side-by-side rejected)
reviewed_at: 2026-12-18
---
# Upgrade all runs projects side by side, and each project's step shows beside its name

## Context

adr-20261029-upgrade-all-and-self-update-from-the-page made Upgrade all upgrade the projects one at a time, and rejected
"upgrades side by side": each `jig upgrade` may wait minutes for CI, but several at once "compete for the person's
credentials prompts and make a failure hard to follow". Both reasons weakened. A run mostly waits for CI in its own
repository, so with five or six projects the one-at-a-time run took as many CI waits. Jig does not forbid it: `jig upgrade`
(1.3.0) takes the lock of its own clone only and lets go of it before it waits for CI; the one thing shared by the machine,
`jig self-update`, already runs first and alone. Jig UI already holds an upgrade per project (`entry.upgrade`), so two upgrades
started from two cards could run at once, and stopping Jig UI already stops every run.

The second reason was real in another place: the result of a project's run lay on the server until its card was opened,
and the list showed nothing of it, so a person who started Upgrade all learned which project waited for a merge or had
failed only by opening each card. Decided with the maintainer at the design gate, 2026-12-18 (task
`upgrade-all-side-by-side`).

## Decision

- **Projects are upgraded side by side, at most 3 at once.** After the self-update, which is unchanged and still stops
  everything when it fails, Upgrade all runs the projects as a pool: when a run ends, the next project in the order they
  were connected takes its place. `UPGRADE_ALL_AT_ONCE = 3` is a constant in `server/source/local.ts`, not a setting. Each
  project is still picked inside `oneAtATime`, with disconnects, exactly as before: one disconnected meanwhile is never
  upgraded, one marked running cannot be disconnected.
- **Upgrade all is `done` only when every run it started has ended.** One run that throws ends only itself; the others go
  on, and the 409 guards stay until the last ends.
- **The run's state says who is where.** `UpgradeAllRun` while running carries `current: string[]` (under way now) and
  `waiting: string[]` (waiting for a place, in the order connected); `upgraded` is in the order the runs ended. The `done`
  shape is unchanged. Every other rule of adr-20261029 stands: self-update first, `409 running` for another Upgrade all, a
  card's upgrade and a self-update meanwhile, no Upgrade all while a project upgrades, state in memory, the 30-minute limit
  of each run.
- **Each project's step shows beside its name, always.** `upgradeStep(project, machine)` in `web/lib/upgrade.ts` decides
  it from what the server already sends: queued, upgrading, PR (its pull request is open), merged (not brought here yet),
  needs you, failed, done, or none. `ProjectMark` shows it as one chip, an icon and a short word, with the whole sentence on
  hover and as its label, in the project list and in the header's dropdown. A step that waits for the person (PR, merged,
  needs you, failed) is in the `attention` tone, the others are quiet. The words of needs you, failed and done are
  `upgradeResult`'s, the card's own, so the list and the card never differ. The step shows for an upgrade started from a
  card too: it is the project's state, wherever it was started, and it goes the way the result does (Dismiss, or Check
  merge finishing the upgrade).
- **No new toast.** The toast of Upgrade all stays one, now saying who is upgrading, how many wait and how many are done,
  and at the end how many wait for the person, pointing at the marks. adr-20261126-every-press-reports-in-a-toast is not
  changed: a toast reports a press, the mark is the project's state, as the count of attention items is.

## Alternatives

- **Live steps inside a run (upgrade, pull request, CI, merge).** Needs events from Jig; Jig prints JSON only at the end and
  its stderr is human text, which only `server/jig/` may read, and then only in a shape checked by a schema. A run is one
  step, "upgrading". Out of this project's reach.
- **No limit on how many run at once.** On the first run on a machine each may raise a Keychain dialog for `gh` or git
  (adr-20261216-forge-facts-are-asked-on-a-timer-while-the-page-is-open has the same worry for the forge), and the machine runs as many copies of Jig and git
  as there are projects. A limit is cheap and removes both.
- **A setting for the limit.** One more thing to explain for a number nobody asked to change; a constant is changed in one
  place if 3 proves wrong.
- **A column or table of every project's steps for Upgrade all.** Another place to look; the project list is always in view,
  and the mark sits where the person already looks.
- **A strip of four dots (upgrade, PR, merge, here).** Says nothing without hover in a narrow list; a word does.
- **A toast for every project that needs the person.** That is the pulling it is meant to avoid.
- **Upgrade all checks the merge of the merged ones itself.** Not asked for; landing switches the branch in the person's
  checkout, which is a decision of its own.
- **Replacing adr-20261029 (`jig knowledge supersede`).** Most of it stands (self-update, 409, state in memory), so this
  amends it, as it amended adr-20261027-upgrading-a-project-runs-in-the-background.

## Consequences

- A five-project Upgrade all takes about two CI waits instead of five. The pull requests and merges the runs make are the
  same as before, only at the same time; a revert of this change leaves them as they are.
- The first run on a machine may raise up to three Keychain dialogs together.
- The workspace read changes shape (`current` is a list, `waiting` is new): the page and Jig UI's server of one version
  go together, as they always have.
- The list is where the person learns who waits for them; a result stays until its card's toast is dismissed, so the mark
  stays too.
