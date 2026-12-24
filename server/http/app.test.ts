import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { localSource } from '../source/local.js';
import { tilde } from '../source/scan.js';
import type { Change, Knowledge, ProjectFinished, ProjectSource, Refreshed, Written } from '../source/project-source.js';
import { createApp, readPackageVersion } from './app.js';

const PORT = 4870;
const TOKEN = 'start-token';
const HOST = `127.0.0.1:${PORT}`;
const COOKIE = `jig-ui-${PORT}=${TOKEN}`;

const webRoot = mkdtempSync(join(tmpdir(), 'jig-ui-web-'));
writeFileSync(join(webRoot, 'index.html'), '<!doctype html><div id="app"></div>');
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const app = createApp({ port: PORT, token: TOKEN, source: localSource(join(webRoot, 'config')), webRoot });
const get = (path: string, headers: Record<string, string>) => app.request(path, { headers });

describe('createApp', () => {
  it('serves the built page on / without a token', async () => {
    const res = await get('/', { host: HOST });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="app"');
  });

  it.each(['/projects/jig-ui', '/projects/jig-ui/tasks/a-task', '/canvas'])('serves the page on its own address %s', async (path) => {
    const res = await get(path, { host: HOST });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="app"');
  });

  it('answers a missing asset with 404, not the page', async () => {
    expect((await get('/assets/missing.js', { host: HOST })).status).toBe(404);
  });

  it('answers 503 when the page is not built', async () => {
    const bare = createApp({ port: PORT, token: TOKEN, source: localSource(join(webRoot, 'config')), webRoot: join(webRoot, 'missing') });
    expect((await bare.request('/', { headers: { host: HOST } })).status).toBe(503);
  });

  it('serves the package version on /api/instance with the cookie', async () => {
    const res = await get('/api/instance', { host: HOST, cookie: COOKIE });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: readPackageVersion() });
  });

  it('names a newer Jig UI on /api/instance/newer when the instance was given a way to ask, and none without', async () => {
    const newer = vi.fn(async () => ({ version: '9.0.0', stop: 'jig-ui stop' }));
    const withNewer = createApp({ port: PORT, token: TOKEN, source: localSource(join(webRoot, 'config')), webRoot, newer });
    const res = await withNewer.request('/api/instance/newer', { headers: { host: HOST, cookie: COOKIE } });
    expect(await res.json()).toEqual({ newer: { version: '9.0.0', stop: 'jig-ui stop' } });
    expect(await (await get('/api/instance/newer', { host: HOST, cookie: COOKIE })).json()).toEqual({ newer: null });
  });

  it("names this machine's Jig and the newest release on /api/instance/jig, as the source reads them", async () => {
    const source = {
      ...localSource(join(webRoot, 'config')),
      machineJig: () => Promise.resolve({ installed: '0.46.0', latest: '0.47.0', updatable: true }),
    };
    const app = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const res = await app.request('/api/instance/jig', { headers: { host: HOST, cookie: COOKIE } });
    expect(await res.json()).toEqual({ jig: { installed: '0.46.0', latest: '0.47.0', updatable: true } });
    const none = createApp({ port: PORT, token: TOKEN, source: { ...source, machineJig: () => Promise.resolve(null) }, webRoot });
    expect(await (await none.request('/api/instance/jig', { headers: { host: HOST, cookie: COOKIE } })).json()).toEqual({ jig: null });
  });

  it('answers /api/instance at once while the registry has not answered', async () => {
    const stuck = createApp({
      port: PORT,
      token: TOKEN,
      source: localSource(join(webRoot, 'config')),
      webRoot,
      newer: () => new Promise(() => {}),
    });
    const res = await stuck.request('/api/instance', { headers: { host: HOST, cookie: COOKIE } });
    expect(await res.json()).toEqual({ version: readPackageVersion() });
  });

  it('answers an unknown API path with 404 only after the token', async () => {
    expect((await get('/api/nope', { host: HOST, cookie: COOKIE })).status).toBe(404);
    expect((await get('/api/nope', { host: HOST })).status).toBe(401);
  });
});

describe('stop', () => {
  const post = (target: Hono, headers: Record<string, string>) => target.request('/api/instance/stop', { method: 'POST', headers });

  it('answers 202 and then stops, for the cookie only', async () => {
    const stop = vi.fn();
    const stoppable = createApp({ port: PORT, token: TOKEN, source: localSource(join(webRoot, 'config')), webRoot, stop });
    expect((await post(stoppable, { host: HOST })).status).toBe(401);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stop).not.toHaveBeenCalled();

    const res = await post(stoppable, { host: HOST, cookie: COOKIE });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ stopping: true });
    await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  });

  it('answers 404 when the app cannot stop', async () => {
    expect((await post(app, { host: HOST, cookie: COOKIE })).status).toBe(404);
  });
});

