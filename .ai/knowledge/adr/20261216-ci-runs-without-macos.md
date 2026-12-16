---
id: adr-20261216-ci-runs-without-macos
type: adr
status: superseded
date: 2026-12-16
domains: []
paths:
  - .github/workflows/ci.yml
  - .github/workflows/installer.yml
  - .github/workflows/release.yml
  - RELEASING.md
summary: CI and installer workflows run on Linux and Windows only; macOS is not checked before a publish, and what that leaves untested
reviewed_at: 2026-12-16
---
# CI and the release run on Linux and Windows only; no macOS machine checks a publish

## Context

`ci.yml` and `installer.yml` ran a matrix of `ubuntu-latest`, `macos-latest` and `windows-latest`,
and `release.yml` publishes only after `ci.yml` passes (RULES.md, from spec `jig-ui` Phase 0). The
maintainer decided on 2026-12-16 that CI uses no macOS machine. The repository is public, so the
macOS minutes cost nothing; the cost was the macOS job itself, which a release waited on (a release
run on 2026-12-16 failed with `check / macos-latest` cancelled).

Platform code takes the platform as a parameter (`open-browser.ts`, `configDir`, `scan.ts`, the Jig
client's environment), so its `darwin` branches are tested on every runner, and `install.test.ts`
picks the `darwin-*` Node.js archive with a stand-in `uname` on Linux.

## Decision

- `ci.yml` and `installer.yml` run on `ubuntu-latest` and `windows-latest`; no workflow in
  `.github/workflows/` runs on macOS.
- Publishing waits for that matrix. macOS is not checked before a publish, and `RELEASING.md` and
  `RULES.md` say so plainly rather than leaving the gap to be found.
- The maintainer's own `jig verify` on a Mac is the only macOS evidence; it holds no publish.

## Alternatives

- Keep macOS only in `installer.yml`, which runs when `install.sh` changes and before a stable
  release: it would keep a real run of the Darwin branch of `install.sh` for a few minutes per
  release. Rejected: the decision is no macOS machine at all.
- A hand run of `install.sh` on a Mac in the release checklist: on a Mac with Node.js 24 on PATH the
  script downloads nothing, so it would not exercise the Darwin branch without stripping PATH, a
  manual step on every release. Rejected.

## Consequences

- No longer run in CI, only by the stubbed `install.test.ts` or on a person's Mac: the Darwin branch
  of `install.sh` for real (the Rosetta check through `sysctl -n sysctl.proc_translated`, the
  `shasum -a 256` fallback, a real `darwin-*.tar.gz` from nodejs.org), the native recursive
  `fs.watch` (FSEvents) of convention-watcher, and BSD tools in the paths tests run for real.
- A macOS-only regression reaches the person who installs the release, unless the maintainer's
  `jig verify` on a Mac catches it first.
- CI and a release no longer wait on a macOS job.
- Adding macOS back is a change to both matrices, this decision superseded, and the RULES.md lines
  restored.
