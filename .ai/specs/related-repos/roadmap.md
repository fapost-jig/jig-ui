# Roadmap — Related repositories in Jig UI

Destination: related projects are a group with one board in Jig UI, a tracker issue worked in
several of them is one card with its parts, and the parts reach production from that card.

## Phase 1 — See related work together

Goal: Jig UI shows the tasks of related projects on one board and joins the parts of one tracker
issue into one card. Done when: `sr-console` and `sr-warehouse` are proposed as a group with no
setup, `SRD-2743` is one card with two parts, and both parts reach production from that card.

- [ ] project-groups — groups of connected projects: proposed from shared tracker issue numbers, taken from a folder of links to Jig projects, or assembled by hand; a repository known by its normalised address, two clones of one repository flagged
- [ ] group-board — a group's board: every task of its projects in one set of columns, each card marked with its project, from the task lists Jig UI already reads (after: project-groups — the board is a group's)
- [ ] issue-cards — one card per tracker issue within a group: its parts with their tasks, stage, pull request and status, "parts known: N", the column of its least advanced part; an identical-id join switched on per group; a project whose Jig gives no issue named with the reason (after: group-board — cards live on it)
- [ ] promote-parts — "prepare for prod" from a card, per part and for all parts in an order the person sees and can change, stopping at the first failure with a result per part; the one highlight, "one part ready for production and another not" (after: issue-cards — it acts on a card's parts)

## Phase 2 — Groups from Jig's neighbours

Goal: groups follow from the `related` line Jig adds in the main spec's Phase 2. Done when: Jig and
Jig UI are one group with no setup on a fresh machine.

- [ ] groups-from-related — Jig UI forms groups from `related`, matching addresses with connected projects' `origin`, and offers to connect a neighbour that is missing (after: project-groups — the groups it adds to; Jig's `related-config` — the line it reads)

## Waves

1. project-groups
2. group-board
3. issue-cards
4. promote-parts; groups-from-related

<!--
Rules (jig-idea §8):
- An item is a finished slice that makes the product noticeably better, never a layer.
- A dependency without a one-line reason is not a dependency.
- A `task-id` appears when the item's task is filed; `[x]` is set when that task is closed.
- `fog:` items are not split or sized; they become real items once the fog lifts.
- No dates, no point estimates: order is the priority.
- `jig spec list` counts checkbox lines only: `[x]` done, a leading backticked task id
  followed by a dash (`—` or `-`) filed, a leading `fog:` fog. Keep waves as a numbered list.
- A wave entry names an item by its title (the text before its first ` — `) or its task id,
  entries separated by `;` — `jig spec plan` reports an entry that names no item or several.
-->
