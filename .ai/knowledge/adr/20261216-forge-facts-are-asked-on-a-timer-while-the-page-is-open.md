---
id: adr-20261216-forge-facts-are-asked-on-a-timer-while-the-page-is-open
type: adr
status: accepted
date: 2026-12-16
domains: []
paths:
  - server/source/local.ts
  - server/jig/client.ts
  - web/components/ProjectCard.vue
summary: Jig UI runs jig refresh --forge every 3 minutes per project while the page is open, only for a project on Jig 1.1.0+ with a task whose pull request is not over; quiet on failure; the stale note goes only while asks answer written (amends adr-20261113 and adr-20261110)
reviewed_at: 2026-12-16
---
# Pull request facts are asked of the forge on a timer while the page is open and a task has an open pull request

## Context

The board shows a task's pull request — CI, mergeability, review, merged — from Jig's forge cache, which until Jig 1.1.0
only `jig housekeeping` wrote. Housekeeping cannot run on a timer: it deletes branches and archives tasks. So a card
showed a pull request as it was at the last housekeeping run, and the person ran Housekeeping to see CI turn green or a
merge land (task `board-live-pr-facts`, filed 2026-12-15). Jig 1.1.0 adds `jig refresh --forge --json`: it reads the
forge's pull requests and the checks and review of the open ones (two calls on GitHub whatever the number of tasks),
rewrites only the forge cache, fetches nothing, moves nothing, and raises the clone's revision only when a fact changed
(Jig's adr-20261216-forge-facts-are-refreshed-without-housekeeping).

adr-20261113-refresh-brings-the-clone-up-from-the-card decided that Jig UI never runs a refresh on its own, "not when the
page opens, and not on a timer": the run reaches origin through `gh`, whose token is in the macOS keychain, and a run
nobody pressed could put up a keychain dialog. `jig refresh --forge` asks the forge through the same `gh`. Asked about
the conflict at the review, the maintainer chose the timer (2026-12-16).

## Decision

- **While the page follows the projects** (between the stream's `start` and `stop` in `server/source/local.ts`), Jig UI
  runs `jig refresh --forge --json` (`refreshForge` in `server/jig/client.ts`) in a project once its last ask is older than
  `forgeEveryMs`, 3 minutes. The time of the last ask is the project's and outlives a reconnect, so a tab shown again or
  a reload neither skips the ask nor repeats it early.
- **Only where it can tell something**: a ready project on Jig 1.1.0 or later (`FORGE_REFRESH_JIG_VERSION`), with no upgrade
  running, and a live task whose pull request (or promotion) is not known merged or closed — its state unknown included —
  or whose ship waits for CI (`shipping`) (`forgeFactsWanted`). Without one, the forge is not asked.
- **Projects one at a time**, each ask waiting for the project's reads and writes and counted among its writes, so an
  upgrade or a landing waits for it as for any other Jig run in that checkout.
- **Nothing is read back by hand.** A changed fact raises the clone's revision under `.ai/runtime/revision/`, which the
  project's watcher turns into a read and the page's stream into a new board; an ask that changed nothing wakes nobody.
- **A failed ask is quiet**: `unavailable`, `none`, a refusal or a timeout leave the last cache, and the next interval asks
  again. The card's note that pull request facts may be out of date until Housekeeping runs is left out only while the
  last ask answered `written` recently (`forgeLive`); otherwise it shows as before.
- `jig refresh` without `--forge` — the fetch and fast-forward — stays only on the press of **Refresh**, as
  adr-20261113 decided. This amends that ADR only for the forge-only ask.

## Alternatives

- **Only when pressed** — a "Refresh pull requests" button on the card, as adr-20261113 keeps the fetch. Rejected by the
  maintainer: the task asks for facts that appear without the person doing anything.
- **Housekeeping on a timer** — deletes branches and archives tasks.
- **Ask every project always** — forge calls for projects with nothing open; the task asks not to.
- **Read the project after each ask** — the revision already wakes the board when a fact changed, and only then.
- **The page asking** — only `server/jig/` runs Jig (RULES).

## Consequences

- An ask nobody pressed may put up the macOS keychain dialog for `gh`, as adr-20261113 feared; once allowed, it does not
  come back. A project whose `gh` is not signed in answers `unavailable` every time, quietly, and its card keeps the note.
- At most two forge calls per project with an open pull request every 3 minutes while a page is open; none when closed.
- A pull request opened by hand, which Jig's cache has no line for, does not start the asks; the card's note says the
  facts may be out of date, and Housekeeping or a ship brings it in.
- The team server does not ask: its poll (`server/team/poll.ts`) reads the GitHub App's installations and writers, not
  tasks' pull requests.
- Undo: revert the change; nothing is stored, and Jig's cache stays as Jig wrote it.