describe('token', () => {
  it('swaps the right token for a cookie and redirects to /', async () => {
    const res = await get(`/?token=${TOKEN}`, { host: HOST });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(COOKIE);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
  });

  it.each(['wrong', '', `${TOKEN}x`])('refuses token %j without a cookie', async (token) => {
    const res = await get(`/?token=${token}`, { host: HOST });
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it.each([
    ['no cookie', undefined],
    ['a wrong token', `jig-ui-${PORT}=wrong`],
    ['the cookie of another port', `jig-ui-${PORT + 1}=${TOKEN}`],
  ])('refuses /api with %s', async (_, cookie) => {
    const res = await get('/api/instance', cookie ? { host: HOST, cookie } : { host: HOST });
    expect(res.status).toBe(401);
  });
});

describe('access guard', () => {
  it.each([
    [`127.0.0.1:${PORT}`, undefined],
    [`localhost:${PORT}`, undefined],
    [`localhost:${PORT}`, `http://localhost:${PORT}`],
    [`127.0.0.1:${PORT}`, `http://127.0.0.1:${PORT}`],
  ])('allows host %s with origin %s', async (host, origin) => {
    const res = await get('/', origin ? { host, origin } : { host });
    expect(res.status).toBe(200);
  });

  it.each([
    ['evil.example', undefined],
    ['evil.example:4870', undefined],
    ['127.0.0.1', undefined],
    [`127.0.0.1:${PORT + 1}`, undefined],
    [`127.0.0.1:${PORT}`, 'http://evil.example'],
    [`127.0.0.1:${PORT}`, `http://localhost:${PORT + 1}`],
    [`127.0.0.1:${PORT}`, `https://127.0.0.1:${PORT}`],
    [`127.0.0.1:${PORT}`, 'null'],
  ])('refuses host %s with origin %s', async (host, origin) => {
    const res = await get('/', origin ? { host, origin } : { host });
    expect(res.status).toBe(403);
  });

  it.each([`/?token=${TOKEN}`, '/api/instance'])('guards %s too', async (path) => {
    expect((await get(path, { host: 'evil.example', cookie: COOKIE })).status).toBe(403);
    expect((await get(path, { host: HOST, origin: 'http://evil.example', cookie: COOKIE })).status).toBe(403);
  });

  it('refuses a request without a Host header', async () => {
    expect((await app.request('/')).status).toBe(403);
  });
});

/**
 * A git clone whose `.ai/scripts/jig` answers `jig <version>` and an empty project to every JSON
 * read — with `tasks` and the settings `keys` —, refusing with a message that names a path; no Jig at all without a version.
 */
function project(name: string, version?: string, refuse = false, tasks: unknown[] = [], keys: unknown[] = []): string {
  const dir = join(realpathSync.native(webRoot), name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (version) {
    const data = `"data":{"attention":[],"housekeeping":null,"tasks":${JSON.stringify(tasks)},"hidden":0,"specs":[],"items":[],"keys":${JSON.stringify(keys)}}`;
    const error = `"error":{"code":"failed","message":"cannot read ${dir.replace(/\\/g, '/')}"}`;
    mkdirSync(join(dir, '.ai', 'scripts'), { recursive: true });
    writeFileSync(
      join(dir, '.ai', 'scripts', 'jig'),
      `#!/usr/bin/env bash
[ "$1" = --version ] && { echo "jig ${version}"; exit 0; }
echo '{"schema":1,"revision":1,"generated_at":"x",${refuse ? error : data}}'
exit ${refuse ? 1 : 0}
`,
    );
  }
  return dir;
}

/** A task-list row in Jig's shape: started, nothing waiting, unless `more` says otherwise. */
const row = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  class: 'T2',
  status: 'active',
  issue: null,
  goal: null,
  knowledge_consolidated: false,
  paused: false,
  pause_request: null,
  created_at: '2026-10-17',
  updated_at: '2026-10-17',
  branch: `task/${id}`,
  base_branch: 'main',
  worktree: null,
  gate: null,
  autopilot: null,
  pull_request: null,
  housekeeping_flags: [],
  actions: [],
  ...more,
});

/** Fails when `text` carries the temporary root, raw or as JSON escapes it (a Windows path's backslashes). */
function expectNoPath(text: string): void {
  const root = realpathSync.native(webRoot);
  for (const form of [root, JSON.stringify(root).slice(1, -1), root.replace(/\\/g, '/')]) expect(text).not.toContain(form);
}

describe('/api/projects and /api/workspace', () => {
  const projects = createApp({ port: PORT, token: TOKEN, source: localSource(join(webRoot, 'projects-config')), webRoot });
  const call = (method: string, path: string, body?: unknown) =>
    projects.request(path, {
      method,
      headers: { host: HOST, cookie: COOKIE, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ready = project('ready', '0.48.0');
  const old = project('old', '0.30.0');
  const broken = project('broken', '0.48.0', true);
  const empty = {
    counts: { active: 0, paused: 0, ready: 0 },
    attention: [],
    housekeepingStale: false,
    forgeLive: false,
    origin: null,
    stagingFlow: false,
    closable: [],
    shipping: [],
    agentGit: null,
    revision: 1,
  };

  it('connects, lists and disconnects a project, by id only', async () => {
    const first = await call('POST', '/api/projects', { path: ready });
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ project: { id: 'ready', state: 'ready', jigVersion: '0.48.0', ...empty } });
    expect((await call('POST', '/api/projects', { path: join(ready, '.ai') })).status).toBe(200);

    expect((await call('POST', '/api/projects', { path: old })).status).toBe(201);
    expectNoPath(await (await call('POST', '/api/projects', { path: broken })).text());
    const list = await call('GET', '/api/workspace');
    const text = await list.text();
    expect(JSON.parse(text)).toEqual({
      projects: [
        { id: 'ready', state: 'ready', jigVersion: '0.48.0', ...empty, upgrade: null },
        { id: 'old', state: 'unsupported', jigVersion: '0.30.0', minimum: '0.48.0', upgrade: null },
        { id: 'broken', state: 'unreadable', code: 'failed', upgrade: null },
      ],
      machine: { release: null, selfUpdate: null, upgradeAll: null, landingAll: false },
    });
    expectNoPath(text);
    expect(text).not.toContain('"path"');

    expect(await (await call('GET', '/api/projects')).json()).toEqual({ projects: ['ready', 'old', 'broken'] });
    const one = await call('GET', '/api/projects/broken');
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ project: { id: 'broken', state: 'unreadable', code: 'failed', upgrade: null } });
    expect((await call('GET', '/api/projects/nobody')).status).toBe(404);
    expect((await projects.request('/api/projects', { headers: { host: HOST } })).status).toBe(401);
    expect((await projects.request('/api/projects/ready', { headers: { host: HOST } })).status).toBe(401);

    expect((await call('DELETE', '/api/projects/old')).status).toBe(204);
    expect((await call('DELETE', '/api/projects/old')).status).toBe(404);
    expect(((await (await call('GET', '/api/workspace')).json()) as { projects: unknown[] }).projects).toHaveLength(2);
  });

  it('finds the Jig projects under a folder, the home folder when none is typed, and refuses what is not one', async () => {
    const found = project('found/here', '0.48.0');
    project('found/without-jig');
    const folder = join(realpathSync.native(webRoot), 'found');
    const scan = await call('POST', '/api/scan', { folder });
    expect(scan.status).toBe(200);
    const shown = (path: string) => tilde(path, realpathSync.native(homedir())); // the temporary folder is in the home folder on Windows
    expect(await scan.json()).toEqual({
      folder: shown(folder),
      found: [{ path: shown(found) }],
      connected: 0,
      skipped: [],
      stopped: false,
    });

    let asked: string | undefined;
    const home = createApp({
      port: PORT,
      token: TOKEN,
      webRoot,
      source: {
        ...localSource(join(webRoot, 'scan-config')),
        scan: (f) => Promise.resolve({ folder: (asked = f) ?? '~', found: [], connected: 0, skipped: [], stopped: false }),
      },
    });
    const post = (body: unknown) =>
      home.request('/api/scan', {
        method: 'POST',
        headers: { host: HOST, cookie: COOKIE, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    asked = 'unset';
    expect((await post({})).status).toBe(200);
    expect(asked).toBeUndefined();
    asked = 'unset';
    expect((await post({ folder: '  ' })).status).toBe(200);
    expect(asked).toBeUndefined();
    asked = 'unset';
    expect((await post({ folder: null })).status).toBe(200);
    expect(asked).toBeUndefined();

    expect(await (await call('POST', '/api/scan', { folder: 'relative' })).json()).toEqual({
      error: { code: 'usage', message: 'Give the absolute path of a folder.' },
    });
    const missing = await call('POST', '/api/scan', { folder: join(folder, 'missing') });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({ error: { code: 'not-a-folder', message: 'There is no folder at this path.' } });
    expect((await projects.request('/api/scan', { method: 'POST', headers: { host: HOST } })).status).toBe(401);
  });

  it("serves a project's board, its state when it is not readable, and 404 for an unknown id", async () => {
    const board = await call('GET', '/api/projects/ready/board');
    const text = await board.text();
    expect(JSON.parse(text)).toEqual({
      board: {
        id: 'ready',
        state: 'ready',
        finishedCount: 0,
        revision: 1,
        columns: ['needs-you', 'in-progress', 'ready', 'backlog', 'paused'].map((id) => expect.objectContaining({ id, cards: [] })),
      },
    });
    expectNoPath(text);
    const unreadable = await (await call('GET', '/api/projects/broken/board')).text();
    expect(JSON.parse(unreadable)).toEqual({ board: { id: 'broken', state: 'unreadable', code: 'failed' } });
    expectNoPath(unreadable);
    expect((await call('GET', '/api/projects/nobody/board')).status).toBe(404);
  });

  it("serves Review and On staging on a board of Jig's staging flow, before its first task too", async () => {
    const flow = {
      key: 'git.flow',
      value: 'staging',
      set: true,
      source: 'project',
      scope: 'project',
      kind: 'choice',
      allowed: ['direct', 'staging'],
      default: 'direct',
      description: 'How a task travels.',
      secret: false,
    };
    // A project with no task yet: its settings tell the flow.
    await call('POST', '/api/projects', { path: project('staged-empty', '0.48.0', false, [], [flow]) });
    const empty = await (await call('GET', '/api/projects/staged-empty/board')).text();
    expect(JSON.parse(empty)).toMatchObject({
      board: {
        columns: ['needs-you', 'in-progress', 'review', 'on-staging', 'ready', 'backlog', 'paused'].map((id) => ({ id, cards: [] })),
      },
    });
    const staged = project('staged', '0.48.0', false, [
      row('s', { status: 'ready', staging: 'on', parked: { reason: 'signal', hint: null } }),
    ]);
    await call('POST', '/api/projects', { path: staged });
    const board = await (await call('GET', '/api/projects/staged/board')).text();
    expect(JSON.parse(board)).toMatchObject({
      board: {
        columns: ['needs-you', 'in-progress', 'review', 'on-staging', 'ready', 'backlog', 'paused'].map((id) => ({
          id,
          cards: id === 'on-staging' ? [expect.objectContaining({ id: 's' })] : [],
        })),
      },
    });
  });

  it("serves a project's finished tasks, its state when it is not readable, and 404 for an unknown id", async () => {
    expect(await (await call('GET', '/api/projects/ready/finished')).json()).toEqual({
      finished: { state: 'ready', tasks: [], older: 'none', revision: 1 },
    });
    const unreadable = await (await call('GET', '/api/projects/broken/finished')).text();
    expect(JSON.parse(unreadable)).toEqual({ finished: { id: 'broken', state: 'unreadable', code: 'failed' } });
    expectNoPath(unreadable);
    expect((await call('GET', '/api/projects/nobody/finished')).status).toBe(404);
  });

  it('serves a finished task whose workspace is gone, and that the older ones could not be listed, as the source says them', async () => {
    const finished: ProjectFinished = {
      state: 'ready',
      older: 'unread',
      revision: 1,
      tasks: [
        {
          id: 'gone',
          status: 'consolidated',
          offers: [],
          class: 'T2',
          createdAt: '2026-12-18',
          goal: null,
          updatedAt: '2026-12-22',
          pullRequest: { url: 'https://github.com/o/r/pull/4', state: null },
          gone: { trash: { day: '2026-12-29', over: false } },
        },
      ],
    };
    const source = { ...localSource(join(webRoot, 'config')), finished: () => Promise.resolve(finished) };
    const served = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const res = await served.request('/api/projects/ready/finished', { headers: { host: HOST, cookie: COOKIE } });
    expect(await res.json()).toEqual({ finished });
  });

  it("serves a project's specs, its state when it is not readable, and 404 for an unknown id", async () => {
    const text = await (await call('GET', '/api/projects/ready/specs')).text();
    expect(JSON.parse(text)).toEqual({ specs: { state: 'ready', specs: [], revision: 1 } });
    expectNoPath(text);
    expect(await (await call('GET', '/api/projects/broken/specs')).json()).toEqual({
      specs: { id: 'broken', state: 'unreadable', code: 'failed' },
    });
    expect((await call('GET', '/api/projects/nobody/specs')).status).toBe(404);
  });

  it('puts the cards of a project in their columns and carries no worktree path', async () => {
    const tree = join(realpathSync.native(webRoot), 'tree-of-busy').replace(/\\/g, '/');
    const busy = project('busy', '0.48.0', false, [
      row('a', { branch: null }),
      row('b', {
        worktree: { path: tree, uncommitted: 1 },
        gate: { state: 'waiting', by: null },
        // Jig offers the person the gate: it needs them.
        actions: [{ id: 'approve-gate', command: 'jig task gate b approved', offered: true, reason: null }],
      }),
      row('c', { status: 'ready' }),
    ]);
    await call('POST', '/api/projects', { path: busy });
    const text = await (await call('GET', '/api/projects/busy/board')).text();
    const { board } = JSON.parse(text) as {
      board: {
        columns: {
          id: string;
          cards: { id: string }[];
        }[];
      };
    };
    expect(Object.fromEntries(board.columns.map((c) => [c.id, c.cards.map((t) => t.id)]))).toEqual({
      backlog: ['a'],
      'in-progress': [],
      'needs-you': ['b'],
      paused: [],
      ready: ['c'],
    });
    expectNoPath(text);
  });

  it('serves one task in full with its column, never a worktree path or a refusal naming one', async () => {
    const tree = join(realpathSync.native(webRoot), 'tree-of-detailed').replace(/\\/g, '/');
    const detailed = project('detailed', '0.48.0', false, [
      row('w', {
        worktree: { path: tree, uncommitted: 2 },
        gate: { state: 'waiting', by: null },
        actions: [
          { id: 'approve-gate', command: 'jig task gate w approved', offered: true, reason: null },
          { id: 'start', command: 'jig task start w', offered: false, reason: `checked out in ${tree}` },
        ],
      }),
    ]);
    await call('POST', '/api/projects', { path: detailed });
    const res = await call('GET', '/api/projects/detailed/tasks/w');
    const text = await res.text();
    expect(JSON.parse(text).task).toMatchObject({
      state: 'ready',
      id: 'w',
      column: { id: 'needs-you', title: 'Needs you' },
      worktree: { uncommitted: 2 },
      actions: [{ id: 'approve-gate', command: 'jig task gate w approved' }],
    });
    expectNoPath(text);
    expect((await call('GET', '/api/projects/detailed/tasks/nobody')).status).toBe(404);
    expect(((await (await call('GET', '/api/projects/detailed/tasks/nobody')).json()) as { error: { code: string } }).error.code).toBe(
      'not-found',
    );
    expect((await call('GET', '/api/projects/nobody/tasks/w')).status).toBe(404);
    expect(JSON.parse(await (await call('GET', '/api/projects/broken/tasks/w')).text()).task).toEqual({
      id: 'broken',
      state: 'unreadable',
      code: 'failed',
    });
  });

  it.each([
    ['usage', () => ({})],
    ['usage', () => ({ path: 'relative/dir' })],
    ['not-a-repository', () => ({ path: join(webRoot, 'nowhere') })],
    ['no-jig', () => ({ path: project('plain') })],
    [
      'worktree',
      () => {
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: ready });
        execFileSync('git', ['worktree', 'add', '-q', '--detach', join(webRoot, 'tree')], { cwd: ready });
        return { path: join(webRoot, 'tree') };
      },
    ],
  ])('refuses with %s, naming no path', async (code, body) => {
    const res = await call('POST', '/api/projects', body());
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe(code);
    expectNoPath(text);
  });

  it.each([
    ['no JSON', { 'content-type': 'application/json' }, '{', 400],
    ['no body', {}, undefined, 422],
  ])('refuses a connect with %s as usage, in the API form', async (_what, headers, body, status) => {
    const res = await projects.request('/api/projects', { method: 'POST', headers: { host: HOST, cookie: COOKIE, ...headers }, body });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('usage');
  });

  it('refuses every call without the token', async () => {
    expect((await projects.request('/api/workspace', { headers: { host: HOST } })).status).toBe(401);
    expect((await projects.request('/api/projects', { method: 'POST', headers: { host: HOST } })).status).toBe(401);
    expect((await projects.request('/api/projects/ready/specs', { headers: { host: HOST } })).status).toBe(401);
  });

  it('reports an unreadable registry and leaves it as it is', async () => {
    const dir = join(webRoot, 'broken-config');
    mkdirSync(dir);
    writeFileSync(join(dir, 'projects.json'), '{');
    const unreadable = createApp({ port: PORT, token: TOKEN, source: localSource(dir), webRoot });
    const res = await unreadable.request('/api/workspace', { headers: { host: HOST, cookie: COOKIE } });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('registry-unreadable');
  });

  it('answers an error it did not foresee in JSON, without its message', async () => {
    const failing: ProjectSource = {
      ...localSource(join(webRoot, 'failing-config')),
      workspace: () => Promise.reject(new Error('EACCES: /home/someone/.config/jig-ui')),
    };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await createApp({ port: PORT, token: TOKEN, source: failing, webRoot }).request('/api/workspace', {
      headers: { host: HOST, cookie: COOKIE },
    });
    quiet.mockRestore();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text).error.code).toBe('internal');
    expectNoPath(text);
  });
});

