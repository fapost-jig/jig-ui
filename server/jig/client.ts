import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const run = promisify(execFile);

/** The oldest Jig Jig UI reads and writes: every project's Jig is held to it, and a project below it is `unsupported`. */
export const MIN_JIG_VERSION = '0.48.0';

const SCRIPT = '.ai/scripts/jig';
/** A read's limit: 10 s ran out with several projects read at once, each four Jig runs (task `read-timeout`). */
const TIMEOUT_MS = 30_000;
/** A dry run compares every framework file; a real upgrade at `agent.git: merge` also waits for CI. */
const PLAN_TIMEOUT_MS = 60_000;
/** A roadmap write fetches before it commits, and may push and ask the forge for the pull request. */
const ROADMAP_TIMEOUT_MS = 60_000;
/** A knowledge decision fetches, may push and ask the forge, as a roadmap edit does. */
const KNOWLEDGE_TIMEOUT_MS = 60_000;
const UPGRADE_TIMEOUT_MS = 30 * 60_000;

/**
 * How many of the board's reads — `jig --version`, `status`, `task list`, `queue list`, `spec list` — run at once on this
 * machine. Every connected project is read at once, each with five runs: 13 projects made some 50 at a time, and a large
 * project's `task list` ran past its limit competing with the rest (task `read-concurrency`). A read waiting for a slot
 * has not started, so neither has its limit.
 */
export const READS_AT_ONCE = 4;
let readsRunning = 0;
const readsWaiting: (() => void)[] = [];

/** Runs `read` in one of the board's read slots, first come first served; a slot it frees goes straight to the next. */
async function inReadSlot<T>(read: () => Promise<T>): Promise<T> {
  if (readsRunning < READS_AT_ONCE) readsRunning++;
  else await new Promise<void>((go) => readsWaiting.push(go));
  try {
    return await read();
  } finally {
    const next = readsWaiting.shift();
    if (next) next();
    else readsRunning--;
  }
}

/** The directory whose changes may change what Jig reports: the main checkout's `.ai/`. */
export const watchDir = (root: string): string => join(root, '.ai');

/**
 * True for a path under `.ai/` (with `/` separators) that Jig writes while it only reads — its
 * records of what it is doing under `runtime/` — so a change there is no sign of a change, and
 * watching it would make every read trigger the next. `runtime/revision/` is where the clone's
 * revision rises on each Jig write, and stays a sign. Jig names no such path in its contract
 * (Jig 0.29.0, found by watching which files its reads touch).
 */
export const writtenByReads = (path: string): boolean =>
  (path === 'runtime' || path.startsWith('runtime/')) && !path.startsWith('runtime/revision');

let gitBash: Promise<string> | undefined;

/**
 * The bash that runs `.ai/scripts/jig`. On Windows it is Git's, found next to git itself
 * (`<git>/mingw64/libexec/git-core` → `<git>/bin/bash.exe`): a `bash` on PATH may be WSL's.
 */
async function bash(platform: NodeJS.Platform): Promise<string> {
  if (platform !== 'win32') return 'bash';
  // Asked once per process; a failed ask is forgotten, so the next run asks again.
  gitBash ??= run('git', ['--exec-path'], { timeout: TIMEOUT_MS }).then(
    ({ stdout }) => resolve(stdout.trim(), '..', '..', '..', 'bin', 'bash.exe'),
    (error: unknown) => {
      gitBash = undefined;
      throw error;
    },
  );
  return gitBash;
}

/** The variables through which a token, not the clone's account, would choose who Jig asks GitHub as. */
const TOKENS = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']);

/**
 * Jig UI's environment for a Jig run, without the GitHub token variables of the shell it was started from. Jig puts such
 * a token before `github.account` and the accounts `gh` holds, so a token a direnv `.envrc` set in the folder Jig UI
 * was started in chose the account for every connected project (the maintainer, 2026-11-12: `must be a collaborator` on
 * a knowledge decision). Windows names a variable in any case, so there `gh_token` is `GH_TOKEN`; elsewhere it is a
 * variable of its own, and reaches Jig.
 */
export const withoutTokens = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !TOKENS.has(platform === 'win32' ? name.toUpperCase() : name)));

/** A Jig run's standard output, as `ran` makes the run. */
async function jig(root: string, args: string[], platform: NodeJS.Platform, timeout = TIMEOUT_MS): Promise<string> {
  return (await ran(root, args, platform, timeout)).stdout;
}

/** What a Jig run printed, on each of its two streams. */
interface Ran {
  stdout: string;
  stderr: string;
}

/**
 * Runs the project's own Jig in its main checkout, without a shell, and answers what it printed on both streams: `jig`
 * keeps stdout, a command whose warnings matter on success reads both. Git bash on Windows parses its own command line:
 * it globs an argument Node left unquoted (a one-word goal `out*` became `out.json`), and with `MSYS=noglob` it reads
 * `\"` as a backslash and a quote instead (CI, task `file-backlog-task`). There the arguments go in the environment,
 * and a fixed script hands them to Jig, so nothing parses a person's text. The script sources Jig (which finds itself
 * by `BASH_SOURCE`) rather than `exec` it: Git bash's `exec` starts a second bash and waits for it, and every run took
 * half as long again (CI, task `conflict-display`).
 */
async function ran(root: string, args: string[], platform: NodeJS.Platform, timeout: number): Promise<Ran> {
  if (stopping) throw new Error('Jig UI is stopping');
  const argv = [SCRIPT, ...args];
  const env = withoutTokens(process.env, platform);
  // Elsewhere each run leads a process group of its own, so that stopping Jig UI can stop all of it (`stopJig`).
  const running =
    platform === 'win32'
      ? run(await bash(platform), ['-c', `. ${argv.map((_, i) => `"$JIG_UI_ARG_${i}"`).join(' ')}`], {
          cwd: root,
          timeout,
          // `execFile` stops at 1 MB, which `jig metrics` passes in a project with some hundreds of tasks behind it.
          maxBuffer: Infinity,
          env: { ...env, ...Object.fromEntries(argv.map((arg, i) => [`JIG_UI_ARG_${i}`, arg])) },
        })
      : leading(await bash(platform), argv, root, env, timeout);
  runs.set(running.child, running);
  try {
    return await running;
  } finally {
    runs.delete(running.child);
  }
}

/**
 * `execFile` for a run that leads a process group of its own — `execFile` does not hand `detached` on to `spawn` — so
 * that the whole run, not only its bash, can be signalled. Answers as `execFile` does: `stdout` once the run closes with
 * 0; otherwise an error carrying `stdout`, `stderr` and, past `timeout`, `killed`. Unlike `execFile`, its output has no
 * size limit. The group has no controlling terminal: a prompt on `/dev/tty` fails instead of waiting in Jig UI's.
 */
function leading(
  file: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeout: number,
): Promise<Ran> & { child: ChildProcess } {
  const child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let [stdout, stderr, killed] = ['', '', false];
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const answer = new Promise<Ran>((resolve, reject) => {
    const timer = setTimeout(() => {
      killed = true;
      signalGroup(child, 'SIGTERM');
    }, timeout);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(Object.assign(error, { stdout, stderr, killed }));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(`${file} ended with ${signal ?? code}`), { code, signal, stdout, stderr, killed }));
    });
  });
  return Object.assign(answer, { child });
}

/** Signals a run and all it started: its process group where it leads one (negative pid), else the run alone. */
function signalGroup(child: ChildProcess, name: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, name);
    else child.kill(name);
  } catch {
    // Already gone.
  }
}

/** Every Jig run under way. */
const runs = new Map<ChildProcess, Promise<unknown>>();

/** Jig UI is stopping: a run asked for meanwhile is refused, not started and left behind. */
let stopping = false;

/**
 * Stops every Jig run under way, as Ctrl+C in a terminal would: SIGINT to the run's whole process group — the script
 * and the git, `gh` or CI wait it started — then SIGKILL to what has not ended within `graceMs`. Jig UI calls it as it
 * stops, however it was stopped: an upgrade it started must not run on with nobody to read how it ended. `jig upgrade`
 * stopped this way leaves its branch, and the next one says what to do.
 */
export async function stopJig(graceMs = 5_000): Promise<void> {
  stopping = true;
  await Promise.all(
    [...runs].map(async ([child, ended]) => {
      const kill = setTimeout(() => signalGroup(child, 'SIGKILL'), graceMs);
      signalGroup(child, 'SIGINT');
      // Over once its answer is in — nothing it started holds its output — or a second after the SIGKILL: a process that
      // left the group (a daemon git or ssh started) may hold the output on, out of any signal's reach.
      let deadline: NodeJS.Timeout | undefined;
      await Promise.race([ended.catch(() => undefined), new Promise((done) => (deadline = setTimeout(done, graceMs + 1_000)))]);
      clearTimeout(kill);
      clearTimeout(deadline);
    }),
  );
}

/** The checkout has a Jig of its own to run. */
export const hasJig = (root: string): boolean => existsSync(join(root, SCRIPT));

/**
 * The project's Jig version, `undefined` when the checkout has no Jig. Throws when Jig is there but
 * does not answer with a version.
 */
export async function jigVersion(
  root: string,
  platform: NodeJS.Platform = process.platform,
  timeout = TIMEOUT_MS,
): Promise<string | undefined> {
  if (!existsSync(join(root, SCRIPT))) return undefined;
  let out: string;
  try {
    out = await inReadSlot(() => jig(root, ['--version'], platform, timeout));
  } catch (error) {
    if (timedOut(error)) throw new JigRefusal('timeout');
    throw error;
  }
  const match = /^jig (\d+\.\d+\.\d+)\b/.exec(out.trim());
  if (!match?.[1]) throw new Error('jig --version did not print a version');
  return match[1];
}

/** Node stopped the run at its limit: Jig did not answer in time. */
const timedOut = (error: unknown): boolean => (error as { killed?: boolean }).killed === true;

/**
 * Why a JSON read was refused: Jig's failure code (`failed` for one this Jig UI does not know, or a shape it cannot
 * read; `timeout` when Jig did not answer within the limit), and for `upgrade-blocked` every reason Jig gave, without a path.
 */
export class JigRefusal extends Error {
  constructor(
    readonly code: string,
    readonly reasons: string[] = [],
    /** The document a refused knowledge decision stopped at, when Jig's line names one. */
    readonly doc?: string,
  ) {
    super(`jig refused: ${code}`);
  }
}

/**
 * Jig's text for a person with every absolute path in it cut out: no path reaches the page. Jig 0.35.0 names only
 * paths under the project, relative to it, since it runs in the project's root; this keeps a later one from leaking.
 * A slash starts a path wherever it does not continue a word or a relative path — a letter, a digit, `.`, `~`, `*`, `-`
 * or a slash before it — so `[/x`, `>/x`, `=/x` and `PATH=/x:/y` are cut too; a web address's `//` is kept. An option
 * starts a path by the same rule, whatever follows it: `-I/x`, `-isystem/x`, `-xzf/x`, `${X:-/x}`, so `-Isrc/x` loses
 * its `/x` too. A path glued to a word (`abc/Users/x`) reads as a relative one: a pattern cannot tell them apart.
 * Not a path: a backslash after anything but a blank, a quote, `(`, `=` or `:` (`[A-Z]+\.`; `C:\x` still is one), a
 * slash after a word's `)` or a `<placeholder>` (`$(pwd)/.env`, `<spec-id>/<n>`), an option pair (`-f/--force`).
 * The lookahead first keeps it linear: the look back over an option runs only where a slash follows.
 */
