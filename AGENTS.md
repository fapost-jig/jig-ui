# Agent instructions

This project uses Jig, a vendor-neutral agent SDLC framework. Project knowledge lives in
`.ai/knowledge/`; the development process is provided by `jig-*` skills backed by
deterministic scripts in `.ai/scripts/`.

<!-- reel:begin -->
<!-- Written by `reel attach` and taken away by `reel detach`. Your own rules belong outside the markers. -->

## This project is run by Reel

Reel, a program on the developer's Mac, takes tasks through their stages: analysis, code, review, checks, pull request.
Work with it through the tools of its MCP server `reel` (`.mcp.json`, `.codex/config.toml`); the skill `reel` says how.
The person decides on Reel's page.

- **Knowledge** is in `.ai/knowledge/` and outranks an agent's own memory. Read `GLOSSARY.md` for the project's words,
  `RULES.md` for what must hold, `ARCHITECTURE.md` for the boundaries, and in `adr/`, `conventions/`, `features/` and
  `domains/` the documents whose `paths` match the files you change. Never contradict an accepted decision in silence:
  propose a new one.
- **Specifications** are in `.ai/specs/`: plans, not knowledge.
- **Tasks and the queue** are in `.ai/workspace/` and `.ai/runtime/`, on one machine only. Change them through Reel's tools, not by hand.

<!-- reel:end -->

## Working rules

- Code explains what; knowledge explains why. Put intent, constraints, trade-offs and
  rejected alternatives into `.ai/knowledge/`, not into task notes.
- State here which natural language the project's **durable** artifacts are written in —
  knowledge documents, ADRs, code comments — if the project cares. This file is committed
  and every runtime reads it, so it is the one place where the answer is the same for
  every contributor.

  Two things are deliberately outside that answer. The language an agent *speaks* in a
  session is a personal preference: set it in your own runtime's local instruction file.
  And **task artifacts under `.ai/workspace/tasks/` follow the same personal preference**,
  not this rule — they are gitignored, they never leave the machine, and their reader is
  the person at the human gate. A design nobody else will read is worth writing in the
  language its reader thinks in.
- Task-specific notes belong in `.ai/workspace/tasks/<id>/` (gitignored). They never
  become repository documentation by themselves.
- Completion is proven by evidence: run `.ai/scripts/jig verify` before declaring done.
- Before finishing a task, decide what should survive it. Update `.ai/knowledge/`, or
  state `NO_DURABLE_KNOWLEDGE` — and record the decision in task state
  (`jig-consolidate`). Frontmatter is maintained by `jig knowledge new`,
  `jig knowledge paths add|remove` and `jig knowledge reviewed`, never by hand.
- Knowledge authority, highest first: human instruction, accepted ADR, architecture,
  rules and invariants, conventions, glossary, feature knowledge, task context.
  Escalate real conflicts to a human.
