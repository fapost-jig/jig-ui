# Rules and Invariants

Normative requirements for this project. Rules say how work must be done; invariants say
what must always hold. Both are enforced in review and verification. Area-specific rules
are added as sections of this file.

## Invariants

- Jig UI never writes a file inside a connected project; every change is a `jig` command.
  (spec `jig-ui`; adr-20261014-jig-ui-is-an-optional-layer-over-jig. Checked in review: no file
  write outside the config directory.)
- Jig UI stores nothing but its project registry, interface settings, the access `token` (kept
  across starts, removed only by `jig-ui reset-token`) and the running instance's
  `instance.json` and `open.html`, in the user's config directory, written atomically — and the
  background instance's `server.log` there, its output, overwritten by each `jig-ui start`
  (task background-service). A
  preference of one browser — the theme, Board or List, a board's folded columns — is that browser's `localStorage`, not
  a file. (adr-20261014-local-server-access-guard,
  adr-20261017-browser-opens-through-a-redirect-file, adr-20261018-page-built-from-shadcn-vue-with-router-and-canvas. Checked in review.)
  The team server (`jig-ui team-server`) stores nothing but `team.db` in `JIG_UI_DATA`, created 0600
  in a folder it creates 0700: its App's credentials, the installations and the admin's decision on each,
  people by their forge id with their accounts' logins, the repositories of approved installations
  and who may write to each, and sessions by the SHA-256 of their id. It keeps no person's forge
  token, and never `temp_clone_token`, which its response schemas drop.
  (adr-20261117-a-team-server-keeps-a-reflection-of-its-own,
  adr-20261117-the-team-server-signs-people-in-through-its-own-public-github-app. Checked by
  `server/team/app.test.ts`, which reads the database file, by `poll.test.ts` and in review.)
- A board column is computed from Jig's state on every read and never stored.
  (adr-20261014-board-columns-are-derived-from-jig-state. Checked in review.)
- Only `server/jig/` runs `jig` or knows the shape of its output.
  (convention-jig-client. Checked in review: nothing outside `server/jig/` spawns `jig` or names
  Jig's fields; the only other `child_process` uses are `server/open-browser.ts` starting the
  system browser opener, `server/service.ts` starting the CLI itself detached as `serve`, `git rev-parse` and `git worktree list` in `server/source/` telling a main
  checkout from a worktree and finding a worktree's main checkout, and `git --exec-path` in `server/jig/` finding Git's bash on Windows.)
- `install.sh` writes only Jig UI's Node.js folder and its own `jig-ui` command, never over a
  command it did not write, and installs Node.js only after its SHA-256 sum matched nodejs.org's; it
  edits no shell profile and no system setting. (spec `jig-ui`, task `install-without-node`. Checked
  by `server/install.test.ts` and the Installer workflow — on Linux and Windows for a change to the
  script, on macOS too before a release carries it (adr-20261216-macos-checks-only-a-release).)
- The running Jig UI makes one request of its own to the internet: npm's dist-tags of
  `@fapost/jig-ui`, at most once a day, none while `NO_UPDATE_NOTIFIER` is set, carrying nothing
  about the person or their projects; `createApp` asks only when `main.ts` gives it the check, and
  `GET /api/instance`, the CLI's check that an instance is up, never waits on it.
  (adr-20261031-jig-ui-asks-npm-for-a-newer-release. Checked by `server/release.test.ts`; in review:
  no other `fetch` or outbound request in `server/` outside `server/team/`.) The team server asks
  only GitHub: its API as the App, as its installations and, at sign-in, as the person, and OAuth's token exchange, all in
  `server/team/github.ts`. (adr-20261117-the-team-server-signs-people-in-through-its-own-public-github-app.
  Checked in review: no other `fetch` in `server/team/`.) A Jig run may ask the network itself — a fetch, a push,
  the forge — and `jig version --json`, which the header reads, asks Jig's origin for its newest release at most
  every 6 hours: that request is Jig's, not Jig UI's (adr-20261118-the-header-shows-the-machines-jig).
- The API and the page name connected projects by id; no path reaches `web/` but Find projects'
  answer — the folder it looked through and what it found there, under the folder the person named,
  with `~` for the home folder —, a task's documents, whose content is shown as its authors wrote it,
  a spec's summary and documents, shown the same way,
  and the knowledge waiting for a decision: its documents' paths relative to the project, a linked
  file's diff as Jig gives it, and a proposed document's text with the file a stub links.
  (adr-20261014-project-source-port-keeps-hosting-open, adr-20261029-finding-projects-shows-their-paths,
  adr-20261030-a-task-document-is-shown-as-written, adr-20261106-knowledge-decisions-from-the-page,
  adr-20261109-knowledge-text-and-drop-from-jig-0-41, adr-20261125-a-specs-documents-are-shown-as-written.
  Checked by tests on the API responses.)
