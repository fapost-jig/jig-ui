import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { streamSSE } from 'hono/streaming';
import { validator } from 'hono/validator';
import { columns, placeOf } from '../board/columns.js';
import {
  ARTIFACT_KINDS,
  type ArtifactKind,
  type ItemPlace,
  type DocumentDecision,
  type KnowledgeDecision,
  type Place,
  type ProjectSource,
  RegistryUnreadable,
  SPEC_DOCUMENTS,
  type SpecDocument,
  type TaskWrite,
  type Written,
} from '../source/project-source.js';
import type { Newer } from '../release.js';
import { localOnly, tokenAccess } from './access.js';

/**
 * Reads the version from the package's own package.json. The relative path is the same from
 * `server/http/` (tests) and `dist/http/` (published), as both sit two levels below the root.
 */
export function readPackageVersion(): string {
  const url = new URL('../../package.json', import.meta.url);
  const pkg = JSON.parse(readFileSync(url, 'utf8')) as { version: string };
  return pkg.version;
}

/** The built page: `dist/web`, next to `dist/http` where this file runs when published. */
export const DEFAULT_WEB_ROOT = fileURLToPath(new URL('../web', import.meta.url));

export interface AppOptions {
  /** The port the server listens on; `Host` and `Origin` must name it. */
  port: number;
  /** This start's token; the browser swaps it for a cookie that every API call must carry. */
  token: string;
  /** Where the connected projects are read and changed. */
  source: ProjectSource;
  version?: string;
  /** Directory of the built page. */
  webRoot?: string;
  /** Shuts the server down; `POST /api/instance/stop` calls it after answering. Without it the route is absent. */
  stop?: () => void;
  /** A newer Jig UI on npm, asked by the running instance only (`server/release.ts`); without it nothing is asked. */
  newer?: () => Promise<Newer | null>;
}

/** How often an idle stream sends a comment, so a closed tab is noticed and its subscription ends. */
const PING_MS = 30_000;

const refuse = <S extends 404 | 409 | 422 | 500>(c: Context, status: S, code: string, message: string) =>
  c.json({ error: { code, message } }, status);

/** The path the person typed, absolute; `~/` stands for their home. */
function absolute(path: unknown): string | undefined {
  if (typeof path !== 'string') return undefined;
  const expanded = path.trim().replace(/^~(?=$|[\\/])/, homedir());
  return isAbsolute(expanded) ? expanded : undefined;
}

const isId = (v: unknown): v is string => typeof v === 'string' && v !== '';
/** A branch name as git allows one, led by neither `-` nor `.`: it reaches Jig's `--from`, though only after the read lists it. */
const isBranch = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(v) && !/\.\.|\/\/|\/\.|\.lock(\/|$)|[./]$/.test(v);
const isRevision = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const field = (body: unknown, key: string): unknown =>
  typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;

/** Where a drop puts a task: after another, or to the top or bottom of its level; `undefined` for anything else. */
function place(v: unknown): Place | undefined {
  if (v === 'top' || v === 'bottom') return v;
  const [after, before] = [field(v, 'after'), field(v, 'before')];
  return isId(after) ? { after } : isId(before) ? { before } : undefined;
}

/** A priority as the page sends it: 0 to 5, or `null` for none. */
const isPriority = (v: unknown): v is number | null => v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 5);

/** A kind of document Jig keeps for a task (`jig task artifact`). */
const isArtifactKind = (v: string): v is ArtifactKind => (ARTIFACT_KINDS as readonly string[]).includes(v);

/** A document Jig reads of a spec (`jig spec read`). */
const isSpecDocument = (v: string): v is SpecDocument => (SPEC_DOCUMENTS as readonly string[]).includes(v);

/** A new task's id as Jig takes one (`jig_valid_id`): never empty, never led by `.` or `-`, so never a flag. */
const isNewId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(v);

/** A goal as `jig task new --goal` takes one: a line of text, at most 500 characters; Jig refuses the rest as `usage`. */
const isGoal = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 500 && !/[\r\n]/.test(v);

/** A setting's name as Jig spells one (`agent.git`): words joined by dots, never a flag. */
const isKey = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(v);

/** A setting's value as the page sends one: a line of at most 500 characters; Jig checks the rest, an empty one included. */
const isValue = (v: unknown): v is string => typeof v === 'string' && v.length <= 500 && !/[\r\n]/.test(v);

/** A reason as Jig takes one with an abandon or a dependency: a line of text without a tab, at most 500 characters. */
const isReason = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 500 && !/[\r\n\t]/.test(v);

/** An answer to a task's design as Jig's `--answer` takes one: a line of text without a tab, never blank, at most 2000 characters. */
const isAnswer = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 2000 && !/[\r\n\t]/.test(v);

/** A person's write on a task the page runs, by the id of Jig's action that offers it (`answer-gate` among them). */
const isTaskWrite = (v: unknown): v is TaskWrite =>
  v === 'approve-gate' || v === 'answer-gate' || v === 'abandon' || v === 'archive' || v === 'unarchive' || v === 'drop-item';

/** An item of Jig's queue a task waits for: `task:<id>` or `epic:<spec>`, the id never a flag. */
const isQueueRef = (v: unknown): v is string => typeof v === 'string' && /^(task|epic):[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(v);

/** A login on the forge as `jig task request-review --reviewer` takes one: never empty, never led by `-`, so never a flag. */
const isLogin = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);

/** The logins a review is asked of: one to twenty, each once; `undefined` where any is invalid. */
function logins(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > 20 || !v.every(isLogin)) return undefined;
  return new Set(v).size === v.length ? v : undefined;
}

