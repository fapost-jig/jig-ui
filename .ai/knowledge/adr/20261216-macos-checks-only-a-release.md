---
id: adr-20261216-macos-checks-only-a-release
type: adr
status: accepted
date: 2026-12-16
domains: []
paths:
  - .github/workflows/ci.yml
  - .github/workflows/installer.yml
  - .github/workflows/release.yml
  - RELEASING.md
supersedes: adr-20261216-ci-runs-without-macos
summary: macOS runs only in a release run (check before publish and the installer); pull requests and other merges run on Linux and Windows; release.yml decides what it publishes in a job before check
reviewed_at: 2026-12-16
---
# macOS checks only a release: pull requests and other merges run on Linux and Windows

## Context

`ci.yml` and `installer.yml` ran a matrix of `ubuntu-latest`, `macos-latest` and `windows-latest` on
every pull request, and `release.yml` ran `ci.yml` before every publish — and every merge to `main`
publishes, a `next` build if not a release. On 2026-12-16 the maintainer first had macOS taken out of
every workflow (adr-20261216-ci-runs-without-macos), then, the same day, decided that a release must
still be checked on a Mac: the macOS job should not run on every pull request and merge, only for a
release. This decision supersedes that one.

`release.yml` decided what a push publishes inside its Publish step, after `check` had already run,
so the matrix could not depend on it.

Platform code takes the platform as a parameter (`open-browser.ts`, `configDir`, `scan.ts`, the Jig
client's environment), so its `darwin` branches are tested on every runner, and `install.test.ts`
picks the `darwin-*` Node.js archive with a stand-in `uname` on Linux.

## Decision

- `release.yml` decides what a push publishes in a job of its own, `decide`, before anything else
  runs: the version, the npm dist-tag, and whether it is a release (a stable version a merge set or a
  `v*` tag named). Publish takes its outputs and decides nothing.
- `ci.yml` takes a `macos` input; `release.yml` sets it for a release only. Pull requests and the
  other merges to `main` run on `ubuntu-latest` and `windows-latest`.
- `installer.yml` adds `macos-latest` when it is given the released `version`, which only a release
  gives it; a change to `install.sh` checks it on Linux and Windows.
- So a stable release is published only after typecheck, tests and build pass on Linux, macOS and
  Windows, and `install.sh` runs on all three before its GitHub Release is made.

## Alternatives

- No macOS anywhere (adr-20261216-ci-runs-without-macos, shipped the same day): rejected by the
  maintainer; a release must be checked on a Mac.
- macOS on every pull request and merge, as before: rejected; that is the job this decision removes.
- Compute only a release flag before `check` and leave the rest of the decision in Publish: two copies
  of one rule drift apart. Rejected.

## Consequences

- A macOS-only regression is found by the release run, not by its pull request: the release stops
  before npm. Re-running that run tests the same commit and fails again, and the fix's merge does not
  change `version`, so it publishes a `next` build. The release is made by a `v<version>` tag pushed by
  hand on the fix's merge commit, which runs the release, macOS included, on that commit.
- `next` builds reach npm with no macOS check, and a prerelease tag (`v0.2.0-rc.1`) is no release, so
  it runs without macOS too.
- A change to `install.sh` is checked on a Mac only by the next release's installer job, besides the
  stubbed `install.test.ts`.
- The rule of what a push publishes lives in `decide`; a change to it is made there, once.