describe('headers', () => {
  it.each([
    ['the page', { host: HOST }, 200],
    ['an API answer', { host: HOST, cookie: COOKIE }, 200],
    ['a refusal', { host: 'evil.example' }, 403],
  ])('sets the security headers on %s', async (_what, headers, status) => {
    const res = await get(status === 200 && 'cookie' in headers ? '/api/instance' : '/', headers);
    expect(res.status).toBe(status);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('strict-transport-security')).toBeNull();
  });
});

describe('/api/events', () => {
  const listeners = new Set<(change: Change) => void>();
  const source: ProjectSource = {
    ...localSource(join(webRoot, 'events-config')),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const events = createApp({ port: PORT, token: TOKEN, source, webRoot });

  it('is refused without the token', async () => {
    expect((await events.request('/api/events', { headers: { host: HOST } })).status).toBe(401);
  });

  it('streams each change as a signal naming the project by id, and ends the subscription with the stream', async () => {
    const res = await events.request('/api/events', { headers: { host: HOST, cookie: COOKIE } });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    await until(() => listeners.size === 1);
    for (const listener of listeners) listener({ id: 'busy', revision: 9 });
    const text = new TextDecoder().decode((await reader.read()).value);
    expect(text).toBe('event: changed\ndata: {"project":"busy","revision":9}\n\n');
    expectNoPath(text);
    await reader.cancel();
    await until(() => listeners.size === 0);
    expect(listeners.size).toBe(0);
  });
});

describe('/api/projects/:id/queue', () => {
  const config = join(webRoot, 'queue-config');
  const app = createApp({ port: PORT, token: TOKEN, source: localSource(config), webRoot });
  const post = (target: Hono, path: string, body: unknown, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request(path, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const queued = project('queued', '0.48.0', false, [row('a'), row('b')]);

  it("writes a move and a priority through the project's Jig", async () => {
    await post(app, '/api/projects', { path: queued });
    const move = await post(app, '/api/projects/queued/queue/move', { task: 'b', place: { after: 'a' }, revision: 1 });
    expect(move.status).toBe(200);
    expect(await move.json()).toEqual({ written: true });
    for (const place of ['top', 'bottom']) {
      expect((await post(app, '/api/projects/queued/queue/move', { task: 'a', place, revision: 1 })).status).toBe(200);
    }
    for (const priority of [0, 5, null]) {
      expect((await post(app, '/api/projects/queued/queue/priority', { task: 'a', priority, revision: 1 })).status).toBe(200);
    }
  });

  it("hands an epic's move and priority to the source as the page sent them", async () => {
    const sent: unknown[] = [];
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'epic-config')),
      moveEpic: (...a) => (sent.push(['move', ...a]), Promise.resolve({ state: 'written' })),
      prioritiseEpic: (...a) => (sent.push(['priority', ...a]), Promise.resolve({ state: 'written' })),
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    for (const place of ['top', { after: 'b' }, { before: 'b' }]) {
      const res = await post(fake, '/api/projects/x/queue/epic/move', { epic: 'a', place, revision: 3 });
      expect(await res.json()).toEqual({ written: true });
    }
    expect((await post(fake, '/api/projects/x/queue/epic/priority', { epic: 'a', priority: null, revision: 3 })).status).toBe(200);
    expect(sent).toEqual([
      ['move', 'x', 'a', 'top', 3],
      ['move', 'x', 'a', { after: 'b' }, 3],
      ['move', 'x', 'a', { before: 'b' }, 3],
      ['priority', 'x', 'a', null, 3],
    ]);
  });

  it("asks a pause and takes it back through the project's Jig", async () => {
    await post(app, '/api/projects', { path: queued });
    for (const kind of ['pause', 'pause/cancel']) {
      const res = await post(app, `/api/projects/queued/queue/${kind}`, { task: 'a', revision: 1 });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ written: true });
    }
  });

  it("resumes a task through the project's Jig, the revision required", async () => {
    await post(app, '/api/projects', { path: queued });
    const res = await post(app, '/api/projects/queued/tasks/resume', { task: 'a', revision: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ written: true });
    const usage = await post(app, '/api/projects/queued/tasks/resume', { task: 'a' });
    expect(usage.status).toBe(422);
    expect(((await usage.json()) as { error: { code: string } }).error.code).toBe('usage');
    expect((await post(app, '/api/projects/queued/tasks/resume', { task: 'a', revision: 1 }, {})).status).toBe(401);
  });

  it('pauses a task at once through the port, the revision required', async () => {
    const asked: unknown[][] = [];
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      pause: (...args) => {
        asked.push(args);
        return Promise.resolve({ state: 'written' });
      },
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const res = await post(fake, '/api/projects/x/tasks/pause', { task: 'idea', revision: 3 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ written: true });
    expect((await post(fake, '/api/projects/x/tasks/pause', { task: 'idea' })).status).toBe(422);
    expect((await post(fake, '/api/projects/x/tasks/pause', { task: 'idea', revision: 3 }, {})).status).toBe(401);
    expect(asked).toEqual([['x', 'idea', 3]]);
  });

  it.each([
    ['move', { place: 'top', revision: 1 }],
    ['move', { task: '', place: 'top', revision: 1 }],
    ['move', { task: 'a', place: 'middle', revision: 1 }],
    ['move', { task: 'a', place: { after: '' }, revision: 1 }],
    ['move', { task: 'a', place: 'top' }],
    ['move', { task: 'a', place: 'top', revision: -1 }],
    ['move', { task: 'a', place: 'top', revision: 1.5 }],
    ['priority', { task: 'a', priority: 6, revision: 1 }],
    ['priority', { task: 'a', priority: '1', revision: 1 }],
    ['priority', { task: 'a', revision: 1 }],
    ['pause', { revision: 1 }],
    ['pause/cancel', { task: 'a' }],
    ['epic/move', { task: 'a', place: 'top', revision: 1 }],
    ['epic/move', { epic: 'a', place: { before: '' }, revision: 1 }],
    ['epic/move', { epic: 'a', place: 'top' }],
    ['epic/priority', { epic: 'a', priority: 6, revision: 1 }],
    ['epic/priority', { epic: '', priority: 1, revision: 1 }],
  ])('refuses a %s of %o as usage', async (kind, body) => {
    const res = await post(app, `/api/projects/queued/queue/${kind}`, body);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('usage');
  });

  it.each([
    ['a stale revision', { state: 'refused', code: 'stale-revision' }, 409, 'stale-revision'],
    ['a task that is not live', { state: 'refused', code: 'not-found' }, 404, 'not-found'],
    ["another refusal of Jig's", { state: 'refused', code: 'usage' }, 422, 'usage'],
    ['a pause already asked', { state: 'refused', code: 'already-exists' }, 422, 'already-exists'],
    ['a stash that did not apply', { state: 'refused', code: 'stash-conflict' }, 422, 'stash-conflict'],
    ['a task paused already', { state: 'refused', code: 'already-paused' }, 422, 'already-paused'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      move: () => Promise.resolve(outcome),
      prioritise: () => Promise.resolve(outcome),
      moveEpic: () => Promise.resolve(outcome),
      prioritiseEpic: () => Promise.resolve(outcome),
      requestPause: () => Promise.resolve(outcome),
      cancelPause: () => Promise.resolve(outcome),
      resume: () => Promise.resolve(outcome),
      pause: () => Promise.resolve(outcome),
      close: () => Promise.resolve(outcome),
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    for (const [kind, body] of [
      ['move', { task: 'a', place: 'top', revision: 1 }],
      ['priority', { task: 'a', priority: 1, revision: 1 }],
      ['pause', { task: 'a', revision: 1 }],
      ['pause/cancel', { task: 'a', revision: 1 }],
      ['epic/move', { epic: 'a', place: 'top', revision: 1 }],
      ['epic/priority', { epic: 'a', priority: 1, revision: 1 }],
    ] as const) {
      const res = await post(fake, `/api/projects/x/queue/${kind}`, body);
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
    for (const kind of ['resume', 'pause', 'close']) {
      const res = await post(fake, `/api/projects/x/tasks/${kind}`, { task: 'a', revision: 1 });
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
  });

  it('reads the settings and writes one of them through the port, only a key, a one-line value and a revision', async () => {
    const asked: unknown[][] = [];
    let outcome: Written = { state: 'written' };
    const old = { id: 'x', state: 'unsupported', jigVersion: '0.39.0', minimum: '0.48.0' } as const;
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      settings: (id) => Promise.resolve(id === 'x' ? { state: 'ready', keys: [], revision: 5 } : id === 'old' ? old : undefined),
      setSetting: (...args) => {
        asked.push(['set', ...args]);
        return Promise.resolve(outcome);
      },
      unsetSetting: (...args) => {
        asked.push(['unset', ...args]);
        return Promise.resolve(outcome);
      },
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const read = (id: string) => fake.request(`/api/projects/${id}/settings`, { headers: { host: HOST, cookie: COOKIE } });
    expect(await (await read('x')).json()).toEqual({ settings: { state: 'ready', keys: [], revision: 5 } });
    expect(await (await read('old')).json()).toEqual({ settings: old });
    expect((await read('y')).status).toBe(404);
    expect(await (await post(fake, '/api/projects/x/settings', { key: 'agent.git', value: 'pr', revision: 5 })).json()).toEqual({
      written: true,
    });
    expect(await (await post(fake, '/api/projects/x/settings/unset', { key: 'agent.git', revision: 5 })).json()).toEqual({ written: true });
    for (const body of [
      { key: '--local', value: 'x', revision: 5 },
      { key: 'agent', value: 'x', revision: 5 },
      { key: 'agent.git', value: 'a\nb', revision: 5 },
      { key: 'agent.git', value: 'x'.repeat(501), revision: 5 },
      { key: 'agent.git', value: 'pr' },
    ]) {
      const res = await post(fake, '/api/projects/x/settings', body);
      expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([422, 'usage']);
    }
    expect((await post(fake, '/api/projects/x/settings/unset', { key: 'agent.git' })).status).toBe(422);
    expect(asked).toEqual([
      ['set', 'x', 'agent.git', 'pr', 5],
      ['unset', 'x', 'agent.git', 5],
    ]);
    outcome = { state: 'refused', code: 'invalid-value', reasons: ["agent.git: invalid value 'sometimes'"] };
    const refused = await post(fake, '/api/projects/x/settings', { key: 'agent.git', value: 'sometimes', revision: 5 });
    expect([refused.status, await refused.json()]).toEqual([
      422,
      { error: { code: 'invalid-value', message: 'Jig refused the change.', reasons: ["agent.git: invalid value 'sometimes'"] } },
    ]);
    outcome = { state: 'refused', code: 'stale-revision' };
    expect((await post(fake, '/api/projects/x/settings/unset', { key: 'agent.git', revision: 4 })).status).toBe(409);
    expect((await post(fake, '/api/projects/x/settings', { key: 'agent.git', value: 'pr', revision: 5 }, {})).status).toBe(401);
    expect((await fake.request('/api/projects/x/settings', { headers: { host: HOST } })).status).toBe(401);
  });

  it("closes a task through the port, the revision required, and says Jig's reasons when it refuses", async () => {
    const closed: [string, string, number][] = [];
    let outcome: Written = { state: 'written' };
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      close: (id, task, revision) => {
        closed.push([id, task, revision]);
        return Promise.resolve(outcome);
      },
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const res = await post(fake, '/api/projects/x/tasks/close', { task: 'a', revision: 3 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ written: true });
    expect(closed).toEqual([['x', 'a', 3]]);
    const usage = await post(fake, '/api/projects/x/tasks/close', { task: 'a' });
    expect(usage.status).toBe(422);
    expect(((await usage.json()) as { error: { code: string } }).error.code).toBe('usage');
    outcome = { state: 'refused', code: 'failed', reasons: ['its pull request is open;', 'merge it first'] };
    const refused = await post(fake, '/api/projects/x/tasks/close', { task: 'a', revision: 3 });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({
      error: { code: 'failed', message: 'Jig refused the change.', reasons: ['its pull request is open;', 'merge it first'] },
    });
    expect((await post(fake, '/api/projects/x/tasks/close', { task: 'a', revision: 3 }, {})).status).toBe(401);
  });

  it('lands, prepares for prod and asks a review through the port, answering what Jig did, the logins checked', async () => {
    const asked: unknown[][] = [];
    const landed = { outcome: 'landed' as const, pullRequest: 'https://github.com/o/r/pull/7', withoutReview: null };
    const promoted = { pullRequest: 'https://github.com/o/r/pull/9', inBase: false, merge: { outcome: 'person' as const, reason: null } };
    let outcome: Written | undefined;
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      landOnStaging: (...args) => (asked.push(['land', ...args]), Promise.resolve(outcome ?? { state: 'written', landed })),
      promote: (...args) => (asked.push(['promote', ...args]), Promise.resolve(outcome ?? { state: 'written', promoted })),
      requestReview: (...args) => (asked.push(['review', ...args]), Promise.resolve(outcome ?? { state: 'written', requested: ['alice'] })),
      reviewers: () =>
        Promise.resolve({ state: 'ready', source: 'assignable', candidates: [{ login: 'alice', name: null, reviews: null }] }),
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    expect(await (await post(fake, '/api/projects/x/tasks/land', { task: 'a', revision: 3 })).json()).toEqual({ landed });
    await post(fake, '/api/projects/x/tasks/land', { task: 'a', withoutReview: true, revision: 3 });
    expect(await (await post(fake, '/api/projects/x/tasks/promote', { task: 'a', revision: 3 })).json()).toEqual({ promoted });
    expect(
      await (await post(fake, '/api/projects/x/tasks/request-review', { task: 'a', reviewers: ['alice'], revision: 3 })).json(),
    ).toEqual({
      requested: ['alice'],
    });
    expect(asked).toEqual([
      ['land', 'x', 'a', false, 3],
      ['land', 'x', 'a', true, 3],
      ['promote', 'x', 'a', 3],
      ['review', 'x', 'a', ['alice'], 3],
    ]);
    const reviewers = await fake.request('/api/projects/x/reviewers', { headers: { host: HOST, cookie: COOKIE } });
    expect(await reviewers.json()).toEqual({
      reviewers: { state: 'ready', source: 'assignable', candidates: [{ login: 'alice', name: null, reviews: null }] },
    });
    for (const [route, body] of [
      ['tasks/land', { task: 'a' }],
      ['tasks/promote', { revision: 3 }],
      ['tasks/request-review', { task: 'a', revision: 3 }],
      ['tasks/request-review', { task: 'a', reviewers: [], revision: 3 }],
      ['tasks/request-review', { task: 'a', reviewers: ['--by'], revision: 3 }],
      ['tasks/request-review', { task: 'a', reviewers: ['alice', 'alice'], revision: 3 }],
      ['tasks/request-review', { task: 'a', reviewers: Array.from({ length: 21 }, (_, i) => `p${i}`), revision: 3 }],
    ] as const) {
      const res = await post(fake, `/api/projects/x/${route}`, body);
      expect([route, res.status, ((await res.json()) as { error?: { code: string } }).error?.code]).toEqual([route, 422, 'usage']);
    }
    expect(asked).toHaveLength(4);
    outcome = { state: 'refused', code: 'not-approved', reasons: ['not landed: it waits for alice'] };
    const refused = await post(fake, '/api/projects/x/tasks/land', { task: 'a', revision: 3 });
    expect([refused.status, await refused.json()]).toEqual([
      422,
      { error: { code: 'not-approved', message: 'Jig refused the change.', reasons: ['not landed: it waits for alice'] } },
    ]);
    outcome = { state: 'refused', code: 'stale-revision' };
    expect((await post(fake, '/api/projects/x/tasks/promote', { task: 'a', revision: 2 })).status).toBe(409);
    expect((await post(fake, '/api/projects/x/tasks/land', { task: 'a', revision: 3 }, {})).status).toBe(401);
    expect((await fake.request('/api/projects/x/reviewers', { headers: { host: HOST } })).status).toBe(401);
  });

  it('merges and reads where a pull request stands through the port, answering what Jig did', async () => {
    const asked: unknown[][] = [];
    const merged = { pullRequest: 'https://github.com/o/r/pull/12', outcome: 'merged' as const, closed: true, closeBlocked: null };
    let outcome: Written | undefined;
    const status = {
      state: 'refused' as const,
      code: 'forge-unavailable',
      reasons: ['the forge cannot be asked: no forge configured'],
    };
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      merge: (...args) => (asked.push(['merge', ...args]), Promise.resolve(outcome ?? { state: 'written', merged })),
      prStatus: (...args) => (asked.push(['status', ...args]), Promise.resolve(status)),
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    expect(await (await post(fake, '/api/projects/x/tasks/merge', { task: 'a', revision: 3 })).json()).toEqual({ merged });
    const read = await fake.request('/api/projects/x/tasks/a/pr-status', { headers: { host: HOST, cookie: COOKIE } });
    expect(await read.json()).toEqual({ prStatus: status });
    expect(asked).toEqual([
      ['merge', 'x', 'a', 3],
      ['status', 'x', 'a'],
    ]);
    for (const body of [{ task: 'a' }, { revision: 3 }]) {
      const res = await post(fake, '/api/projects/x/tasks/merge', body);
      expect([res.status, ((await res.json()) as { error?: { code: string } }).error?.code]).toEqual([422, 'usage']);
    }
    outcome = { state: 'refused', code: 'ci-red', reasons: ['not merged: a check failed'] };
    const refused = await post(fake, '/api/projects/x/tasks/merge', { task: 'a', revision: 3 });
    expect([refused.status, await refused.json()]).toEqual([
      422,
      { error: { code: 'ci-red', message: 'Jig refused the change.', reasons: ['not merged: a check failed'] } },
    ]);
    outcome = { state: 'refused', code: 'stale-revision' };
    expect((await post(fake, '/api/projects/x/tasks/merge', { task: 'a', revision: 2 })).status).toBe(409);
    expect((await post(fake, '/api/projects/x/tasks/merge', { task: 'a', revision: 3 }, {})).status).toBe(401);
    expect((await fake.request('/api/projects/x/tasks/a/pr-status', { headers: { host: HOST } })).status).toBe(401);
  });

  it("runs a person's write on a task through the port, an abandon's reason required, and answers Jig's note", async () => {
    const asked: unknown[][] = [];
    let outcome: Written = { state: 'written' };
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      act: (...args) => (asked.push(['act', ...args]), Promise.resolve(outcome)),
      depend: (...args) => (asked.push(['depend', ...args]), Promise.resolve(outcome)),
      undepend: (...args) => (asked.push(['undepend', ...args]), Promise.resolve(outcome)),
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const act = (body: object) => post(fake, '/api/projects/x/tasks/act', body);
    expect(await (await act({ task: 'a', action: 'approve-gate', revision: 3 })).json()).toEqual({ written: true, note: null });
    // A reason is an abandon's only: one sent with an archive is not passed on.
    await act({ task: 'a', action: 'archive', reason: 'ignored', revision: 3 });
    await act({ task: 'a', action: 'abandon', reason: 'lives elsewhere now', revision: 3 });
    await act({ task: 'a', action: 'answer-gate', answer: 'Use a queue; keep it small.', revision: 3 });
    // An answer is the answer's only: a reason with it is not passed on, and an answer with an archive is not either.
    await act({ task: 'a', action: 'answer-gate', answer: 'x', reason: 'ignored', revision: 3 });
    await act({ task: 'a', action: 'archive', answer: 'ignored', revision: 3 });
    await post(fake, '/api/projects/x/queue/depend', { task: 'a', on: 'epic:shop', reason: 'needs the cart', revision: 3 });
    await post(fake, '/api/projects/x/queue/undepend', { task: 'a', on: 'task:b', revision: 3 });
    expect(asked).toEqual([
      ['act', 'x', 'a', 'approve-gate', null, 3],
      ['act', 'x', 'a', 'archive', null, 3],
      ['act', 'x', 'a', 'abandon', 'lives elsewhere now', 3],
      ['act', 'x', 'a', 'answer-gate', 'Use a queue; keep it small.', 3],
      ['act', 'x', 'a', 'answer-gate', 'x', 3],
      ['act', 'x', 'a', 'archive', null, 3],
      ['depend', 'x', 'a', 'epic:shop', 'needs the cart', 3],
      ['undepend', 'x', 'a', 'task:b', 3],
    ]);
    for (const [route, body] of [
      ['tasks/act', { task: 'a', action: 'abandon', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'abandon', reason: 'two\nlines', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'abandon', reason: 'a\ttab', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'abandon', reason: 'x'.repeat(501), revision: 3 }],
      ['tasks/act', { task: 'a', action: 'abandon', reason: '  ', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'answer-gate', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'answer-gate', answer: ' \n ', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'answer-gate', answer: 'x'.repeat(2001), revision: 3 }],
      ['tasks/act', { task: 'a', action: 'answer-gate', answer: 'two\nlines', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'answer-gate', answer: 'a\ttab', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'close', revision: 3 }],
      ['tasks/act', { task: 'a', action: 'archive' }],
      ['queue/depend', { task: 'a', on: 'task:b', revision: 3 }],
      ['queue/depend', { task: 'a', on: 'b', reason: 'r', revision: 3 }],
      ['queue/depend', { task: 'a', on: 'task:--all', reason: 'r', revision: 3 }],
      ['queue/depend', { task: 'a', on: 'spec:b', reason: 'r', revision: 3 }],
      ['queue/undepend', { task: 'a', on: 'task:b' }],
    ] as const) {
      const res = await post(fake, `/api/projects/x/${route}`, body);
      expect([route, body, res.status, ((await res.json()) as { error?: { code: string } }).error?.code]).toEqual([
        route,
        body,
        422,
        'usage',
      ]);
    }
    expect(asked).toHaveLength(8);
    outcome = { state: 'written', note: 'agent.git is push: the pull request is yours' };
    expect(await (await act({ task: 'a', action: 'drop-item', revision: 3 })).json()).toEqual({
      written: true,
      note: 'agent.git is push: the pull request is yours',
    });
    outcome = { state: 'refused', code: 'stale-revision' };
    expect((await act({ task: 'a', action: 'approve-gate', revision: 2 })).status).toBe(409);
    outcome = { state: 'refused', code: 'not-found' };
    expect((await post(fake, '/api/projects/x/queue/undepend', { task: 'a', on: 'task:b', revision: 3 })).status).toBe(404);
    outcome = { state: 'refused', code: 'autopilot-stopped', reasons: ['a is stopped; answer its question'] };
    const refused = await act({ task: 'a', action: 'archive', revision: 3 });
    expect([refused.status, await refused.json()]).toEqual([
      422,
      { error: { code: 'autopilot-stopped', message: 'Jig refused the change.', reasons: ['a is stopped; answer its question'] } },
    ]);
    expect((await post(fake, '/api/projects/x/tasks/act', { task: 'a', action: 'archive', revision: 3 }, {})).status).toBe(401);
  });

  it.each([
    [
      'a plan',
      {
        state: 'planned',
        plan: {
          mode: 'copy',
          from: '0.34.0',
          to: '0.35.0',
          outcome: 'planned',
          git: null,
          manualSteps: [] as string[],
          wouldStop: [] as string[],
        },
      },
      200,
    ],
    ['an upgrade under way', { state: 'refused', code: 'running' }, 409],
    ['no upgrade to make', { state: 'refused', code: 'not-found' }, 404],
    ["another refusal of Jig's", { state: 'refused', code: 'failed' }, 422],
    ["a refusal with Jig's reasons", { state: 'refused', code: 'failed', reasons: ['pass --from <dir>'] as string[] }, 422],
    ['a project it cannot read', { id: 'x', state: 'unreadable', code: 'locked' }, 200],
    ['a project not connected', undefined, 404],
  ] as const)('answers a plan of an upgrade with %s', async (_, planned, status) => {
    const source: ProjectSource = { ...localSource(join(webRoot, 'fake-config')), planUpgrade: () => Promise.resolve(planned) };
    const res = await post(createApp({ port: PORT, token: TOKEN, source, webRoot }), '/api/projects/x/upgrade/plan', {});
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual(
      planned === undefined
        ? { error: { code: 'not-connected', message: expect.any(String) } }
        : planned.state === 'planned'
          ? { plan: planned.plan }
          : planned.state === 'refused'
            ? {
                error: {
                  code: planned.code,
                  message: expect.any(String),
                  ...('reasons' in planned ? { reasons: planned.reasons } : {}),
                },
              }
            : { project: planned },
    );
  });

  it.each([
    ['started at once', { state: 'started' }, 202],
    ['an upgrade under way', { state: 'refused', code: 'running' }, 409],
    ['no upgrade to make', { state: 'refused', code: 'not-found' }, 404],
    ['a project not connected', undefined, 404],
  ] as const)('answers an upgrade %s', async (_, started, status) => {
    const source: ProjectSource = { ...localSource(join(webRoot, 'fake-config')), upgrade: () => Promise.resolve(started) };
    const res = await post(createApp({ port: PORT, token: TOKEN, source, webRoot }), '/api/projects/x/upgrade', {});
    expect(res.status).toBe(status);
    if (started?.state === 'started') expect(await res.json()).toEqual({ started: true });
  });

  it('reads a project again, says when none has the id, and is refused without the token', async () => {
    const view = { id: 'x', state: 'unreadable', code: 'timeout' } as const;
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      readAgain: (id) => Promise.resolve(id === 'x' ? view : undefined),
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const res = await post(fake, '/api/projects/x/read', {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ project: view });
    expect((await post(fake, '/api/projects/y/read', {})).status).toBe(404);
    expect((await post(fake, '/api/projects/x/read', {}, {})).status).toBe(401);
  });

  it("serves a task's documents and one as it is written, and refuses what is not there", async () => {
    const listed = [{ kind: 'plan', state: 'present', reason: null, updatedAt: 'x', bytes: 7 }] as const;
    const old = { id: 'x', state: 'unsupported', jigVersion: '0.38.1', minimum: '0.48.0' } as const;
    const asked: string[] = [];
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'fake-config')),
      artifacts: (id, task) =>
        Promise.resolve(
          id !== 'x'
            ? undefined
            : task === 'b'
              ? { state: 'ready', artifacts: [...listed] }
              : task === 'old'
                ? old
                : { state: 'ready', artifacts: null },
        ),
      artifact: (id, task, kind) => {
        asked.push(kind);
        const there = task === 'b' && kind === 'plan';
        return Promise.resolve(
          id !== 'x'
            ? undefined
            : { state: 'ready', artifact: there ? { kind, updatedAt: 'x', bytes: 7, content: '# Plan\n', revision: 5 } : null },
        );
      },
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const read = async (path: string, cookie: string | null = COOKIE) => {
      const res = await fake.request(path, { headers: cookie ? { host: HOST, cookie } : { host: HOST } });
      return { status: res.status, body: await res.json() };
    };
    const refused = (code: string) => ({ error: { code, message: expect.any(String) } });
    expect(await read('/api/projects/x/tasks/b/artifacts')).toEqual({
      status: 200,
      body: { artifacts: { state: 'ready', artifacts: listed } },
    });
    expect(await read('/api/projects/x/tasks/old/artifacts')).toEqual({ status: 200, body: { artifacts: old } });
    expect(await read('/api/projects/x/tasks/gone/artifacts')).toEqual({ status: 404, body: refused('not-found') });
    expect(await read('/api/projects/y/tasks/b/artifacts')).toEqual({ status: 404, body: refused('not-connected') });
    expect(await read('/api/projects/x/tasks/b/artifacts/plan')).toEqual({
      status: 200,
      body: { artifact: { state: 'ready', kind: 'plan', updatedAt: 'x', bytes: 7, content: '# Plan\n', revision: 5 } },
    });
    expect(await read('/api/projects/x/tasks/b/artifacts/spec')).toEqual({ status: 404, body: refused('not-found') });
    expect(await read('/api/projects/x/tasks/b/artifacts/notes')).toEqual({ status: 422, body: refused('usage') });
    expect(asked).toEqual(['plan', 'spec']);
    expect((await read('/api/projects/x/tasks/b/artifacts', null)).status).toBe(401);
    expect((await read('/api/projects/x/tasks/b/artifacts/plan', null)).status).toBe(401);
  });

  it("serves a spec's documents as written, and 404 or 422 for what Jig lists no such", async () => {
    const asked: string[] = [];
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'spec-documents-config')),
      specText: (id, spec, kind) => {
        asked.push(`${spec} ${kind}`);
        return Promise.resolve(
          id !== 'x'
            ? undefined
            : spec === 'old'
              ? { id, state: 'unsupported', jigVersion: '0.47.0', minimum: '0.48.0' }
              : { state: 'ready', text: spec === 'shop' ? { kind, bytes: 7, content: '# Shop\n', lossy: false } : null },
        );
      },
    };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const read = async (path: string, cookie: string | null = COOKIE) => {
      const res = await fake.request(path, { headers: cookie ? { host: HOST, cookie } : { host: HOST } });
      return { status: res.status, body: await res.json() };
    };
    const refused = (code: string) => ({ error: { code, message: expect.any(String) } });
    expect(await read('/api/projects/x/specs/shop/documents/roadmap')).toEqual({
      status: 200,
      body: { text: { state: 'ready', kind: 'roadmap', bytes: 7, content: '# Shop\n', lossy: false } },
    });
    expect(await read('/api/projects/x/specs/old/documents/spec')).toEqual({
      status: 200,
      body: { text: { id: 'x', state: 'unsupported', jigVersion: '0.47.0', minimum: '0.48.0' } },
    });
    expect(await read('/api/projects/x/specs/gone/documents/spec')).toEqual({ status: 404, body: refused('not-found') });
    expect(await read('/api/projects/y/specs/shop/documents/spec')).toEqual({ status: 404, body: refused('not-connected') });
    expect(await read('/api/projects/x/specs/shop/documents/research')).toEqual({ status: 422, body: refused('usage') });
    expect(asked).toEqual(['shop roadmap', 'old spec', 'gone spec', 'shop spec']);
    expect((await read('/api/projects/x/specs/shop/documents/spec', null)).status).toBe(401);
  });

  it('forgets what an upgrade came to, refuses a disconnect while one runs, and is refused without the token', async () => {
    const source: ProjectSource = { ...localSource(join(webRoot, 'fake-config')), dismissUpgrade: (id) => Promise.resolve(id === 'x') };
    const fake = createApp({ port: PORT, token: TOKEN, source, webRoot });
    const dismiss = (id: string, headers: Record<string, string> = { cookie: COOKIE }) =>
      fake.request(`/api/projects/${id}/upgrade`, { method: 'DELETE', headers: { host: HOST, ...headers } });
    expect((await dismiss('x')).status).toBe(204);
    expect((await dismiss('y')).status).toBe(404);
    expect((await dismiss('x', {})).status).toBe(401);
    const upgrading = createApp({
      port: PORT,
      token: TOKEN,
      source: { ...source, disconnect: () => Promise.resolve('upgrading' as const) },
      webRoot,
    });
    expect((await upgrading.request('/api/projects/x', { method: 'DELETE', headers: { host: HOST, cookie: COOKIE } })).status).toBe(409);
    expect((await post(fake, '/api/projects/x/upgrade', {}, {})).status).toBe(401);
    expect((await post(fake, '/api/projects/x/upgrade/plan', {}, {})).status).toBe(401);
  });

  it('answers a project it cannot read with its state', async () => {
    const res = await post(app, '/api/projects', { path: project('dated', '0.30.0') });
    expect(res.status).toBe(201);
    const move = await post(app, '/api/projects/dated/queue/move', { task: 'a', place: 'top', revision: 1 });
    expect(await move.json()).toEqual({
      project: { id: 'dated', state: 'unsupported', jigVersion: '0.30.0', minimum: '0.48.0' },
    });
  });

  it('is refused without the token and from another origin', async () => {
    expect((await post(app, '/api/projects/queued/queue/move', { task: 'a', place: 'top', revision: 1 }, {})).status).toBe(401);
    const foreign = { cookie: COOKIE, origin: 'https://evil.example' };
    expect((await post(app, '/api/projects/queued/queue/priority', { task: 'a', priority: 1, revision: 1 }, foreign)).status).toBe(403);
    expect((await post(app, '/api/projects/queued/queue/pause', { task: 'a', revision: 1 }, {})).status).toBe(401);
    expect((await post(app, '/api/projects/queued/queue/pause/cancel', { task: 'a', revision: 1 }, foreign)).status).toBe(403);
  });
});

