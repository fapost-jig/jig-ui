# Related repositories in Jig UI — groups of projects and one card per piece of work

Summary: Jig UI's part of Jig's `related-repos` spec: groups of related projects with one board, one
card per tracker issue whose parts live in several projects, and "prepare for prod" for all of a
card's parts. The decisions, the stress test and the whole roadmap live in Jig's spec; this one
holds the Jig UI items, so that they are filed and checked here.

Depth: normal — set by the main spec.

Main spec: `../../bpai/.ai/specs/related-repos/` (fapost-lab/jig, `.ai/specs/related-repos/`).
Read every file of it before working on an item here; this file repeats only what Jig UI builds.

## Idea

The owner, 2026-12-18, in the Jig repository: see in the UI all tasks of all related projects, and
when a task affects several projects, have one card that shows which projects are touched. The
owner's own words are in the main spec.

## Goal and problem

- Who is worse off without this, and how: see the main spec. In short: half of the owner's ShipRelay
  tracker issues are worked in two repositories, and Jig UI shows them as unrelated cards on two
  boards.
- What is true when the work is done: related projects are a group with one board, a tracker issue
  worked in several of them is one card with its parts, and its parts reach production from that
  card in an order the person sees.

## Scope and non-goals

- In scope: the Jig UI items of the main roadmap — `project-groups`, `group-board`, `issue-cards`,
  `promote-parts`, `groups-from-related`.
- Not doing: anything in Jig itself (the main spec's Jig items); groups on the team server
  (`team-board`), beyond keeping a group a set of repository addresses so that it can take them.

## Decisions

The main spec decides; the ones Jig UI builds, in brief:

- A group is a set of repository addresses, normalised to `host/owner/repo`, never paths; two
  connected clones of one repository are flagged.
- A group is proposed when connected projects share tracker issue numbers (about three or more, not
  a shared prefix), taken from a folder of links to Jig projects, or assembled by hand; a proposal is
  never applied by itself.
- The join key is the tracker issue within a group; several tasks of one project with that issue are
  one part with sub-tasks; joining by an identical task id is switched on per group and counts open
  tasks only.
- A card says how many parts it knows and stands in the column of its least advanced part; it never
  claims to be complete.
- "Prepare for prod" per part, and for all parts in an order the person sees and can change,
  stopping at the first failure with a result per part; nothing is rolled back.
- One highlight: one part is ready for production and another is not. Stages are not compared.
- A project whose Jig gives no `issue` is named with the reason.
- The group board reads only what Jig UI already reads: each project's task list.
- One epic, `epic/related-repos` here, finished on the same day as Jig's.

## Open questions

- Where Jig UI keeps the groups assembled by hand, so that the team server can take them as they
  are.
- The threshold of shared issue numbers that proposes a group.

## Set aside

- The cost of a whole tracker issue across its parts — spend moved to a separate product (the
  owner, 2026-12-18); the Spend page task was abandoned.

## Assumptions left untested

- Jig UI can read a connected project's `origin` itself, without a change in Jig — `project-groups`
  tests it.