/** A decision on a knowledge document, as Jig's command is named: `reviewed` keeps a changed linked file. */
const isDecision = (v: unknown): v is KnowledgeDecision => v === 'accept' || v === 'reject' || v === 'reviewed';

/** Documents and how each was decided, each document once and at least one; `undefined` where any is invalid. */
function documentDecisions(v: unknown): DocumentDecision[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const decisions = v.map((d: unknown) => ({ doc: field(d, 'doc'), decision: field(d, 'decision') }));
  if (!decisions.every((d): d is DocumentDecision => isId(d.doc) && isDecision(d.decision))) return undefined;
  return new Set(decisions.map((d) => d.doc)).size === decisions.length ? decisions : undefined;
}

/** A roadmap phase's number, `## Phase <n>`. */
const isPhase = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/**
 * A new item's words: a line of at most 500 characters, not blank. Not led by a backticked id and a dash either: Jig would
 * read the item as filed to that task, which may not exist; a task is filed through File task.
 */
const isItemText = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= 500 && !/[\r\n]/.test(v) && !/^\s*`[^`\s]+`\s+(?:—|--?)\s/.test(v);

/** Where a moved item goes: after another item, to the top of its phase, or to the bottom of another phase. */
function itemPlace(v: unknown): ItemPlace | undefined {
  if (v === 'top') return v;
  const [after, phase] = [field(v, 'after'), field(v, 'phase')];
  return isId(after) ? { after } : isPhase(phase) ? { phase } : undefined;
}

/** The body of a person's write on a task: the task, the action of Jig's it runs, its reason — an abandon's only —, its answer — an `answer-gate`'s only — and the revision; `undefined` where invalid. */
function writeAt(body: unknown): {
  task?: string;
  action?: TaskWrite;
  reason?: string;
  answer?: string;
  revision?: number;
} {
  const [task, action, reason, answer, revision] = ['task', 'action', 'reason', 'answer', 'revision'].map((k) => field(body, k));
  return {
    task: isId(task) ? task : undefined,
    action: isTaskWrite(action) ? action : undefined,
    reason: isReason(reason) ? reason : undefined,
    answer: isAnswer(answer) ? answer : undefined,
    revision: isRevision(revision) ? revision : undefined,
  };
}

/** The body of a change of what a task waits for: the task, the queue item, the reason a new one needs, and the revision. */
function dependAt(body: unknown): {
  task?: string;
  on?: string;
  reason?: string;
  revision?: number;
} {
  const [task, on, reason, revision] = ['task', 'on', 'reason', 'revision'].map((k) => field(body, k));
  return {
    task: isId(task) ? task : undefined,
    on: isQueueRef(on) ? on : undefined,
    reason: isReason(reason) ? reason : undefined,
    revision: isRevision(revision) ? revision : undefined,
  };
}

/** The body of a write that names only a task: the task and the revision it was read at, `undefined` where invalid. */
function taskAt(body: unknown) {
  const [task, revision] = [field(body, 'task'), field(body, 'revision')];
  return { task: isId(task) ? task : undefined, revision: isRevision(revision) ? revision : undefined };
}

/** What a write came to, in the API's form. A refusal names no path: Jig's code goes on, and its reasons with the paths cut out. */
function written(c: Context, w: Written | undefined) {
  if (w?.state === 'written') return c.json({ written: true as const }, 200);
  return unwritten(c, w);
}

/** A write that wrote nothing, in the API's form: no such project, one not ready, or Jig's refusal. */
function unwritten(c: Context, w: Exclude<Written, { state: 'written' }> | undefined) {
  if (w === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
  if (w.state !== 'refused') return c.json({ project: w }, 200);
  if (w.code === 'stale-revision') return refuse(c, 409, w.code, 'The project changed since the board was read.');
  if (w.code === 'not-found') return refuse(c, 404, w.code, 'This project has no live task with this id.');
  if (w.code === 'incompatible') {
    return refuse(c, 422, w.code, 'Jig answered in a form this Jig UI does not read, and may have made the change: update Jig UI.');
  }
  if (w.code === 'timeout') {
    return refuse(
      c,
      422,
      w.code,
      'Jig did not answer in time, and may have made the change: look at the project again before you try once more.',
    );
  }
  // Jig's own reasons, where the command gave them (a close): the person sees why, not only a code.
  if (w.reasons) return c.json({ error: { code: w.code, message: 'Jig refused the change.', reasons: w.reasons } }, 422);
  return refuse(c, 422, w.code, 'Jig refused the change.');
}

/**
 * What marking the person's work on staging as known came to, where it was not marked: each outcome in words that say
 * whether the bell is still to be trusted — a limit passed may have marked it, a refusal never did.
 */
function notMarked(c: Context, w: Exclude<Written, { state: 'written' }> | undefined) {
  if (w === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
  if (w.state !== 'refused') {
    return refuse(c, 422, w.state, 'The project cannot be read now, so nothing was marked: its card says why.');
  }
  if (w.code === 'stale-revision') {
    return refuse(c, 409, w.code, 'Your work on staging changed since the card was read: look at the list again.');
  }
  if (w.code === 'upgrading') return refuse(c, 409, w.code, "The project's Jig is being upgraded; try again once that ends.");
  if (w.code === 'timeout') {
    return refuse(
      c,
      422,
      w.code,
      'Jig did not answer in time: this machine may be busy. If the bell is still lit once the project is read again, nothing was marked: try again.',
    );
  }
  if (w.code === 'incompatible') {
    return refuse(c, 422, w.code, 'Jig answered in a form this Jig UI does not read, so nothing was marked: update Jig UI.');
  }
  if (w.reasons?.length) {
    return c.json({ error: { code: w.code, message: 'Jig did not mark your work on staging as known.', reasons: w.reasons } }, 422);
  }
  return refuse(
    c,
    422,
    w.code,
    'Jig failed without saying why. If the bell is still lit, nothing was marked: run jig staging ack in the project to see what it says.',
  );
}

/**
 * What a roadmap edit came to, as `written` says, with Jig's note — whose step is next, or what failed after the commit,
 * `null` for none.
 */
function edited(c: Context, w: Written | undefined) {
  if (w?.state === 'written') return c.json({ written: true as const, note: w.note ?? null }, 200);
  return unwritten(c, w);
}

/**
 * What knowledge decisions came to, as `edited` says; a refusal names the document it is about, `null` for none —
 * `stale-revision` and `not-found` too, with their own statuses.
 */
function decided(c: Context, w: Written | undefined) {
  if (w?.state !== 'refused') return edited(c, w);
  const status = w.code === 'stale-revision' ? 409 : w.code === 'not-found' ? 404 : 422;
  return c.json({ error: { code: w.code, message: 'Jig did not decide them.', reasons: w.reasons ?? [], doc: w.doc ?? null } }, status);
}

/** An upgrade refused before it ran, in the API's form: under way already, none to make, or Jig's code and its reasons. */
function upgradeRefused(c: Context, code: string, reasons: string[] = []) {
  if (code === 'running') return refuse(c, 409, code, 'An upgrade of this project is under way.');
  if (code === 'not-found') return refuse(c, 404, code, 'This project shows no upgrade of Jig to make.');
  if (reasons.length) return c.json({ error: { code, message: 'Jig refused the upgrade.', reasons } }, 422);
  return refuse(c, 422, code, 'Jig refused the upgrade.');
}

/**
 * The API, chained so that its type carries every route's answers: the page derives its types
 * from `AppType` and never declares them a second time.
 */
function apiRoutes(source: ProjectSource, version: string, stop?: () => void, newer?: () => Promise<Newer | null>) {
  return (
    new Hono()
      // The CLI's check that an instance is up: it never waits on anything outside this process.
      .get('/api/instance', (c) => c.json({ version }, 200))

      // A newer Jig UI on npm; the registry may take seconds (adr-20261031-jig-ui-asks-npm-for-a-newer-release).
      .get('/api/instance/newer', async (c) => c.json({ newer: (await newer?.()) ?? null }, 200))

      // This machine's Jig and the newest Jig released, as that Jig says them; Jig may ask its origin, within 5 s.
      .get('/api/instance/jig', async (c) => c.json({ jig: await source.machineJig() }, 200))

      .post('/api/instance/stop', (c) => {
        if (!stop) return refuse(c, 404, 'not-found', 'This instance cannot be stopped from here.');
        // After the reply is written, or the caller sees a cut connection instead of the 202.
        setTimeout(stop, 50);
        return c.json({ stopping: true }, 202);
      })

      .get('/api/workspace', async (c) => c.json({ projects: await source.workspace(), machine: source.machine() }, 200))

      // The page lists these at once and reads each on its own: one slow project no longer holds the others.
      .get('/api/projects', async (c) => c.json({ projects: await source.connected() }, 200))

      .get('/api/projects/:id', async (c) => {
        const project = await source.project(c.req.param('id'));
        if (project === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ project }, 200);
      })

      // Moves this machine's Jig to its newest release and answers once it has: a git fetch, not minutes.
      .post('/api/self-update', async (c) => {
        const run = await source.selfUpdate();
        if (run.state === 'done') return c.json({ said: run.said }, 200);
        if (run.state === 'failed')
          return c.json({ error: { code: 'failed', message: 'Jig could not update itself on this machine.', reasons: run.reasons } }, 422);
        if (run.code === 'running') return refuse(c, 409, run.code, 'An upgrade is under way; try again once it ends.');
        return refuse(c, 404, run.code, 'No connected project has a Jig to run jig self-update through.');
      })

      // Answered at once: the projects are upgraded one at a time in the server, and the workspace shows each.
      .post('/api/upgrade-all', async (c) => {
        const started = await source.upgradeAll();
        if (started.state === 'started') return c.json({ started: true as const }, 202);
        return refuse(c, 409, started.code, 'An upgrade is under way; try again once it ends.');
      })

      .delete('/api/upgrade-all', (c) => {
        source.dismissUpgradeAll();
        return c.body(null, 204);
      })

      .get('/api/projects/:id/board', async (c) => {
        const id = c.req.param('id');
        const read = await source.tasks(id);
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ board: read }, 200);
        const { state, finishedCount, revision } = read;
        return c.json({ board: { id, state, columns: columns(read.tasks, read.stagingFlow), finishedCount, revision } }, 200);
      })

      // Read through the project's Jig at each call, for the list the person opened; not under /tasks/, where a task may be called `finished`.
      .get('/api/projects/:id/finished', async (c) => {
        const read = await source.finished(c.req.param('id'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ finished: read }, 200);
      })

      .get('/api/projects/:id/tasks/:task', async (c) => {
        const read = await source.task(c.req.param('id'), c.req.param('task'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ task: read }, 200);
        if (read.task === null) return refuse(c, 404, 'not-found', 'This project has no live task with this id.');
        return c.json({ task: { state: read.state, ...read.task, column: placeOf(read.task), revision: read.revision } }, 200);
      })

      // A task's documents, read through the project's Jig at each call: the list, then one as it is written.
      .get('/api/projects/:id/tasks/:task/artifacts', async (c) => {
        const read = await source.artifacts(c.req.param('id'), c.req.param('task'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ artifacts: read }, 200);
        if (read.artifacts === null) return refuse(c, 404, 'not-found', 'This project has no task with this id.');
        return c.json({ artifacts: { state: read.state, artifacts: read.artifacts } }, 200);
      })

      .get('/api/projects/:id/tasks/:task/artifacts/:kind', async (c) => {
        const kind = c.req.param('kind');
        if (!isArtifactKind(kind))
          return refuse(c, 422, 'usage', `Jig keeps no document of this kind; it keeps ${ARTIFACT_KINDS.join(', ')}.`);
        const read = await source.artifact(c.req.param('id'), c.req.param('task'), kind);
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ artifact: read }, 200);
        if (read.artifact === null) return refuse(c, 404, 'not-found', 'This task has no such document.');
        return c.json({ artifact: { state: read.state, ...read.artifact } }, 200);
      })

      // The settings, read through the project's Jig at each call: the project's, and the person's own in this clone.
      // Whom the forge offers to review a pull request into the staging branch: Jig asks the forge, so only on a press.
      .get('/api/projects/:id/reviewers', async (c) => {
        const read = await source.reviewers(c.req.param('id'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ reviewers: read }, 200);
      })

      // Where a task's pull request stands on the forge now: Jig asks the forge, so only on a press, and only for a task
      // Jig offered it on in the last read.
      .get('/api/projects/:id/tasks/:task/pr-status', async (c) => {
        const read = await source.prStatus(c.req.param('id'), c.req.param('task'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ prStatus: read }, 200);
      })

      .get('/api/projects/:id/settings', async (c) => {
        const read = await source.settings(c.req.param('id'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ settings: read }, 200);
      })

      // What waits for a person's decision in the project's knowledge, read through its Jig at each call; paths in it are
      // the project's own, relative to it (adr-20261106-knowledge-decisions-from-the-page).
      .get('/api/projects/:id/knowledge', async (c) => {
        const read = await source.knowledge(c.req.param('id'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ knowledge: read }, 200);
      })

      .get('/api/projects/:id/knowledge/:doc/diff', async (c) => {
        const read = await source.knowledgeDiff(c.req.param('id'), c.req.param('doc'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ diff: read }, 200);
        if (read.diff === null) return refuse(c, 404, 'not-found', 'This project has no stub with this id whose linked file changed.');
        return c.json({ diff: { state: read.state, ...read.diff } }, 200);
      })

      // A proposed document's whole file and the file a stub links, as the project has them.
      .get('/api/projects/:id/knowledge/:doc/text', async (c) => {
        const read = await source.knowledgeText(c.req.param('id'), c.req.param('doc'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ text: read }, 200);
        if (read.text === null) return refuse(c, 404, 'not-found', 'This project proposes no document with this id.');
        return c.json({ text: { state: read.state, ...read.text } }, 200);
      })

      // One of a spec's documents as it is written: only the words, never where the file is.
      .get('/api/projects/:id/specs/:spec/documents/:kind', async (c) => {
        const kind = c.req.param('kind');
        if (!isSpecDocument(kind))
          return refuse(c, 422, 'usage', `Jig reads a spec's documents of these kinds: ${SPEC_DOCUMENTS.join(', ')}.`);
        const read = await source.specText(c.req.param('id'), c.req.param('spec'), kind);
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (read.state !== 'ready') return c.json({ text: read }, 200);
        if (read.text === null) return refuse(c, 404, 'not-found', 'Jig lists no spec with this document.');
        return c.json({ text: { state: read.state, ...read.text } }, 200);
      })

      .get('/api/projects/:id/specs', async (c) => {
        const read = await source.specs(c.req.param('id'));
        if (read === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ specs: read }, 200);
      })

      // Read again: a project Jig could not read, read now rather than on the next change or the minute's rescan.
      .post('/api/projects/:id/read', async (c) => {
        const project = await source.readAgain(c.req.param('id'));
        if (project === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.json({ project }, 200);
      })

      // A write carries the revision of the board it was based on; Jig refuses it if anything was written since.
      .post(
        '/api/projects/:id/queue/move',
        validator('json', (body: unknown) => {
          const [task, revision] = [field(body, 'task'), field(body, 'revision')];
          return {
            task: isId(task) ? task : undefined,
            place: place(field(body, 'place')),
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { task, place, revision } = c.req.valid('json');
          if (task === undefined || place === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give a task, where it goes and the revision it was read at.');
          }
          return written(c, await source.move(c.req.param('id'), task, place, revision));
        },
      )

      .post(
        '/api/projects/:id/queue/priority',
        validator('json', (body: unknown) => {
          const [task, priority, revision] = [field(body, 'task'), field(body, 'priority'), field(body, 'revision')];
          return {
            task: isId(task) ? task : undefined,
            // `undefined` for anything but 0 to 5 or null: a priority left out is no priority of none
            priority: isPriority(priority) ? priority : undefined,
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { task, priority, revision } = c.req.valid('json');
          if (task === undefined || priority === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give a task, a priority from 0 to 5 or null, and the revision it was read at.');
          }
          return written(c, await source.prioritise(c.req.param('id'), task, priority, revision));
        },
      )

      // An epic is named by its spec and ordered among the top level of the queue, as a task is in its own level.
      .post(
        '/api/projects/:id/queue/epic/move',
        validator('json', (body: unknown) => {
          const [epic, revision] = [field(body, 'epic'), field(body, 'revision')];
          return {
            epic: isId(epic) ? epic : undefined,
            place: place(field(body, 'place')),
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { epic, place, revision } = c.req.valid('json');
          if (epic === undefined || place === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give an epic, where it goes and the revision it was read at.');
          }
          return written(c, await source.moveEpic(c.req.param('id'), epic, place, revision));
        },
      )

      .post(
        '/api/projects/:id/queue/epic/priority',
        validator('json', (body: unknown) => {
          const [epic, priority, revision] = [field(body, 'epic'), field(body, 'priority'), field(body, 'revision')];
          return {
            epic: isId(epic) ? epic : undefined,
            priority: isPriority(priority) ? priority : undefined,
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { epic, priority, revision } = c.req.valid('json');
          if (epic === undefined || priority === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give an epic, a priority from 0 to 5 or null, and the revision it was read at.');
          }
          return written(c, await source.prioritiseEpic(c.req.param('id'), epic, priority, revision));
        },
      )

      // A roadmap edit: Jig commits it on the spec's branch in a tree of its own, never in the person's checkout.
      .post(
        '/api/projects/:id/specs/items/add',
        validator('json', (body: unknown) => {
          const [spec, phase, text, revision] = [field(body, 'spec'), field(body, 'phase'), field(body, 'text'), field(body, 'revision')];
          return {
            spec: isId(spec) ? spec : undefined,
            phase: isPhase(phase) ? phase : undefined,
            text: isItemText(text) ? text : undefined,
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { spec, phase, text, revision } = c.req.valid('json');
          if (spec === undefined || phase === undefined || text === undefined || revision === undefined) {
            return refuse(
              c,
              422,
              'usage',
              'Give a spec, a phase, the item on one line not led by a task id, and the revision it was read at.',
            );
          }
          return edited(c, await source.addItem(c.req.param('id'), spec, phase, text, revision));
        },
      )

      .post(
        '/api/projects/:id/specs/items/move',
        validator('json', (body: unknown) => {
          const [spec, item, revision] = [field(body, 'spec'), field(body, 'item'), field(body, 'revision')];
          return {
            spec: isId(spec) ? spec : undefined,
            item: isId(item) ? item : undefined,
            place: itemPlace(field(body, 'place')),
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { spec, item, place, revision } = c.req.valid('json');
          if (spec === undefined || item === undefined || place === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give a spec, an item, where it goes and the revision it was read at.');
          }
          return edited(c, await source.moveItem(c.req.param('id'), spec, item, place, revision));
        },
      )

      // A new task is filed with its goal and named on the item in one write; a live task is named as it is.
      .post(
        '/api/projects/:id/specs/items/file',
        validator('json', (body: unknown) => {
          const [spec, item, task, goal, revision] = [
            field(body, 'spec'),
            field(body, 'item'),
            field(body, 'task'),
            field(body, 'goal'),
            field(body, 'revision'),
          ];
          return {
            spec: isId(spec) ? spec : undefined,
            item: isId(item) ? item : undefined,
            task: isNewId(task) ? task : undefined,
            goal: goal === undefined || goal === null ? null : isGoal(goal) ? goal : undefined,
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { spec, item, task, goal, revision } = c.req.valid('json');
          if (spec === undefined || item === undefined || task === undefined || goal === undefined || revision === undefined) {
            return refuse(
              c,
              422,
              'usage',
              'Give a spec, an item, a task id Jig takes, its goal on one line, and the revision it was read at.',
            );
          }
          const id = c.req.param('id');
          const w = await source.fileItem(id, spec, item, task, goal, revision);
          // A new id Jig refuses `already-exists` is taken: Jig's code says so alone (`taken`); an item that names a task
          // already is `already-filed`.
          if (w?.state === 'refused' && w.code === 'already-exists' && w.taken) {
            const message = 'The project has a finished task with this id.';
            return c.json({ error: { code: w.code, message, reasons: w.reasons ?? [], taken: true as const } }, 422);
          }
          return edited(c, w);
        },
      )

      // A pause is asked of the task, not made: Jig honours it at the task's next stage boundary.
      .post('/api/projects/:id/queue/pause', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        return written(c, await source.requestPause(c.req.param('id'), task, revision));
      })

      .post('/api/projects/:id/queue/pause/cancel', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        return written(c, await source.cancelPause(c.req.param('id'), task, revision));
      })

      // A task nobody started is paused at once: no stage of it would take a request.
      .post('/api/projects/:id/tasks/pause', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        return written(c, await source.pause(c.req.param('id'), task, revision));
      })

      .post('/api/projects/:id/tasks/resume', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        return written(c, await source.resume(c.req.param('id'), task, revision));
      })

      // Closing as done: Jig asks the forge whether the pull request merged, and its refusal says why in `message`.
      .post('/api/projects/:id/tasks/close', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        return written(c, await source.close(c.req.param('id'), task, revision));
      })

      // A person's write on a task: an abandon needs its reason, an answer to the design its answer, the rest none.
      .post('/api/projects/:id/tasks/act', validator('json', writeAt), async (c) => {
        const { task, action, reason, answer, revision } = c.req.valid('json');
        if (
          task === undefined ||
          action === undefined ||
          revision === undefined ||
          (action === 'abandon' && reason === undefined) ||
          (action === 'answer-gate' && answer === undefined)
        ) {
          return refuse(
            c,
            422,
            'usage',
            'Give a task, the action, its reason for an abandon or its answer, and the revision it was read at.',
          );
        }
        const text = action === 'abandon' ? reason : action === 'answer-gate' ? answer : undefined;
        return edited(c, await source.act(c.req.param('id'), task, action, text ?? null, revision));
      })

      // A person's landing on staging, as Jig's `land` offers it; `withoutReview` lands one not approved, where the project
      // lets it. Answered with what Jig did once the project was read again.
      .post(
        '/api/projects/:id/tasks/land',
        validator('json', (body: unknown) => ({ ...taskAt(body), withoutReview: field(body, 'withoutReview') === true })),
        async (c) => {
          const { task, withoutReview, revision } = c.req.valid('json');
          if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
          const w = await source.landOnStaging(c.req.param('id'), task, withoutReview, revision);
          if (w?.state === 'written' && w.landed) return c.json({ landed: w.landed }, 200);
          return unwritten(c, w?.state === 'written' ? { state: 'refused', code: 'failed' } : w);
        },
      )

      // Preparing a task tested on staging for prod: Jig pushes its branch and opens its pull request into the base.
      .post('/api/projects/:id/tasks/promote', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        const w = await source.promote(c.req.param('id'), task, revision);
        if (w?.state === 'written' && w.promoted) return c.json({ promoted: w.promoted }, 200);
        return unwritten(c, w?.state === 'written' ? { state: 'refused', code: 'failed' } : w);
      })

      // A person's merge of a task's pull request into its base, as Jig's `merge` offers it; Jig closes the task with it
      // once its knowledge decision is recorded. Answered with what Jig did once the project was read again.
      .post('/api/projects/:id/tasks/merge', validator('json', taskAt), async (c) => {
        const { task, revision } = c.req.valid('json');
        if (task === undefined || revision === undefined) return refuse(c, 422, 'usage', 'Give a task and the revision it was read at.');
        const w = await source.merge(c.req.param('id'), task, revision);
        if (w?.state === 'written' && w.merged) return c.json({ merged: w.merged }, 200);
        return unwritten(c, w?.state === 'written' ? { state: 'refused', code: 'failed' } : w);
      })

      .post(
        '/api/projects/:id/tasks/request-review',
        validator('json', (body: unknown) => ({ ...taskAt(body), reviewers: logins(field(body, 'reviewers')) })),
        async (c) => {
          const { task, reviewers, revision } = c.req.valid('json');
          if (task === undefined || reviewers === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give a task, one to twenty reviewers by login, and the revision it was read at.');
          }
          const w = await source.requestReview(c.req.param('id'), task, reviewers, revision);
          if (w?.state === 'written' && w.requested) return c.json({ requested: w.requested }, 200);
          return unwritten(c, w?.state === 'written' ? { state: 'refused', code: 'failed' } : w);
        },
      )

      .post('/api/projects/:id/queue/depend', validator('json', dependAt), async (c) => {
        const { task, on, reason, revision } = c.req.valid('json');
        if (task === undefined || on === undefined || reason === undefined || revision === undefined) {
          return refuse(c, 422, 'usage', 'Give a task, what it waits for, the reason, and the revision it was read at.');
        }
        return written(c, await source.depend(c.req.param('id'), task, on, reason, revision));
      })

      .post('/api/projects/:id/queue/undepend', validator('json', dependAt), async (c) => {
        const { task, on, revision } = c.req.valid('json');
        if (task === undefined || on === undefined || revision === undefined) {
          return refuse(c, 422, 'usage', 'Give a task, what it no longer waits for, and the revision it was read at.');
        }
        return written(c, await source.undepend(c.req.param('id'), task, on, revision));
      })

      // A setting is the person's own, in this clone's file only; the write carries the revision of the settings read.
      .post(
        '/api/projects/:id/settings',
        validator('json', (body: unknown) => {
          const [key, value, revision] = [field(body, 'key'), field(body, 'value'), field(body, 'revision')];
          return {
            key: isKey(key) ? key : undefined,
            value: isValue(value) ? value : undefined,
            revision: isRevision(revision) ? revision : undefined,
          };
        }),
        async (c) => {
          const { key, value, revision } = c.req.valid('json');
          if (key === undefined || value === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give a setting, its value on one line and the revision the settings were read at.');
          }
          return written(c, await source.setSetting(c.req.param('id'), key, value, revision));
        },
      )

      .post(
        '/api/projects/:id/settings/unset',
        validator('json', (body: unknown) => {
          const [key, revision] = [field(body, 'key'), field(body, 'revision')];
          return { key: isKey(key) ? key : undefined, revision: isRevision(revision) ? revision : undefined };
        }),
        async (c) => {
          const { key, revision } = c.req.valid('json');
          if (key === undefined || revision === undefined) {
            return refuse(c, 422, 'usage', 'Give a setting and the revision the settings were read at.');
          }
          return written(c, await source.unsetSetting(c.req.param('id'), key, revision));
        },
      )

      // Knowledge decisions, as one write: Jig commits them on `knowledge/decisions` in a tree of its own, never in the
      // person's checkout.
      .post(
        '/api/projects/:id/knowledge/decide',
        validator('json', (body: unknown) => {
          const revision = field(body, 'revision');
          return { decisions: documentDecisions(field(body, 'decisions')), revision: isRevision(revision) ? revision : undefined };
        }),
        async (c) => {
          const { decisions, revision } = c.req.valid('json');
          if (decisions === undefined || revision === undefined) {
            return refuse(
              c,
              422,
              'usage',
              'Give the documents, each once with accept, reject or reviewed, and the revision the knowledge was read at.',
            );
          }
          return decided(c, await source.decideKnowledge(c.req.param('id'), decisions, revision));
        },
      )

      // A new task carries no revision: it writes nothing that exists (adr-20261022-filing-a-task-carries-no-revision).
      .post(
        '/api/projects/:id/tasks',
        validator('json', (body: unknown) => {
          const [task, goal] = [field(body, 'task'), field(body, 'goal')];
          return { task: isNewId(task) ? task : undefined, goal: isGoal(goal) ? goal : undefined };
        }),
        async (c) => {
          const { task, goal } = c.req.valid('json');
          if (task === undefined || goal === undefined) {
            return refuse(
              c,
              422,
              'usage',
              'Give an id of letters, digits, ".", "_" or "-", not led by "." or "-", and a goal of one line.',
            );
          }
          const w = await source.fileTask(c.req.param('id'), task, goal);
          if (w?.state === 'refused' && w.code === 'already-exists') {
            return refuse(c, 409, w.code, 'The project has a task with this id, maybe a finished one.');
          }
          return written(c, w);
        },
      )

      // Answered once Jig has tidied the project and it was read again: the card shows Jig's report.
      .post('/api/projects/:id/housekeeping', async (c) => {
        const w = await source.housekeeping(c.req.param('id'));
        if (w?.state === 'written') return c.json({ report: w.report ?? [], summary: w.summary ?? null }, 200);
        if (w?.state === 'refused' && w.code === 'timeout') {
          return refuse(c, 422, w.code, 'Jig did not finish within two minutes.');
        }
        if (w?.state === 'refused' && w.code === 'upgrading') {
          return refuse(c, 409, w.code, "The project's Jig is being upgraded; try again once that ends.");
        }
        if (w?.state === 'refused' && w.code === 'failed') {
          return c.json({ error: { code: w.code, message: "Jig's housekeeping failed.", reasons: w.reasons ?? [] } }, 422);
        }
        return unwritten(c, w);
      })

      // Answered once Jig has fetched, moved the base if it could and the project was read again: the card words the outcome.
      .post('/api/projects/:id/refresh', async (c) => {
        const w = await source.refresh(c.req.param('id'));
        if (w?.state === 'written' && w.refreshed) return c.json({ refreshed: w.refreshed }, 200);
        if (w?.state === 'refused' && w.code === 'timeout') {
          return refuse(c, 422, w.code, 'Jig did not finish within two minutes.');
        }
        if (w?.state === 'refused' && w.code === 'upgrading') {
          return refuse(c, 409, w.code, "The project's Jig is being upgraded; try again once that ends.");
        }
        return unwritten(c, w?.state === 'written' ? { state: 'refused', code: 'failed' } : w);
      })

      // The finished task's branch the card showed the checkout on: Jig switches it to the base, or refuses `checkout-moved` when
      // the checkout is on another by now. `jig checkout base` takes no revision — `--from` is its guard, as filing a task has
      // none (adr-20261022-filing-a-task-carries-no-revision) — so one the page sends is not read, and Jig is not given it.
      // Answered once the project was read again: the card's item goes.
      .post(
        '/api/projects/:id/checkout/base',
        validator('json', (body: unknown) => {
          const branch = field(body, 'branch');
          return { branch: isBranch(branch) ? branch : undefined };
        }),
        async (c) => {
          const { branch } = c.req.valid('json');
          if (branch === undefined) return refuse(c, 422, 'usage', 'Give the branch the checkout is on.');
          const w = await source.switchToBase(c.req.param('id'), branch);
          if (w?.state === 'written' && w.switched) return c.json({ switched: w.switched }, 200);
          if (w?.state === 'refused' && w.code === 'timeout') {
            return refuse(c, 422, w.code, 'Jig did not finish in time: look at the project again before you try once more.');
          }
          if (w?.state === 'refused' && w.code === 'upgrading') {
            return refuse(c, 409, w.code, "The project's Jig is being upgraded; try again once that ends.");
          }
          return unwritten(c, w?.state === 'written' ? { state: 'refused', code: 'failed' } : w);
        },
      )

      // `expect` and `shas` are the count of the person's own commits on staging the card showed and the ones it listed:
      // Jig marks those as known, or the mark is refused when either has moved since. Answered once the project was read
      // again: its card's bell goes dark.
      .post(
        '/api/projects/:id/staging/ack',
        validator('json', (body: unknown) => {
          const [expect, shas] = [field(body, 'expect'), field(body, 'shas')];
          return {
            expect: isRevision(expect) ? expect : undefined,
            shas:
              Array.isArray(shas) && shas.every((s) => typeof s === 'string' && /^[0-9a-f]{4,64}$/.test(s))
                ? (shas as string[])
                : undefined,
          };
        }),
        async (c) => {
          const { expect, shas } = c.req.valid('json');
          if (expect === undefined || shas === undefined) {
            return refuse(c, 422, 'usage', 'Give the count of commits the card showed and the shas it listed.');
          }
          const w = await source.ackStaging(c.req.param('id'), expect, shas);
          if (w?.state === 'written') return c.json({ acknowledged: true as const }, 200);
          return notMarked(c, w);
        },
      )

      // A dry run: what upgrading the project's Jig would do, changing nothing.
      .post('/api/projects/:id/upgrade/plan', async (c) => {
        const planned = await source.planUpgrade(c.req.param('id'));
        if (planned === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (planned.state === 'planned') return c.json({ plan: planned.plan }, 200);
        if (planned.state !== 'refused') return c.json({ project: planned }, 200);
        return upgradeRefused(c, planned.code, planned.reasons);
      })

      // Answered at once: the upgrade runs on in the server, and the workspace shows it and then what it came to.
      .post('/api/projects/:id/upgrade', async (c) => {
        const started = await source.upgrade(c.req.param('id'));
        if (started === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (started.state === 'started') return c.json({ started: true as const }, 202);
        if (started.state !== 'refused') return c.json({ project: started }, 200);
        return upgradeRefused(c, started.code, started.reasons);
      })

      // Answered once Jig has checked the pull request and, merged, brought the upgrade here: the card shows the outcome.
      .post('/api/projects/:id/upgrade/land', async (c) => {
        const landed = await source.land(c.req.param('id'));
        if (landed === undefined) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        if (landed.state === 'ended') return c.json({ ended: true as const }, 200);
        if (landed.state !== 'refused') return c.json({ project: landed }, 200);
        if (landed.code === 'running') return refuse(c, 409, landed.code, 'An upgrade is under way; try again once it ends.');
        return refuse(c, 404, landed.code, 'This project shows no upgrade pull request to check.');
      })

      // Every project's upgrade pull request in turn; each card shows its outcome.
      .post('/api/upgrade/land-all', async (c) => {
        const all = await source.landAll();
        if (all.state === 'ended') return c.json({ landed: all.landed }, 200);
        return refuse(c, 409, all.code, 'An upgrade is under way; try again once it ends.');
      })

      .delete('/api/projects/:id/upgrade', async (c) => {
        if (!(await source.dismissUpgrade(c.req.param('id')))) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.body(null, 204);
      })

      .post(
        '/api/projects',
        validator('json', (body: unknown) => ({
          path: absolute((body as { path?: unknown } | null)?.path),
        })),
        async (c) => {
          const { path } = c.req.valid('json');
          if (path === undefined) return refuse(c, 422, 'usage', 'Give the absolute path of a project.');
          const result = await source.connect(path);
          if ('code' in result) return refuse(c, 422, result.code, result.message);
          return result.created ? c.json({ project: result.project }, 201) : c.json({ project: result.project }, 200);
        },
      )

      // The folder typed, else none — the source's home folder: the Jig projects under it, by path (task `scan-projects`).
      .post(
        '/api/scan',
        validator('json', (body: unknown) => {
          const typed = field(body, 'folder');
          // `null`: none typed — no field, `null` or a blank one.
          return { folder: typed == null || (typeof typed === 'string' && typed.trim() === '') ? null : absolute(typed) };
        }),
        async (c) => {
          const { folder } = c.req.valid('json');
          if (folder === undefined) return refuse(c, 422, 'usage', 'Give the absolute path of a folder.');
          const result = await source.scan(folder ?? undefined);
          if ('code' in result) return refuse(c, 422, result.code, result.message);
          return c.json(result, 200);
        },
      )

      .delete('/api/projects/:id', async (c) => {
        const disconnected = await source.disconnect(c.req.param('id'));
        if (disconnected === 'upgrading')
          return refuse(c, 409, 'upgrading', 'The project is being upgraded; disconnect it once that ends.');
        if (!disconnected) return refuse(c, 404, 'not-connected', 'No connected project has this id.');
        return c.body(null, 204);
      })

      // A signal, not data: the page re-fetches what it shows (adr-20261014-project-source-port-keeps-hosting-open).
      .get('/api/events', (c) =>
        streamSSE(c, async (stream) => {
          const unsubscribe = source.subscribe(({ id, revision }) => {
            void stream.writeSSE({ event: 'changed', data: JSON.stringify({ project: id, revision }) });
          });
          stream.onAbort(unsubscribe);
          while (!stream.aborted) {
            await stream.sleep(PING_MS);
            if (!stream.aborted) await stream.write(': ping\n\n');
          }
        }),
      )
  );
}

/** The API's type, for the page; `import type` only, so no server code reaches its bundle. */
export type AppType = ReturnType<typeof apiRoutes>;

export function createApp({
  port,
  token,
  source,
  version = readPackageVersion(),
  webRoot = DEFAULT_WEB_ROOT,
  stop,
  newer,
}: AppOptions): Hono {
  const app = new Hono();
  // Before the guard, so its refusals carry them too; HSTS means nothing on http://127.0.0.1.
  app.use(secureHeaders({ strictTransportSecurity: false }));
  app.use(localOnly(port));
  app.use(tokenAccess({ port, token }));
  app.onError((error, c) => {
    if (error instanceof RegistryUnreadable) return refuse(c, 500, 'registry-unreadable', error.message);
    // Hono's own refusals, such as a body that is no JSON: their status, in the API's form.
    if (error instanceof HTTPException) return c.json({ error: { code: 'usage', message: error.message } }, error.status);
    // Only the terminal hears what failed: the message may name a path.
    console.error(error);
    return refuse(c, 500, 'internal', 'Jig UI hit an error it did not expect; its terminal says what.');
  });

  app.route('/', apiRoutes(source, version, stop, newer));
  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  if (existsSync(join(webRoot, 'index.html'))) {
    app.use('/*', serveStatic({ root: webRoot }));
    // The page's own addresses are paths (vue-router's history mode): each is answered with the page, which routes it.
    // Only the router's paths: a missing asset stays a 404, never a page in its place.
    // A rebuild empties the directory for a moment: the page is then not there, as when it was never built.
    const page = (c: Context) =>
      existsSync(join(webRoot, 'index.html'))
        ? c.html(readFileSync(join(webRoot, 'index.html'), 'utf8'))
        : c.text('The page is not built. Run npm run build.', 503);
    app.get('/projects/*', page);
    app.get('/canvas', page);
  } else {
    app.get('/', (c) => c.text('The page is not built. Run npm run build.', 503));
  }

  return app;
}