describe('/api/projects/:id/specs/items', () => {
  const post = (target: Hono, path: string, body: unknown, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request(`/api/projects/x/specs/items/${path}`, {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const item = 'i-5d729342e61f';

  const noted: Written = { state: 'written', note: 'agent.git is commit: pushing spec/shop is yours' };

  function faked(outcome: Written | undefined, finished: ProjectFinished = { state: 'ready', tasks: [], older: 'none', revision: 1 }) {
    const sent: unknown[][] = [];
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'items-config')),
      addItem: (...a) => (sent.push(['add', ...a]), Promise.resolve(outcome)),
      moveItem: (...a) => (sent.push(['move', ...a]), Promise.resolve(outcome)),
      fileItem: (...a) => (sent.push(['file', ...a]), Promise.resolve(outcome)),
      finished: (...a) => (sent.push(['finished', ...a]), Promise.resolve(finished)),
    };
    return { app: createApp({ port: PORT, token: TOKEN, source, webRoot }), sent };
  }

  it("hands each edit to the source as the page sent it, and answers Jig's note", async () => {
    const { app, sent } = faked(noted);
    const res = await post(app, 'add', { spec: 'shop', phase: 0, text: 'Pay — `--json` by invoice', revision: 3 });
    expect([res.status, await res.json()]).toEqual([200, { written: true, note: 'agent.git is commit: pushing spec/shop is yours' }]);
    for (const place of ['top', { after: 'i-230488071aa6-2' }, { phase: 2 }]) {
      expect((await post(app, 'move', { spec: 'shop', item, place, revision: 3 })).status).toBe(200);
    }
    expect((await post(app, 'file', { spec: 'shop', item, task: 'search', goal: 'Search by name', revision: 3 })).status).toBe(200);
    expect((await post(app, 'file', { spec: 'shop', item, task: 'filed', revision: 3 })).status).toBe(200);
    expect(sent).toEqual([
      ['add', 'x', 'shop', 0, 'Pay — `--json` by invoice', 3],
      ['move', 'x', 'shop', item, 'top', 3],
      ['move', 'x', 'shop', item, { after: 'i-230488071aa6-2' }, 3],
      ['move', 'x', 'shop', item, { phase: 2 }, 3],
      ['file', 'x', 'shop', item, 'search', 'Search by name', 3],
      ['file', 'x', 'shop', item, 'filed', null, 3],
    ]);
  });

  it('answers a note of null when Jig gives none', async () => {
    const res = await post(faked({ state: 'written' }).app, 'add', { spec: 'shop', phase: 1, text: 'x', revision: 3 });
    expect(await res.json()).toEqual({ written: true, note: null });
  });

  it.each([
    ['add', { phase: 1, text: 'x', revision: 3 }],
    ['add', { spec: 'shop', phase: -1, text: 'x', revision: 3 }],
    ['add', { spec: 'shop', phase: '1', text: 'x', revision: 3 }],
    ['add', { spec: 'shop', phase: 1, text: '   ', revision: 3 }],
    ['add', { spec: 'shop', phase: 1, text: 'two\nlines', revision: 3 }],
    ['add', { spec: 'shop', phase: 1, text: 'x'.repeat(501), revision: 3 }],
    ['add', { spec: 'shop', phase: 1, text: '`search` — looks filed', revision: 3 }],
    ['add', { spec: 'shop', phase: 1, text: ' `search` - looks filed', revision: 3 }],
    ['add', { spec: 'shop', phase: 1, text: 'x' }],
    ['move', { spec: 'shop', item: '', place: 'top', revision: 3 }],
    ['move', { spec: 'shop', item: 7, place: 'top', revision: 3 }],
    ['move', { spec: 'shop', item, place: 'bottom', revision: 3 }],
    ['move', { spec: 'shop', item, place: { after: '' }, revision: 3 }],
    ['move', { spec: 'shop', item, place: { phase: 1.5 }, revision: 3 }],
    ['file', { spec: 'shop', item, task: '-x', goal: 'g', revision: 3 }],
    ['file', { spec: 'shop', item, task: 'a', goal: 'two\nlines', revision: 3 }],
    ['file', { spec: 'shop', item, task: 'a', goal: '', revision: 3 }],
    ['file', { spec: 'shop', task: 'a', goal: 'g', revision: 3 }],
  ])('refuses %s %o as usage, the source not asked', async (path, body) => {
    const { app, sent } = faked(noted);
    const res = await post(app, path, body);
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([422, 'usage']);
    expect(sent).toEqual([]);
  });

  it.each([
    ['a stale read', { state: 'refused', code: 'stale-revision' }, 409, 'stale-revision'],
    ['an item the read does not show', { state: 'refused', code: 'not-found' }, 404, 'not-found'],
    ['agent.git none', { state: 'refused', code: 'git-not-allowed' }, 422, 'git-not-allowed'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const res = await post(faked(outcome).app, 'move', { spec: 'shop', item, place: 'top', revision: 3 });
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([status, code]);
  });

  it('says a new id is taken when the adapter says so, reading no finished tasks', async () => {
    const outcome: Written = { state: 'refused', code: 'already-exists', reasons: ['task already exists: search'], taken: true };
    const { app, sent } = faked(outcome);
    const res = await post(app, 'file', { spec: 'shop', item, task: 'search', goal: 'g', revision: 3 });
    expect([res.status, await res.json()]).toEqual([
      422,
      {
        error: {
          code: 'already-exists',
          message: 'The project has a finished task with this id.',
          reasons: ['task already exists: search'],
          taken: true,
        },
      },
    ]);
    expect(sent).toEqual([['file', 'x', 'shop', item, 'search', 'g', 3]]);
  });

  it("leaves Jig's line on an already-exists the adapter did not call taken", async () => {
    const outcome: Written = { state: 'refused', code: 'already-exists', reasons: ['i-5d729342e61f already names task other'] };
    const res = await post(faked(outcome).app, 'file', { spec: 'shop', item, task: 'search', goal: 'g', revision: 3 });
    expect([res.status, await res.json()]).toEqual([
      422,
      { error: { code: 'already-exists', message: 'Jig refused the change.', reasons: ['i-5d729342e61f already names task other'] } },
    ]);
  });

  it('reads no finished tasks for a live task named on the item', async () => {
    const { app, sent } = faked({ state: 'refused', code: 'already-exists', reasons: ['…'] });
    await post(app, 'file', { spec: 'shop', item, task: 'filed', revision: 3 });
    expect(sent).toEqual([['file', 'x', 'shop', item, 'filed', null, 3]]);
  });

  it('is refused without the token', async () => {
    expect((await post(faked(noted).app, 'add', { spec: 'shop', phase: 1, text: 'x', revision: 3 }, {})).status).toBe(401);
  });
});

describe('/api/projects/:id/knowledge', () => {
  const headers = { host: HOST, cookie: COOKIE };
  const decide = (target: Hono, body: unknown, more: Record<string, string> = { cookie: COOKIE }) =>
    target.request('/api/projects/x/knowledge/decide', {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...more },
      body: JSON.stringify(body),
    });
  const read: Knowledge = {
    revision: 5,
    proposals: [
      {
        id: 'feature-checkout',
        type: 'feature',
        domains: [],
        path: '.ai/knowledge/features/checkout.md',
        paths: ['src/checkout/**'],
        summary: null,
        source: null,
        bytes: null,
        waiting: null,
        decidable: true,
        reason: null,
        lossy: false,
      },
    ],
    sources: [
      {
        id: 'convention-rules',
        state: 'changed',
        source: 'docs/rules.md',
        bytes: 106,
        waiting: null,
        decidable: true,
        reason: null,
        lossy: false,
      },
    ],
    waiting: null,
  };
  const text = { content: '---\nid: feature-checkout\n---\n# Checkout\n', lossy: false, source: null };

  function faked(outcome: Written | undefined) {
    const sent: unknown[][] = [];
    const source: ProjectSource = {
      ...localSource(join(webRoot, 'knowledge-config')),
      knowledge: (id) => Promise.resolve(id === 'x' ? { state: 'ready', ...read } : undefined),
      knowledgeDiff: (id, doc) =>
        Promise.resolve(
          id === 'x'
            ? { state: 'ready', diff: doc === 'convention-rules' ? { diff: '--- docs/rules.md (approved)\n', lossy: false } : null }
            : undefined,
        ),
      knowledgeText: (id, doc) =>
        Promise.resolve(
          id === 'x'
            ? { state: 'ready', text: doc === 'feature-checkout' ? text : null }
            : id === 'old'
              ? { id, state: 'unsupported', jigVersion: '0.40.0', minimum: '0.48.0' }
              : undefined,
        ),
      decideKnowledge: (...a) => (sent.push(a), Promise.resolve(outcome)),
    };
    return { app: createApp({ port: PORT, token: TOKEN, source, webRoot }), sent };
  }

  it("reads the knowledge as Jig gave it, the project's own paths included, and a changed file's diff", async () => {
    const { app } = faked(undefined);
    expect(await (await app.request('/api/projects/x/knowledge', { headers })).json()).toEqual({
      knowledge: { state: 'ready', ...read },
    });
    expect((await app.request('/api/projects/y/knowledge', { headers })).status).toBe(404);
    expect(await (await app.request('/api/projects/x/knowledge/convention-rules/diff', { headers })).json()).toEqual({
      diff: { state: 'ready', diff: '--- docs/rules.md (approved)\n', lossy: false },
    });
    const none = await app.request('/api/projects/x/knowledge/feature-checkout/diff', { headers });
    expect([none.status, ((await none.json()) as { error: { code: string } }).error.code]).toEqual([404, 'not-found']);
    expect((await app.request('/api/projects/y/knowledge/convention-rules/diff', { headers })).status).toBe(404);
    expect((await app.request('/api/projects/x/knowledge', { headers: { host: HOST } })).status).toBe(401);
  });

  it("reads a proposed document's text, and none for a document not proposed", async () => {
    const { app } = faked(undefined);
    expect(await (await app.request('/api/projects/x/knowledge/feature-checkout/text', { headers })).json()).toEqual({
      text: { state: 'ready', ...text },
    });
    const none = await app.request('/api/projects/x/knowledge/convention-rules/text', { headers });
    expect([none.status, ((await none.json()) as { error: { code: string } }).error.code]).toEqual([404, 'not-found']);
    expect(await (await app.request('/api/projects/old/knowledge/feature-checkout/text', { headers })).json()).toEqual({
      text: { id: 'old', state: 'unsupported', jigVersion: '0.40.0', minimum: '0.48.0' },
    });
    expect((await app.request('/api/projects/y/knowledge/feature-checkout/text', { headers })).status).toBe(404);
    expect((await app.request('/api/projects/x/knowledge/feature-checkout/text', { headers: { host: HOST } })).status).toBe(401);
  });

  const one = (doc: unknown, decision: unknown) => ({ decisions: [{ doc, decision }], revision: 5 });

  it("hands the decisions to the source as the page sent them, in its order, and answers Jig's note", async () => {
    const { app, sent } = faked({ state: 'written', note: 'agent.git is commit: pushing knowledge/decisions is yours' });
    const decisions = [
      { doc: 'feature-checkout', decision: 'accept' },
      { doc: 'feature-search', decision: 'reject' },
      { doc: 'convention-rules', decision: 'reviewed' },
    ];
    const res = await decide(app, { decisions, revision: 5 });
    expect([res.status, await res.json()]).toEqual([
      200,
      { written: true, note: 'agent.git is commit: pushing knowledge/decisions is yours' },
    ]);
    expect(sent).toEqual([['x', decisions, 5]]);
  });

  it.each([
    [{ revision: 5 }],
    [{ decisions: [], revision: 5 }],
    [{ decisions: { doc: 'a', decision: 'accept' }, revision: 5 }],
    [one('', 'accept')],
    [one(7, 'accept')],
    [one('a', 'drop')],
    [one('a', 'keep')],
    [{ decisions: [{ doc: 'a', decision: 'accept' }] }],
    [{ decisions: [{ doc: 'a', decision: 'accept' }], revision: -1 }],
    [
      {
        decisions: [
          { doc: 'a', decision: 'accept' },
          { doc: 'a', decision: 'reject' },
        ],
        revision: 5,
      },
    ],
  ])('refuses %o as usage, the source not asked', async (body) => {
    const { app, sent } = faked({ state: 'written' });
    const res = await decide(app, body);
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([422, 'usage']);
    expect(sent).toEqual([]);
  });

  it.each([
    ['a stale read', { state: 'refused', code: 'stale-revision', doc: null }, 409, 'stale-revision'],
    ['a document not open to the decision', { state: 'refused', code: 'not-found', doc: 'a' }, 404, 'not-found'],
    ['one not on the branch', { state: 'refused', code: 'not-on-branch' }, 422, 'not-on-branch'],
    ['one not on the base', { state: 'refused', code: 'not-on-base' }, 422, 'not-on-base'],
    ['an earlier write still waiting', { state: 'refused', code: 'write-still-waits' }, 422, 'write-still-waits'],
    ['agent.git none', { state: 'refused', code: 'git-not-allowed' }, 422, 'git-not-allowed'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const res = await decide(faked(outcome).app, one('a', 'accept'));
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([status, code]);
  });

  it("carries Jig's reasons, as the source cut their paths, and the document the refusal names", async () => {
    const outcome: Written = {
      state: 'refused',
      code: 'not-proposed',
      reasons: ['not a proposed document: b (status: accepted)'],
      doc: 'b',
    };
    const res = await decide(faked(outcome).app, {
      decisions: [
        { doc: 'a', decision: 'accept' },
        { doc: 'b', decision: 'reject' },
      ],
      revision: 5,
    });
    expect([res.status, await res.json()]).toEqual([
      422,
      {
        error: {
          code: 'not-proposed',
          message: 'Jig did not decide them.',
          reasons: ['not a proposed document: b (status: accepted)'],
          doc: 'b',
        },
      },
    ]);
  });

  it('is refused without the token', async () => {
    expect((await decide(faked({ state: 'written' }).app, one('a', 'accept'), {})).status).toBe(401);
  });
});

describe('/api/projects/:id/tasks', () => {
  const app = createApp({ port: PORT, token: TOKEN, source: localSource(join(webRoot, 'filing-config')), webRoot });
  const post = (target: Hono, body: unknown, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request('/api/projects/filing/tasks', {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it("files a task through the project's Jig", async () => {
    await app.request('/api/projects', {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', cookie: COOKIE },
      body: JSON.stringify({ path: project('filing', '0.48.0') }),
    });
    const res = await post(app, { task: 'fix-login', goal: 'Log in; "again" --json' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ written: true });
  });

  it.each([
    [{ goal: 'g' }],
    [{ task: '', goal: 'g' }],
    [{ task: '-x', goal: 'g' }],
    [{ task: '--json', goal: 'g' }],
    [{ task: '.hidden', goal: 'g' }],
    [{ task: 'a b', goal: 'g' }],
    [{ task: '../a', goal: 'g' }],
    [{ task: 'a', goal: '' }],
    [{ task: 'a', goal: '   ' }],
    [{ task: 'a', goal: 'two\nlines' }],
    [{ task: 'a', goal: 'x'.repeat(501) }],
    [{ task: 'a' }],
  ])('refuses %o as usage without running Jig', async (body) => {
    const res = await post(app, body);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('usage');
  });

  it.each([
    ['a taken id', { state: 'refused', code: 'already-exists' }, 409, 'already-exists'],
    ['a goal Jig does not take', { state: 'refused', code: 'usage' }, 422, 'usage'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const source: ProjectSource = { ...localSource(join(webRoot, 'fake-filing')), fileTask: () => Promise.resolve(outcome) };
    const res = await post(createApp({ port: PORT, token: TOKEN, source, webRoot }), { task: 'a', goal: 'g' });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
  });

  it('is refused without the token and from another origin', async () => {
    expect((await post(app, { task: 'a', goal: 'g' }, {})).status).toBe(401);
    expect((await post(app, { task: 'a', goal: 'g' }, { cookie: COOKIE, origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('POST /api/projects/:id/staging/ack', () => {
  const asked: [number, string[]][] = [];
  const appOf = (outcome: Awaited<ReturnType<ProjectSource['ackStaging']>>) =>
    createApp({
      port: PORT,
      token: TOKEN,
      source: {
        ...localSource(join(webRoot, 'fake-ack')),
        ackStaging: (_id, expect, shas) => {
          asked.push([expect, shas]);
          return Promise.resolve(outcome);
        },
      },
      webRoot,
    });
  const post = (
    target: Hono,
    body: unknown = { expect: 2, shas: ['29b3236', '4f9b92d'] },
    headers: Record<string, string> = { cookie: COOKIE },
  ) =>
    target.request('/api/projects/x/staging/ack', {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('marks as known as many commits as the card showed', async () => {
    const res = await post(appOf({ state: 'written' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ acknowledged: true });
    expect(asked.at(-1)).toEqual([2, ['29b3236', '4f9b92d']]);
  });

  it.each([
    [
      'a count that moved since the read',
      { state: 'refused', code: 'stale-revision' },
      409,
      'stale-revision',
      'Your work on staging changed since the card was read: look at the list again.',
    ],
    [
      'an upgrade under way',
      { state: 'refused', code: 'upgrading' },
      409,
      'upgrading',
      "The project's Jig is being upgraded; try again once that ends.",
    ],
    [
      'a run past the limit',
      { state: 'refused', code: 'timeout' },
      422,
      'timeout',
      'Jig did not answer in time: this machine may be busy. If the bell is still lit once the project is read again, nothing was marked: try again.',
    ],
    [
      'an answer this Jig UI does not read',
      { state: 'refused', code: 'incompatible' },
      422,
      'incompatible',
      'Jig answered in a form this Jig UI does not read, so nothing was marked: update Jig UI.',
    ],
    [
      'a failure without a word',
      { state: 'refused', code: 'failed' },
      422,
      'failed',
      'Jig failed without saying why. If the bell is still lit, nothing was marked: run jig staging ack in the project to see what it says.',
    ],
    [
      'a failure with empty reasons',
      { state: 'refused', code: 'failed', reasons: [] },
      422,
      'failed',
      'Jig failed without saying why. If the bell is still lit, nothing was marked: run jig staging ack in the project to see what it says.',
    ],
    [
      'a project that cannot be read before the write',
      { id: 'x', state: 'unreadable', code: 'timeout' },
      422,
      'unreadable',
      'The project cannot be read now, so nothing was marked: its card says why.',
    ],
    [
      'a project whose Jig is too old',
      { id: 'x', state: 'unsupported', jigVersion: '0.30.0', minimum: '0.48.0' },
      422,
      'unsupported',
      'The project cannot be read now, so nothing was marked: its card says why.',
    ],
    ['a project not connected', undefined, 404, 'not-connected', 'No connected project has this id.'],
  ] as const)('answers %s', async (_, outcome, status, code, message) => {
    const res = await post(appOf(outcome as Parameters<typeof appOf>[0]));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: { code, message } });
  });

  it("answers Jig's refusal with its reasons, the reasons going on", async () => {
    const reasons = ['this project is not on a sound staging flow (git.flow; jig doctor names what is wrong)'];
    const res = await post(appOf({ state: 'refused', code: 'failed', reasons }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: { code: 'failed', message: 'Jig did not mark your work on staging as known.', reasons },
    });
  });

  it.each([
    [{}],
    [{ expect: -1, shas: [] }],
    [{ expect: '2', shas: [] }],
    [{ expect: 1.5, shas: [] }],
    [{ expect: 2 }],
    [{ expect: 2, shas: 'abc' }],
    [{ expect: 2, shas: ['../x'] }],
  ])('refuses %j without running Jig', async (body) => {
    const before = asked.length;
    const res = await post(appOf({ state: 'written' }), body);
    expect(res.status).toBe(422);
    expect(asked).toHaveLength(before);
  });

  it('is refused without the token', async () => {
    const res = await post(appOf({ state: 'written' }), { expect: 2, shas: [] }, {});
    expect(res.status).toBe(401);
  });
});

describe('POST /api/projects/:id/refresh', () => {
  const appOf = (outcome: Awaited<ReturnType<ProjectSource['refresh']>>) =>
    createApp({
      port: PORT,
      token: TOKEN,
      source: { ...localSource(join(webRoot, 'fake-refresh')), refresh: () => Promise.resolve(outcome) },
      webRoot,
    });
  const post = (target: Hono, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request('/api/projects/x/refresh', { method: 'POST', headers: { host: HOST, ...headers } });
  const refreshed: Refreshed = {
    fetch: 'done',
    fetchedAt: '2026-11-13T08:40:56Z',
    base: { name: 'main', outcome: 'fast-forwarded', from: 'a', to: 'b' },
    writes: [],
  };

  it('answers what Jig did once it ran', async () => {
    const res = await post(appOf({ state: 'written', refreshed }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ refreshed });
  });

  it.each([
    ['a run past the limit', { state: 'refused', code: 'timeout' }, 422, 'timeout'],
    ['an upgrade under way', { state: 'refused', code: 'upgrading' }, 409, 'upgrading'],
    ['a Jig older than 0.45.0', { state: 'refused', code: 'unsupported' }, 422, 'unsupported'],
    ["Jig's failure", { state: 'refused', code: 'failed' }, 422, 'failed'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const res = await post(appOf(outcome));
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
  });

  it('answers an answer this Jig UI does not read as incompatible, saying Jig may have made the change', async () => {
    const res = await post(appOf({ state: 'refused', code: 'incompatible' }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: {
        code: 'incompatible',
        message: 'Jig answered in a form this Jig UI does not read, and may have made the change: update Jig UI.',
      },
    });
  });

  it('answers the state of a project that is not ready', async () => {
    const res = await post(appOf({ id: 'x', state: 'unreadable', code: 'timeout' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ project: { id: 'x', state: 'unreadable', code: 'timeout' } });
  });

  it('is refused without the token', async () => {
    const res = await post(appOf({ state: 'written', refreshed }), {});
    expect(res.status).toBe(401);
  });
});

describe('POST /api/projects/:id/checkout/base', () => {
  let asked: unknown[][] = [];
  const appOf = (outcome: Awaited<ReturnType<ProjectSource['switchToBase']>>) => {
    asked = [];
    return createApp({
      port: PORT,
      token: TOKEN,
      source: {
        ...localSource(join(webRoot, 'fake-switch')),
        switchToBase: (...args) => {
          asked.push(args);
          return Promise.resolve(outcome);
        },
      },
      webRoot,
    });
  };
  const post = (target: Hono, body: unknown, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request('/api/projects/x/checkout/base', {
      method: 'POST',
      headers: { host: HOST, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const switched = { from: 'task/fix-login', to: 'main', task: 'fix-login', finished: 'abandoned', head: 'abc', fastForwarded: false };

  it('answers where the checkout went, asking for the branch alone: a revision the page sends is not passed on', async () => {
    const res = await post(appOf({ state: 'written', switched }), { branch: 'task/fix-login', revision: 7 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ switched });
    expect(asked).toEqual([['x', 'task/fix-login']]);
  });

  it.each([
    ['a missing branch', {}],
    ['an empty one', { branch: '' }],
    ['one led by a dash', { branch: '--force' }],
    ['one that climbs', { branch: 'task/../x' }],
    ['one with a space', { branch: 'task/a b' }],
    ['one that is not text', { branch: 3 }],
  ])('refuses %s as usage, Jig not asked', async (_, body) => {
    const res = await post(appOf({ state: 'written', switched }), body);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('usage');
    expect(asked).toEqual([]);
  });

  it.each([
    ['a run past the limit', { state: 'refused', code: 'timeout' }, 422, 'timeout'],
    ['an upgrade under way', { state: 'refused', code: 'upgrading' }, 409, 'upgrading'],
    ['a checkout that moved', { state: 'refused', code: 'checkout-moved' }, 422, 'checkout-moved'],
    ['changes not committed', { state: 'refused', code: 'uncommitted-changes' }, 422, 'uncommitted-changes'],
    ["Jig's failure", { state: 'refused', code: 'failed' }, 422, 'failed'],
    ['an answer without where it went', { state: 'written' }, 422, 'failed'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const res = await post(appOf(outcome), { branch: 'task/fix-login' });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
  });

  it('answers the state of a project that is not ready', async () => {
    const res = await post(appOf({ id: 'x', state: 'unreadable', code: 'timeout' }), { branch: 'task/fix-login' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ project: { id: 'x', state: 'unreadable', code: 'timeout' } });
  });

  it('is refused without the token', async () => {
    const res = await post(appOf({ state: 'written', switched }), { branch: 'task/fix-login' }, {});
    expect(res.status).toBe(401);
  });
});

describe('POST /api/projects/:id/housekeeping', () => {
  const appOf = (outcome: Awaited<ReturnType<ProjectSource['housekeeping']>>) =>
    createApp({
      port: PORT,
      token: TOKEN,
      source: { ...localSource(join(webRoot, 'fake-housekeeping')), housekeeping: () => Promise.resolve(outcome) },
      webRoot,
    });
  const post = (target: Hono, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request('/api/projects/x/housekeeping', { method: 'POST', headers: { host: HOST, ...headers } });

  it("answers Jig's report once it ran", async () => {
    const res = await post(
      appOf({ state: 'written', report: ['removed (1): moved to …, recoverable for 7 days', '  a'], summary: 'removed 1' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ report: ['removed (1): moved to …, recoverable for 7 days', '  a'], summary: 'removed 1' });
  });

  it("words Jig's failure and carries its reasons", async () => {
    const res = await post(appOf({ state: 'refused', code: 'failed', reasons: ['a lock is broken'] }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: { code: 'failed', message: "Jig's housekeeping failed.", reasons: ['a lock is broken'] } });
  });

  it.each([
    ['a run past the limit', { state: 'refused', code: 'timeout' }, 422, 'timeout'],
    ['an upgrade under way', { state: 'refused', code: 'upgrading' }, 409, 'upgrading'],
    ['a project not connected', undefined, 404, 'not-connected'],
  ] as const)('answers %s', async (_, outcome, status, code) => {
    const res = await post(appOf(outcome));
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
  });

  it('answers the state of a project that is not ready', async () => {
    const res = await post(appOf({ id: 'x', state: 'unreadable', code: 'timeout' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ project: { id: 'x', state: 'unreadable', code: 'timeout' } });
  });

  it('is refused without the token and from another origin', async () => {
    const app = appOf({ state: 'written', report: [] });
    expect((await post(app, {})).status).toBe(401);
    expect((await post(app, { cookie: COOKIE, origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('/api/self-update and /api/upgrade-all', () => {
  const base = localSource(join(webRoot, 'machine-config'));
  const appOf = (over: Partial<ProjectSource>) => createApp({ port: PORT, token: TOKEN, source: { ...base, ...over }, webRoot });
  const call = (target: Hono, method: string, path: string, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request(path, { method, headers: { host: HOST, ...headers } });

  it('shows what the machine is doing beside the projects', async () => {
    const machine = {
      release: '0.38.0',
      landingAll: false,
      selfUpdate: { state: 'failed' as const, at: 'x', reasons: ['no remote'] },
      upgradeAll: { state: 'running' as const, since: 'y', current: ['a'], waiting: ['c'], upgraded: ['b'] },
    };
    const res = await call(appOf({ machine: () => machine }), 'GET', '/api/workspace');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ projects: [], machine });
  });

  it.each([
    ['done', { state: 'done', said: 'self-update: updated 0.37.0 -> 0.38.0 (abc1234)' }, 200],
    ['failed', { state: 'failed', reasons: ['cannot reach the remote'] as string[] }, 422],
    ['running', { state: 'refused', code: 'running' }, 409],
    ['not-found', { state: 'refused', code: 'not-found' }, 404],
  ] as const)('answers a self-update that is %s', async (_, run, status) => {
    const res = await call(appOf({ selfUpdate: () => Promise.resolve(run) }), 'POST', '/api/self-update');
    expect(res.status).toBe(status);
    const body = (await res.json()) as Record<string, any>;
    if (run.state === 'done') expect(body).toEqual({ said: run.said });
    else if (run.state === 'failed') expect(body).toEqual({ error: { code: 'failed', message: expect.any(String), reasons: run.reasons } });
    else expect(body).toEqual({ error: { code: run.code, message: expect.any(String) } });
  });

  it.each([
    ['started at once', { state: 'started' }, 202],
    ['an upgrade under way', { state: 'refused', code: 'running' }, 409],
  ] as const)('answers an Upgrade all %s', async (_, started, status) => {
    const res = await call(appOf({ upgradeAll: () => Promise.resolve(started) }), 'POST', '/api/upgrade-all');
    expect(res.status).toBe(status);
    const body = (await res.json()) as Record<string, any>;
    if (started.state === 'started') expect(body).toEqual({ started: true });
    else expect(body).toEqual({ error: { code: 'running', message: expect.any(String) } });
  });

  it('forgets what Upgrade all came to', async () => {
    const dismissed = vi.fn();
    const res = await call(appOf({ dismissUpgradeAll: dismissed }), 'DELETE', '/api/upgrade-all');
    expect(res.status).toBe(204);
    expect(dismissed).toHaveBeenCalledTimes(1);
  });

  it('is refused without the token and from another origin, running nothing', async () => {
    const selfUpdate = vi.fn();
    const upgradeAll = vi.fn();
    const dismissUpgradeAll = vi.fn();
    const guarded = appOf({ selfUpdate, upgradeAll, dismissUpgradeAll });
    const foreign = { cookie: COOKIE, origin: 'https://evil.example' };
    expect((await call(guarded, 'GET', '/api/workspace', {})).status).toBe(401);
    for (const [method, path] of [
      ['POST', '/api/self-update'],
      ['POST', '/api/upgrade-all'],
      ['DELETE', '/api/upgrade-all'],
    ] as const) {
      expect((await call(guarded, method, path, {})).status).toBe(401);
      expect((await call(guarded, method, path, foreign)).status).toBe(403);
    }
    expect(selfUpdate).not.toHaveBeenCalled();
    expect(upgradeAll).not.toHaveBeenCalled();
    expect(dismissUpgradeAll).not.toHaveBeenCalled();
  });
});

describe('/api/projects/:id/upgrade/land and /api/upgrade/land-all', () => {
  const base = localSource(join(webRoot, 'land-config'));
  const appOf = (over: Partial<ProjectSource>) => createApp({ port: PORT, token: TOKEN, source: { ...base, ...over }, webRoot });
  const call = (target: Hono, path: string, headers: Record<string, string> = { cookie: COOKIE }) =>
    target.request(path, { method: 'POST', headers: { host: HOST, ...headers } });

  it.each([
    ['landed', { state: 'ended' }, 200],
    ['a project it cannot read', { id: 'x', state: 'unreadable', code: 'locked' }, 200],
    ['an upgrade under way', { state: 'refused', code: 'running' }, 409],
    ['no pull request to check', { state: 'refused', code: 'not-found' }, 404],
    ['a project not connected', undefined, 404],
  ] as const)('answers a check of the merge with %s', async (_, landed, status) => {
    const land = vi.fn(() => Promise.resolve(landed));
    const res = await call(appOf({ land }), '/api/projects/x/upgrade/land');
    expect(res.status).toBe(status);
    expect(land).toHaveBeenCalledWith('x');
    expect(await res.json()).toEqual(
      landed === undefined
        ? { error: { code: 'not-connected', message: expect.any(String) } }
        : landed.state === 'ended'
          ? { ended: true }
          : landed.state === 'refused'
            ? { error: { code: landed.code, message: expect.any(String) } }
            : { project: landed },
    );
  });

  it('answers Check all merges with what it came to, or refuses it while an upgrade runs', async () => {
    const landed = { landed: ['a'], waiting: ['b'], stopped: ['c'] };
    const ended = await call(appOf({ landAll: () => Promise.resolve({ state: 'ended', landed }) }), '/api/upgrade/land-all');
    expect(ended.status).toBe(200);
    expect(await ended.json()).toEqual({ landed });
    const refused = await call(appOf({ landAll: () => Promise.resolve({ state: 'refused', code: 'running' }) }), '/api/upgrade/land-all');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: { code: 'running', message: expect.any(String) } });
  });

  it('is refused without the token and from another origin, checking nothing', async () => {
    const land = vi.fn();
    const landAll = vi.fn();
    const guarded = appOf({ land, landAll });
    const foreign = { cookie: COOKIE, origin: 'https://evil.example' };
    for (const path of ['/api/projects/x/upgrade/land', '/api/upgrade/land-all']) {
      expect((await call(guarded, path, {})).status).toBe(401);
      expect((await call(guarded, path, foreign)).status).toBe(403);
    }
    expect(land).not.toHaveBeenCalled();
    expect(landAll).not.toHaveBeenCalled();
  });
});

async function until(done: () => boolean, ms = 2_000): Promise<void> {
  for (let waited = 0; !done() && waited < ms; waited += 10) await new Promise((r) => setTimeout(r, 10));
}