- `v-html` takes only what `rendered()` in `web/lib/markdown.ts` gives: Markdown, its raw HTML shown
  as text, cleaned by DOMPurify.
  (adr-20261030-a-task-document-is-shown-as-written, adr-20261109-knowledge-text-and-drop-from-jig-0-41. Checked in review;
  `web/lib/markdown.test.ts` pins that every rendering goes through DOMPurify.)
- The local server binds 127.0.0.1 unless a guard other than the local token is in place, refuses a
  foreign `Host` or `Origin`, and refuses every API call without the token. The team server binds
  `JIG_UI_HOST` (`0.0.0.0` by default) behind its own guard: it refuses a `Host` not the public
  address's and an `Origin` not its origin, and a write that names none but GitHub's webhook, which
  is held to its signature; every `/api/team/*` call needs a session but the state and the setup,
  which needs the code and then the setup's cookie. (adr-20261117-the-team-server-signs-people-in-through-its-own-public-github-app.
  Checked by `server/team/app.test.ts`.)
- `jig-ui stop` never signals a pid read from `instance.json` on its own word: it asks the instance
  over `POST /api/instance/stop` with the token, and sends SIGTERM only to an older instance that
  answered the probe with its token and has no such route. A file whose port refuses is removed
  with no signal; one whose port stays silent is left alone, as the instance may only be busy.
  (task background-service. Checked by tests in `server/service.test.ts`.)
  (adr-20261014-local-server-access-guard. Checked by tests.)

## Rules

- Each JSON shape Jig exposes has a contract test over fixtures, and the package declares the
  minimum Jig version it reads. (spec `jig-ui`, stack.md. Checked by `jig verify`.)
- `jig` is spawned without a shell: with `spawn` leading a process group of its own, so that stopping Jig UI stops
  the whole run (task `stop-ends-upgrade`); on Windows with `execFile` through Git's bash.
  (adr-20261014-stack-vue-hono-sse-on-node. Checked in review.)
- A Jig run gets Jig UI's environment without `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and
  `GITHUB_ENTERPRISE_TOKEN`, so Jig asks GitHub as each clone's own account, never as a token of the shell Jig UI was
  started from. (spec `jig-ui`, the maintainer 2026-11-12; convention-jig-client. Checked by a test in
  `server/jig/client.test.ts`.)
- The published package has no native runtime dependencies and carries the page already built;
  development tools (the TypeScript compiler, Vitest's bundler) may be native.
  (adr-20261014-stack-vue-hono-sse-on-node. Checked in review of `package.json` `dependencies`.)
- The package is published only by `.github/workflows/release.yml`, through npm trusted
  publishing: never with a token, never from a machine, except the one-time bootstrap in
  `RELEASING.md`. The job holding `id-token: write` installs no dependencies; publishing waits for
  the CI matrix — Linux and Windows for every publish, macOS too for a release, and only for a release
  (the maintainer, 2026-12-16); a tag publishes only a commit on `main`.
  (spec `jig-ui`, Phase 0; adr-20261216-macos-checks-only-a-release. Checked in review of `.github/workflows/`.)
- Every action in `.github/workflows/` is pinned to a full commit SHA with its version in a
  comment; Dependabot proposes updates. (spec `jig-ui`, Phase 0. Checked in review.)
- Code passes `npm run lint` — ESLint for correctness and the layout Prettier leaves open, Prettier for the rest of the layout
  (convention-code-style. Checked by CI and a full `jig verify`.)
- Work that changes what a user sees or does updates the pages in `docs/` it affects and adds a
  line under **Unreleased** in `docs/changelog.mdx`. (spec `jig-ui`, roadmap. Checked in review.)
- A release is not cut until `docs/` describes what its tag ships: the version pull request turns
  **Unreleased** into the version and date and reads every page against the release, as
  `RELEASING.md` lists. `docs/` is the public documentation, and a user reads it before trying
  what a release says it does. (The maintainer, 2026-10-22. Checked in review of the version pull
  request.)
- A release's level follows the compatibility promise of 1.0: a change that drops a command or option `jig-ui --help`
  lists, or changes one or `install.sh` incompatibly, is a major version; a release that raises the minimum Jig is a minor
  one and says so in its changelog's `### Upgrade` block; `jig-ui team-server` is experimental and outside the promise. (adr-20261218-jig-ui-1-0-what-a-major-version-means. The maintainer, 2026-12-18. Checked in review of the
  version pull request.)
- Every page in `docs/` compiles as MDX: Mintlify deploys `docs/` from `main` and, when a page
  does not parse, keeps the old site with no failing check of ours, which left 0.4.0 off the site.
  A literal `<word>` outside code is written `&lt;word&gt;`. (The maintainer, 2026-10-29. Checked by
  `server/docs.test.ts` in `npm test`.)