export const withoutPaths = (text: string): string =>
  text.replace(
    /(?=(?:[A-Za-z]:)?[\\/])(?:(?=\\)(?<=^|[\s(`'"=:])|(?!\\))(?:(?<![\w.~*/\\-]|\w\)|<[\w-]+>|:(?=\/\/[^/]))|(?<=(?<![\w.~*/\\-])-(?:[A-Za-z][\w-]*)?)(?!\/-))(?:[A-Za-z]:)?[\\/][^\s)`'"]*/g,
    '…',
  );

const CODES = new Set([
  'usage',
  'not-a-repository',
  'not-initialised',
  'stale-revision',
  'not-found',
  'already-exists',
  'already-filed',
  'not-paused',
  'already-paused',
  'wrong-checkout',
  'stash-conflict',
  'upgrade-blocked',
  'not-merged',
  'not-closable',
  'unknown-key',
  'not-local',
  'invalid-value',
  'secret-key',
  'git-not-allowed',
  'not-linkable',
  'epic-missing',
  'write-busy',
  'branch-checked-out',
  'branch-diverged',
  'branch-has-other-commits',
  'base-not-on-origin',
  'tree-in-the-way',
  'commit-refused',
  'not-proposed',
  'source-missing',
  'not-on-base',
  'not-on-branch',
  'write-still-waits',
  'no-gate',
  'autopilot-running',
  'autopilot-stopped',
  'already-archived',
  'not-archived',
  'wrong-status',
  'already-closed',
  // A person's landing, promotion and review request on the staging flow (Jig 0.46.0).
  'wrong-flow',
  'no-pull-request',
  'pull-request-closed',
  'not-ready',
  'not-shipped',
  'carries-staging',
  'not-approved',
  'review-required',
  'conflict',
  'mergeable-unknown',
  'draft',
  'ci-red',
  'ci-pending',
  'ci-none',
  'forge-refused',
  'forge-unavailable',
  'ship-running',
  'base-conflict',
  'not-on-staging',
  'behind-staging',
  'shallow-clone',
  'reviewer-unknown',
  // Jig's switch of a checkout off a finished task's branch (`jig checkout base`).
  'not-finished',
  'checkout-moved',
  'uncommitted-changes',
  'verify-running',
  'checkout-in-use',
  'base-elsewhere',
  'base-missing',
  'git-level',
  // A person's merge of a task's pull request into its base (Jig 0.46.0).
  'notes-stale',
  'failed',
]);

/** Jig answered in a shape this Jig UI does not read: a Jig newer than the contract its tests pin. */
export class JigShapeError extends Error {
  constructor() {
    super('jig answered in a shape this Jig UI does not read');
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Why Jig refused, as it said it: each line of its message with `jig: error:` and the command's own `<command>:` cut off,
 * and every absolute path cut out — `upgrade: cannot determine the framework source root; pass --from <dir>` becomes
 * `cannot determine the framework source root; pass --from <dir>`. A command of two or three words says them all
 * (`task set: `, `spec item add: `). None without a message.
 */
function said(message: unknown, args: string[]): string[] {
  if (typeof message !== 'string') return [];
  return message.split('\n').flatMap((line) => {
    let text = line.trim().replace(/^jig: error: /, '');
    const command = [args.slice(0, 3).join(' '), args.slice(0, 2).join(' '), args[0]].find((c) => c && text.startsWith(`${c}: `));
    if (command) text = text.slice(command.length + 2);
    return text ? [withoutPaths(text)] : [];
  });
}

/**
 * Runs a `--json` command and returns its `data` and the clone's revision — for a write, the one it was checked against. Jig's refusal throws
 * JigRefusal, as does output that is no JSON at all (a crash); an envelope of another shape throws
 * JigShapeError.
 */
async function readJson(
  root: string,
  args: string[],
  platform: NodeJS.Platform,
  timeout?: number,
): Promise<{
  revision: number;
  data: Json;
}> {
  let stdout: string;
  try {
    stdout = await jig(root, [...args, '--json'], platform, timeout);
  } catch (error) {
    if (timedOut(error)) throw new JigRefusal('timeout');
    // A refusal is an envelope too, printed before the non-zero exit.
    stdout = (error as { stdout?: string }).stdout ?? '';
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new JigRefusal('failed');
  }
  if (!isObject(envelope) || envelope.schema !== 1 || typeof envelope.revision !== 'number') throw new JigShapeError();
  if (isObject(envelope.error)) {
    const { code, message } = envelope.error;
    if (code === 'upgrade-blocked' && typeof message === 'string') {
      // `upgrade: nothing was changed:` and then a reason a line, as `  - <reason>`.
      const reasons = message.split('\n').flatMap((line) => (line.startsWith('  - ') ? [withoutPaths(line.slice(4))] : []));
      throw new JigRefusal(code, reasons);
    }
    throw new JigRefusal(typeof code === 'string' && CODES.has(code) ? code : 'failed', said(message, args));
  }
  if (!isObject(envelope.data)) throw new JigShapeError();
  return { revision: envelope.revision, data: envelope.data };
}

/** `data` read through `schema`, the shape its contract test pins; anything else is a Jig this Jig UI does not read. */
function parsed<S extends z.ZodType>(schema: S, data: Json): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) throw new JigShapeError();
  return result.data;
}

// Each shape of Jig's output once: what Jig prints (snake_case, every field Jig UI reads present —
// `null` where Jig has nothing, never left out), turned into what Jig UI's types say. Keys Jig adds
// without raising `schema` are dropped.
const text = z.string();
const maybe = z.string().nullable();
const count = z.int().nonnegative();

/** What a person may do next with a task, as Jig decides it from the task's state. */
const TaskAction = z.object({
  id: text,
  /** The Jig command that takes it; a word in `<…>` is a value the person supplies. */
  command: text,
  offered: z.boolean(),
  /** Jig's refusal, word for word, when not offered; it may name a path. */
  reason: maybe,
});
export type TaskAction = z.output<typeof TaskAction>;

/** A pull request's review as the forge cache last heard it (Jig 0.46.0): who it still waits for, by login. */
const Review = z
  .object({ state: z.enum(['approved', 'changes', 'waiting', 'none']), waiting_for: z.array(text) })
  .transform(({ state, waiting_for }) => ({ state, waitingFor: waiting_for }));

const UPGRADE_PULL_REQUEST = ['upgrade-pull-request-waiting', 'upgrade-pull-request-merged'];
/** The items about a task's own pull request; `was-open` is the last housekeeping run's word, and may have merged since. */
const TASK_PULL_REQUEST = ['pull-request-waiting', 'pull-request-was-open'];

/** Something that needs the person, as `jig status --json` reports it; a kind this Jig UI does not know is shown by its texts. */
const Attention = z
  .object({
    kind: text,
    subject: z.object({ type: text, id: maybe }),
    tasks: z.array(text),
    title: text,
    detail: maybe,
    todo: text,
    url: maybe,
    // `upgrade-available` (Jig 0.34.0) carries the project's Jig and the machine's, and never goes without them; an
    // upgrade's pull request (`upgrade-pull-request-*`, Jig 0.39.0) only the version its branch is named for.
    versions: z
      .object({ from: text.optional(), to: maybe })
      .nullish()
      .transform((v) => v ?? null),
    // On the `upgrade-pull-request-*` kinds: the upgrade's branch, the base it goes into, `open` or `merged`. On a task's
    // `pull-request-waiting` and `pull-request-was-open` (Jig 0.46.0) its pull request as the forge cache had it too, with
    // its address, CI, mergeability and review, each `null` where the cache does not say.
    pull_request: z
      .object({
        branch: text,
        base: text,
        state: text,
        fetched_at: maybe,
        url: maybe.optional(),
        ci: maybe.optional(),
        mergeable: maybe.optional(),
        review: Review.nullable().optional(),
      })
      .nullish(),
    // On a task's two pull request kinds (Jig 0.46.0): the task's rows of Jig's actions; a reason may name a path.
    actions: z.array(TaskAction).optional(),
    // On `staging-unowned` from Jig 0.46.0: how many of the reader's own commits it is about, and the newest 20 of them.
    // Jig 0.45.0 gives the count alone, of everyone's commits; `staging-unpromoted` a `staging` of another shape. Jig UI
    // reads neither.
    staging: z
      .object({
        commits: count.optional(),
        list: z.array(z.object({ sha: text, subject: text, date: text })).optional(),
      })
      .nullish(),
    // On `checkout-on-finished-branch`: the branch the checkout sits on, the base it goes back to, the task and how it
    // finished, and what stops housekeeping (`blocked`, a code Jig words in `detail`). Older Jigs have neither the kind
    // nor this.
    checkout: z
      .object({
        branch: text,
        base: text,
        task: maybe.optional(),
        finished: text,
        blocked: maybe.optional(),
      })
      .nullish(),
  })
  .refine((a) => a.kind !== 'upgrade-available' || (typeof a.versions?.from === 'string' && typeof a.versions.to === 'string'))
  .refine((a) => !UPGRADE_PULL_REQUEST.includes(a.kind) || a.pull_request != null)
  .refine((a) => a.kind !== 'staging-unowned' || a.staging == null || a.staging.commits !== undefined)
  .transform(({ versions, pull_request, staging, actions, checkout, ...item }) => ({
    ...item,
    versions: item.kind === 'upgrade-available' && versions ? { from: versions.from as string, to: versions.to as string } : null,
    // The upgrade's pull request, as the forge cache of the last `jig housekeeping` had it; only on its two kinds.
    ...(pull_request && UPGRADE_PULL_REQUEST.includes(item.kind)
      ? { pullRequest: { branch: pull_request.branch, base: pull_request.base, state: pull_request.state, to: versions?.to ?? null } }
      : {}),
    // From Jig 0.46.0, which gives the item its actions: a task's pull request as the cache had it, and the ids of the
    // actions Jig offers on it — never their commands or reasons; `null` while the cache has no entry for it (shipped
    // after the last housekeeping run). An older Jig's item is its texts alone.
    ...(TASK_PULL_REQUEST.includes(item.kind) && actions
      ? {
          taskPullRequest: pull_request
            ? {
                state: pull_request.state,
                url: pull_request.url ?? null,
                ci: pull_request.ci ?? null,
                mergeable: pull_request.mergeable ?? null,
                review: pull_request.review ?? null,
                fetchedAt: pull_request.fetched_at,
              }
            : null,
          offers: actions.filter((a) => a.offered && ACTIONS.has(a.id)).map((a) => a.id),
        }
      : {}),
    // The finished branch the checkout sits on and whether Jig offers the switch (its `switch-to-base` action, which the
    // board has no button for); never Jig's command. An older Jig has no such item.
    ...(item.kind === 'checkout-on-finished-branch' && checkout
      ? {
          finishedBranch: {
            branch: checkout.branch,
            base: checkout.base,
            task: checkout.task ?? null,
            finished: checkout.finished,
            blocked: checkout.blocked ?? null,
            offered: actions?.some((a) => a.id === 'switch-to-base' && a.offered) ?? false,
          },
        }
      : {}),
    // The person's own work on staging, never the command that marks it as known: Jig UI puts that together itself.
    ...(item.kind === 'staging-unowned' && staging?.commits !== undefined && staging.list
      ? { staging: { commits: staging.commits, list: staging.list } }
      : {}),
  }));
export type Attention = z.output<typeof Attention>;

/**
 * The release Jig's `release-available` item names, as `0.38.0`; none for another item. Jig gives it only in the title
 * (`jig v0.38.0 is out`), and knows of it per project — from that project's last `jig housekeeping` — so one project
 * may name a release another has not heard of yet.
 */
export function releaseNamed(item: Attention): string | undefined {
  if (item.kind !== 'release-available') return undefined;
  return /\bv(\d+\.\d+\.\d+)\b/.exec(item.title)?.[1];
}

const Status = z.object({
  attention: z.array(Attention),
  housekeeping: z.object({ stale: z.boolean() }).nullable(),
  /** Jig 0.45.0: the clone against origin as of its last fetch — when it fetched, and how far the base is behind. */
  origin: z.object({ fetched_at: maybe, behind: z.number().int().nonnegative().nullable() }).optional(),
});

/** How the clone stands against origin as of its last fetch, read offline; `null` from a Jig before 0.45.0. */
export type Origin = {
  fetchedAt: string | null;
  behind: number | null;
} | null;

/** What needs the person in a project, most urgent first, and whether the pull request facts behind it may be missing. */
export async function readStatus(
  root: string,
  platform: NodeJS.Platform = process.platform,
  timeout = TIMEOUT_MS,
): Promise<{
  revision: number;
  attention: Attention[];
  housekeepingStale: boolean;
  origin: Origin;
}> {
  const { revision, data } = await inReadSlot(() => readJson(root, ['status'], platform, timeout));
  const { attention, housekeeping, origin } = parsed(Status, data);
  return {
    revision,
    attention,
    housekeepingStale: housekeeping?.stale === true,
    origin: origin ? { fetchedAt: origin.fetched_at, behind: origin.behind } : null,
  };
}

/**
 * The person's own commits on staging as `jig status` lists them now — the `staging` of the `staging-unowned` item — or
 * `undefined` where there is none. Outside the board's read slots: it answers a press of the person, who never waits behind
 * the board's reads, and the limit it runs under is the one a write has.
 */
export async function readOwnStaging(
  root: string,
  platform: NodeJS.Platform = process.platform,
  timeout = STAGING_WRITE_TIMEOUT_MS,
): Promise<
  | {
      commits: number;
      list: {
        sha: string;
        subject: string;
        date: string;
      }[];
    }
  | undefined
> {
  const { data } = await readJson(root, ['status'], platform, timeout);
  return parsed(Status, data).attention.find((a) => a.kind === 'staging-unowned')?.staging;
}

/** Jig's action ids this Jig UI knows; Jig may add ids without raising `schema`, and a consumer ignores those. */
const ACTIONS = new Set([
  'start',
  'pause',
  'resume',
  'request-pause',
  'cancel-pause-request',
  'approve-gate',
  'answer-gate',
  'answer-stop',
  'set-class',
  'ship',
  'close',
  'abandon',
  'archive',
  'unarchive',
  'reopen',
  'drop-item',
  'land',
  'promote',
  'request-review',
  'merge',
  'pr-status',
]);

/** A task as `jig task list --all --json` reports it, as far as Jig UI reads it; the statuses are Jig's (schemas/state.md). */
const TaskRow = z
  .object({
    id: text,
    class: maybe,
    status: z.enum(['active', 'ready', 'consolidated', 'abandoned', 'archived']),
    issue: maybe,
    goal: maybe,
    knowledge_consolidated: z.boolean(),
    paused: z.boolean(),
    /** A pause asked of the task and not yet honoured; its reason is a person's text and not read. */
    pause_request: z.object({ requested_at: text }).nullable(),
    created_at: maybe,
    updated_at: maybe,
    /** `null` while the task has not been started. */
    branch: maybe,
    base_branch: text,
    /** The worktree that has the task's branch checked out: only how many files differ there, never where it is. */
    worktree: z.object({ uncommitted: z.number() }).nullable(),
    gate: z.object({ state: text, by: maybe }).nullable(),
    autopilot: z
      .object({ state: text, mode: maybe, stage: maybe, stage_at: maybe, stop_reason: maybe, stop_at: maybe, phase: maybe })
      .nullable(),
    /** `mergeable` from Jig's forge cache (`clean`, `conflicting`…), absent from an older Jig. */
    pull_request: z.object({ url: text, state: maybe, ci: maybe, fetched_at: maybe, mergeable: maybe.optional() }).nullable(),
    housekeeping_flags: z.array(text),
    actions: z.array(TaskAction),
    /**
     * Only on Jig's staging flow (0.45.0), absent on any other: whether the task's own work is on origin's staging
     * branch (`on`), has commits after it (`behind`), or is not there.
     */
    staging: z.enum(['on', 'behind']).nullable().optional(),
    /** Beside `staging`: why the task waits at the staging branch — a pull request into it (`review`), or "prepare for prod". */
    parked: z
      .object({
        reason: z.enum(['review', 'signal']),
        hint: z.enum(['landing']).nullable(),
        /** From Jig 0.46.0: the review of its pull request into staging, `null` for `signal` and when the cache cannot say. */
        review: Review.nullable().optional(),
      })
      .nullable()
      .optional(),
    /** From Jig 0.46.0, beside `staging`: the promotion, the pull request from the task's branch into its base. */
    promotion: z
      .object({ url: maybe, state: maybe, ci: maybe, fetched_at: maybe })
      .transform(({ fetched_at, ...p }) => ({ ...p, fetchedAt: fetched_at }))
      .nullable()
      .optional(),
    /** From Jig 0.46.0: the spec the task was filed from, by its `Spec:` line; `epic` the branch its roadmap declares. */
    spec: z.object({ id: text, title: maybe, phase: z.number().int().nullable(), epic: maybe }).nullable().optional(),
    /** From Jig 0.46.0: a `jig task ship` of the task waits for CI and merges its pull request itself, since when. */
    shipping: z.object({ since: text }).nullable().optional(),
  })
  .transform(({ autopilot: run, pull_request: pr, ...t }) => {
    // Jig 0.45.0 has no `promotion`: the state and CI of a task on the staging side were the promotion's, the url the
    // pull request into staging's. Read into 0.46.0's shape, so the rest of Jig UI knows one.
    const promoted = t.staging !== undefined && t.promotion === undefined && (t.staging !== null || !!t.parked);
    return {
      id: t.id,
      class: t.class,
      status: t.status,
      issue: t.issue,
      goal: t.goal,
      knowledgeConsolidated: t.knowledge_consolidated,
      paused: t.paused,
      pauseRequest: t.pause_request && { requestedAt: t.pause_request.requested_at },
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      branch: t.branch,
      baseBranch: t.base_branch,
      worktree: t.worktree,
      gate: t.gate,
      autopilot: run && {
        state: run.state,
        mode: run.mode,
        stage: run.stage,
        stageAt: run.stage_at,
        stopReason: run.stop_reason,
        stopAt: run.stop_at,
        phase: run.phase,
      },
      pullRequest:
        pr &&
        (promoted
          ? { url: pr.url, state: null, ci: null, fetchedAt: null }
          : { url: pr.url, state: pr.state, ci: pr.ci, fetchedAt: pr.fetched_at, mergeable: pr.mergeable }),
      housekeepingFlags: t.housekeeping_flags,
      actions: t.actions.filter((a) => ACTIONS.has(a.id)),
      /** Jig's staging flow, named once: only there are `staging` and `parked` given, `null` or not, and from 0.46.0 `promotion`. */
      stagingFlow: t.staging !== undefined,
      staging: t.staging ?? null,
      parked: t.parked ? { reason: t.parked.reason, hint: t.parked.hint, review: t.parked.review ?? null } : null,
      promotion: promoted
        ? pr?.state
          ? { url: null, state: pr.state, ci: pr.ci, fetchedAt: pr.fetched_at }
          : null
        : (t.promotion ?? null),
      shipping: t.shipping ?? null,
      // Whether the task goes into the spec's epic, never the epic's branch: a task nobody started is cut from it, a
      // started one goes where its base is.
      spec: t.spec
        ? {
            id: t.spec.id,
            title: t.spec.title,
            phase: t.spec.phase,
            epic: t.spec.epic !== null && (t.branch === null || t.base_branch === t.spec.epic),
          }
        : null,
    };
  });
export type TaskSummary = z.output<typeof TaskRow>;

/**
 * `hidden` is what the selection left out; from Jig 0.37.0, which has `archived`, the archived ones among them.
 * `housekeeping` is Jig's last run in the clone, `null` before the first.
 */
const TaskList = z
  .object({
    tasks: z.array(TaskRow),
    hidden: count,
    archived: count.optional(),
    housekeeping: z.object({ ran_at: maybe.optional() }).nullable().optional(),
  })
  .transform(({ tasks, hidden, archived = 0, housekeeping }) => ({
    tasks,
    finished: hidden - archived,
    archived,
    housekeepingRanAt: housekeeping?.ran_at ?? null,
  }));

/** The project's live tasks and how many finished ones Jig left out of them, without reading those (`jig task list --json`). */
export async function readTasks(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{
  revision: number;
  tasks: TaskSummary[];
  /** The closed and abandoned tasks left out. */
  finished: number;
  /** The archived ones left out, from Jig 0.37.0; 0 from an older one, which counts them in `finished`. */
  archived: number;
  /** When housekeeping last ran in the clone, `null` when it never did. */
  housekeepingRanAt: string | null;
}> {
  const { revision, data } = await inReadSlot(() => readJson(root, ['task', 'list'], platform));
  return { revision, ...parsed(TaskList, data) };
}

/**
 * The closed, the abandoned and the archived tasks while Jig keeps their workspace — the page brings an archived one
 * back from the list — by id as Jig sorts a list. `--status` takes one status at a time, so this is a run for each.
 */
export async function readFinishedTasks(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{
  tasks: TaskSummary[];
  revision: number;
}> {
  // All are waited for, a failure too: an upgrade starts once this read has ended, and must find no Jig still running.
  const reads = await Promise.allSettled(
    ['consolidated', 'abandoned', 'archived'].map((status) => readJson(root, ['task', 'list', '--status', status], platform)),
  );
  const answers = reads.map((read) => {
    if (read.status === 'rejected') throw read.reason;
    return read.value;
  });
  return {
    tasks: answers.flatMap((answer) => parsed(TaskList, answer.data).tasks).sort((a, b) => (a.id < b.id ? -1 : 1)),
    // A write on one of them carries the oldest: a write after any of the reads makes it stale.
    revision: Math.min(...answers.map((answer) => answer.revision)),
  };
}

/** The first Jig with a journal of the tasks that ended, which `jig metrics --json` reads. */
export const JOURNAL_JIG_VERSION = '1.1.0';

/** A task of the journal; what Jig did not know when it wrote its line is `null`. */
const PastRow = z.object({
  task: text,
  live: z.boolean(),
  class: maybe,
  status: maybe,
  created: maybe,
  /** The day housekeeping moved its workspace to the trash. */
  closed: maybe,
  pr_url: maybe,
});

const ENDED = ['consolidated', 'abandoned', 'archived'] as const;

const PastList = z.object({ tasks: z.array(PastRow) }).transform(({ tasks }) =>
  tasks.flatMap((t) => {
    const status = ENDED.find((s) => s === t.status);
    // A live one has a workspace, which the task lists report.
    return t.live || !status
      ? []
      : [
          {
            id: t.task,
            status,
            class: t.class,
            createdAt: t.created,
            closedAt: t.closed,
            prUrl: t.pr_url || null,
          },
        ];
  }),
);

/** A task that ended and whose workspace is gone, as Jig's journal keeps it: it has no goal. */
export type PastTask = z.output<typeof PastList>[number];

/**
 * The ended tasks of the journal whose workspace Jig no longer keeps (`jig metrics --json`, Jig 1.1.0), for
 * `housekeeping.extract_ttl`. A read on demand: it takes no board slot.
 */
export async function readPastTasks(root: string, platform: NodeJS.Platform = process.platform): Promise<PastTask[]> {
  return parsed(PastList, (await readJson(root, ['metrics'], platform)).data);
}

/**
 * `readPastTasks` for the board's count, made in one of the board's read slots. `wanted` is asked once the slot is free:
 * `null`, Jig not run, when the read is no longer to be made.
 */
export function readPastTasksInTurn(
  root: string,
  wanted: () => boolean,
  platform: NodeJS.Platform = process.platform,
): Promise<PastTask[] | null> {
  return inReadSlot(async () => (wanted() ? readPastTasks(root, platform) : null));
}

/**
 * The last day the workspace of a task closed on `closed` (`YYYY-MM-DD`) is still in Jig's trash, `over` once it has
 * passed by `now`, or `null` when the day or `ttl` (`housekeeping.trash_ttl`, such as `7d` or `36h`) is not known. Jig
 * deletes a trash day when its age in whole days is greater than the ttl, itself cut to whole days.
 */
export function trashedUntil(
  closed: string | null,
  ttl: string | null,
  now: Date,
): {
  day: string;
  over: boolean;
} | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(closed ?? '');
  const duration = /^(\d+)([dhms]?)$/.exec(ttl ?? '');
  if (!day || !duration) return null;
  const seconds = { d: 86_400, h: 3_600, m: 60, s: 1 }[duration[2] || 'd'] as number;
  const days = Math.trunc((Number(duration[1]) * seconds) / 86_400);
  const last = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + days);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    day: `${last.getFullYear()}-${two(last.getMonth() + 1)}-${two(last.getDate())}`,
    over: now >= new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1),
  };
}

/** How far a roadmap or one of its phases is: items checked, all items, items with a task filed, fog items. */
const SpecProgress = z.object({ done: count, total: count, filed: count, fog: count });
export type SpecProgress = z.output<typeof SpecProgress>;

/** A roadmap item: its handle (Jig 0.40.0, `null` from an older Jig), its words as the roadmap has them, and the task it names, if any. */
const SpecItem = z.object({
  id: text.nullish().transform((id) => id ?? null),
  text,
  checked: z.boolean(),
  task: maybe,
  fog: z.boolean(),
});
export type SpecItem = z.output<typeof SpecItem>;

/** A roadmap phase; `phase` and `title` are `null` for items before any phase heading. */
const SpecPhase = SpecProgress.extend({ phase: count.nullable(), title: maybe, items: z.array(SpecItem) });
export type SpecPhase = z.output<typeof SpecPhase>;

/** A spec as `jig spec list --json` reports it; the roadmap is read from the epic while one is open. */
const SpecRow = z
  .object({
    id: text,
    title: maybe,
    /** Jig 0.48.0: the spec's `Summary:` line, `null` without one and from an older Jig. */
    summary: maybe.nullish().transform((summary) => summary ?? null),
    /** The spec's own files that are not there: `spec.md`, `roadmap.md`. */
    missing_files: z.array(text),
    /** The version level the epic's release raises, as the roadmap records it. */
    release: maybe,
    epic: z
      .object({ branch: text, state: z.enum(['open', 'finished']), checked_out: z.boolean(), missing: z.boolean(), ref: maybe })
      .nullable(),
    /** `null` when the roadmap could not be read. */
    progress: SpecProgress.nullable(),
    phases: z.array(SpecPhase),
    // Jig 0.40.0: edits committed on the roadmap's write branch that have not landed, and the roadmap as it is there.
    waiting: z
      .object({
        branch: text,
        base: text,
        commits: count,
        pushed: z.boolean(),
        pr: maybe,
        progress: SpecProgress.nullable(),
        phases: z.array(SpecPhase),
      })
      .nullish()
      .transform((w) => w ?? null),
  })
  .transform(({ missing_files, epic, ...s }) => ({
    id: s.id,
    title: s.title,
    summary: s.summary,
    missingFiles: missing_files,
    release: s.release,
    // `fetched`: the roadmap was read from the remote branch as of the last fetch; `missing`: the branch is nowhere.
    epic: epic && {
      branch: epic.branch,
      state: epic.state,
      checkedOut: epic.checked_out,
      missing: epic.missing,
      fetched: epic.ref?.startsWith('refs/remotes/') === true,
    },
    progress: s.progress,
    phases: s.phases,
    waiting: s.waiting,
  }));
export type Spec = z.output<typeof SpecRow>;

const SpecList = z.object({ specs: z.array(SpecRow) });

/** The project's specs (`jig spec list --json`), in Jig's order. */
export async function readSpecs(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{
  revision: number;
  specs: Spec[];
}> {
  const { revision, data } = await inReadSlot(() => readJson(root, ['spec', 'list'], platform));
  return { revision, specs: parsed(SpecList, data).specs };
}

/** A task or an epic in Jig's queue: its level (`null` the top, `epic:<spec>` an open epic's), its place there, its priority, what it waits for. */
const QueueItem = z
  .object({
    kind: text,
    id: text,
    level: maybe,
    /** Sparse; compared only within one level. */
    position: z.int(),
    /** 0, the most urgent, to 5; `null` unset. A label: the order is `position`'s. */
    priority: z.int().min(0).max(5).nullable(),
    /** Another item (`task:<id>`, `epic:<spec>`) and the reason given (`jig queue depend`). */
    depends_on: z.array(z.object({ on: text, reason: text })),
  })
  .transform(({ depends_on, ...item }) => ({ ...item, dependsOn: depends_on }));
export type QueueItem = Omit<z.output<typeof QueueItem>, 'kind'>;

const Queue = z.object({ items: z.array(QueueItem) });

/** The tasks and the epics in the project's queue (`jig queue list --json`), in Jig's order; one not queued is not there. */
export async function readQueue(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{
  revision: number;
  items: QueueItem[];
  epics: QueueItem[];
}> {
  const { revision, data } = await inReadSlot(() => readJson(root, ['queue', 'list'], platform));
  const all = parsed(Queue, data).items;
  const of = (kind: string) =>
    all
      .filter((i) => i.kind === kind)
      .map(({ id, level, position, priority, dependsOn }) => ({ id, level, position, priority, dependsOn }));
  return { revision, items: of('task'), epics: of('epic') };
}

/** The documents Jig keeps for a task, in its order: the kinds `jig task artifact` writes. */
export const ARTIFACT_KINDS = [
  'task',
  'discovery',
  'spec',
  'alternatives',
  'design',
  'plan',
  'review',
  'verification',
  'handoff',
  'knowledge-map',
  'commit-message',
  'pr-body',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
const isKind = (kind: string): kind is ArtifactKind => (ARTIFACT_KINDS as readonly string[]).includes(kind);

const ArtifactRow = z
  .object({
    kind: text,
    /** `unavailable`: there, but not a file Jig reads (a link out of the workspace, unreadable); `reason` says which. */
    state: z.enum(['present', 'empty', 'missing', 'unavailable']),
    reason: maybe,
    updated_at: maybe,
    bytes: count.nullable(),
  })
  .transform(({ updated_at, ...row }) => ({ ...row, updatedAt: updated_at }));

/** A document of a task that is there: written, empty, or not readable, with Jig's word for why. */
export type Artifact = Omit<z.output<typeof ArtifactRow>, 'kind' | 'state'> & {
  kind: ArtifactKind;
  state: 'present' | 'empty' | 'unavailable';
};

const ArtifactList = z.object({ artifacts: z.array(ArtifactRow) });

/**
 * A task's documents (`jig task artifacts <id> --json`, Jig 0.39.0) that are there, in Jig's order, wherever its
 * workspace is — Jig finds a worktree's; a kind this Jig UI does not know is left out. Refused as `not-found` for a task
 * Jig does not know.
 */
export async function readArtifacts(root: string, task: string, platform: NodeJS.Platform = process.platform): Promise<Artifact[]> {
  const { data } = await readJson(root, ['task', 'artifacts', task], platform);
  return parsed(ArtifactList, data).artifacts.flatMap(({ kind, state, reason, ...row }) =>
    state !== 'missing' && isKind(kind) ? [{ kind, state, reason: reason && withoutPaths(reason), ...row }] : [],
  );
}

const ArtifactText = z
  .object({ kind: text, updated_at: maybe, bytes: count.nullable(), content: z.string() })
  .transform(({ updated_at, ...artifact }) => ({ ...artifact, updatedAt: updated_at }));

/**
 * One of a task's documents as it is written (`jig task artifact read <id> <kind> --json`, Jig 0.39.0). Refused as
 * `not-found` when the task or the document is not there, and `failed` when it is there but not readable.
 */
export async function readArtifact(
  root: string,
  task: string,
  kind: ArtifactKind,
  platform: NodeJS.Platform = process.platform,
): Promise<z.output<typeof ArtifactText> & { revision: number }> {
  const { data, revision } = await readJson(root, ['task', 'artifact', 'read', task, kind], platform);
  // The revision the document was read at: an approval of the design shown carries it, so a design rewritten since is refused.
  return { ...parsed(ArtifactText, data), revision };
}

/** The kinds of value Jig names for a setting; one it adds later is read as text. */
const SETTING_KINDS = ['boolean', 'choice', 'duration', 'number', 'text', 'list'] as const;

/**
 * Every setting Jig reads, as `jig config keys --json` lists them (Jig 0.40.0), in Jig's order. `scope` says where it may
 * be answered: `project` only in `.ai/config.yaml`, `local` in the person's `.ai/config.local.yaml` first, `local only`
 * only there. A secret's value is never printed, and one printed anyway is dropped: `set` says whether it is there.
 * Values and texts come without a path.
 */
const SettingList = z.object({
  keys: z.array(
    z
      .object({
        key: text,
        value: maybe,
        set: z.boolean(),
        source: z.enum(['local', 'project', 'default']),
        scope: z.enum(['project', 'local', 'local only']),
        kind: text,
        allowed: z.array(text).nullable(),
        default: maybe,
        description: text,
        secret: z.boolean(),
      })
      .transform(({ value, default: fallback, description, kind, secret, ...setting }) => ({
        ...setting,
        secret,
        kind: (SETTING_KINDS as readonly string[]).includes(kind) ? (kind as (typeof SETTING_KINDS)[number]) : 'text',
        value: secret ? null : value && withoutPaths(value),
        default: secret ? null : fallback && withoutPaths(fallback),
        description: withoutPaths(description),
      })),
  ),
});
export type Setting = z.output<typeof SettingList>['keys'][number];

/** The project's settings and the person's own in this clone (`jig config keys --json`, Jig 0.40.0), with the revision they were read at. */
export async function readSettings(
  root: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{
  revision: number;
  keys: Setting[];
}> {
  const { revision, data } = await readJson(root, ['config', 'keys'], platform);
  return { revision, keys: parsed(SettingList, data).keys };
}

/**
 * Sets one of the person's own settings in this clone (`jig config set <key> <value> --local`, Jig 0.40.0), never the
 * project's file; Jig checks the value. Refused as `unknown-key`, `not-local` (a key only the project's file answers),
 * `invalid-value`, `secret-key` (the Telegram token: Jig takes it only in a terminal), `usage` and `stale-revision`,
 * Jig's reason as `reasons`. Its answer, the key as it now reads, is not read: the caller reads again.
 */
export async function setSetting(
  root: string,
  key: string,
  value: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['config', 'set', key, value, '--local', '--revision', String(revision)], platform);
}

/** Takes one of the person's own settings out of this clone's file (`jig config unset <key> --local`), so the project's or Jig's default answers; refused as `setSetting` is. */
export async function unsetSetting(
  root: string,
  key: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['config', 'unset', key, '--local', '--revision', String(revision)], platform);
}

/** A task or an epic as Jig's queue names it, never a bare id, which could read as a flag. */
export type Ref = `task:${string}` | `epic:${string}`;

/** Where a moved item goes: after or before another of its kind already in its level of the queue, or to the top or bottom of that level. */
export type Place =
  | {
      after: string;
    }
  | {
      before: string;
    }
  | 'top'
  | 'bottom';

/**
 * Moves a task or an epic in the queue (`jig queue move`), adding it when it is not there; refused as
 * `stale-revision` when anything was written in the clone since `revision`.
 */
export async function moveInQueue(
  root: string,
  item: Ref,
  place: Place,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const kind = item.slice(0, item.indexOf(':') + 1);
  const where =
    place === 'top'
      ? ['--top']
      : place === 'bottom'
        ? ['--bottom']
        : 'after' in place
          ? ['--after', kind + place.after]
          : ['--before', kind + place.before];
  await readJson(root, ['queue', 'move', item, ...where, '--revision', String(revision)], platform);
}

/** Sets a task's or an epic's priority in the queue (`jig queue set`), `null` for none; refused as `moveInQueue` is. */
export async function setPriority(
  root: string,
  item: Ref,
  priority: number | null,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const value = priority === null ? 'none' : String(priority);
  await readJson(root, ['queue', 'set', item, '--priority', value, '--revision', String(revision)], platform);
}

/** True when `version` is at least the minimum Jig UI reads. */
export function supports(version: string, minimum: string = MIN_JIG_VERSION): boolean {
  const a = version.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/**
 * Asks a task to pause at its next stage boundary (`jig queue request … pause`); refused as `already-exists` when a
 * pause is already asked, `failed` when the task is paused or finished, and as `moveInQueue` is.
 */
export async function requestPause(
  root: string,
  task: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['queue', 'request', `task:${task}`, 'pause', '--revision', String(revision)], platform);
}

/** Takes back a pause asked of a task (`jig queue cancel … pause`); refused as `not-found` when none is asked. */
export async function cancelPause(
  root: string,
  task: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['queue', 'cancel', `task:${task}`, 'pause', '--revision', String(revision)], platform);
}

/**
 * Pauses a task at once (`jig task pause <id>`), as Jig's `pause` action does: for a task nobody started, which no stage
 * would take a pause request at. Refused as `already-paused`, and as `moveInQueue` is; the task it answers is not read.
 */
export async function pauseTask(root: string, task: string, revision: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  await readJson(root, ['task', 'pause', task, '--revision', String(revision)], platform);
}

/**
 * Resumes a paused task (`jig task resume <id>`), in the main checkout. Refused as `not-paused`; `wrong-checkout` when
 * the pause kept a stash and the checkout is not on the task's branch; `stash-conflict` when that stash does not apply,
 * the task still paused; and as `moveInQueue` is. Applied, a stash is back in the checkout, as the terminal's resume.
 */
export async function resumeTask(
  root: string,
  task: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['task', 'resume', task, '--revision', String(revision)], platform);
}

/**
 * Files a task with only its goal (`jig task new <id> --goal <text>`); refused as `already-exists` when the id is
 * taken — by a finished task too — and `usage` for an id or goal Jig does not take. No revision: it writes nothing
 * that exists (adr-20261022-filing-a-task-carries-no-revision).
 */
export async function fileTask(root: string, id: string, goal: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  await readJson(root, ['task', 'new', id, '--goal', goal], platform);
}

/** Where a moved roadmap item goes: after another item, to the top of its own phase, or to the bottom of another phase. */
export type ItemPlace =
  | {
      after: string;
    }
  | {
      phase: number;
    }
  | 'top';

/**
 * What a write Jig commits in a tree of its own — a roadmap edit, a knowledge decision — answers that Jig UI reads: Jig's note
 * for a person, whose step is next or what failed after the commit.
 */
const WriteNote = z.object({ write: z.object({ note: maybe }) });

/** A person's write on a task from its page, by the id of Jig's action that offers it. */
export type TaskWrite = 'approve-gate' | 'answer-gate' | 'abandon' | 'archive' | 'unarchive' | 'drop-item';

const WRITE_COMMANDS: Record<TaskWrite, (task: string) => string[]> = {
  'approve-gate': (task) => ['task', 'gate', task, 'approved'],
  'answer-gate': (task) => ['task', 'gate', task, 'answered'],
  abandon: (task) => ['task', 'abandon', task],
  archive: (task) => ['task', 'archive', task],
  unarchive: (task) => ['task', 'unarchive', task],
  'drop-item': (task) => ['spec', 'drop', task],
};

/**
 * A person's write on a task, against the revision of the read they saw: approve its design at the gate or answer it
 * (`answer-gate`, `jig task gate <id> answered --answer <a line>`, Jig's own action from 0.48.0), give it up with
 * a reason, archive it or bring it back, or close the roadmap item that names an abandoned task (`jig spec drop`, a write
 * in Jig's own tree, 60 s like a roadmap edit). The task it answers is not read, the caller reads again; `drop-item`
 * answers Jig's note without a path. Refused as `stale-revision` — for the gate, a design rewritten since it was read —,
 * `not-found`, `no-gate`, `autopilot-running`, `autopilot-stopped`, `already-archived`, `not-archived`, `wrong-status`,
 * `already-closed`, and for `drop-item` the refusals of Jig's writes in its own tree.
 */
export async function writeTask(
  root: string,
  task: string,
  write: TaskWrite,
  text: string | null,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  // The text is an abandon's reason or the answer to a design; no other write takes one.
  const flag = write === 'answer-gate' ? '--answer' : '--reason';
  const args = [...WRITE_COMMANDS[write](task), ...(text === null ? [] : [flag, text]), '--revision', String(revision)];
  const { data } = await readJson(root, args, platform, write === 'drop-item' ? ROADMAP_TIMEOUT_MS : TIMEOUT_MS);
  if (write !== 'drop-item') return null;
  const { note } = parsed(WriteNote, data).write;
  return note && withoutPaths(note);
}

/** Makes a task wait for another item of the queue (`task:<id>`, `epic:<spec>`), with the reason Jig asks for. */
export async function depend(
  root: string,
  task: string,
  on: string,
  reason: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['queue', 'depend', `task:${task}`, '--on', on, '--reason', reason, '--revision', String(revision)], platform);
}

/** Takes back what a task waits for (`jig queue undepend`). */
export async function undepend(
  root: string,
  task: string,
  on: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await readJson(root, ['queue', 'undepend', `task:${task}`, '--on', on, '--revision', String(revision)], platform);
}

/**
 * A person's landing, promotion or review request asks the forge, and a promotion pushes first: network round trips. Marking
 * their commits as known asks no forge, but walks a clone's history, which a busy machine takes long over.
 */
const STAGING_WRITE_TIMEOUT_MS = 2 * 60_000;

/** What a person's landing on the staging branch did (`jig task land --by human --json`, Jig 0.46.0). */
const Landed = z
  .object({
    land: z.object({
      outcome: z.enum(['landed', 'already-landed']),
      pull_request: maybe,
      without_review: z.enum(['person', 'git.staging_review is none']).nullable(),
    }),
  })
  .transform(({ land }) => ({ outcome: land.outcome, pullRequest: land.pull_request, withoutReview: land.without_review }));
export type Landed = z.output<typeof Landed>;

/**
 * Lands the task's pull request on the staging branch as the person's decision (`jig task land <id> --by human`, Jig
 * 0.46.0): the git level is not read, CI is looked at once, a conflict is never merged here. `withoutReview` lands one not
 * approved, and Jig says so on the pull request. Refused as `not-approved` with Jig's words on whom it waits for,
 * `review-required`, `conflict`, `ci-red`, `ci-pending`, `stale-revision` — nothing sent — and the rest of its landing's
 * refusals, Jig's line as `reasons`.
 */
export async function landTask(
  root: string,
  task: string,
  withoutReview: boolean,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<Landed> {
  const args = ['task', 'land', task, '--by', 'human', ...(withoutReview ? ['--without-review'] : []), '--revision', String(revision)];
  return parsed(Landed, (await readJson(root, args, platform, STAGING_WRITE_TIMEOUT_MS)).data);
}

/** What a person's promotion did (`jig task promote --by human --json`, Jig 0.46.0): the pull request into the base, and who merges it. */
const Promoted = z
  .object({
    promote: z.object({
      pull_request: maybe,
      in_base: z.boolean(),
      merge: z
        .object({
          outcome: z.enum(['person', 'auto-merge-on', 'auto-merge-already-on', 'merged', 'not-switched-on']),
          reason: maybe,
        })
        .nullable(),
    }),
  })
  .transform(({ promote }) => ({
    pullRequest: promote.pull_request,
    inBase: promote.in_base,
    merge: promote.merge && { outcome: promote.merge.outcome, reason: promote.merge.reason && withoutPaths(promote.merge.reason) },
  }));
export type Promoted = z.output<typeof Promoted>;

/**
 * Prepares a task tested on the staging branch for prod (`jig task promote <id> --by human`, Jig 0.46.0): pushes its
 * branch and opens its pull request into the base, which under `git.promote_merge: auto` merges itself once its checks
 * pass. Refused as `base-conflict` with the paths as `reasons`, `not-on-staging`, `behind-staging`, `carries-staging`,
 * `shallow-clone`, `forge-unavailable`, `autopilot-running` and `stale-revision` — nothing pushed.
 */
export async function promoteTask(
  root: string,
  task: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<Promoted> {
  const args = ['task', 'promote', task, '--by', 'human', '--revision', String(revision)];
  return parsed(Promoted, (await readJson(root, args, platform, STAGING_WRITE_TIMEOUT_MS)).data);
}

const ReviewRequested = z.object({ review_request: z.object({ requested: z.array(text) }) });

/**
 * Asks the forge for people's reviews of the task's open pull request (`jig task request-review <id> --reviewer <login>…
 * --by human`, Jig 0.46.0), taking none off; answers the logins asked. Refused as `reviewer-unknown`, `pull-request-closed`,
 * `forge-unavailable`, `forge-refused`, `autopilot-running` and `stale-revision`.
 */
export async function requestReview(
  root: string,
  task: string,
  logins: string[],
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const args = [
    'task',
    'request-review',
    task,
    ...logins.flatMap((l) => ['--reviewer', l]),
    '--by',
    'human',
    '--revision',
    String(revision),
  ];
  return parsed(ReviewRequested, (await readJson(root, args, platform, STAGING_WRITE_TIMEOUT_MS)).data).review_request.requested;
}

/** What a person's merge of the task's pull request did (`jig task merge-pr --by human --json`, Jig 0.46.0). */
const Merged = z
  .object({
    merge: z.object({
      pull_request: text,
      outcome: z.enum(['merged', 'already-merged']),
      closed: z.boolean(),
      close_blocked: z.enum(['knowledge-not-recorded', 'not-in-base']).nullable(),
    }),
  })
  .transform(({ merge }) => ({
    pullRequest: merge.pull_request,
    outcome: merge.outcome,
    closed: merge.closed,
    closeBlocked: merge.close_blocked,
  }));
export type Merged = z.output<typeof Merged>;

/**
 * Merges the task's pull request into its own base on the forge as the person's decision (`jig task merge-pr <id> --by
 * human`, Jig 0.46.0) and closes the task in the same write once its knowledge decision is recorded: the git level is not
 * read, CI and the review are looked at once, never waited for. Refused as `ci-red`, `ci-pending`, `ci-none`,
 * `not-approved` with Jig's words on whom it waits for, `conflict`, `draft`, `mergeable-unknown`, `notes-stale`,
 * `ship-running`, `wrong-flow` (a pull request into staging, which is landed) and the rest — all but `forge-refused` and
 * `stale-revision` before anything is sent —, Jig's line as `reasons`.
 */
export async function mergePr(root: string, task: string, revision: number, platform: NodeJS.Platform = process.platform): Promise<Merged> {
  const args = ['task', 'merge-pr', task, '--by', 'human', '--revision', String(revision)];
  return parsed(Merged, (await readJson(root, args, platform, STAGING_WRITE_TIMEOUT_MS)).data);
}

/** Reading the reviewers or a pull request's status asks the forge. */
const FORGE_READ_TIMEOUT_MS = 60_000;

/** Where a task's pull request stands on the forge now (`jig task pr-status <id> --json`, Jig 0.46.0). */
const PrStatus = z
  .object({
    pull_request: z.object({
      url: text,
      state: z.enum(['open', 'merged', 'closed']),
      draft: z.boolean(),
      base: text,
      mergeable: z.enum(['clean', 'conflict', 'unknown']),
    }),
    checks: z.object({
      state: z.enum(['red', 'pending', 'green', 'none']),
      list: z.array(
        z.object({
          name: text,
          state: z.enum(['pass', 'fail', 'pending', 'skipped', 'cancel']),
          url: maybe,
          started_at: maybe,
          completed_at: maybe,
          duration_s: count.nullable(),
        }),
      ),
    }),
    review: z.object({ state: z.enum(['approved', 'changes', 'waiting', 'none', 'unknown']), waiting_for: z.array(text) }),
    protection: z.object({ merge_state: maybe, required_approvals: count.nullable(), required_checks: z.array(text).nullable() }),
    blockers: z.array(text),
  })
  .transform(({ pull_request: pr, checks, review, protection, blockers }) => ({
    pullRequest: { url: pr.url, state: pr.state, draft: pr.draft, base: pr.base, mergeable: pr.mergeable },
    checks: {
      state: checks.state,
      list: checks.list.map((c) => ({
        name: c.name,
        state: c.state,
        url: c.url,
        startedAt: c.started_at,
        completedAt: c.completed_at,
        durationS: c.duration_s,
      })),
    },
    review: { state: review.state, waitingFor: review.waiting_for },
    protection: {
      mergeState: protection.merge_state,
      requiredApprovals: protection.required_approvals,
      requiredChecks: protection.required_checks,
    },
    blockers,
  }));
export type PrStatus = z.output<typeof PrStatus>;

/**
 * Where the task's pull request stands on the forge now — each check, the review, the base branch's rules and what holds
 * the merge back — for the person about to decide: the read asks the forge, so it is made when a person presses, never
 * on a timer, and writes nothing. Refused as `no-pull-request` and `forge-unavailable`, Jig's line as `reasons`.
 */
export async function readPrStatus(root: string, task: string, platform: NodeJS.Platform = process.platform): Promise<PrStatus> {
  return parsed(PrStatus, (await readJson(root, ['task', 'pr-status', task], platform, FORGE_READ_TIMEOUT_MS)).data);
}

/** Whom the forge offers to review a pull request into the staging branch (`jig pr reviewers --json`, Jig 0.46.0). */
const Reviewers = z
  .object({
    source: z.enum(['history', 'assignable']),
    candidates: z.array(z.object({ login: text, name: maybe, reviews: count.nullable() })),
  })
  .transform(({ source, candidates }) => ({ source, candidates }));
export type Reviewers = z.output<typeof Reviewers>;

/**
 * The people who reviewed the last merged pull requests into the staging branch, most often first (`history`), or, with
 * none of them left to ask, everyone the repository may ask (`assignable`) — never the clone's own account. The read
 * asks the forge: made when a person is about to choose, never on a timer. Refused as `forge-unavailable`, Jig's line as
 * `reasons`.
 */
export async function readReviewers(root: string, platform: NodeJS.Platform = process.platform): Promise<Reviewers> {
  return parsed(Reviewers, (await readJson(root, ['pr', 'reviewers'], platform, FORGE_READ_TIMEOUT_MS)).data);
}

/**
 * Runs `jig spec item <args> --revision <n> --json`: Jig commits the edit on the spec's branch in a tree of its own and
 * goes as far as `agent.git` allows. Answers Jig's note without a path, `null` without one; the item it answers is not
 * read, the caller reads again. Refused as `stale-revision`, `not-found`, `already-exists`, `not-linkable`,
 * `git-not-allowed` (`agent.git: none`), `branch-checked-out` and the other refusals of Jig's writes in its own tree —
 * from Jig 0.41.0 `write-still-waits` too.
 */
async function roadmapWrite(root: string, args: string[], revision: number, platform: NodeJS.Platform): Promise<string | null> {
  const { data } = await readJson(root, ['spec', 'item', ...args, '--revision', String(revision)], platform, ROADMAP_TIMEOUT_MS);
  const { note } = parsed(WriteNote, data).write;
  return note && withoutPaths(note);
}

/** Adds an item with `text` at the bottom of phase `phase` of a spec's roadmap (`jig spec item add`); as `roadmapWrite`. */
export function addItem(
  root: string,
  spec: string,
  phase: number,
  text: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  return roadmapWrite(root, ['add', spec, '--phase', String(phase), '--text', text], revision, platform);
}

/** Moves a roadmap item, named by its handle (`jig spec item move`); as `roadmapWrite`. */
export function moveItem(
  root: string,
  spec: string,
  item: string,
  place: ItemPlace,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const where = place === 'top' ? ['--top'] : 'after' in place ? ['--after', place.after] : ['--phase', String(place.phase)];
  return roadmapWrite(root, ['move', spec, item, ...where], revision, platform);
}

/** Names a task filed earlier on a roadmap item and links it to the spec (`jig spec item file`); as `roadmapWrite`. */
export function fileItem(
  root: string,
  spec: string,
  item: string,
  task: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  return roadmapWrite(root, ['file', spec, item, '--task', task], revision, platform);
}

/**
 * Files a new task with its goal and names it on a roadmap item in one write (`jig spec item file --new`), so the revision
 * carried is the caller's read; as `roadmapWrite`. A refusal files nothing.
 */
export function fileNewItem(
  root: string,
  spec: string,
  item: string,
  task: string,
  goal: string,
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  return roadmapWrite(root, ['file', spec, item, '--new', task, '--goal', goal], revision, platform);
}

/** A decision on a document waiting on Jig's `knowledge/decisions` branch, its pull request's address once there is one. */
const KnowledgeWaiting = z.object({ decision: z.enum(['accepted', 'rejected', 'reviewed']), pr: maybe }).nullable();

/**
 * Jig 0.41.0, on each record: whether a decision sent now would be judged on what the read shows, and the code it would be
 * refused with when not (`not-on-base`, `not-on-branch`); `lossy` when one of the record's strings lost bytes that are not
 * UTF-8, so its file's name may be another file's. `null` from an older Jig.
 */
const Judged = {
  decidable: z
    .boolean()
    .nullish()
    .transform((d) => d ?? null),
  reason: maybe.optional().transform((r) => r ?? null),
  lossy: z
    .boolean()
    .nullish()
    .transform((l) => l ?? null),
};

const KnowledgeProposed = z.object({
  proposals: z.array(
    z.object({
      id: text,
      type: text,
      domains: z.array(text),
      /** The document's file and the files whose tasks it would bind, relative to the project. */
      path: text,
      paths: z.array(text),
      summary: maybe,
      /** The file a stub links, relative to the project. */
      source: maybe,
      waiting: KnowledgeWaiting,
      ...Judged,
    }),
  ),
  waiting: z.object({ branch: text, base: text, pushed: z.boolean(), pr: maybe }).nullable(),
});

const KnowledgeSource = z.object({ id: text, state: text, source: text, bytes: count.nullable(), waiting: KnowledgeWaiting, ...Judged });
const KnowledgeSources = z.object({ sources: z.array(KnowledgeSource) });

/** The states of an approved stub's linked file that wait for a person: changed since approved, no approved text kept, gone. */
const LOOK = ['changed', 'unrecorded', 'missing'] as const;
type Look = (typeof LOOK)[number];
const needsLook = (state: string): state is Look => (LOOK as readonly string[]).includes(state);

/** What waits for a person's decision in the project's knowledge, with the revision a decision on it carries. */
export interface Knowledge {
  revision: number;
  /** Each proposed document in Jig's order; `bytes` the size of a stub's linked file, `null` when it is gone or there is none. */
  proposals: (z.output<typeof KnowledgeProposed>['proposals'][number] & { bytes: number | null })[];
  /** Each approved stub whose linked file waits for a look, in Jig's order. */
  sources: (Omit<z.output<typeof KnowledgeSource>, 'state'> & { state: Look })[];
  /** Where the decisions taken wait, `null` when none does. */
  waiting: z.output<typeof KnowledgeProposed>['waiting'];
}

/**
 * The knowledge waiting for a person (`jig knowledge proposed --json` and `jig knowledge sources --json`, Jig 0.40.0), at
 * the lower of the two reads' revisions. Paths are the project's own, relative to it, as Jig gives them.
 */
export async function readKnowledge(root: string, platform: NodeJS.Platform = process.platform): Promise<Knowledge> {
  const [proposed, linked] = await Promise.all([
    readJson(root, ['knowledge', 'proposed'], platform),
    readJson(root, ['knowledge', 'sources'], platform),
  ]);
  const { proposals, waiting } = parsed(KnowledgeProposed, proposed.data);
  const { sources } = parsed(KnowledgeSources, linked.data);
  return {
    revision: Math.min(proposed.revision, linked.revision),
    proposals: proposals.map((p) => ({ ...p, bytes: p.source === null ? null : (sources.find((s) => s.id === p.id)?.bytes ?? null) })),
    sources: sources.flatMap(({ state, ...s }) => (needsLook(state) ? [{ ...s, state }] : [])),
    waiting,
  };
}

const SourceDiff = z.object({ diff: maybe, lossy: z.boolean() });

/**
 * How a stub's linked file changed since it was approved (`jig knowledge sources --diff <id> --json`): the unified diff as
 * Jig prints it, `null` when there is no approved text to compare with; `lossy` when bytes that are not UTF-8 were dropped.
 */
export async function readSourceDiff(
  root: string,
  id: string,
  platform: NodeJS.Platform = process.platform,
): Promise<z.output<typeof SourceDiff>> {
  const { data } = await readJson(root, ['knowledge', 'sources', '--diff', id], platform);
  return parsed(SourceDiff, data);
}

const KnowledgeText = z.object({
  content: text,
  lossy: z.boolean(),
  /** The file a stub links, as it is now; `null` for any other document, and for a stub whose file is gone. */
  source: z.object({ content: text, lossy: z.boolean() }).nullable(),
});

/**
 * A knowledge document's text (`jig knowledge read <id> --json`, Jig 0.41.0): its whole file, frontmatter included,
 * whatever its status, and for a stub the file it links; `lossy` beside each where bytes that are not UTF-8 were dropped.
 * Refused as `not-found` for an id no document has.
 */
export async function readKnowledgeText(
  root: string,
  id: string,
  platform: NodeJS.Platform = process.platform,
): Promise<z.output<typeof KnowledgeText>> {
  const { data } = await readJson(root, ['knowledge', 'read', id], platform);
  return parsed(KnowledgeText, data);
}

/** The documents of a spec Jig reads. */
export const SPEC_DOCUMENTS = ['spec', 'roadmap'] as const;
export type SpecDocument = (typeof SPEC_DOCUMENTS)[number];

const SpecText = z.object({ kind: z.enum(SPEC_DOCUMENTS), bytes: count.nullable(), content: z.string(), lossy: z.boolean() });

/**
 * One of a spec's documents as it is written (`jig spec read <id> spec|roadmap --json`, Jig 0.48.0); `lossy` where bytes
 * that are not UTF-8 were dropped. The `path` and `ref` Jig also prints are left out: the page shows words, not places.
 * Refused as `not-found` for a spec Jig does not know or a document it does not have.
 */
export async function readSpecText(
  root: string,
  spec: string,
  kind: SpecDocument,
  platform: NodeJS.Platform = process.platform,
): Promise<z.output<typeof SpecText>> {
  const { data } = await readJson(root, ['spec', 'read', spec, kind], platform);
  return parsed(SpecText, data);
}

/** A person's decision on a knowledge document, as Jig's command is named. */
export type KnowledgeDecision = 'accept' | 'reject' | 'reviewed';

/** One document and how a person decided it. */
export interface DocumentDecision {
  doc: string;
  decision: KnowledgeDecision;
}

/**
 * Decides documents against the revision of the knowledge read they were based on, as one write: `jig knowledge decide
 * --accept|--reject|--reviewed <id>… --revision <n> --json`, each id with the flag of its decision, in the order given;
 * none is refused `usage` without Jig. Jig commits them on `knowledge/decisions` in a tree of its
 * own and goes as far as `agent.git` allows; any refusal refuses them all, before anything is written. The revision is
 * never left out — without it Jig decides unchecked. Answers Jig's note without a path; refused as a roadmap edit is,
 * and `not-proposed` (decided already, or not a proposal) and `source-missing`, `not-on-base`,
 * `not-on-branch` (the document is not on the branch the decision is judged on yet) and `write-still-waits`. Jig's
 * line names the document it stopped at, and only there: the refusal carries it as `doc`, the one of these the line
 * names as a word of its own, not as part of a longer id.
 */
export async function decideKnowledge(
  root: string,
  decisions: DocumentDecision[],
  revision: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (decisions.length === 0) throw new JigRefusal('usage');
  const named = ['decide', ...decisions.flatMap(({ doc, decision }) => [`--${decision}`, doc])];
  try {
    const { data } = await readJson(root, ['knowledge', ...named, '--revision', String(revision)], platform, KNOWLEDGE_TIMEOUT_MS);
    const { note } = parsed(WriteNote, data).write;
    return note && withoutPaths(note);
  } catch (error) {
    if (!(error instanceof JigRefusal)) throw error;
    // A check Jig shares with its single-decision commands may still name one of them (`knowledge accept: `).
    const reasons = error.reasons.map((line) => line.replace(/^knowledge (accept|reject|reviewed): /, ''));
    const names = (line: string, doc: string) => line.split(/[^\w-]+/).includes(doc);
    const stopped = decisions.find(({ doc }) => reasons.some((line) => names(line, doc)))?.doc;
    throw new JigRefusal(error.code, reasons, stopped);
  }
}

/** Closing asks the forge whether the task's pull request merged: a network round trip. */
const CLOSE_TIMEOUT_MS = 60_000;

/**
 * Closes a task as done (`jig task set <id> status consolidated`, the command of Jig's `close` action). Jig lets it
 * through only when the knowledge decision is recorded and the pull request, asked of the forge now, has merged — a
 * forge cache that has not heard of the merge yet withholds the action, never the command. Jig claims the write against
 * `revision` itself: refused as `stale-revision`, `not-found`, or `not-closable` with Jig's reason as `reasons`; the
 * closed task it answers is not read, the caller reads again.
 */
export async function closeTask(root: string, task: string, revision: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  await readJson(root, ['task', 'set', task, 'status', 'consolidated', '--revision', String(revision)], platform, CLOSE_TIMEOUT_MS);
}

/** What `jig upgrade --json` did, or for `--dry-run` would do (Jig 0.34.0): Jig's texts without a path. */
const Upgrade = z
  .object({
    mode: text,
    from: maybe,
    to: maybe,
    outcome: text,
    git: z
      .object({
        level: text,
        branch: maybe,
        commit: maybe,
        pushed: z.boolean(),
        pull_request: maybe,
        merged: z.boolean(),
      })
      .nullable(),
    manual_steps: z.array(text),
    would_stop: z.array(text),
    // Only `--land` (Jig 0.39.0): the base checked out, and whether the upgrade's branch went here and on origin.
    land: z.object({ base: text, branch_deleted: z.boolean(), origin_branch_deleted: z.boolean() }).nullish(),
  })
  .transform(({ git, manual_steps, would_stop, land, ...rest }) => ({
    ...rest,
    // Present only on what `--land` answered.
    ...(land ? { land: { base: land.base, branchDeleted: land.branch_deleted, originBranchDeleted: land.origin_branch_deleted } } : {}),
    git: git && {
      level: git.level,
      branch: git.branch,
      commit: git.commit,
      pushed: git.pushed,
      pullRequest: git.pull_request,
      merged: git.merged,
    },
    manualSteps: manual_steps.map(withoutPaths),
    wouldStop: would_stop.map(withoutPaths),
  }));
export type Upgrade = z.output<typeof Upgrade>;

/**
 * What upgrading the project's Jig would do (`jig upgrade --dry-run`), changing nothing: the versions, the steps the
 * release asks for by hand and every reason a real run would not start.
 */
export async function planUpgrade(root: string, platform: NodeJS.Platform = process.platform): Promise<Upgrade> {
  return parsed(Upgrade, (await readJson(root, ['upgrade', '--dry-run'], platform, PLAN_TIMEOUT_MS)).data);
}

/** `jig upgrade --land` asks the forge, fetches and fast-forwards: network round trips, never a prompt. */
const LAND_TIMEOUT_MS = 2 * 60_000;

/**
 * Brings an upgrade that ended in a pull request into the project's main checkout once the forge merged it
 * (`jig upgrade --land`, Jig 0.39.0): checks the base branch out, fast-forwards it to origin's, lets the upgrade's
 * branch go. Answers outcome `landed` or `nothing-to-do`; refused `not-merged` while the pull request is open, and
 * `upgrade-blocked` with its reasons for a dirty tree, another branch checked out or a base that cannot fast-forward —
 * nothing touched either way. It never stashes and never forces.
 */
export async function landUpgrade(root: string, platform: NodeJS.Platform = process.platform): Promise<Upgrade> {
  return parsed(Upgrade, (await readJson(root, ['upgrade', '--land'], platform, LAND_TIMEOUT_MS)).data);
}

/**
 * Upgrades the project's Jig (`jig upgrade`) in its main checkout, on a branch, as far as its `agent.git` lets Jig take
 * it — at `merge` Jig waits for CI first. Refused as `upgrade-blocked`, with its reasons, before anything is touched;
 * any other refusal, a failed push or pull request after the commit included, is `failed`.
 */
export async function runUpgrade(root: string, platform: NodeJS.Platform = process.platform): Promise<Upgrade> {
  return parsed(Upgrade, (await readJson(root, ['upgrade'], platform, UPGRADE_TIMEOUT_MS)).data);
}

/** Housekeeping fetches, asks the forge and may delete branches on origin: network round trips, never a terminal prompt. */
const HOUSEKEEPING_TIMEOUT_MS = 2 * 60_000;

/**
 * A path in the project's own `.ai/`, as housekeeping's report names its trash (`moved to .ai/runtime/trash/<date>/`),
 * and a trash day the way it names one it deletes, from `.ai/runtime/` (`delete trash/<date> (N days old)`).
 */
const PROJECT_PATH = /(?<![\w./~-])(?:\.ai\/|trash\/\d{4}-\d{2}-\d{2})[^\s,)`'"]*/g;

/**
 * Tidies the project as Jig's session hook does once a day (`jig housekeeping`): merged tasks' workspaces to the trash,
 * finished tasks out of the queue, the forge cache written, merged branches deleted as far as the project's settings
 * let Jig. It prints no JSON: its report is answered as Jig printed it, a line each, grouping kept, with every path cut —
 * the absolute ones, the project's own `.ai/…` and a trash day it deletes. Exit 3 is a run that finished with something
 * left for a person — a task to consolidate, a wrong base, an archive refused —, its report answered as any other. Jig's
 * warnings on stderr (a task not archived, the queue not pruned) come first: the report points up at them ("the reason
 * is above"). Another run holding the clone is a report too, Jig's `skipping` line. A failure throws JigRefusal
 * `failed` with Jig's error lines, without a path; past the limit, `timeout`.
 */
export async function housekeeping(
  root: string,
  platform: NodeJS.Platform = process.platform,
  timeout = HOUSEKEEPING_TIMEOUT_MS,
): Promise<string[]> {
  let out: Ran;
  try {
    out = await ran(root, ['housekeeping'], platform, timeout);
  } catch (error) {
    if (timedOut(error)) throw new JigRefusal('timeout');
    const ended = error as {
      code?: unknown;
      stdout?: string;
      stderr?: string;
    };
    if (ended.code !== 3) {
      const reasons = (ended.stderr ?? '').split('\n').flatMap((line) => {
        const m = /^jig: error: (?:housekeeping: )?(.+)$/.exec(line.trim());
        return m?.[1] ? [withoutPaths(m[1]).replace(PROJECT_PATH, '…')] : [];
      });
      throw new JigRefusal('failed', reasons);
    }
    out = { stdout: ended.stdout ?? '', stderr: ended.stderr ?? '' };
  }
  const lines = (text: string) =>
    text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => withoutPaths(line).replace(PROJECT_PATH, '…'));
  return [...lines(out.stderr), ...lines(out.stdout)];
}

/** The parts of Housekeeping's report that only tell what is there, changing nothing: left out of its summary. */
const ONLY_TOLD = /^(in progress|filed, not started|already in the archive|kept, cannot tell|dry run)/;

/**
 * What Housekeeping changed, in a few words for the page, read from its report here — the one place that knows its words: each section that did something with its
 * count (`removed 6`), and the branches and worktrees it deleted counted; `null` when it changed nothing. The whole
 * report stays a press away.
 */
export function housekeepingSummary(report: string[]): string | null {
  const parts: string[] = [];
  let branches = 0;
  let worktrees = 0;
  for (const line of report) {
    if (/^\s/.test(line) || line.trim() === '' || ONLY_TOLD.test(line)) continue;
    if (/^housekeeping: deleted branch /.test(line)) branches += 1;
    else if (/^worktree removed: /.test(line)) worktrees += line.slice('worktree removed: '.length).split(', ').length;
    else {
      const section = /^(.+?) \((\d+)\):/.exec(line);
      if (section) parts.push(`${section[1]} ${section[2]}`);
    }
  }
  if (worktrees) parts.push(`${worktrees} ${worktrees === 1 ? 'worktree' : 'worktrees'} removed`);
  if (branches) parts.push(`${branches} ${branches === 1 ? 'branch' : 'branches'} deleted`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Marks the person's own commits on staging as known (`jig staging ack --expect <n>`, Jig 0.46.0) — the ones the
 * `staging-unowned` item counts — so that the item goes until a new one lands. It reads only the clone, never origin.
 * `expect` is the count the person was shown: when it has moved since, Jig refuses and writes nothing, and so does this,
 * `stale-revision`; Jig says so only in its message (`… now, not <n>; …`). It prints no JSON. Any other refusal is
 * `failed` with Jig's error lines, without a path; past the limit, `timeout`.
 */
export async function ackStaging(
  root: string,
  expect: number,
  platform: NodeJS.Platform = process.platform,
  timeout = STAGING_WRITE_TIMEOUT_MS,
): Promise<void> {
  try {
    await ran(root, ['staging', 'ack', '--expect', String(expect)], platform, timeout);
  } catch (error) {
    if (timedOut(error)) throw new JigRefusal('timeout');
    const reasons = ((error as { stderr?: string }).stderr ?? '').split('\n').flatMap((line) => {
      const m = /^jig: error: (?:staging ack: )?(.+)$/.exec(line.trim());
      return m?.[1] ? [withoutPaths(m[1])] : [];
    });
    if (reasons.some((r) => /\bnow, not \d+\b/.test(r))) throw new JigRefusal('stale-revision');
    throw new JigRefusal('failed', reasons);
  }
}

/** `jig refresh` fetches origin as the clone's own account: a network round trip Jig bounds, never a prompt. */
const REFRESH_TIMEOUT_MS = 2 * 60_000;

/**
 * What `jig refresh` did, without git's messages or a path: `base.message` is git's own text, naming files, and
 * `checked_out_in` a worktree's path; the page says each outcome in its own words.
 */
const Refreshed = z
  .object({
    fetch: z.object({ outcome: z.enum(['done', 'failed', 'skipped']), fetched_at: maybe }),
    base: z.object({
      name: text,
      outcome: z.enum(['fast-forwarded', 'up-to-date', 'blocked-by-changes', 'checked-out-elsewhere', 'diverged', 'missing']),
      from: maybe,
      to: maybe,
    }),
    writes: z.array(z.object({ target: text, branch: text, reason: z.enum(['merged', 'landed', 'closed', 'dropped']) })),
  })
  .transform(({ fetch, base, writes }) => ({
    fetch: fetch.outcome,
    fetchedAt: fetch.fetched_at,
    base: { name: base.name, outcome: base.outcome, from: base.from, to: base.to },
    writes,
  }));
export type Refreshed = z.output<typeof Refreshed>;

/**
 * Brings the clone up to origin (`jig refresh`, Jig 0.45.0): fetches, then fast-forwards the base without moving the
 * person's checkout, and closes Jig's own writes that are over. A base that cannot move is an answer, not a refusal.
 */
export async function refresh(root: string, platform: NodeJS.Platform = process.platform): Promise<Refreshed> {
  return parsed(Refreshed, (await readJson(root, ['refresh'], platform, REFRESH_TIMEOUT_MS)).data);
}

/** The first Jig whose `refresh --forge` rereads the pull requests of the tasks into the clone's forge cache. */
export const FORGE_REFRESH_JIG_VERSION = '1.1.0';

/**
 * What `jig refresh --forge` did to the forge cache (Jig 1.1.0): `written` when it asked the forge, `unavailable` when
 * the forge did not answer (the last cache stays), `none` when there is no forge for this clone. Jig answers all three with exit 0.
 */
const ForgeRefreshed = z
  .object({ forge: z.object({ outcome: z.enum(['written', 'unavailable', 'none']), message: maybe }) })
  .transform(({ forge }) => ({ outcome: forge.outcome, message: forge.message && withoutPaths(forge.message) }));
export type ForgeRefreshed = z.output<typeof ForgeRefreshed>;

/**
 * Asks the forge for the pull requests of the project's tasks and writes them to the forge cache only (`jig refresh --forge`,
 * Jig 1.1.0) — nothing in the clone moves, and the clone's revision rises only when a fact changed. It asks the forge, so
 * it runs on a timer's turn, not at every read, and only for a project with a pull request that is not over.
 */
export async function refreshForge(root: string, platform: NodeJS.Platform = process.platform): Promise<ForgeRefreshed> {
  return parsed(ForgeRefreshed, (await readJson(root, ['refresh', '--forge'], platform, FORGE_READ_TIMEOUT_MS)).data);
}

/** `jig checkout base` fetches nothing but may fast-forward the base and waits for git's lock. */
const CHECKOUT_TIMEOUT_MS = 60_000;

/** What `jig checkout base` did, without a path: the branch left, the base now checked out, how the task finished. */
const Switched = z
  .object({ from: text, to: text, task: maybe.optional(), finished: text, head: text, fast_forwarded: z.boolean() })
  .transform(({ from, to, task, finished, head, fast_forwarded }) => ({
    from,
    to,
    task: task ?? null,
    finished,
    head,
    fastForwarded: fast_forwarded,
  }));
export type Switched = z.output<typeof Switched>;

/**
 * Switches the checkout off a finished task's branch to the base (`jig checkout base --from <branch>`). `--from` is the
 * stale-card guard: Jig refuses `checkout-moved` when the checkout is on another branch. The command takes no
 * `--revision`.
 */
export async function checkoutBase(
  root: string,
  from: string,
  platform: NodeJS.Platform = process.platform,
  timeout = CHECKOUT_TIMEOUT_MS,
): Promise<Switched> {
  return parsed(Switched, (await readJson(root, ['checkout', 'base', '--from', from], platform, timeout)).data);
}

/** `jig self-update` pulls the framework source's git remote: a network round trip, never a prompt (Jig sets it so). */
const SELF_UPDATE_TIMEOUT_MS = 2 * 60_000;

/** `jig version --json` asks for the newest release within 5 s when its answer is older than 6 hours. */
const MACHINE_VERSION_TIMEOUT_MS = 15_000;

/**
 * The first Jig whose `jig version --json` names the newest release beside its own version: Jig UI shows both in its
 * header (task `jig-version-header`). An older one refuses `--json` there, and the header says nothing about Jig.
 */
export const MACHINE_VERSION_JIG_VERSION = '0.46.0';

/** The Jig on this machine and the newest release, as `jig version --json` says them; `latest` is `null` while unknown. */
export interface MachineJig {
  installed: string;
  latest: string | null;
}

const machineJigShape = z.object({ installed: text, latest: maybe });

/**
 * This machine's own Jig and the newest release (`jig version --json`): the `jig` on PATH, the one Jig itself calls the
 * machine's (`jig_global_executable`), run in the home folder, outside any project — a project's `.ai/scripts/jig` would
 * name that project's copy. Jig keeps the newest release for 6 hours and asks its origin itself, within 5 s, when it is
 * older. `null` whatever goes wrong — no `jig` on PATH, a Jig older than 0.46.0, a shape this Jig UI does not read, no
 * answer in time —: the header then says nothing about Jig.
 */
export async function readMachineJig(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<MachineJig | null> {
  if (stopping) return null;
  const clean = withoutTokens(env, platform);
  try {
    // Fixed words, never a person's. On Windows Jig is sourced, as `ran` does, from where Git's bash finds it.
    const running =
      platform === 'win32'
        ? run(await bash(platform), ['-c', '. "$(command -v jig)" version --json'], {
            cwd: home,
            timeout: MACHINE_VERSION_TIMEOUT_MS,
            env: clean,
          })
        : leading(await bash(platform), ['-c', 'jig version --json'], home, clean, MACHINE_VERSION_TIMEOUT_MS);
    runs.set(running.child, running);
    let stdout: string;
    try {
      ({ stdout } = await running);
    } finally {
      runs.delete(running.child);
    }
    const envelope: unknown = JSON.parse(stdout);
    if (!isObject(envelope) || envelope.schema !== 1 || !isObject(envelope.data)) return null;
    const read = machineJigShape.safeParse(envelope.data);
    return read.success ? read.data : null;
  } catch {
    return null;
  }
}

/**
 * Moves this machine's Jig — the framework checkout every project upgrades from — to its newest release (`jig self-update`),
 * run through a project's Jig, which hands it to the machine's. It touches no project. It prints no JSON:
 * what it did is its last line, as `self-update: updated 0.37.0 -> 0.38.0 (abc1234)`. A failure throws JigRefusal
 * `failed` with Jig's error lines, as `jig: error: self-update: <why>`, without a path.
 */
export async function selfUpdate(root: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  let stdout: string;
  try {
    stdout = await jig(root, ['self-update'], platform, SELF_UPDATE_TIMEOUT_MS);
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr ?? '';
    const reasons = stderr.split('\n').flatMap((line) => {
      const m = /^jig: error: (?:self-update: )?(.+)$/.exec(line.trim());
      return m?.[1] ? [withoutPaths(m[1])] : [];
    });
    throw new JigRefusal('failed', reasons);
  }
  const lines = stdout.trim().split('\n');
  return withoutPaths(lines.at(-1)?.trim() ?? '');
}
