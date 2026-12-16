---
id: adr-20261216-closes-are-queued-on-the-projects-card
type: adr
status: accepted
date: 2026-12-16
domains: []
paths:
  - web/lib/closes.ts
  - web/views/WorkspaceView.vue
  - web/components/ProjectCard.vue
  - web/components/AttentionItem.vue
  - web/components/WriteConfirm.vue
  - web/lib/projects.ts
summary: Closes of merged tasks are queued on the project's card and sent one Jig write each with the newer read's revision; Close all merged asks once; a refusal about one task lets the rest go on, any other stops and gives them back; Merge/Land wait (amends adr-20261029 and adr-20261022)
reviewed_at: 2026-12-16
---
# Closes of merged tasks are queued on the project's card, one Jig write each

## Context

On a project's card each "Merged: the task can be closed" item has **Close task**
(adr-20261029-close-a-ready-task-from-the-board). While one close ran, every other Close task waited:
the view held one write per project. In kernel four merged tasks waited at once, and the owner asked
to close several together (task `close-merged-together`, 2026-12-15). Every Jig write raises the
clone's revision, so a second close sent with the revision of the first read would be refused
`stale-revision`. Jig UI asks no change of Jig: Jig closes one task per `jig task set … status
consolidated`.

## Decision

- **A press queues its task at once** — "Close queued" with **Take back** in place of its button; the
  item whose write runs reads "Closing…"; every other Close task stays usable. The queue is `useCloses`
  (`web/lib/closes.ts`), one per project, held by the Projects page (`WorkspaceView.vue`) and ending
  with it: what waits is dropped, the write under way finishes.
- **One Jig write per task, one at a time**, each with the revision of the newer of the read after the
  previous close and the one shown (`newerRead`), as adr-20261114-knowledge-decisions-are-queued-on-the-page
  does for knowledge. This amends adr-20261022-writes-carry-the-revision-of-their-read only in which read
  that is for the second close and after; the first carries the card's.
- **Close all merged (N)** on the card when two or more items are closable and not already queued
  (`closeAllTasks`, `CLOSE_ALL_FROM`), asked once for all of them (`WriteConfirm` `close-all`).
- **Only a written answer counts as closed.** A refusal about the task alone — `not-closable`,
  `not-found`, or Jig's reasons (the pull request not merged, the knowledge decision not recorded) —
  is named and the queue goes on. Any other — `stale-revision`, `git-not-allowed`, an upgrade, a
  timeout, no answer, a project not ready — stops the queue and gives back every task still waiting:
  their buttons come back, nothing is lost silently (`refusesOnlyTask`).
- **One report per run**, a toast on the card: closed tasks, each refused task with its line, and how
  many were given back. All closed goes by itself; anything refused stays until closed
  (adr-20261126-every-press-reports-in-a-toast).
- **Merge and Land wait for the closes**: their buttons are off while the project's queue holds a task,
  and the queue starts no close while a merge or landing runs, starting again when it ends.

## Alternatives

- **One Jig write for several tasks** (as `jig knowledge decide`) — a change to Jig; Jig UI works with
  the Jig it is given.
- **Closes side by side** — Jig would refuse all but the first as `stale-revision`.
- **Retry a `stale-revision` with a fresh read** — Jig's check is there so a person acts on what they
  saw (adr-20261114).
- **Give back everything on any refusal**, as knowledge decisions do — a task whose pull request has
  not merged would hold back the three that have.
- **No question for Close all** — closing is final; one question for the set keeps adr-20261029's ask.

## Consequences

- N merged tasks close with one press and one question, or with presses in a row, and cost N writes.
- A write by someone else between two closes (an agent, Refresh, a knowledge decision) stops the
  queue as `stale-revision`; the given-back tasks are pressed again.
- A report of a run still under way when another project is shown appears when that project is shown again.
