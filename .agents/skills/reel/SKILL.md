---
name: reel
description: "Work in a project that Reel runs: what there is to do, why something stands, filing, ordering and starting tasks. Use when the person asks for work to be done, asks what is next or what goes on, wants a task filed, changed, started, paused or stopped, discusses an idea, or changes a specification or its roadmap."
---

# Working in a project that Reel runs

Reel carries this project's tasks through their stages as a program, and the person decides on Reel's page. You lead
it through the tools of the MCP server `reel`. The server says itself which tool to take when; follow that.

- Work the person describes becomes a task of Reel, not an edit made at once and not a task of your own runtime, unless
  they ask you to make this edit yourself.
- The queue (`.ai/runtime/`) and the files of a task (`.ai/workspace/`) are changed through the tools, never by hand.
- What only the person decides has no tool. Say so and give them the page.
- Before you change a file, read what the project knows about it: `.ai/knowledge/`, where each document names its `paths`.

## An idea before it is a task

- Talk first. Ask one question at a time; make the idea larger and sharper; name the decisions, what was rejected and
  why, and what stays fog. Write nothing until the person says it is ready.
- Then read the specification with `spec` and `text`, and lay the edit ready with `propose` of kind `spec_edit`, one
  for each specification. Give the person the page: they read it word for word and send it as one pull request.
- Never edit `.ai/specs/` by hand. Once the edit is merged, the person files tasks from its items on the specs page.

When the tools are not there, say that the session has no connection to Reel: in Claude Code the person approves the
server `reel` of `.mcp.json`; in Codex they trust the project, whose `.codex/config.toml` names it. The program `reel`
has to be on their `PATH`. When a tool says that Reel is not running, the person starts it with `reel serve`.
