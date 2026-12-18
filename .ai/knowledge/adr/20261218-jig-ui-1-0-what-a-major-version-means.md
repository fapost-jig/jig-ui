---
id: adr-20261218-jig-ui-1-0-what-a-major-version-means
type: adr
status: accepted
date: 2026-12-18
domains: []
paths:
  - package.json
  - docs/changelog.mdx
  - docs/installation.mdx
  - RELEASING.md
  - install.sh
  - server/args.ts
  - server/main.ts
  - server/jig/client.ts
summary: 1.0 promises the CLI's commands and options and install.sh within 1.x; a newer minimum Jig is a minor release named in the changelog's Upgrade block; team-server is experimental and outside the promise
---
# Jig UI 1.0: what a major version means

## Context

Through 0.x Jig UI raised the minimum Jig a project needs often: 0.9.0 raised it to 0.48.0, while Jig itself is at 1.3.0.
People run Jig UI from `latest` as a stable tool, and the local page already does what its spec set out to do. On 2026-12-18
the maintainer decided that this release is 1.0.0, and what the number promises. Only a version pull request changes
`version` (`RELEASING.md`); this decision says what level it sets.

## Decision

- **1.0.0 is a compatibility promise.** Within 1.x the commands and options `jig-ui --help` lists (`npx @fapost/jig-ui` alike)
  and the one-line installer (`install.sh`) keep working as before. A change that breaks one of them is a new major version.
  It is not a semver promise in full: a newer minimum Jig, below, is a minor release though it leaves projects on the older
  Jig unread until `jig upgrade`.
- **A newer minimum Jig is a minor release.** A release that raises the Jig version a project needs (`MIN_JIG_VERSION`)
  is a minor one, and its entry in `docs/changelog.mdx` says so in its `### Upgrade` block, with what to run: `jig upgrade`
  in the project.
- **`jig-ui team-server` is experimental.** It is outside the 1.x promise and may change in any release; its `--help` line
  and `docs/installation.mdx` say so.

## Alternatives

- Every raise of the minimum Jig is a major version: Jig UI would go to 2.0, 3.0 with each Jig contract it starts reading,
  and a major would stop meaning "your workflow breaks". Rejected.
- Stay on 0.x until the team board is done: the local page already does what its spec set out to do, and people run it as
  stable from `latest`; a 0.x number would say the opposite. Rejected.

## Consequences

- A reviewer of a version pull request checks its level against this decision: a patch or minor that drops a CLI command
  or option, or changes `install.sh` incompatibly, is wrong, and needs 2.0.
- A release that raises the minimum Jig must carry an `### Upgrade` block in the changelog; one without it is incomplete.
- The team server can change under 1.x without a major version, until a later decision brings it into the promise.
