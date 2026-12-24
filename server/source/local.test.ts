import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { addProject } from '../registry/projects.js';
import { forgeFactsWanted, localSource } from './local.js';
import { tilde } from './scan.js';
import type { Change } from './project-source.js';

const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'jig-ui-source-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const envelope = (data: unknown) => JSON.stringify({ schema: 1, revision: 7, generated_at: '2026-10-17T00:00:00Z', data });
/** A task-list row in Jig's shape: started, nothing waiting, no pull request, unless `more` says otherwise. */
const task = (id: string, status: string, paused = false, more: Record<string, unknown> = {}) => ({
  id,
  class: 'T2',
  status,
  issue: null,
  goal: `Goal of ${id}`,
  knowledge_consolidated: false,
  paused,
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
const attention = {
  kind: 'gate-waiting',
  subject: { type: 'task', id: 'b' },
  tasks: ['b'],
  title: 'Design waits at its gate',
  detail: null,
  todo: 'Approve it.',
  url: null,
};

interface ListAnswer {
  tasks?: {
    status: string;
  }[];
  hidden?: number;
  archived?: number;
}

/** What Jig's three lists print of `tasks`, as it sorts them out: the live ones with the rest counted, and each status alone. */
function lists(answer: ListAnswer) {
  const rows = answer.tasks ?? [];
  const only = (status: string) => ({ ...answer, tasks: rows.filter((t) => t.status === status), hidden: 0 });
  const live = rows.filter((t) => !['consolidated', 'abandoned', 'archived'].includes(t.status));
  return {
    live: {
      ...answer,
      tasks: live,
      hidden: (answer.hidden ?? 0) + rows.length - live.length,
      archived: (answer.archived ?? 0) + rows.filter((t) => t.status === 'archived').length,
    },
    consolidated: only('consolidated'),
    abandoned: only('abandoned'),
    archived: only('archived'),
  };
}

/**
 * A git clone whose Jig answers `--version`, `status --json`, `task list --json`, `task list --status <s> --json` and `spec list --json` from files, and
 * logs every call to `calls.log`. `status` given as a string is printed as is, with exit 1.
 */
function project(
  name: string,
  version: string,
  answers: {
    status?: unknown;
    tasks?: unknown;
    /** What `task list --status abandoned` prints instead of the list's abandoned ones: a refusal's code, or an envelope's `data`. */
    abandoned?: unknown;
    specs?: unknown;
    queue?: unknown;
    /** What `queue move`, `set`, `request`, `cancel`, `depend`, `undepend`, `task new`, `task resume`, `task set … --json`, a person's write on a task and `config set|unset` print, once no file `hold` is in the project: an envelope's `data`, or a refusal's code. */
    write?: unknown;
    /** What `upgrade --dry-run` prints, as `data`, or a whole envelope as a string. */
    plan?: unknown;
    /** What `upgrade` prints once a file `go` is in the project: an envelope's `data`, or a whole envelope as a string. */
    upgrade?: unknown;
    /** What `upgrade --land --json` prints once no file `hold-land` is in the project: an envelope's `data`, or a whole envelope as a string (a refusal, with exit 1). */
    land?: unknown;
    /** What `self-update` does once no file `hold-self` is in the project; given `statusAfter`, it also replaces status.json with it, as a new Jig would. */
    selfUpdate?: {
      out?: string;
      err?: string;
      code?: number;
      statusAfter?: unknown;
    };
    /** What `task artifacts` (once no file `hold-artifacts` is in the project) and `task artifact read` print: an envelope's `data`, or a refusal's code. */
    artifacts?: unknown;
    artifact?: unknown;
    /** What `metrics --json` prints once no file `hold-metrics` is in the project: an envelope's `data`, or a refusal's code. */
    past?: unknown;
    /** What `spec read` prints: an envelope's `data`, or a refusal's code. */
    specText?: unknown;
    /** What `config keys` prints: an envelope's `data`, or a whole envelope as a string. */
    settings?: unknown;
    /** What `spec item add|move|file` prints once no file `hold` is in the project: an envelope's `data`, or a refusal's code. */
    item?: unknown;
    /** What `knowledge proposed`, `knowledge sources`, `sources --diff` and `knowledge read` print, and a decision once no file `hold` is in the project: an envelope's `data`, or a refusal's code. */
    knowledge?: {
      proposed?: unknown;
      sources?: unknown;
      diff?: unknown;
      text?: unknown;
      decision?: unknown;
    };
    /** What `refresh --forge --json` prints once no file `hold-forge` is in the project: the outcome (`written` unless given). */
    forge?: 'written' | 'unavailable' | 'none';
    /** What `refresh --json` prints: an envelope's `data`, or a refusal's code. */
    refresh?: unknown;
    /** What `checkout base --from <branch> --json` prints: an envelope's `data`, or a refusal's code. */
    checkout?: unknown;
    /** What `pr reviewers --json` prints: an envelope's `data`, or a refusal's code. */
    reviewers?: unknown;
    /** What `task pr-status <id> --json` prints: an envelope's `data`, or a refusal's code. */
    prStatus?: unknown;
    /** What `housekeeping` prints on stdout and stderr, and its exit code. */
    housekeeping?: {
      out?: string;
      err?: string;
      code?: number;
    };
    /** What `staging ack` prints on stderr, and its exit code. */
    ack?: {
      err?: string;
      code?: number;
    };
    /** What `task set` prints on stderr, and its exit code. */
    set?: {
      err?: string;
      code?: number;
    };
  } = {},
): string {
  const dir = join(root, name);
  mkdirSync(join(dir, '.ai', 'scripts'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const refused = typeof answers.status === 'string';
  writeFileSync(
    join(dir, 'status.json'),
    refused ? (answers.status as string) : envelope(answers.status ?? { attention: [], housekeeping: null }),
  );
  const listed = lists((answers.tasks ?? { tasks: [], hidden: 0, housekeeping: null }) as ListAnswer);
  writeFileSync(join(dir, 'tasks.json'), envelope(listed.live));
  writeFileSync(join(dir, 'consolidated.json'), envelope(listed.consolidated));
  writeFileSync(join(dir, 'archived.json'), envelope(listed.archived));
  writeFileSync(join(dir, 'specs.json'), typeof answers.specs === 'string' ? answers.specs : envelope(answers.specs ?? { specs: [] }));
  writeFileSync(join(dir, 'queue.json'), envelope(answers.queue ?? { items: [] }));
  const write = answers.write ?? { ref: 'task:x', item: null };
  writeFileSync(
    join(dir, 'write.json'),
    typeof write === 'string'
      ? JSON.stringify({ schema: 1, revision: 9, generated_at: 'x', error: { code: write, message: 'refused' } })
      : envelope(write),
  );
  const answer = (data: unknown) =>
    typeof data === 'string'
      ? JSON.stringify({ schema: 1, revision: 9, generated_at: 'x', error: { code: data, message: 'refused' } })
      : envelope(data);
  writeFileSync(join(dir, 'abandoned.json'), answer(answers.abandoned ?? listed.abandoned));
  writeFileSync(join(dir, 'metrics.json'), answer(answers.past ?? { tasks: [] }));
  writeFileSync(join(dir, 'artifacts.json'), answer(answers.artifacts ?? { task: 'x', artifacts: [] }));
  writeFileSync(
    join(dir, 'settings.json'),
    typeof answers.settings === 'string' ? answers.settings : envelope(answers.settings ?? { keys: [] }),
  );
  writeFileSync(join(dir, 'item.json'), answer(answers.item ?? { spec: 'x', item: {}, write: { note: null } }));
  writeFileSync(join(dir, 'artifact.json'), answer(answers.artifact ?? 'not-found'));
  writeFileSync(join(dir, 'specread.json'), answer(answers.specText ?? 'not-found'));
  const knowledge = answers.knowledge ?? {};
  writeFileSync(join(dir, 'proposed.json'), answer(knowledge.proposed ?? { proposals: [], waiting: null }));
  writeFileSync(join(dir, 'sources.json'), answer(knowledge.sources ?? { sources: [], counts: {}, waiting: null }));
  writeFileSync(join(dir, 'diff.json'), answer(knowledge.diff ?? { diff: null, lossy: false }));
  writeFileSync(join(dir, 'read.json'), answer(knowledge.text ?? { content: '---\nid: x\n---\n# X\n', lossy: false, source: null }));
  writeFileSync(join(dir, 'decision.json'), answer(knowledge.decision ?? { decisions: [], write: { note: null } }));
  writeFileSync(join(dir, 'plan.json'), typeof answers.plan === 'string' ? answers.plan : envelope(answers.plan ?? {}));
  writeFileSync(join(dir, 'upgrade.json'), typeof answers.upgrade === 'string' ? answers.upgrade : envelope(answers.upgrade ?? {}));
  writeFileSync(join(dir, 'land.json'), typeof answers.land === 'string' ? answers.land : envelope(answers.land ?? {}));
  writeFileSync(
    join(dir, 'forge.json'),
    envelope({ forge: { kind: 'github', outcome: answers.forge ?? 'written', message: null, pull_requests: 1, open: 1, fetched_at: 'x' } }),
  );
  writeFileSync(join(dir, 'refresh.json'), answer(answers.refresh ?? {}));
  writeFileSync(join(dir, 'checkout.json'), answer(answers.checkout ?? {}));
  writeFileSync(join(dir, 'reviewers.json'), answer(answers.reviewers ?? { source: 'assignable', candidates: [] }));
  writeFileSync(join(dir, 'prstatus.json'), answer(answers.prStatus ?? 'no-pull-request'));
  const self = answers.selfUpdate ?? {};
  writeFileSync(join(dir, 'self.out'), self.out ?? 'self-update: already current');
  writeFileSync(join(dir, 'self.err'), self.err ?? '');
  writeFileSync(join(dir, 'set.err'), answers.set?.err ?? '');
  writeFileSync(join(dir, 'ack.err'), answers.ack?.err ?? '');
  writeFileSync(join(dir, 'housekeeping.out'), answers.housekeeping?.out ?? '');
  writeFileSync(join(dir, 'housekeeping.err'), answers.housekeeping?.err ?? '');
  if (self.statusAfter !== undefined) writeFileSync(join(dir, 'status-after.json'), envelope(self.statusAfter));
  writeFileSync(
    join(dir, '.ai', 'scripts', 'jig'),
    `#!/usr/bin/env bash
echo "$*" >> calls.log
case "$*" in
  --version) echo "jig ${version}" ;;
  "status --json") cat status.json; exit ${refused ? 1 : 0} ;;
  "task list --json") while [ -f hold-list ]; do sleep 0.05; done; cat tasks.json ;;
  "metrics --json") while [ -f hold-metrics ]; do sleep 0.05; done; cat metrics.json; : > metrics-done; if grep -q '"error"' metrics.json; then exit 1; fi ;;
  "task list --status consolidated --json") cat consolidated.json ;;
  "task list --status archived --json") cat archived.json ;;
  "task list --status abandoned --json") while [ -f hold-finished ]; do sleep 0.05; done; cat abandoned.json; if grep -q '"error"' abandoned.json; then exit 1; fi ;;
  "spec list --json") cat specs.json ;;
  "queue list --json") cat queue.json ;;
  "queue move "*|"queue set "*|"queue request "*|"queue cancel "*|"task new "*|"task resume "*|"task pause "*|"task set "*" --json"|"config set "*|"config unset "*|"task gate "*|"task abandon "*|"task archive "*|"task unarchive "*|"spec drop "*|"queue depend "*|"queue undepend "*|"task land "*|"task promote "*|"task request-review "*|"task merge-pr "*) while [ -f hold ]; do sleep 0.05; done; cat write.json; if grep -q '"error"' write.json; then exit 1; fi ;;
  "spec item "*) while [ -f hold ]; do sleep 0.05; done; cat item.json; if grep -q '"error"' item.json; then exit 1; fi ;;
  "task artifacts "*) while [ -f hold-artifacts ]; do sleep 0.05; done; cat artifacts.json; if grep -q '"error"' artifacts.json; then exit 1; fi ;;
  "config keys --json") cat settings.json ;;
  "knowledge proposed --json") cat proposed.json; if grep -q '"error"' proposed.json; then exit 1; fi ;;
  "knowledge sources --json") cat sources.json ;;
  "knowledge sources --diff "*) cat diff.json; if grep -q '"error"' diff.json; then exit 1; fi ;;
  "spec read "*) cat specread.json; if grep -q '"error"' specread.json; then exit 1; fi ;;
  "knowledge read "*) cat read.json; if grep -q '"error"' read.json; then exit 1; fi ;;
  "knowledge accept "*|"knowledge reject "*|"knowledge reviewed "*|"knowledge decide "*) while [ -f hold ]; do sleep 0.05; done; cat decision.json; if grep -q '"error"' decision.json; then exit 1; fi ;;
  "task artifact read "*) cat artifact.json; if grep -q '"error"' artifact.json; then exit 1; fi ;;
  "staging ack "*) cat ack.err >&2; exit ${answers.ack?.code ?? 0} ;;
  "task set "*) cat set.err >&2; exit ${answers.set?.code ?? 0} ;;
  "refresh --forge --json") while [ -f hold-forge ]; do sleep 0.05; done; cat forge.json ;;
  "refresh --json") cat refresh.json; if grep -q '"error"' refresh.json; then exit 1; fi ;;
  "checkout base --from "*" --json") cat checkout.json; if grep -q '"error"' checkout.json; then exit 1; fi ;;
  "pr reviewers --json") cat reviewers.json; if grep -q '"error"' reviewers.json; then exit 1; fi ;;
  "task pr-status "*) cat prstatus.json; if grep -q '"error"' prstatus.json; then exit 1; fi ;;
  housekeeping) cat housekeeping.out; cat housekeeping.err >&2; exit ${answers.housekeeping?.code ?? 0} ;;
  "upgrade --dry-run --json") cat plan.json ;;
  "self-update") while [ -f hold-self ]; do sleep 0.05; done; cat self.out; echo; cat self.err >&2; if [ -f status-after.json ] && [ ${self.code ?? 0} -eq 0 ]; then cp status-after.json status.json; fi; exit ${self.code ?? 0} ;;
  "upgrade --land --json") while [ -f hold-land ]; do sleep 0.05; done; cat land.json; if grep -q '"error"' land.json; then exit 1; fi ;;
  "upgrade --json") while [ ! -f go ]; do sleep 0.05; done; cat upgrade.json; if grep -q '"error"' upgrade.json; then exit 1; fi ;;
esac
`,
  );
  return dir;
}

const calls = (dir: string) => readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n');

describe('localSource, finding projects', () => {
  const source = localSource(join(root, 'scan-config'));

  it('finds the Jig projects under a folder by path, counts the connected ones, and runs no Jig there', async () => {
    const one = project('scan/one', '0.48.0');
    const two = project('scan/nested/two', '0.48.0');
    await source.connect(two);
    const ran = calls(two).length;
    const shown = (path: string) => tilde(path, realpathSync.native(homedir())); // the temporary folder is in the home folder on Windows
    expect(await source.scan(join(root, 'scan'))).toEqual({
      folder: shown(join(root, 'scan')),
      found: [{ path: shown(one) }],
      connected: 1,
      skipped: [],
      stopped: false,
    });
    expect(() => calls(one)).toThrow(); // no calls.log: its Jig never ran
    expect(calls(two)).toHaveLength(ran);
  });

  it('refuses a path that is not a folder', async () => {
    const refused = { code: 'not-a-folder', message: 'There is no folder at this path.' };
    expect(await source.scan(join(root, 'nowhere'))).toEqual(refused);
    expect(await source.scan(join(root, 'scan', 'one', 'status.json'))).toEqual(refused);
  });
});

describe("localSource, a spec's documents", () => {
  const source = localSource(join(root, 'spec-documents-config'));
  const shop = {
    id: 'shop',
    title: 'Shop',
    summary: 'A shop.',
    missing_files: [],
    release: null,
    epic: null,
    progress: null,
    phases: [],
  };
  const document = { spec: 'shop', kind: 'spec', path: '.ai/specs/shop/spec.md', ref: null, bytes: 7, content: '# Shop\n', lossy: false };

  it('reads a document of a spec Jig lists, without the path Jig prints', async () => {
    const dir = project('spec-docs', '0.48.0', { specs: { specs: [shop] }, specText: document });
    await source.connect(dir);
    expect(await source.specs('spec-docs')).toMatchObject({ state: 'ready', specs: [{ id: 'shop', summary: 'A shop.' }] });
    expect(await source.specText('spec-docs', 'shop', 'spec')).toEqual({
      state: 'ready',
      text: { kind: 'spec', bytes: 7, content: '# Shop\n', lossy: false },
    });
    expect(calls(dir)).toContain('spec read shop spec --json');
  });

  it('passes no id Jig did not list to Jig, and answers null for a document Jig does not have', async () => {
    const dir = project('spec-docs-none', '0.48.0', { specs: { specs: [shop] }, specText: document });
    await source.connect(dir);
    for (const id of ['--json', 'nobody'])
      expect(await source.specText('spec-docs-none', id, 'roadmap')).toEqual({ state: 'ready', text: null });
    expect(calls(dir).filter((c) => c.startsWith('spec read'))).toEqual([]);
    await source.connect(project('spec-docs-gone', '0.48.0', { specs: { specs: [shop] }, specText: 'not-found' }));
    expect(await source.specText('spec-docs-gone', 'shop', 'roadmap')).toEqual({ state: 'ready', text: null });
    expect(await source.specText('nobody', 'shop', 'spec')).toBeUndefined();
  });

  it('answers unsupported below Jig 0.48.0, running no read', async () => {
    const dir = project('spec-docs-old', '0.47.0', { specs: { specs: [shop] } });
    await source.connect(dir);
    expect(await source.specText('spec-docs-old', 'shop', 'spec')).toEqual({
      id: 'spec-docs-old',
      state: 'unsupported',
      jigVersion: '0.47.0',
      minimum: '0.48.0',
    });
    expect(calls(dir).filter((c) => c.startsWith('spec read'))).toEqual([]);
  });
});

describe("localSource, a task's documents", () => {
  const source = localSource(join(root, 'documents-config'));
  const row = (kind: string, state: string, reason: string | null = null) => ({
    kind,
    state,
    reason,
    updated_at: state === 'unavailable' ? null : '2026-10-30T07:00:00Z',
    bytes: state === 'unavailable' ? null : 7,
  });

  const live = { tasks: [task('b', 'active')], hidden: 0, housekeeping: null };

  it("lists a task's documents that are there and reads one, through the project's Jig", async () => {
    const dir = project('documents', '0.48.0', {
      tasks: live,
      artifacts: {
        task: 'b',
        artifacts: [row('task', 'present'), row('spec', 'missing'), row('handoff', 'unavailable', 'outside workspace')],
      },
      artifact: { task: 'b', kind: 'plan', updated_at: '2026-10-30T07:00:00Z', bytes: 7, content: '# Plan\n' },
    });
    await source.connect(dir);
    expect(await source.artifacts('documents', 'b')).toEqual({
      state: 'ready',
      artifacts: [
        { kind: 'task', state: 'present', reason: null, updatedAt: '2026-10-30T07:00:00Z', bytes: 7 },
        { kind: 'handoff', state: 'unavailable', reason: 'outside workspace', updatedAt: null, bytes: null },
      ],
    });
    expect(await source.artifact('documents', 'b', 'plan')).toEqual({
      state: 'ready',
      artifact: { kind: 'plan', updatedAt: '2026-10-30T07:00:00Z', bytes: 7, content: '# Plan\n', revision: 7 },
    });
    expect(calls(dir)).toEqual(expect.arrayContaining(['task artifacts b --json', 'task artifact read b plan --json']));
  });

  it('answers null for a task or a document Jig does not have, and the code of another refusal', async () => {
    await source.connect(project('documents-none', '0.48.0', { tasks: live, artifacts: 'not-found' }));
    expect(await source.artifacts('documents-none', 'b')).toEqual({ state: 'ready', artifacts: null });
    expect(await source.artifact('documents-none', 'b', 'plan')).toEqual({ state: 'ready', artifact: null });
    await source.connect(project('documents-failed', '0.48.0', { tasks: live, artifact: 'failed' }));
    expect(await source.artifact('documents-failed', 'b', 'plan')).toEqual({ id: 'documents-failed', state: 'unreadable', code: 'failed' });
  });

  it('asks no older Jig, and knows no project it does not have', async () => {
    const dir = project('documents-old', '0.38.1');
    await source.connect(dir);
    const unsupported = { id: 'documents-old', state: 'unsupported', jigVersion: '0.38.1', minimum: '0.48.0' };
    expect(await source.artifacts('documents-old', 'b')).toEqual(unsupported);
    expect(await source.artifact('documents-old', 'b', 'plan')).toEqual(unsupported);
    expect(calls(dir).filter((c) => c.startsWith('task artifact'))).toEqual([]);
    expect(await source.artifacts('nobody', 'b')).toBeUndefined();
  });

  it('hands Jig only the id of a task the board shows', async () => {
    const finished = { tasks: [task('b', 'active'), task('done', 'consolidated')], hidden: 0, housekeeping: null };
    const dir = project('documents-ids', '0.48.0', { tasks: finished, artifacts: { task: 'b', artifacts: [row('task', 'present')] } });
    await source.connect(dir);
    for (const id of ['--help', 'done', 'nope']) {
      expect(await source.artifacts('documents-ids', id)).toEqual({ state: 'ready', artifacts: null });
      expect(await source.artifact('documents-ids', id, 'plan')).toEqual({ state: 'ready', artifact: null });
    }
    expect(calls(dir).filter((c) => c.startsWith('task artifact'))).toEqual([]);
  });
});

describe('localSource', () => {
  const source = localSource(join(root, 'config'));

  const busy = project('busy', '0.48.0', {
    status: { attention: [attention], housekeeping: { ran_at: 'x', forge: 'github', stale: true } },
    queue: {
      items: [
        { ref: 'epic:e', kind: 'epic', id: 'e', level: null, position: 100, priority: 0, depends_on: [] },
        {
          ref: 'task:b',
          kind: 'task',
          id: 'b',
          level: null,
          position: 200,
          priority: 2,
          depends_on: [{ on: 'task:a', reason: 'Needs its form' }],
        },
      ],
    },
    tasks: {
      tasks: [
        task('a', 'active', false, {
          actions: [{ id: 'request-pause', command: 'jig queue request task:a pause', offered: true, reason: null }],
        }),
        task('b', 'active', false, {
          pause_request: { requested_at: '2026-10-22T09:01:58Z', reason: 'lunch' },
          worktree: { path: '/secret/tree-of-b', uncommitted: 3 },
          // Its design waits at the gate, which Jig offers the person: its gate item is theirs.
          gate: { state: 'waiting', by: null },
          actions: [
            { id: 'pause', command: 'jig task pause b', offered: true, reason: null },
            { id: 'approve-gate', command: 'jig task gate b approved', offered: true, reason: null },
            { id: 'start', command: 'jig task start b', offered: false, reason: 'checked out in /secret/tree-of-b' },
          ],
        }),
        task('c', 'active', true),
        task('d', 'ready'),
        task('closed', 'consolidated', false, {
          updated_at: '2026-10-24',
          pull_request: { url: 'https://github.com/o/r/pull/9', state: 'merged', ci: 'green', fetched_at: 'x' },
        }),
        task('dropped', 'abandoned', true, { goal: null, branch: null }),
        task('put-away', 'archived', false, { goal: null, branch: null }),
      ],
      hidden: 0,
      housekeeping: null,
    },
  });
  const old = project('old', '0.26.0');
  const broken = project('broken', '0.48.0', {
    status: '{"schema":1,"revision":7,"generated_at":"x","error":{"code":"not-initialised","message":"no Jig in /secret/path"}}',
  });

  it('shows every connected project, in order, read only when its Jig is supported', async () => {
    for (const dir of [busy, old, broken]) await source.connect(dir);
    expect(await source.workspace()).toEqual([
      {
        id: 'busy',
        state: 'ready',
        jigVersion: '0.48.0',
        counts: { active: 2, paused: 1, ready: 1 },
        attention: [{ ...attention, versions: null }],
        housekeepingStale: true,
        forgeLive: false,
        origin: null,
        stagingFlow: false,
        closable: [],
        shipping: [],
        agentGit: null,
        revision: 7,
        upgrade: null,
      },
      { id: 'old', state: 'unsupported', jigVersion: '0.26.0', minimum: '0.48.0', upgrade: null },
      { id: 'broken', state: 'unreadable', code: 'not-initialised', upgrade: null },
    ]);
    expect(calls(old)).not.toContain('status --json');
    expect(calls(old)).not.toContain('task list --json');
    expect(calls(old)).not.toContain('spec list --json');
  });

  it('names the connected projects without running Jig, and reads one on its own', async () => {
    const before = calls(busy).length;
    expect(await source.connected()).toEqual(['busy', 'old', 'broken']);
    expect(calls(busy)).toHaveLength(before);
    expect(await source.project('old')).toEqual({
      id: 'old',
      state: 'unsupported',
      jigVersion: '0.26.0',
      minimum: '0.48.0',
      upgrade: null,
    });
    expect(await source.project('nobody')).toBeUndefined();
  });

  it("serves a project's specs, read with its board, and the project's state when it cannot be read", async () => {
    const spec = {
      id: 'billing',
      title: 'Billing',
      missing_files: [],
      release: 'minor',
      epic: { branch: 'epic/billing', state: 'open', checked_out: true, missing: false, ref: 'refs/heads/epic/billing' },
      progress: { done: 1, total: 2, filed: 1, fog: 0 },
      phases: [
        {
          phase: 1,
          title: 'Invoices',
          done: 1,
          total: 2,
          filed: 1,
          fog: 0,
          items: [
            { text: '`invoices` — invoices', checked: true, task: 'invoices', fog: false },
            { text: 'refunds', checked: false, task: null, fog: false },
          ],
        },
      ],
    };
    const planned = project('planned', '0.48.0', { specs: { specs: [spec] } });
    await source.connect(planned);
    expect(calls(planned)).toContain('spec list --json');
    expect(await source.specs('planned')).toEqual({
      state: 'ready',
      specs: [
        {
          id: 'billing',
          title: 'Billing',
          summary: null,
          missingFiles: [],
          release: 'minor',
          epic: { branch: 'epic/billing', state: 'open', checkedOut: true, missing: false, fetched: false },
          progress: { done: 1, total: 2, filed: 1, fog: 0 },
          phases: [{ ...spec.phases[0], items: spec.phases[0]!.items.map((i) => ({ id: null, ...i })) }],
          waiting: null,
          queue: null,
        },
      ],
      revision: 7,
    });
    expect(await source.specs('old')).toEqual({
      id: 'old',
      state: 'unsupported',
      jigVersion: '0.26.0',
      minimum: '0.48.0',
    });
    expect(await source.specs('nobody')).toBeUndefined();
    await source.disconnect('planned');
  });

  it('places a queued task among the live tasks and open epics of its level, and lists what its epic waits for', async () => {
    const spec = (id: string, state: string) => ({
      id,
      title: null,
      missing_files: [],
      release: null,
      epic: { branch: `epic/${id}`, state, checked_out: false, missing: false, ref: null },
      progress: null,
      phases: [],
    });
    const item = (kind: string, id: string, level: string | null, position: number, depends_on: unknown[] = []) => ({
      ref: `${kind}:${id}`,
      kind,
      id,
      level,
      position,
      priority: null,
      depends_on,
    });
    const dir = project('places', '0.48.0', {
      specs: { specs: [spec('booking', 'open'), spec('landed', 'finished')] },
      queue: {
        items: [
          item('task', 'merged', null, 50),
          item('epic', 'landed', null, 60),
          item('task', 'top', null, 100),
          item('epic', 'booking', null, 200, [{ on: 'epic:payments', reason: 'Shares the API' }]),
          item('task', 'inner', 'epic:booking', 100, [{ on: 'task:top', reason: 'Needs its form' }]),
        ],
      },
      tasks: { tasks: [task('merged', 'consolidated'), task('top', 'active'), task('inner', 'active')], hidden: 0, housekeeping: null },
    });
    await source.connect(dir);
    expect(await source.task('places', 'top')).toMatchObject({ task: { place: { rank: 1, of: 2 }, dependsOn: [] } });
    expect(await source.task('places', 'inner')).toMatchObject({
      task: {
        place: { rank: 1, of: 1 },
        dependsOn: [
          { on: 'task:top', reason: 'Needs its form', through: null },
          { on: 'epic:payments', reason: 'Shares the API', through: 'epic:booking' },
        ],
      },
    });
    await source.disconnect('places');
  });

  it('lists on a card only what a task still waits for: live tasks and open epics, each once', async () => {
    const spec = (id: string, state: string) => ({
      id,
      title: null,
      missing_files: [],
      release: null,
      epic: { branch: `epic/${id}`, state, checked_out: false, missing: false, ref: null },
      progress: null,
      phases: [],
    });
    const dep = (on: string) => ({ on, reason: 'Because' });
    const item = (id: string, position: number, depends_on: unknown[]) => ({
      ref: `task:${id}`,
      kind: 'task',
      id,
      level: null,
      position,
      priority: null,
      depends_on,
    });
    const dir = project('waits-for', '0.48.0', {
      specs: { specs: [spec('open-epic', 'open'), spec('done-epic', 'finished')] },
      queue: {
        items: [
          { ...item('open-epic', 5, []), ref: 'epic:open-epic', kind: 'epic' },
          item('live', 10, []),
          item('many', 20, [dep('task:live'), dep('task:finished'), dep('epic:done-epic'), dep('epic:open-epic'), dep('task:live')]),
          item('met', 30, [dep('task:finished'), dep('epic:done-epic'), dep('task:unknown')]),
        ],
      },
      tasks: {
        tasks: [task('live', 'active'), task('many', 'active'), task('met', 'active'), task('finished', 'consolidated')],
        hidden: 0,
        housekeeping: null,
      },
    });
    await source.connect(dir);
    const read = await source.tasks('waits-for');
    expect(read).toMatchObject({
      tasks: [
        { id: 'live', waitsFor: [] },
        { id: 'many', waitsFor: ['task:live', 'epic:open-epic'] },
        { id: 'met', waitsFor: [] },
      ],
    });
    await source.disconnect('waits-for');
  });

  it("lists on a card what its epic waits for too, after the task's own, each once", async () => {
    const spec = (id: string, state: string) => ({
      id,
      title: null,
      missing_files: [],
      release: null,
      epic: { branch: `epic/${id}`, state, checked_out: false, missing: false, ref: null },
      progress: null,
      phases: [],
    });
    const dep = (on: string) => ({ on, reason: 'Because' });
    const item = (kind: string, id: string, level: string | null, position: number, depends_on: unknown[]) => ({
      ref: `${kind}:${id}`,
      kind,
      id,
      level,
      position,
      priority: null,
      depends_on,
    });
    const dir = project('waits-through-epic', '0.48.0', {
      specs: { specs: [spec('booking', 'open'), spec('payments', 'open'), spec('done-epic', 'finished')] },
      queue: {
        items: [
          item('epic', 'payments', null, 5, []),
          item('task', 'top', null, 10, []),
          item('epic', 'booking', null, 20, [dep('epic:payments'), dep('task:top'), dep('epic:done-epic')]),
          item('task', 'inner', 'epic:booking', 100, [dep('task:top')]),
          item('task', 'plain', 'epic:booking', 200, []),
        ],
      },
      tasks: { tasks: [task('top', 'active'), task('inner', 'active'), task('plain', 'active')], hidden: 0, housekeeping: null },
    });
    await source.connect(dir);
    expect(await source.tasks('waits-through-epic')).toMatchObject({
      tasks: [
        { id: 'top', waitsFor: [] },
        { id: 'inner', waitsFor: ['task:top', 'epic:payments'] },
        { id: 'plain', waitsFor: ['epic:payments', 'task:top'] },
      ],
    });
    await source.disconnect('waits-through-epic');
  });

  it("orders the specs by their epics' places in the queue: queued, then open, then the rest, each in Jig's order", async () => {
    const row = (id: string, epic: string | null) => ({
      id,
      title: null,
      missing_files: [],
      release: null,
      epic: epic && { branch: `epic/${id}`, state: epic, checked_out: false, missing: false, ref: null },
      progress: null,
      phases: [],
    });
    const epic = (id: string, position: number, priority: number | null) => ({
      ref: `epic:${id}`,
      kind: 'epic',
      id,
      level: null,
      position,
      priority,
      depends_on: [],
    });
    const dir = project('epics', '0.48.0', {
      specs: { specs: [row('plain', null), row('late', 'open'), row('loose', 'open'), row('early', 'open'), row('landed', 'finished')] },
      queue: { items: [epic('late', 300, 1), epic('landed', 50, null), epic('early', 100, null)] },
    });
    await source.connect(dir);
    const read = await source.specs('epics');
    expect(read?.state === 'ready' && read.specs.map((s) => [s.id, s.queue])).toEqual([
      ['early', { position: 100, priority: null }],
      ['late', { position: 300, priority: 1 }],
      ['loose', null],
      ['plain', null],
      ['landed', null],
    ]);
    await source.disconnect('epics');
  });

  it("marks a task nobody started as going into its spec's epic only while that epic is open", async () => {
    const row = (id: string, state: string) => ({
      id,
      title: null,
      missing_files: [],
      release: null,
      epic: { branch: `epic/${id}`, state, checked_out: false, missing: false, ref: null },
      progress: null,
      phases: [],
    });
    const filed = (id: string, spec: string) =>
      task(id, 'active', false, { branch: null, spec: { id: spec, title: null, phase: 1, epic: `epic/${spec}` } });
    const dir = project('into-epics', '0.48.0', {
      specs: { specs: [row('booking', 'open'), row('landed', 'finished')] },
      tasks: { tasks: [filed('next', 'booking'), filed('late', 'landed')], hidden: 0, housekeeping: null },
    });
    await source.connect(dir);
    const read = await source.tasks('into-epics');
    expect(read?.state === 'ready' && read.tasks.map((t) => [t.id, t.spec?.epic])).toEqual([
      ['next', true],
      ['late', false],
    ]);
    await source.disconnect('into-epics');
  });

  it("carries the spec list's revision when it is older than the board's reads", async () => {
    const specs = JSON.stringify({ schema: 1, revision: 3, generated_at: 'x', data: { specs: [] } });
    const dir = project('older-specs', '0.48.0', { specs });
    await source.connect(dir);
    expect(await source.specs('older-specs')).toEqual({ state: 'ready', specs: [], revision: 3 });
    expect(await source.tasks('older-specs')).toMatchObject({ revision: 7 });
    await source.disconnect('older-specs');
  });

  it('carries no part of a refusal but its code', async () => {
    expect(JSON.stringify(await source.workspace())).not.toContain('/secret/path');
  });

  it('shows a project whose directory is gone, without reading it', async () => {
    const gone = project('gone', '0.48.0');
    await source.connect(gone);
    rmSync(gone, { recursive: true, force: true });
    expect((await source.workspace()).at(-1)).toEqual({ id: 'gone', state: 'unavailable', reason: 'missing', upgrade: null });
  });

  it('shows a project whose Jig answers in a newer shape as incompatible', async () => {
    const newer = project('newer', '0.48.0', { tasks: { tasks: [task('a', 'parked')], hidden: 0, housekeeping: null } });
    await source.connect(newer);
    expect((await source.workspace()).at(-1)).toEqual({ id: 'newer', state: 'incompatible', jigVersion: '0.48.0', upgrade: null });
    await source.disconnect('newer');
  });

  it("lists a project's live tasks as a board reads them, and how many finished ones Jig keeps", async () => {
    await source.connect(
      project('waiting', '0.48.0', {
        tasks: {
          tasks: [
            task('f', 'active', false, { branch: null }),
            task('g', 'active', false, {
              gate: { state: 'waiting', by: null },
              autopilot: {
                state: 'stopped',
                mode: 'attended',
                repairs: 0,
                stage: 'implement',
                stage_at: 'x',
                stop_reason: 'which?',
                stop_at: 'x',
                phase: null,
              },
            }),
            task('h', 'ready', false, { pull_request: { url: 'https://x/pull/1', state: 'merged', ci: null, fetched_at: 'x' } }),
          ],
          hidden: 0,
          housekeeping: null,
        },
      }),
    );
    expect(await source.tasks('busy')).toEqual({
      state: 'ready',
      finishedCount: 3,
      stagingFlow: false,
      revision: 7,
      tasks: [
        {
          id: 'a',
          class: 'T2',
          status: 'active',
          goal: 'Goal of a',
          paused: false,
          pauseRequest: null,
          pauseRequestable: true,
          pausable: false,
          resumable: false,
          closable: false,
          landable: false,
          gateApprovable: false,
          reviewRequestable: false,
          promotable: false,
          mergeable: false,
          statusable: false,
          staging: null,
          parked: null,
          stagingFlow: false,
          spec: null,
          promotion: null,
          started: true,
          gate: null,
          autopilot: null,
          stage: null,
          updatedAt: '2026-10-17',
          waitsFor: [],
          pullRequest: null,
          priority: null,
          queue: null,
        },
        expect.objectContaining({
          id: 'b',
          waitsFor: ['task:a'],
          pauseRequest: { requestedAt: '2026-10-22T09:01:58Z' },
          pauseRequestable: false,
          priority: 2,
          queue: { level: null, position: 200 },
        }),
        expect.objectContaining({ id: 'c', paused: true }),
        expect.objectContaining({ id: 'd', status: 'ready' }),
      ],
    });
    const kept = { class: 'T2', createdAt: '2026-10-17', gone: null };
    expect(await source.finished('busy')).toEqual({
      state: 'ready',
      older: 'none',
      tasks: [
        {
          id: 'closed',
          status: 'consolidated',
          goal: 'Goal of closed',
          updatedAt: '2026-10-24',
          pullRequest: { url: 'https://github.com/o/r/pull/9', state: 'merged' },
          offers: [],
          ...kept,
        },
        { id: 'dropped', status: 'abandoned', goal: null, updatedAt: '2026-10-17', pullRequest: null, offers: [], ...kept },
        { id: 'put-away', status: 'archived', goal: null, updatedAt: '2026-10-17', pullRequest: null, offers: [], ...kept },
      ],
      revision: 7,
    });
    expect(await source.tasks('waiting')).toEqual({
      state: 'ready',
      finishedCount: 0,
      stagingFlow: false,
      revision: 7,
      tasks: [
        expect.objectContaining({ id: 'f', started: false, gate: null, autopilot: null, stage: null, updatedAt: '2026-10-17' }),
        expect.objectContaining({ id: 'g', started: true, gate: 'waiting', autopilot: 'stopped', stage: 'implement' }),
        expect.objectContaining({ id: 'h', pullRequest: { url: 'https://x/pull/1', state: 'merged', ci: null, fetchedAt: 'x' } }),
      ],
    });
    expect(await source.tasks('old')).toEqual({
      id: 'old',
      state: 'unsupported',
      jigVersion: '0.26.0',
      minimum: '0.48.0',
    });
    expect(await source.tasks('nobody')).toBeUndefined();
  });

  it('reads one live task in full, with what needs the person about it and only what Jig offers', async () => {
    const read = await source.task('busy', 'b');
    expect(read).toEqual({
      state: 'ready',
      revision: 7,
      task: expect.objectContaining({
        id: 'b',
        baseBranch: 'main',
        worktree: { uncommitted: 3 },
        actions: [
          { id: 'pause', command: 'jig task pause b' },
          { id: 'approve-gate', command: 'jig task gate b approved' },
        ],
        attention: [{ ...attention, versions: null }],
        // First at the top: no spec has an open epic e, so the page does not count it.
        place: { rank: 1, of: 1 },
        dependsOn: [{ on: 'task:a', reason: 'Needs its form', through: null }],
      }),
    });
    expect(JSON.stringify(read)).not.toContain('/secret/');
    expect(await source.task('busy', 'a')).toMatchObject({
      task: {
        id: 'a',
        attention: [],
        actions: [{ id: 'request-pause', command: 'jig queue request task:a pause' }],
        place: null,
        dependsOn: [],
      },
    });
    expect(await source.task('busy', 'gone-task')).toEqual({ state: 'ready', task: null, revision: 7 });
    expect(await source.task('busy', 'closed')).toEqual({ state: 'ready', task: null, revision: 7 });
    expect(await source.task('old', 'a')).toEqual({
      id: 'old',
      state: 'unsupported',
      jigVersion: '0.26.0',
      minimum: '0.48.0',
    });
    expect(await source.task('nobody', 'a')).toBeUndefined();
  });

  it('offers a resume only where Jig offers it and takes `task resume --revision`', async () => {
    const resume = { id: 'resume', command: 'jig task resume p', offered: true, reason: null };
    const paused = { tasks: [task('p', 'active', true, { actions: [resume] }), task('q', 'active', true)], hidden: 0, housekeeping: null };
    await source.connect(project('resumes', '0.48.0', { tasks: paused }));
    expect(await source.tasks('resumes')).toMatchObject({
      tasks: [expect.objectContaining({ id: 'p', resumable: true }), expect.objectContaining({ id: 'q', resumable: false })],
    });
  });

  it('pauses at once only a task nobody started, where Jig offers `pause` and withholds the request', async () => {
    const offered = (id: string, pause: boolean, request: boolean) => [
      { id: 'pause', command: `jig task pause ${id}`, offered: pause, reason: null },
      { id: 'request-pause', command: `jig queue request task:${id} pause`, offered: request, reason: null },
    ];
    const list = {
      tasks: [
        task('idea', 'active', false, { branch: null, actions: offered('idea', true, false) }),
        task('work', 'active', false, { actions: offered('work', true, true) }),
        task('asked', 'active', false, {
          pause_request: { requested_at: '2026-11-13T16:39:33Z' },
          actions: offered('asked', true, false),
        }),
        task('dormant', 'active', true, { branch: null, actions: offered('dormant', false, false) }),
        // A request written before Jig 0.45.0, or in a terminal: no stage will take it, and Jig's pause takes it out.
        task('stale-ask', 'active', false, {
          branch: null,
          pause_request: { requested_at: '2026-11-01T09:00:00Z' },
          actions: offered('stale-ask', true, false),
        }),
      ],
      hidden: 0,
      housekeeping: null,
    };
    await source.connect(project('pauses', '0.48.0', { tasks: list }));
    expect(await source.tasks('pauses')).toMatchObject({
      tasks: [
        expect.objectContaining({ id: 'idea', pausable: true, pauseRequestable: false }),
        expect.objectContaining({ id: 'work', pausable: false, pauseRequestable: true }),
        expect.objectContaining({ id: 'asked', pausable: false, pauseRequestable: false }),
        expect.objectContaining({ id: 'dormant', pausable: false }),
        expect.objectContaining({ id: 'stale-ask', pausable: true, pauseRequest: { requestedAt: '2026-11-01T09:00:00Z' } }),
      ],
    });
  });

  it('disconnects by id', async () => {
    expect(await source.disconnect('gone')).toBe(true);
    expect(await source.disconnect('gone')).toBe(false);
  });
});

describe('localSource, the finished tasks', () => {
  const source = localSource(join(root, 'finished-config'));
  const rows = [
    task('live', 'active'),
    task('zed', 'consolidated'),
    task('dropped', 'abandoned', false, { goal: null }),
    task('closed', 'consolidated'),
  ];

  it('reads none of them for the board, and counts them, the archived ones too', async () => {
    const dir = project('finished-board', '0.48.0', { tasks: { tasks: rows, hidden: 1, archived: 1, housekeeping: null } });
    await source.connect(dir);
    expect(await source.tasks('finished-board')).toMatchObject({
      state: 'ready',
      finishedCount: 4,
      tasks: [expect.objectContaining({ id: 'live' })],
    });
    expect(new Set(calls(dir).filter((c) => c.startsWith('task list')))).toEqual(new Set(['task list --json']));
  });

  it("reads them when asked, each of Jig's two statuses, by id", async () => {
    const dir = project('finished-read', '0.48.0', {
      tasks: { tasks: [...rows, task('put-away', 'archived')], hidden: 0, housekeeping: null },
    });
    await source.connect(dir);
    const kept = { class: 'T2', createdAt: '2026-10-17', updatedAt: '2026-10-17', pullRequest: null, offers: [], gone: null };
    expect(await source.finished('finished-read')).toEqual({
      state: 'ready',
      older: 'none',
      tasks: [
        { id: 'closed', status: 'consolidated', goal: 'Goal of closed', ...kept },
        { id: 'dropped', status: 'abandoned', goal: null, ...kept },
        { id: 'put-away', status: 'archived', goal: 'Goal of put-away', ...kept },
        { id: 'zed', status: 'consolidated', goal: 'Goal of zed', ...kept },
      ],
      revision: 7,
    });
    expect(calls(dir)).toEqual(
      expect.arrayContaining([
        'task list --status consolidated --json',
        'task list --status abandoned --json',
        'task list --status archived --json',
      ]),
    );
  });

  it('answers an empty list when Jig keeps none, and knows no project it does not have', async () => {
    await source.connect(project('finished-none', '0.48.0'));
    expect(await source.finished('finished-none')).toEqual({ state: 'ready', tasks: [], older: 'none', revision: 7 });
    expect(await source.finished('nobody')).toBeUndefined();
  });

  it('keeps a failure to itself: the project stays as it was shown', async () => {
    const dir = project('finished-failed', '0.48.0', { tasks: { tasks: rows, hidden: 0, housekeeping: null }, abandoned: 'failed' });
    await source.connect(dir);
    expect(await source.finished('finished-failed')).toEqual({ id: 'finished-failed', state: 'unreadable', code: 'failed' });
    expect(await source.tasks('finished-failed')).toMatchObject({ state: 'ready', finishedCount: 3 });
    expect(await source.project('finished-failed')).toMatchObject({ state: 'ready' });
    expect(await source.readAgain('finished-failed')).toMatchObject({ state: 'ready' });
  });

  it('calls an answer of another shape incompatible', async () => {
    await source.connect(project('finished-shape', '0.48.0', { abandoned: { tasks: 'none' } }));
    expect(await source.finished('finished-shape')).toEqual({ id: 'finished-shape', state: 'incompatible', jigVersion: '0.48.0' });
  });
});

describe('localSource, writing the queue', () => {
  const source = localSource(join(root, 'write-config'));
  const tasks = {
    tasks: [task('a', 'active'), task('b', 'active', false, { branch: null }), task('done', 'consolidated')],
    hidden: 0,
    housekeeping: null,
  };
  const writes = (dir: string) => calls(dir).filter((c) => /^(queue (move|set|request|cancel)|task (new|resume|pause)) /.test(c));
  /** The calls since `from`: what Jig ran for one write. */
  const since = (dir: string, from: number) => calls(dir).slice(from);

  it('moves a live task against the revision of the read, then reads the project again', async () => {
    const dir = project('mover', '0.48.0', { tasks });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.move('mover', 'b', { after: 'a' }, 7)).toEqual({ state: 'written' });
    const ran = since(dir, from);
    const moved = ran.indexOf('queue move task:b --after task:a --revision 7 --json');
    expect(moved).toBeGreaterThanOrEqual(0);
    expect(ran.slice(moved + 1)).toEqual(expect.arrayContaining(['task list --json', 'queue list --json']));
    expect(await source.move('mover', 'a', 'top', 7)).toEqual({ state: 'written' });
    expect(await source.move('mover', 'a', 'bottom', 7)).toEqual({ state: 'written' });
    expect(writes(dir).slice(1)).toEqual(['queue move task:a --top --revision 7 --json', 'queue move task:a --bottom --revision 7 --json']);
  });

  it('sets a priority, none as Jig spells it', async () => {
    const dir = project('ranker', '0.48.0', { tasks });
    await source.connect(dir);
    expect(await source.prioritise('ranker', 'a', 0, 7)).toEqual({ state: 'written' });
    expect(await source.prioritise('ranker', 'a', null, 7)).toEqual({ state: 'written' });
    expect(writes(dir)).toEqual([
      'queue set task:a --priority 0 --revision 7 --json',
      'queue set task:a --priority none --revision 7 --json',
    ]);
  });

  it("moves and prioritises a spec's open epic, and refuses one without", async () => {
    const row = (id: string, epic: string | null) => ({
      id,
      title: null,
      missing_files: [],
      release: null,
      epic: epic && { branch: `epic/${id}`, state: epic, checked_out: false, missing: false, ref: null },
      progress: null,
      phases: [],
    });
    const dir = project('planner', '0.48.0', { tasks, specs: { specs: [row('one', 'open'), row('two', 'open'), row('flat', null)] } });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.moveEpic('planner', 'two', { before: 'one' }, 7)).toEqual({ state: 'written' });
    expect(since(dir, from)).toEqual(expect.arrayContaining(['spec list --json', 'queue list --json']));
    expect(await source.moveEpic('planner', 'one', { after: 'two' }, 7)).toEqual({ state: 'written' });
    expect(await source.moveEpic('planner', 'one', 'top', 7)).toEqual({ state: 'written' });
    expect(await source.prioritiseEpic('planner', 'one', 2, 7)).toEqual({ state: 'written' });
    expect(await source.moveEpic('planner', 'flat', 'top', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.moveEpic('planner', 'one', { after: 'flat' }, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.prioritiseEpic('planner', 'a', 2, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.moveEpic('nobody', 'one', 'top', 7)).toBeUndefined();
    expect(writes(dir)).toEqual([
      'queue move epic:two --before epic:one --revision 7 --json',
      'queue move epic:one --after epic:two --revision 7 --json',
      'queue move epic:one --top --revision 7 --json',
      'queue set epic:one --priority 2 --revision 7 --json',
    ]);
  });

  it('files a task by an id no live task has, then reads the project again', async () => {
    const dir = project('filer', '0.48.0', { tasks });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.fileTask('filer', 'zeta', 'Do the thing')).toEqual({ state: 'written' });
    const ran = since(dir, from);
    const filed = ran.indexOf('task new zeta --goal Do the thing --json');
    expect(filed).toBeGreaterThanOrEqual(0);
    expect(ran.slice(filed + 1)).toEqual(expect.arrayContaining(['task list --json']));
    expect(await source.fileTask('nobody', 'zeta', 'x')).toBeUndefined();
  });

  it("tidies the project, answers Jig's report and reads the project again", async () => {
    const out = 'removed (1): moved to .ai/runtime/trash/2026-11-10/, recoverable for 7 days\n  a\n';
    const dir = project('tidier', '0.48.0', { tasks, housekeeping: { out } });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.housekeeping('tidier')).toEqual({
      state: 'written',
      report: ['removed (1): moved to …, recoverable for 7 days', '  a'],
      summary: 'removed 1',
    });
    const ran = since(dir, from);
    expect(ran.slice(ran.indexOf('housekeeping') + 1)).toEqual(expect.arrayContaining(['status --json', 'task list --json']));
    expect(await source.housekeeping('nobody')).toBeUndefined();
  });

  it('brings the clone up to origin, answers what it did without a path, and reads the project again', async () => {
    const refreshed = JSON.parse(readFileSync(new URL('../jig/fixtures/refresh-elsewhere.json', import.meta.url), 'utf8')).data;
    const dir = project('refreshing', '0.48.0', { tasks, refresh: refreshed });
    await source.connect(dir);
    const from = calls(dir).length;
    const written = await source.refresh('refreshing');
    expect(written).toEqual({
      state: 'written',
      refreshed: {
        fetch: 'done',
        fetchedAt: '2026-11-13T08:40:59Z',
        base: { name: 'main', outcome: 'checked-out-elsewhere', from: refreshed.base.from, to: refreshed.base.to },
        writes: [],
      },
    });
    expect(JSON.stringify(written)).not.toContain('/Users/me');
    const ran = since(dir, from);
    expect(ran.slice(ran.indexOf('refresh --json') + 1)).toEqual(expect.arrayContaining(['status --json', 'task list --json']));
    expect(await source.refresh('nobody')).toBeUndefined();
  });

  it('answers a refresh whose answer this Jig UI does not read as incompatible, not as refused', async () => {
    const refreshed = JSON.parse(readFileSync(new URL('../jig/fixtures/refresh-elsewhere.json', import.meta.url), 'utf8')).data;
    const later = { ...refreshed, base: { ...refreshed.base, outcome: 'a-later-outcome' } };
    const dir = project('refreshing-later', '0.48.0', { tasks, refresh: later });
    await source.connect(dir);
    expect(await source.refresh('refreshing-later')).toEqual({ state: 'refused', code: 'incompatible' });
  });

  it('switches the checkout off a finished branch the read lists, answers where it went, and reads the project again', async () => {
    const status = JSON.parse(readFileSync(new URL('../jig/fixtures/status-checkout-finished.json', import.meta.url), 'utf8')).data;
    const switched = JSON.parse(readFileSync(new URL('../jig/fixtures/checkout-base.json', import.meta.url), 'utf8')).data;
    const dir = project('switching', '0.48.0', { tasks, status, checkout: switched });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.switchToBase('switching', 'task/fix-login')).toEqual({
      state: 'written',
      switched: { from: 'task/fix-login', to: 'main', task: 'fix-login', finished: 'abandoned', head: switched.head, fastForwarded: false },
    });
    const ran = since(dir, from);
    expect(ran.slice(ran.indexOf('checkout base --from task/fix-login --json') + 1)).toEqual(
      expect.arrayContaining(['status --json', 'task list --json']),
    );
    expect(await source.switchToBase('nobody', 'task/fix-login')).toBeUndefined();
  });

  it('runs no switch for a branch the read does not list', async () => {
    const status = JSON.parse(readFileSync(new URL('../jig/fixtures/status-checkout-finished.json', import.meta.url), 'utf8')).data;
    const dir = project('switch-stale', '0.48.0', { tasks, status, checkout: {} });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.switchToBase('switch-stale', 'task/other')).toEqual({ state: 'refused', code: 'checkout-moved' });
    expect(since(dir, from).some((c) => c.startsWith('checkout'))).toBe(false);
    const plain = project('switch-none', '0.48.0', { tasks });
    await source.connect(plain);
    expect(await source.switchToBase('switch-none', 'task/fix-login')).toEqual({ state: 'refused', code: 'checkout-moved' });
  });

  it("answers Jig's refusal of the switch by its code", async () => {
    const status = JSON.parse(readFileSync(new URL('../jig/fixtures/status-checkout-finished.json', import.meta.url), 'utf8')).data;
    const dir = project('switch-refused', '0.48.0', { tasks, status, checkout: 'uncommitted-changes' });
    await source.connect(dir);
    // Jig's own message goes on as reasons, its paths cut out.
    expect(await source.switchToBase('switch-refused', 'task/fix-login')).toMatchObject({ state: 'refused', code: 'uncommitted-changes' });
  });

  // Jig 0.46.0's status of a scratch project on the staging flow: two commits of the reader's own on staging.
  const staged = JSON.parse(readFileSync(new URL('../jig/fixtures/status-staging-unowned.json', import.meta.url), 'utf8')).data;
  const shown = ['29b3236343dfd37b43a1e545ee51ce65b01b9f6b', '4f9b92d84eeb864055506696c351837083a75dfa'];

  it("marks the person's own work on staging as known, those they were shown, and reads the project again", async () => {
    const dir = project('acking', '0.48.0', { tasks, status: staged });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.ackStaging('acking', 2, [...shown].reverse())).toEqual({ state: 'written' });
    const ran = since(dir, from);
    expect(ran.indexOf('status --json')).toBeLessThan(ran.indexOf('staging ack --expect 2'));
    expect(ran.slice(ran.indexOf('staging ack --expect 2') + 1)).toEqual(expect.arrayContaining(['status --json', 'task list --json']));
    expect(await source.ackStaging('nobody', 2, shown)).toBeUndefined();
  });

  it.each([
    ['a count that moved', 3, shown],
    ['a commit shown that left while another arrived', 2, [shown[0]!, 'c0ffee0000000000000000000000000000000000']],
    ['a list shown shorter than the one there', 2, [shown[0]!]],
    ['a commit shown twice in place of one never shown', 2, [shown[0]!, shown[0]!]],
  ])('refuses the mark for %s, Jig not asked to mark anything', async (_, expect_, shas) => {
    const name = `ack-stale-${expect_}-${shas.length}-${shas.at(-1)!.slice(0, 4)}`;
    const dir = project(name, '0.48.0', { tasks, status: staged });
    await source.connect(dir);
    expect(await source.ackStaging(name, expect_, shas)).toEqual({ state: 'refused', code: 'stale-revision' });
    expect(calls(dir).some((c) => c.startsWith('staging ack'))).toBe(false);
  });

  it("refuses the mark with Jig's reasons, paths cut out, and with none where Jig said nothing", async () => {
    const err = [
      'jig: error: staging ack: this project is not on a sound staging flow (git.flow; jig doctor names what is wrong)',
      'jig: error: no .ai/config.yaml in /Users/me/shop',
    ].join('\n');
    const reasoned = project('ack-reasons', '0.48.0', { tasks, status: staged, ack: { err, code: 1 } });
    await source.connect(reasoned);
    expect(await source.ackStaging('ack-reasons', 2, shown)).toEqual({
      state: 'refused',
      code: 'failed',
      reasons: ['this project is not on a sound staging flow (git.flow; jig doctor names what is wrong)', 'no .ai/config.yaml in …'],
    });
    const wordless = project('ack-wordless', '0.48.0', { tasks, status: staged, ack: { code: 139 } });
    await source.connect(wordless);
    expect(await source.ackStaging('ack-wordless', 2, shown)).toEqual({ state: 'refused', code: 'failed' });
  });

  it('answers a project that cannot be read as it is, Jig never asked to mark anything', async () => {
    const dir = project('ack-unreadable', '0.48.0', { tasks, status: 'not json at all' });
    await source.connect(dir);
    expect(await source.ackStaging('ack-unreadable', 2, shown)).toMatchObject({ state: 'unreadable', code: 'failed' });
    expect(calls(dir).some((c) => c.startsWith('staging ack'))).toBe(false);
  });

  it('answers the report of a run that left a task to consolidate, which Jig ends with 3', async () => {
    const out =
      'needs you (1):\n  merged but not consolidated, run jig-consolidate: a\naction needed: consolidate the tasks flagged needs-consolidation\n';
    const dir = project('consolidate-me', '0.48.0', { tasks, housekeeping: { out, code: 3 } });
    await source.connect(dir);
    expect(await source.housekeeping('consolidate-me')).toEqual({
      state: 'written',
      report: [
        'needs you (1):',
        '  merged but not consolidated, run jig-consolidate: a',
        'action needed: consolidate the tasks flagged needs-consolidation',
      ],
      summary: 'needs you 1',
    });
  });

  it("carries Jig's failure with its reasons", async () => {
    const dir = project('untidy', '0.48.0', { tasks, housekeeping: { err: 'jig: error: housekeeping: a lock is broken\n', code: 1 } });
    await source.connect(dir);
    expect(await source.housekeeping('untidy')).toEqual({ state: 'refused', code: 'failed', reasons: ['a lock is broken'] });
  });

  it('asks a pause and takes it back', async () => {
    const dir = project('pauser', '0.48.0', { tasks });
    await source.connect(dir);
    expect(await source.requestPause('pauser', 'a', 7)).toEqual({ state: 'written' });
    expect(await source.cancelPause('pauser', 'a', 7)).toEqual({ state: 'written' });
    expect(await source.requestPause('pauser', 'gone', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual(['queue request task:a pause --revision 7 --json', 'queue cancel task:a pause --revision 7 --json']);
  });

  it('pauses at once a task the read shows pausable, and nothing else, without running Jig', async () => {
    const pausable = {
      tasks: [
        task('idea', 'active', false, {
          branch: null,
          actions: [{ id: 'pause', command: 'jig task pause idea', offered: true, reason: null }],
        }),
        task('work', 'active'),
      ],
      hidden: 0,
      housekeeping: null,
    };
    const dir = project('pause-now', '0.48.0', { tasks: pausable });
    await source.connect(dir);
    expect(await source.pause('pause-now', 'idea', 7)).toEqual({ state: 'written' });
    expect(await source.pause('pause-now', 'work', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual(['task pause idea --revision 7 --json']);
    const already = project('pause-already', '0.48.0', { tasks: pausable, write: 'already-paused' });
    await source.connect(already);
    expect(await source.pause('pause-already', 'idea', 7)).toEqual({ state: 'refused', code: 'already-paused', reasons: ['refused'] });
  });

  it('resumes a paused task, and carries the refusal of a stash it could not apply by its code', async () => {
    const dir = project('resumer', '0.48.0', { tasks });
    await source.connect(dir);
    expect(await source.resume('resumer', 'a', 7)).toEqual({ state: 'written' });
    expect(await source.resume('resumer', 'gone', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual(['task resume a --revision 7 --json']);
    const stashed = project('stashed', '0.48.0', { tasks, write: 'wrong-checkout' });
    await source.connect(stashed);
    expect(await source.resume('stashed', 'a', 7)).toEqual({ state: 'refused', code: 'wrong-checkout', reasons: ['refused'] });
  });

  describe('settings', () => {
    const keys = [
      {
        key: 'agent.git',
        value: 'pr',
        set: true,
        source: 'local',
        scope: 'local only',
        kind: 'choice',
        allowed: ['none', 'commit', 'push', 'pr', 'merge'],
        default: 'none',
        description: 'How far the agent goes in git.',
        secret: false,
      },
    ];
    const configs = (dir: string) => calls(dir).filter((c) => /^config (set|unset) /.test(c));

    it("reads a project's settings through its Jig, with the revision they were read at", async () => {
      await source.connect(project('configured', '0.48.0', { settings: { keys } }));
      expect(await source.settings('configured')).toEqual({ state: 'ready', keys, revision: 7 });
      expect(await source.settings('nobody')).toBeUndefined();
    });

    it("sets and unsets one of the person's own keys against the revision of the read", async () => {
      const dir = project('setter', '0.48.0', { settings: { keys }, write: { keys } });
      await source.connect(dir);
      expect(await source.setSetting('setter', 'agent.git', 'merge', 7)).toEqual({ state: 'written' });
      expect(await source.unsetSetting('setter', 'agent.git', 9)).toEqual({ state: 'written' });
      expect(configs(dir)).toEqual([
        'config set agent.git merge --local --revision 7 --json',
        'config unset agent.git --local --revision 9 --json',
      ]);
    });

    it("carries Jig's refusal of a value by its code, with its reason", async () => {
      await source.connect(project('refused-setter', '0.48.0', { settings: { keys }, write: 'invalid-value' }));
      expect(await source.setSetting('refused-setter', 'agent.git', 'sometimes', 7)).toEqual({
        state: 'refused',
        code: 'invalid-value',
        reasons: ['refused'],
      });
    });
  });

  describe('knowledge decisions', () => {
    const waiting = { decision: 'accepted', branch: 'knowledge/decisions', pr: null };
    const proposal = (id: string, more: Record<string, unknown> = {}) => ({
      id,
      type: 'feature',
      domains: [],
      path: `.ai/knowledge/features/${id}.md`,
      paths: ['src/**'],
      summary: null,
      source: null,
      waiting: null,
      ...more,
    });
    const linked = (id: string, state: string, more: Record<string, unknown> = {}) => ({
      id,
      state,
      status: 'active',
      path: `.ai/knowledge/sources/${id}.md`,
      source: `docs/${id}.md`,
      bytes: 10,
      waiting: null,
      ...more,
    });
    const knowledge = {
      proposed: {
        proposals: [proposal('checkout'), proposal('style', { source: 'docs/style.md' }), proposal('decided', { waiting })],
        waiting: {
          target: 'knowledge',
          branch: 'knowledge/decisions',
          base: 'main',
          commit: 'c',
          commits: 1,
          pushed: true,
          pr: null,
          merged: false,
        },
      },
      sources: {
        sources: [
          linked('style', 'proposed', { status: 'proposed', bytes: 43 }),
          linked('rules', 'changed'),
          linked('old', 'unrecorded'),
          linked('gone', 'missing', { bytes: null }),
          linked('fine', 'ok'),
          linked('kept', 'changed', { waiting: { ...waiting, decision: 'reviewed' } }),
        ],
        counts: { linked: 6, changed: 2, unrecorded: 1, missing: 1 },
        waiting: null,
      },
      diff: { id: 'rules', source: 'docs/rules.md', state: 'changed', approved_hash: 'h', diff: '--- a\n+++ b\n', lossy: false },
      decision: { decisions: [], write: { note: 'agent.git is push: the pull request is yours' } },
    };
    const knows = (dir: string) => calls(dir).filter((c) => c.startsWith('knowledge '));
    const decisions = (dir: string) => knows(dir).filter((c) => !c.startsWith('knowledge proposed') && !c.startsWith('knowledge sources'));

    it('reads what waits for a decision through Jig, the linked files that wait for a look only', async () => {
      await source.connect(project('knowing', '0.48.0', { knowledge }));
      const read = await source.knowledge('knowing');
      expect(read).toMatchObject({
        state: 'ready',
        revision: 7,
        waiting: { branch: 'knowledge/decisions', base: 'main', pushed: true, pr: null },
      });
      if (read?.state !== 'ready') throw new Error('not ready');
      expect(read.proposals.map((p) => [p.id, p.bytes, p.waiting?.decision ?? null])).toEqual([
        ['checkout', null, null],
        ['style', 43, null],
        ['decided', null, 'accepted'],
      ]);
      expect(read.sources.map((s) => [s.id, s.state])).toEqual([
        ['rules', 'changed'],
        ['old', 'unrecorded'],
        ['gone', 'missing'],
        ['kept', 'changed'],
      ]);
      expect(await source.knowledge('nobody')).toBeUndefined();
    });

    it("reads a document's text only for a document the proposals list", async () => {
      const text = { content: '---\nid: style\n---\n# Style\n', lossy: false, source: { content: '# Style\n\nUse tabs.\n', lossy: false } };
      const dir = project('reading', '0.48.0', {
        knowledge: { ...knowledge, text: { id: 'style', status: 'proposed', path: 'x', bytes: 1, ...text } },
      });
      await source.connect(dir);
      expect(await source.knowledgeText('reading', 'style')).toEqual({ state: 'ready', text });
      expect(await source.knowledgeText('reading', 'decided')).toMatchObject({ state: 'ready', text: { content: text.content } });
      for (const id of ['rules', '--json', 'nobody'])
        expect(await source.knowledgeText('reading', id)).toEqual({ state: 'ready', text: null });
      expect(knows(dir).filter((c) => c.startsWith('knowledge read'))).toEqual([
        'knowledge read style --json',
        'knowledge read decided --json',
      ]);
      expect(await source.knowledgeText('nobody', 'style')).toBeUndefined();
    });

    it("answers a list Jig could not give as unreadable, never Jig's message", async () => {
      await source.connect(project('unknowing', '0.48.0', { knowledge: { ...knowledge, proposed: 'not-found' } }));
      expect(await source.knowledge('unknowing')).toEqual({ id: 'unknowing', state: 'unreadable', code: 'failed' });
    });

    it('reads the diff of a changed file only for a stub the sources list with one', async () => {
      const dir = project('diffing', '0.48.0', { knowledge });
      await source.connect(dir);
      expect(await source.knowledgeDiff('diffing', 'rules')).toEqual({ state: 'ready', diff: { diff: '--- a\n+++ b\n', lossy: false } });
      for (const id of ['old', 'gone', 'checkout', '--json', 'nobody']) {
        expect(await source.knowledgeDiff('diffing', id)).toEqual({ state: 'ready', diff: null });
      }
      expect(knows(dir).filter((c) => c.includes('--diff'))).toEqual(['knowledge sources --diff rules --json']);
    });

    it("decides a proposal or keeps a changed file against the revision of the read, with Jig's note", async () => {
      const dir = project('deciding', '0.48.0', { knowledge });
      await source.connect(dir);
      const note = { state: 'written', note: 'agent.git is push: the pull request is yours' };
      expect(await source.decideKnowledge('deciding', [{ doc: 'checkout', decision: 'accept' }], 5)).toEqual(note);
      expect(await source.decideKnowledge('deciding', [{ doc: 'style', decision: 'reject' }], 6)).toEqual(note);
      expect(await source.decideKnowledge('deciding', [{ doc: 'rules', decision: 'reviewed' }], 7)).toEqual(note);
      expect(await source.decideKnowledge('deciding', [{ doc: 'old', decision: 'reviewed' }], 7)).toEqual(note);
      expect(decisions(dir)).toEqual([
        'knowledge decide --accept checkout --revision 5 --json',
        'knowledge decide --reject style --revision 6 --json',
        'knowledge decide --reviewed rules --revision 7 --json',
        'knowledge decide --reviewed old --revision 7 --json',
      ]);
    });

    it('decides several documents of any kinds as one `jig knowledge decide`', async () => {
      const dir = project('batching', '0.48.0', { knowledge });
      await source.connect(dir);
      const many = [
        { doc: 'checkout', decision: 'accept' },
        { doc: 'style', decision: 'reject' },
        { doc: 'rules', decision: 'reviewed' },
      ] as const;
      expect(await source.decideKnowledge('batching', [...many], 7)).toEqual({
        state: 'written',
        note: 'agent.git is push: the pull request is yours',
      });
      expect(decisions(dir)).toEqual(['knowledge decide --accept checkout --reject style --reviewed rules --revision 7 --json']);
    });

    it('refuses no decision at all as usage, running no decision', async () => {
      const dir = project('no-decision', '0.48.0', { knowledge });
      await source.connect(dir);
      expect(await source.decideKnowledge('no-decision', [], 7)).toEqual({ state: 'refused', code: 'usage', doc: null });
      expect(decisions(dir)).toEqual([]);
    });

    it('refuses them all as not-found, naming the first that is not open, running no decision', async () => {
      const dir = project('one-closed', '0.48.0', { knowledge });
      await source.connect(dir);
      const three = [
        { doc: 'checkout', decision: 'accept' },
        { doc: 'decided', decision: 'accept' },
        { doc: 'nobody', decision: 'reject' },
      ] as const;
      expect(await source.decideKnowledge('one-closed', [...three], 7)).toEqual({ state: 'refused', code: 'not-found', doc: 'decided' });
      expect(decisions(dir)).toEqual([]);
    });

    it("names the document Jig's refusal names as a word of its own, not one whose id it only contains", async () => {
      const proposed = { ...knowledge.proposed, proposals: [proposal('style'), proposal('style-guide')] };
      const dir = project('stopped', '0.48.0', { knowledge: { ...knowledge, proposed } });
      writeFileSync(
        join(dir, 'decision.json'),
        JSON.stringify({
          schema: 1,
          revision: 9,
          generated_at: 'x',
          error: { code: 'not-proposed', message: 'knowledge: not a proposed document: style-guide (status: accepted)' },
        }),
      );
      await source.connect(dir);
      const two = [
        { doc: 'style', decision: 'accept' },
        { doc: 'style-guide', decision: 'accept' },
      ] as const;
      expect(await source.decideKnowledge('stopped', [...two], 7)).toEqual({
        state: 'refused',
        code: 'not-proposed',
        reasons: ['not a proposed document: style-guide (status: accepted)'],
        doc: 'style-guide',
      });
    });

    let undecided = 0;
    it.each([
      ['a decided proposal', 'decided', 'accept'],
      ['a stub kept already', 'kept', 'reviewed'],
      ['a file that is gone', 'gone', 'reviewed'],
      ['a file as approved', 'fine', 'reviewed'],
      ['a proposal, as a changed file', 'checkout', 'reviewed'],
      ['a flag', '--revision', 'accept'],
      ['an id Jig did not list', 'nobody', 'accept'],
    ] as const)('refuses %s as not-found, running no decision', async (_, id, decision) => {
      const name = `undecided-${undecided++}`;
      const dir = project(name, '0.48.0', { knowledge });
      await source.connect(dir);
      expect(await source.decideKnowledge(name, [{ doc: id, decision }], 7)).toEqual({ state: 'refused', code: 'not-found', doc: id });
      expect(decisions(dir)).toEqual([]);
    });

    it('drops the link of a stub whose file changed, has no approved text or is gone', async () => {
      const dir = project('dropping', '0.48.0', { knowledge });
      await source.connect(dir);
      for (const id of ['rules', 'old', 'gone']) {
        expect(await source.decideKnowledge('dropping', [{ doc: id, decision: 'reject' }], 7)).toMatchObject({ state: 'written' });
      }
      for (const id of ['kept', 'fine'])
        expect(await source.decideKnowledge('dropping', [{ doc: id, decision: 'reject' }], 7)).toEqual({
          state: 'refused',
          code: 'not-found',
          doc: id,
        });
      expect(await source.decideKnowledge('dropping', [{ doc: 'gone', decision: 'accept' }], 7)).toEqual({
        state: 'refused',
        code: 'not-found',
        doc: 'gone',
      });
      expect(decisions(dir)).toEqual([
        'knowledge decide --reject rules --revision 7 --json',
        'knowledge decide --reject old --revision 7 --json',
        'knowledge decide --reject gone --revision 7 --json',
      ]);
    });

    it("sends a decision on a record Jig reads as not decidable now, and carries Jig's refusal by its code", async () => {
      const judged = {
        ...knowledge,
        proposed: { ...knowledge.proposed, proposals: [proposal('search', { decidable: false, reason: 'not-on-base', lossy: false })] },
        decision: 'not-on-base',
      };
      const dir = project('unjudged', '0.48.0', { knowledge: judged });
      await source.connect(dir);
      expect(await source.decideKnowledge('unjudged', [{ doc: 'search', decision: 'accept' }], 7)).toEqual({
        state: 'refused',
        code: 'not-on-base',
        reasons: ['refused'],
        doc: 'search',
      });
      expect(decisions(dir)).toEqual(['knowledge decide --accept search --revision 7 --json']);
    });

    it("keeps Jig's not-found as it is", async () => {
      await source.connect(project('unfound', '0.48.0', { knowledge: { ...knowledge, decision: 'not-found' } }));
      expect(await source.decideKnowledge('unfound', [{ doc: 'checkout', decision: 'accept' }], 7)).toEqual({
        state: 'refused',
        code: 'not-found',
        reasons: ['refused'],
        doc: 'checkout',
      });
    });

    it("carries Jig's refusal of a decision by its code, with its reason", async () => {
      await source.connect(project('refused-decision', '0.48.0', { knowledge: { ...knowledge, decision: 'stale-revision' } }));
      expect(await source.decideKnowledge('refused-decision', [{ doc: 'checkout', decision: 'accept' }], 7)).toEqual({
        state: 'refused',
        code: 'stale-revision',
        reasons: ['refused'],
        doc: 'checkout',
      });
    });
  });

  describe('closing a ready task', () => {
    const close = { id: 'close', command: 'jig task set r status consolidated', offered: true, reason: null };
    const pr = (state: string | null) => ({ url: 'https://github.com/o/r/pull/1', state, ci: null, fetched_at: null });
    const ready = {
      tasks: [
        task('offered', 'ready', false, { knowledge_consolidated: true, actions: [close] }),
        task('unheard', 'ready', false, { knowledge_consolidated: true, pull_request: pr(null) }),
        task('cached-open', 'ready', false, { knowledge_consolidated: true, pull_request: pr('open') }),
        task('unmerged', 'ready', false, { knowledge_consolidated: true, pull_request: pr('closed') }),
        task('undecided', 'ready', false, { pull_request: pr(null) }),
        task('working', 'active', false, { knowledge_consolidated: true, actions: [close] }),
      ],
      hidden: 0,
      housekeeping: null,
    };
    const sets = (dir: string) => calls(dir).filter((c) => c.startsWith('task set '));

    it("is offered where Jig offers it, or where only Jig's forge cache is behind", async () => {
      await source.connect(project('closables', '0.48.0', { tasks: ready }));
      const shown = await source.tasks('closables');
      const closable = shown?.state === 'ready' ? Object.fromEntries(shown.tasks.map((t) => [t.id, t.closable])) : {};
      expect(closable).toEqual({
        offered: true,
        unheard: true,
        'cached-open': true,
        unmerged: false,
        undecided: false,
        working: false,
      });
    });

    // Jig 0.45.0's close command closes the task once the pull request into staging merged, before the work reached the base.
    it('is offered on the staging flow only once housekeeping found the work in the base', async () => {
      const parked = { reason: 'signal', hint: null };
      const merged = ['needs-consolidation'];
      const staged = (id: string, more: Record<string, unknown>) =>
        task(id, 'ready', false, {
          knowledge_consolidated: true,
          actions: [close],
          pull_request: pr('merged'),
          staging: 'on',
          parked: null,
          ...more,
        });
      const tasks = [
        staged('on-staging', { parked }),
        staged('promoted', {}),
        staged('in-base', { housekeeping_flags: merged }),
        staged('parked-flagged', { parked, housekeeping_flags: merged }),
        staged('undecided', { knowledge_consolidated: false, housekeeping_flags: merged }),
      ];
      await source.connect(project('staging-closables', '0.48.0', { tasks: { tasks, hidden: 0, housekeeping: null } }));
      const shown = await source.tasks('staging-closables');
      const closable = shown?.state === 'ready' ? Object.fromEntries(shown.tasks.map((t) => [t.id, t.closable])) : {};
      expect(closable).toEqual({ 'on-staging': false, promoted: false, 'in-base': true, 'parked-flagged': false, undecided: false });
      expect(shown?.state === 'ready' && shown.tasks.map((t) => [t.staging, t.parked, t.stagingFlow])[0]).toEqual([
        'on',
        { ...parked, review: null },
        true,
      ]);
    });

    it("takes the staging flow from the project's settings when Jig lists no task, and only then", async () => {
      const flow = (value: string) => ({
        keys: [
          {
            key: 'git.flow',
            value,
            set: true,
            source: 'project',
            scope: 'project',
            kind: 'choice',
            allowed: ['direct', 'staging'],
            default: 'direct',
            description: 'How a task travels.',
            secret: false,
          },
        ],
      });
      const listed = (more: Record<string, unknown>) => ({ tasks: [task('a', 'active', false, more)], hidden: 0, housekeeping: null });
      const read = async (name: string, version: string, answers: Parameters<typeof project>[2]) => {
        const dir = project(name, version, answers);
        await source.connect(dir);
        const shown = await source.tasks(name);
        return [shown?.state === 'ready' ? shown.stagingFlow : shown?.state, calls(dir).includes('config keys --json')];
      };
      expect(await read('empty-staging', '0.48.0', { settings: flow('staging') })).toEqual([true, true]);
      expect(await read('empty-direct', '0.48.0', { settings: flow('direct') })).toEqual([false, true]);
      // A task listed tells the flow itself, with no more Jig run.
      expect(await read('listed-direct', '0.48.0', { settings: flow('staging'), tasks: listed({}) })).toEqual([false, false]);
      expect(await read('listed-staging', '0.48.0', { tasks: listed({ staging: null, parked: null }) })).toEqual([true, false]);
      // A refused read of the settings leaves the two columns out, not the board; an answer it cannot read fails the read.
      const refused = JSON.stringify({ schema: 1, revision: 7, generated_at: 'x', error: { code: 'failed', message: 'no' } });
      expect(await read('settings-refused', '0.48.0', { settings: refused })).toEqual([false, true]);
      expect(await read('settings-unread', '0.48.0', { settings: { keys: 'none' } })).toEqual(['incompatible', true]);
    });

    it('lists the same tasks on the project as the workspace shows it, with the revision a close carries', async () => {
      await source.connect(project('closables-shown', '0.48.0', { tasks: ready }));
      const [shown, board] = [await source.project('closables-shown'), await source.tasks('closables-shown')];
      expect(shown?.state === 'ready' && shown.closable).toEqual(['offered', 'unheard', 'cached-open']);
      expect(shown?.state === 'ready' && board?.state === 'ready' && shown.revision === board.revision).toBe(true);
    });

    it("runs the command of Jig's close action against the revision of the read, then reads the project again", async () => {
      const dir = project('closer', '0.48.0', { tasks: ready });
      await source.connect(dir);
      const from = calls(dir).length;
      expect(await source.close('closer', 'unheard', 7)).toEqual({ state: 'written' });
      const ran = since(dir, from);
      const set = ran.indexOf('task set unheard status consolidated');
      expect(ran.slice(0, set)).toContain('queue list --json');
      expect(ran.slice(set + 1)).toEqual(expect.arrayContaining(['task list --json']));
    });

    it('has Jig check the close against the revision of the read', async () => {
      const dir = project('json-closer', '0.48.0', { tasks: ready, write: { task: {} } });
      await source.connect(dir);
      expect(await source.close('json-closer', 'unheard', 7)).toEqual({ state: 'written' });
      expect(sets(dir)).toEqual(['task set unheard status consolidated --revision 7 --json']);
    });

    it("carries Jig's refusal by its code, with its reason", async () => {
      const dir = project('not-closer', '0.48.0', { tasks: ready, write: 'not-closable' });
      await source.connect(dir);
      expect(await source.close('not-closer', 'cached-open', 7)).toEqual({ state: 'refused', code: 'not-closable', reasons: ['refused'] });
    });

    it('refuses a task it does not offer to close without running Jig', async () => {
      const dir = project('unclosable', '0.48.0', { tasks: ready });
      await source.connect(dir);
      for (const id of ['unmerged', 'undecided', 'working', 'gone']) {
        expect(await source.close('unclosable', id, 7)).toEqual({ state: 'refused', code: 'not-found' });
      }
      expect(sets(dir)).toEqual([]);
      expect(await source.close('nobody', 'offered', 7)).toBeUndefined();
    });
  });

  it.each([
    ['a task that is not live', 'unknown-task', 'gone', 'top' as const],
    ['an anchor that is not live', 'unknown-anchor', 'a', { after: '--top' }],
    ['a finished task, which Jig still lists', 'finished-task', 'done', 'top' as const],
    ['a finished anchor', 'finished-anchor', 'a', { after: 'done' }],
  ])('refuses %s without running Jig', async (_, name, taskId, place) => {
    const dir = project(name, '0.48.0', { tasks });
    await source.connect(dir);
    expect(await source.move(name, taskId, place, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual([]);
  });

  it("carries Jig's refusal by its code and reads the project again", async () => {
    const dir = project('stale', '0.48.0', { tasks, write: 'stale-revision' });
    await source.connect(dir);
    const from = calls(dir).length;
    expect(await source.move('stale', 'a', 'top', 3)).toEqual({ state: 'refused', code: 'stale-revision', reasons: ['refused'] });
    const ran = since(dir, from);
    expect(ran.slice(ran.indexOf('queue move task:a --top --revision 3 --json') + 1)).toContain('task list --json');
  });

  it('bases a write on the oldest of the reads the board is made of', async () => {
    const dir = project('mixed', '0.48.0', { tasks });
    writeFileSync(
      join(dir, 'status.json'),
      JSON.stringify({ schema: 1, revision: 5, generated_at: 'x', data: { attention: [], housekeeping: null } }),
    );
    await source.connect(dir);
    expect(await source.tasks('mixed')).toMatchObject({ state: 'ready', revision: 5 });
  });

  it('answers a project it cannot read with its state, and one it does not know with nothing', async () => {
    await addProject(join(root, 'write-config'), project('dated', '0.30.0'));
    expect(await source.move('dated', 'a', 'top', 1)).toEqual({
      id: 'dated',
      state: 'unsupported',
      jigVersion: '0.30.0',
      minimum: '0.48.0',
    });
    expect(await source.prioritise('nobody', 'a', 1, 1)).toBeUndefined();
  });
});

/**
 * A clone whose Jig answers from `status.json` and `tasks.json`, and no specs (an envelope with an `error` exits
 * 1), logs every call, and on every call writes under `.ai/runtime/working/` as Jig's reads do; a
 * `slow` file makes every call take 0.4 s.
 */
function liveProject(name: string): {
  dir: string;
  answer: (revision: number, tasks: unknown[], statusError?: boolean) => void;
} {
  const dir = join(root, name);
  mkdirSync(join(dir, '.ai', 'scripts'), { recursive: true });
  mkdirSync(join(dir, '.ai', 'workspace'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'calls.log'), '');
  writeFileSync(
    join(dir, '.ai', 'scripts', 'jig'),
    `#!/usr/bin/env bash
echo "$*" >> calls.log
mkdir -p .ai/runtime/working && echo "$*" > .ai/runtime/working/session
[ -f slow ] && sleep 0.4
case "$*" in
  --version) echo "jig 0.48.0" ;;
  "status --json") cat status.json; if grep -q '"error"' status.json; then exit 1; fi ;;
  "task list --json") cat tasks.json ;;
  "spec list --json") echo '{"schema":1,"revision":1,"generated_at":"x","data":{"specs":[]}}' ;;
  "queue list --json") cat queue.json ;;
esac
`,
  );
  const answer = (revision: number, tasks: unknown[], statusError = false) => {
    const at = (data: unknown) => JSON.stringify({ schema: 1, revision, generated_at: 'x', data });
    writeFileSync(
      join(dir, 'status.json'),
      statusError
        ? JSON.stringify({ schema: 1, revision, generated_at: 'x', error: { code: 'failed', message: 'torn' } })
        : at({ attention: [], housekeeping: null }),
    );
    writeFileSync(join(dir, 'tasks.json'), at({ tasks, hidden: 0, housekeeping: null }));
    writeFileSync(join(dir, 'queue.json'), at({ items: [] }));
  };
  answer(1, [task('a', 'active')]);
  return { dir, answer };
}

/** Something under `.ai/` changed, as an agent's Jig write or a pull would change it. */
const touch = (dir: string, file = 'state') => writeFileSync(join(dir, '.ai', 'workspace', file), String(Math.random()));

/** Waits until the project's Jig has not been called for `quiet` ms: its reads have settled. */
async function settled(dir: string, quiet = 500): Promise<number> {
  let n = calls(dir).length;
  for (let still = 0; still < quiet; still += 50) {
    await delay(50);
    const now = calls(dir).length;
    if (now !== n) [n, still] = [now, 0];
  }
  return n;
}

async function until(done: () => boolean, ms = 4_000): Promise<void> {
  for (let waited = 0; !done() && waited < ms; waited += 25) await delay(25);
}

describe('localSource, editing a roadmap', () => {
  const source = localSource(join(root, 'roadmap-config'));
  const item = (id: string, text: string, more: Record<string, unknown> = {}) => ({
    id: `i-${id.repeat(12)}`,
    text,
    checked: false,
    done: false,
    task: null,
    fog: false,
    ...more,
  });
  const phase = (n: number, items: unknown[]) => ({ phase: n, title: `Phase ${n}`, done: 0, total: items.length, filed: 0, fog: 0, items });
  const roadmap = [
    phase(1, [item('a', 'Search'), item('b', 'Browse', { checked: true }), item('e', '`filed` — Rate', { task: 'filed' })]),
    phase(2, [item('c', 'Pay')]),
  ];
  const shop = (waiting: unknown = null) => ({
    id: 'shop',
    title: 'Shop',
    missing_files: [],
    release: null,
    epic: null,
    progress: { done: 1, total: 4, filed: 1, fog: 0 },
    phases: roadmap,
    waiting,
  });
  const note = 'agent.git is commit: pushing spec/shop is yours';
  const answered = { spec: 'shop', item: {}, write: { note } };
  const tasks = { tasks: [task('filed', 'active', false, { branch: null })], hidden: 0, housekeeping: null };
  const level = (value: string) => ({
    keys: [
      {
        key: 'agent.git',
        value,
        set: true,
        source: 'local',
        scope: 'local',
        kind: 'choice',
        allowed: ['none', 'commit', 'push', 'pr', 'merge'],
        default: 'none',
        description: 'How far the agent may go.',
        secret: false,
      },
    ],
  });
  const edits = (dir: string) => calls(dir).filter((c) => /^(spec item|task new|config keys) /.test(c));
  const a = 'i-aaaaaaaaaaaa';
  const c = 'i-cccccccccccc';

  it("adds an item to a phase the read shows and answers Jig's note; a phase or spec it does not show runs nothing", async () => {
    const dir = project('adder', '0.48.0', { tasks, specs: { specs: [shop()] }, item: answered });
    await source.connect(dir);
    expect(await source.addItem('adder', 'shop', 2, 'Pay by invoice', 7)).toEqual({ state: 'written', note });
    expect(await source.addItem('adder', 'shop', 3, 'x', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.addItem('adder', 'other', 1, 'x', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.addItem('nobody', 'shop', 1, 'x', 7)).toBeUndefined();
    expect(edits(dir)).toEqual(['spec item add shop --phase 2 --text Pay by invoice --revision 7 --json']);
  });

  it('moves an item after another, to the top or to another phase, naming only items and phases the read shows', async () => {
    const dir = project('mover-items', '0.48.0', { tasks, specs: { specs: [shop()] }, item: answered });
    await source.connect(dir);
    expect(await source.moveItem('mover-items', 'shop', c, { after: a }, 7)).toEqual({ state: 'written', note });
    expect(await source.moveItem('mover-items', 'shop', c, 'top', 7)).toEqual({ state: 'written', note });
    expect(await source.moveItem('mover-items', 'shop', a, { phase: 2 }, 7)).toEqual({ state: 'written', note });
    expect(await source.moveItem('mover-items', 'shop', 'i-ffffffffffff', 'top', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.moveItem('mover-items', 'shop', a, { after: 'i-ffffffffffff' }, 7)).toEqual({
      state: 'refused',
      code: 'not-found',
    });
    expect(await source.moveItem('mover-items', 'shop', a, { phase: 9 }, 7)).toEqual({ state: 'refused', code: 'not-found' });
    // The API takes any id: a flag never reaches Jig, since no handle of the read is one.
    expect(await source.moveItem('mover-items', 'shop', '--top', 'top', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.moveItem('mover-items', 'shop', a, { after: '--bottom' }, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(edits(dir)).toEqual([
      `spec item move shop ${c} --after ${a} --revision 7 --json`,
      `spec item move shop ${c} --top --revision 7 --json`,
      `spec item move shop ${a} --phase 2 --revision 7 --json`,
    ]);
  });

  it("names items in the roadmap waiting on the spec's branch, where Jig resolves them", async () => {
    const waiting = {
      branch: 'spec/shop',
      base: 'main',
      commits: 1,
      pushed: false,
      pr: null,
      progress: null,
      phases: [phase(1, [item('a', 'Search'), item('d', 'New')]), phase(2, [])],
    };
    const dir = project('waiter', '0.48.0', { tasks, specs: { specs: [shop(waiting)] }, item: answered });
    await source.connect(dir);
    expect(await source.moveItem('waiter', 'shop', 'i-dddddddddddd', { phase: 2 }, 7)).toEqual({ state: 'written', note });
    // On the base, not on the branch: moved or reworded there.
    expect(await source.moveItem('waiter', 'shop', c, 'top', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(edits(dir)).toEqual(['spec item move shop i-dddddddddddd --phase 2 --revision 7 --json']);
  });

  it("names a live task as it is, against the person's revision", async () => {
    const dir = project('item-namer', '0.48.0', { tasks, specs: { specs: [shop()] }, item: answered });
    await source.connect(dir);
    expect(await source.fileItem('item-namer', 'shop', a, 'filed', null, 5)).toEqual({ state: 'written', note });
    expect(edits(dir)).toEqual([`spec item file shop ${a} --task filed --revision 5 --json`]);
  });

  it("files a new task and names it in one write, against the person's revision", async () => {
    const dir = project('item-one', '0.48.0', { tasks, specs: { specs: [shop()] }, item: answered });
    await source.connect(dir);
    expect(await source.fileItem('item-one', 'shop', a, 'search', 'Search by name', 5)).toEqual({ state: 'written', note });
    expect(await source.fileItem('item-one', 'shop', a, 'filed', null, 5)).toEqual({ state: 'written', note });
    expect(edits(dir)).toEqual([
      `spec item file shop ${a} --new search --goal Search by name --revision 5 --json`,
      `spec item file shop ${a} --task filed --revision 5 --json`,
    ]);
  });

  it('carries the refusal of that one write as it is, since it filed nothing', async () => {
    const dir = project('item-one-none', '0.48.0', { tasks, specs: { specs: [shop()] }, item: 'git-not-allowed' });
    await source.connect(dir);
    expect(await source.fileItem('item-one-none', 'shop', a, 'search', 'Search', 5)).toEqual({
      state: 'refused',
      code: 'git-not-allowed',
      reasons: ['refused'],
    });
    expect(edits(dir)).toEqual([`spec item file shop ${a} --new search --goal Search --revision 5 --json`]);
  });

  it('says a new id Jig refused already-exists is taken', async () => {
    const dir = project('told', '0.48.0', { tasks, specs: { specs: [shop()] }, item: 'already-exists' });
    await source.connect(dir);
    expect(await source.fileItem('told', 'shop', a, 'search', 'Search', 5)).toEqual({
      state: 'refused',
      code: 'already-exists',
      reasons: ['refused'],
      taken: true,
    });
  });

  it('runs nothing for a checked item, one that names a task, or a new task without its goal', async () => {
    const dir = project('item-refuser', '0.48.0', { tasks, specs: { specs: [shop()] }, settings: level('commit'), item: answered });
    await source.connect(dir);
    expect(await source.fileItem('item-refuser', 'shop', 'i-bbbbbbbbbbbb', 'x', 'X', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.fileItem('item-refuser', 'shop', 'i-eeeeeeeeeeee', 'x', 'X', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.fileItem('item-refuser', 'shop', a, 'x', null, 7)).toEqual({ state: 'refused', code: 'usage' });
    expect(edits(dir)).toEqual([]);
  });
});

describe('localSource, following changes', () => {
  const source = localSource(join(root, 'live-config'), { quietMs: 30, maxWaitMs: 200 });
  const live = liveProject('live');
  const changes: Change[] = [];
  let unsubscribe = () => undefined as unknown;

  it('watches nothing until someone listens', async () => {
    await source.connect(live.dir);
    const before = await settled(live.dir);
    touch(live.dir);
    expect(await settled(live.dir)).toBe(before);
  });

  it('signals a Jig write in a project, and its own reads do not set off another', async () => {
    unsubscribe = source.subscribe((change) => changes.push(change));
    await settled(live.dir);
    changes.length = 0;
    live.answer(2, [task('a', 'active'), task('b', 'active')]);
    touch(live.dir);
    await until(() => changes.length > 0);
    expect(changes).toEqual([{ id: 'live', revision: 2 }]);
    const after = await settled(live.dir);
    await delay(500);
    expect(calls(live.dir).length).toBe(after);
  });

  it('serves the board from the watch, without running Jig', async () => {
    const before = calls(live.dir).length;
    expect(await source.tasks('live')).toMatchObject({ tasks: [{ id: 'a' }, { id: 'b' }] });
    expect(calls(live.dir).length).toBe(before);
  });

  it('signals a change that raised no revision, such as a pull, and nothing for one that changed nothing', async () => {
    changes.length = 0;
    touch(live.dir, 'context-cache');
    await settled(live.dir);
    expect(changes).toEqual([]);
    live.answer(2, [task('a', 'ready'), task('b', 'active')]);
    touch(live.dir);
    await until(() => changes.length > 0);
    expect(changes).toEqual([{ id: 'live', revision: 2 }]);
  });

  it('keeps the last good read over one torn read, and believes the second', async () => {
    await settled(live.dir);
    changes.length = 0;
    live.answer(3, [task('a', 'ready'), task('b', 'active')], true);
    touch(live.dir);
    await settled(live.dir);
    expect(changes).toEqual([]);
    expect((await source.workspace())[0]).toMatchObject({ id: 'live', state: 'ready' });
    touch(live.dir);
    await until(() => changes.length > 0);
    expect(changes).toEqual([{ id: 'live', revision: null }]);
    expect((await source.workspace())[0]).toEqual({ id: 'live', state: 'unreadable', code: 'failed', upgrade: null });
    live.answer(3, [task('a', 'ready'), task('b', 'active')]);
    touch(live.dir);
    await until(() => changes.length > 1);
  });

  it('reads a project again when asked, with no change under .ai/ to set it off', async () => {
    await settled(live.dir);
    changes.length = 0;
    live.answer(4, [task('a', 'ready')], true);
    touch(live.dir);
    await settled(live.dir);
    touch(live.dir);
    await until(() => changes.length > 0);
    live.answer(4, [task('a', 'ready')]);
    await settled(live.dir);
    expect((await source.workspace())[0]).toMatchObject({ id: 'live', state: 'unreadable' });
    expect(await source.readAgain('live')).toMatchObject({ id: 'live', state: 'ready' });
    expect((await source.workspace())[0]).toMatchObject({ id: 'live', state: 'ready' });
    expect(await source.readAgain('nobody')).toBeUndefined();
  });

  it('signals a project connected and one disconnected', async () => {
    const other = liveProject('other');
    changes.length = 0;
    await source.connect(other.dir);
    expect(changes).toEqual([{ id: 'other', revision: 1 }]);
    await source.disconnect('other');
    expect(changes).toEqual([
      { id: 'other', revision: 1 },
      { id: 'other', revision: null },
    ]);
  });

  it('stops watching when the last listener leaves', async () => {
    unsubscribe();
    const before = await settled(live.dir);
    touch(live.dir);
    expect(await settled(live.dir)).toBe(before);
  });

  it('reads afresh for the next listener, not what it read while followed before', async () => {
    live.answer(4, [task('fresh', 'active')]); // outside .ai/, while nobody listens: no event
    const stop = source.subscribe(() => undefined);
    expect(await source.tasks('live')).toMatchObject({ tasks: [{ id: 'fresh' }] });
    stop();
  });

  it('serves the next listener no read that finished after the last one left', async () => {
    const quick = localSource(join(root, 'late-config'), { quietMs: 50, maxWaitMs: 100 });
    const late = liveProject('late');
    await quick.connect(late.dir);
    let stop = quick.subscribe(() => undefined);
    await settled(late.dir);
    writeFileSync(join(late.dir, 'slow'), '');
    late.answer(2, [task('stale', 'active')]);
    const before = calls(late.dir).length;
    touch(late.dir);
    await until(() => calls(late.dir).length > before); // a read is under way
    stop();
    await settled(late.dir, 1_000);
    rmSync(join(late.dir, 'slow'));
    late.answer(3, [task('fresh', 'active')]); // outside .ai/, while nobody listens: no event
    stop = quick.subscribe(() => undefined);
    expect(await quick.tasks('late')).toMatchObject({ tasks: [{ id: 'fresh' }] });
    stop();
  });

  it('finds a change the system watcher never reported on its next rescan', async () => {
    // A rescan less often than a read takes: one sooner keeps a read under way for good.
    const rescanning = localSource(join(root, 'rescan-config'), { rescanMs: 1_500 });
    const quiet = liveProject('quiet');
    await rescanning.connect(quiet.dir);
    const seen: Change[] = [];
    const stop = rescanning.subscribe((change) => seen.push(change));
    // The page's read once its stream is open: it waits for the read that starts the following, which signals nothing.
    await rescanning.tasks('quiet');
    seen.length = 0;
    quiet.answer(5, [task('a', 'active'), task('z', 'active')]); // outside .ai/: no event
    await until(() => seen.length > 0, 8_000);
    stop();
    expect(seen).toEqual([{ id: 'quiet', revision: 5 }]);
  }, 15_000);

  it('signals nothing for the reads that start following: every page reads when its stream opens', async () => {
    const config = join(root, 'opening-config');
    const first = liveProject('first');
    const second = liveProject('second');
    await addProject(config, first.dir);
    await addProject(config, second.dir);
    const opening = localSource(config); // a Jig UI just started: it has read nothing
    const seen: Change[] = [];
    const stop = opening.subscribe((change) => seen.push(change));
    await opening.workspace();
    await settled(first.dir);
    await settled(second.dir);
    stop();
    expect(seen).toEqual([]);
  });

  it('signals nothing when following starts for a project connected while nobody listened', async () => {
    const earlier = localSource(join(root, 'earlier-config'));
    const project = liveProject('earlier');
    await earlier.connect(project.dir);
    const seen: Change[] = [];
    const stop = earlier.subscribe((change) => seen.push(change));
    await delay(100);
    await settled(project.dir);
    stop();
    expect(seen).toEqual([]);
  });

  it('signals nothing when following starts for a project that changed while nobody listened', async () => {
    const meanwhile = localSource(join(root, 'meanwhile-config'));
    const project = liveProject('meanwhile');
    await meanwhile.connect(project.dir);
    project.answer(3, [task('a', 'active'), task('m', 'active')]); // outside .ai/, while nobody listens
    const seen: Change[] = [];
    const stop = meanwhile.subscribe((change) => seen.push(change));
    await delay(100);
    await settled(project.dir);
    stop();
    expect(seen).toEqual([]);
    expect(await meanwhile.tasks('meanwhile')).toMatchObject({ tasks: [{ id: 'a' }, { id: 'm' }] });
  });

  it('believes a torn first read of a following over a read made while nobody listened, and signals the next', async () => {
    const held = localSource(join(root, 'held-config'), { quietMs: 30, maxWaitMs: 200 });
    const project = liveProject('held');
    await held.connect(project.dir);
    project.answer(2, [task('a', 'active')], true); // Jig mid-write
    writeFileSync(join(project.dir, 'slow'), '');
    const seen: Change[] = [];
    const stop = held.subscribe((change) => seen.push(change));
    await delay(50); // the first read of the following is under way
    expect(await held.tasks('held')).toMatchObject({ state: 'unreadable' }); // not the read from before it
    rmSync(join(project.dir, 'slow'));
    project.answer(3, [task('a', 'active'), task('b', 'active')]);
    touch(project.dir);
    await until(() => seen.length > 0);
    stop();
    expect(seen).toEqual([{ id: 'held', revision: 3 }]);
  });

  it('signals a project registered by another Jig UI on its next rescan', async () => {
    const config = join(root, 'shared-config');
    const rescanning = localSource(config, { rescanMs: 300 });
    const seen: Change[] = [];
    const stop = rescanning.subscribe((change) => seen.push(change));
    await delay(100);
    await addProject(config, liveProject('elsewhere').dir);
    await until(() => seen.length > 0);
    stop();
    expect(seen).toEqual([{ id: 'elsewhere', revision: 1 }]);
  });

  it('signals a project another Jig UI registered, when this one connects it before its next rescan', async () => {
    const config = join(root, 'both-config');
    const both = localSource(config);
    const seen: Change[] = [];
    const stop = both.subscribe((change) => seen.push(change));
    await delay(100);
    const twice = liveProject('twice');
    await addProject(config, twice.dir);
    expect(await both.connect(twice.dir)).toMatchObject({ created: false });
    stop();
    expect(seen).toEqual([{ id: 'twice', revision: 1 }]);
  });

  it('signals a project disconnected here and registered again by another Jig UI on its next rescan', async () => {
    const config = join(root, 'again-config');
    const rescanning = localSource(config, { rescanMs: 300 });
    const again = liveProject('again');
    await addProject(config, again.dir);
    const seen: Change[] = [];
    const stop = rescanning.subscribe((change) => seen.push(change));
    await delay(100);
    await rescanning.disconnect('again');
    await addProject(config, again.dir);
    await until(() => seen.length > 1);
    stop();
    expect(seen).toEqual([
      { id: 'again', revision: null },
      { id: 'again', revision: 1 },
    ]);
  });
});

describe('localSource, upgrading a project', () => {
  const source = localSource(join(root, 'upgrade-config'));
  const item = {
    kind: 'upgrade-available',
    subject: { type: 'project', id: null },
    tasks: [],
    title: 'Jig in this project is older than on this machine',
    detail: 'this project runs 0.34.0; this machine has 0.35.0',
    todo: 'jig upgrade',
    url: null,
    versions: { from: '0.34.0', to: '0.35.0' },
  };
  const planned = {
    mode: 'copy',
    dry_run: true,
    from: '0.34.0',
    to: '0.35.0',
    outcome: 'planned',
    files: { placed: 3, kept: 100, removed: 0, conflicts: 0 },
    git: null,
    manual_steps: [],
    would_stop: [],
  };
  const git = {
    level: 'pr',
    branch: 'jig/upgrade-0.35.0',
    commit: 'abc',
    pushed: true,
    pull_request: 'https://github.com/o/r/pull/3',
    merged: false,
  };
  const behind = project('behind', '0.48.0', {
    status: { attention: [item], housekeeping: null },
    plan: planned,
    upgrade: { ...planned, dry_run: false, outcome: 'upgraded', git },
  });
  const current = project('current', '0.48.0');
  const upgradeOf = async (id: string) => (await source.workspace()).find((p) => p.id === id)?.upgrade;
  const reads = (dir: string) => calls(dir).filter((c) => c === 'status --json').length;
  async function ended(id: string): Promise<void> {
    for (let waited = 0; (await upgradeOf(id))?.state === 'running' && waited < 4_000; waited += 25) await delay(25);
  }

  it('plans an upgrade only where Jig names one to make', async () => {
    await source.connect(behind);
    await source.connect(current);
    expect(await source.planUpgrade('behind')).toEqual({
      state: 'planned',
      plan: expect.objectContaining({ from: '0.34.0', to: '0.35.0', outcome: 'planned', wouldStop: [] }),
    });
    expect(await source.planUpgrade('current')).toEqual({ state: 'refused', code: 'not-found' });
    expect(calls(current)).not.toContain('upgrade --dry-run --json');
    expect(await source.planUpgrade('nobody')).toBeUndefined();
  });

  it('answers at once, does not read the project while the upgrade runs, and keeps what it came to', async () => {
    expect(await source.upgrade('behind')).toEqual({ state: 'started' });
    expect(await upgradeOf('behind')).toEqual({ state: 'running', since: expect.any(String), to: '0.35.0' });
    expect(await source.upgrade('behind')).toEqual({ state: 'refused', code: 'running' });
    expect(await source.planUpgrade('behind')).toEqual({ state: 'refused', code: 'running' });
    const before = reads(behind);
    await source.workspace();
    expect(reads(behind)).toBe(before);

    writeFileSync(join(behind, 'go'), '');
    await ended('behind');
    expect(await upgradeOf('behind')).toEqual({
      state: 'done',
      at: expect.any(String),
      upgrade: expect.objectContaining({
        outcome: 'upgraded',
        git: expect.objectContaining({ pullRequest: 'https://github.com/o/r/pull/3' }),
      }),
    });
    expect(reads(behind)).toBeGreaterThan(before);
    expect(await source.dismissUpgrade('behind')).toBe(true);
    expect(await upgradeOf('behind')).toBeNull();
    expect(await source.upgrade('current')).toEqual({ state: 'refused', code: 'not-found' });
  });

  it('keeps a refusal to start with its reasons', async () => {
    const blocked = project('blocked', '0.48.0', {
      status: { attention: [item], housekeeping: null },
      upgrade: JSON.stringify({
        schema: 1,
        revision: 7,
        generated_at: 'x',
        error: {
          code: 'upgrade-blocked',
          message: 'upgrade: nothing was changed:\n  - the working tree has uncommitted changes; commit them',
        },
      }),
    });
    writeFileSync(join(blocked, 'go'), '');
    await source.connect(blocked);
    await source.upgrade('blocked');
    await ended('blocked');
    expect(await upgradeOf('blocked')).toEqual({
      state: 'refused',
      at: expect.any(String),
      code: 'upgrade-blocked',
      reasons: ['the working tree has uncommitted changes; commit them'],
    });
  });

  it("keeps Jig's words with a refusal of the plan and of the run, the paths cut out", async () => {
    const refusal = JSON.stringify({
      schema: 1,
      revision: 7,
      generated_at: 'x',
      error: { code: 'failed', message: 'upgrade: cannot determine the framework source root (/Users/juve/x); pass --from <dir>' },
    });
    const lost = project('lost', '0.48.0', { status: { attention: [item], housekeeping: null }, plan: refusal, upgrade: refusal });
    writeFileSync(join(lost, 'go'), '');
    await source.connect(lost);
    const reasons = ['cannot determine the framework source root (…); pass --from <dir>'];
    expect(await source.planUpgrade('lost')).toEqual({ state: 'refused', code: 'failed', reasons });
    await source.upgrade('lost');
    await ended('lost');
    expect(await upgradeOf('lost')).toEqual({ state: 'refused', at: expect.any(String), code: 'failed', reasons });
  });

  it('tells a listener when an upgrade starts and when it ends', async () => {
    const changes: Change[] = [];
    const unsubscribe = source.subscribe((c) => changes.push(c));
    await settled(behind);
    rmSync(join(behind, 'go'));
    await source.upgrade('behind');
    expect(changes.filter((c) => c.id === 'behind')).toHaveLength(1);
    writeFileSync(join(behind, 'go'), '');
    // The end is told once the project is read again, after the result is kept.
    await until(() => changes.filter((c) => c.id === 'behind').length > 1);
    expect(changes.filter((c) => c.id === 'behind')).toHaveLength(2);
    unsubscribe();
  });

  it('runs no Jig of its own in the project while it upgrades, not even once a listener comes back', async () => {
    let unsubscribe = source.subscribe(() => {});
    await settled(behind);
    rmSync(join(behind, 'go'));
    await source.upgrade('behind');
    unsubscribe();
    unsubscribe = source.subscribe(() => {});
    const others = () => calls(behind).filter((c) => c !== 'upgrade --json').length;
    const before = others();
    await source.workspace();
    await settled(behind);
    expect(await source.fileTask('behind', 'zeta', 'Do the thing')).toEqual({ state: 'refused', code: 'upgrading' });
    expect(await source.housekeeping('behind')).toEqual({ state: 'refused', code: 'upgrading' });
    expect(others()).toBe(before);
    writeFileSync(join(behind, 'go'), '');
    await ended('behind');
    unsubscribe();
  });

  it("reads no task's documents while the project upgrades, and starts an upgrade once a read under way has ended", async () => {
    const dir = project('behind-documents', '0.48.0', {
      status: { attention: [item], housekeeping: null },
      tasks: { tasks: [task('b', 'active')], hidden: 0, housekeeping: null },
      artifacts: { task: 'b', artifacts: [] },
      plan: planned,
      upgrade: { ...planned, dry_run: false, outcome: 'upgraded', git },
    });
    await source.connect(dir);
    const documents = () => calls(dir).filter((c) => c.startsWith('task artifact')).length;
    await source.upgrade('behind-documents');
    expect(await source.artifacts('behind-documents', 'b')).toEqual({ id: 'behind-documents', state: 'unreadable', code: 'upgrading' });
    expect(await source.artifact('behind-documents', 'b', 'plan')).toEqual({
      id: 'behind-documents',
      state: 'unreadable',
      code: 'upgrading',
    });
    expect(await source.finished('behind-documents')).toEqual({ id: 'behind-documents', state: 'unreadable', code: 'upgrading' });
    expect(calls(dir).filter((c) => c.startsWith('task list --status'))).toEqual([]);
    expect(documents()).toBe(0);
    writeFileSync(join(dir, 'go'), '');
    await ended('behind-documents');

    // A read held in Jig: the upgrade waits for it to end before it runs.
    rmSync(join(dir, 'go'));
    writeFileSync(join(dir, 'hold-artifacts'), '');
    const upgrades = () => calls(dir).filter((c) => c === 'upgrade --json').length;
    const before = upgrades();
    const reading = source.artifacts('behind-documents', 'b');
    await until(() => documents() > 0);
    expect(await source.upgrade('behind-documents')).toEqual({ state: 'started' });
    await delay(300);
    expect(upgrades()).toBe(before);
    rmSync(join(dir, 'hold-artifacts'));
    expect(await reading).toEqual({ state: 'ready', artifacts: [] });
    await until(() => upgrades() > before);
    writeFileSync(join(dir, 'go'), '');
    await ended('behind-documents');

    // So does a read of the finished tasks.
    rmSync(join(dir, 'go'));
    writeFileSync(join(dir, 'hold-finished'), '');
    const held = upgrades();
    const listing = source.finished('behind-documents');
    await until(() => calls(dir).includes('task list --status abandoned --json'));
    expect(await source.upgrade('behind-documents')).toEqual({ state: 'started' });
    await delay(300);
    expect(upgrades()).toBe(held);
    rmSync(join(dir, 'hold-finished'));
    expect(await listing).toEqual({ state: 'ready', tasks: [], older: 'none', revision: 7 });
    await until(() => upgrades() > held);
    writeFileSync(join(dir, 'go'), '');
    await ended('behind-documents');
  });

  it('starts one run for two starts at once, once a write under way has ended, and keeps the project meanwhile', async () => {
    rmSync(join(behind, 'go'));
    writeFileSync(join(behind, 'hold'), '');
    const filings = () => calls(behind).filter((c) => c.startsWith('task new ')).length;
    const upgrades = () => calls(behind).filter((c) => c === 'upgrade --json').length;
    const [filed, before] = [filings(), upgrades()];
    const filing = source.fileTask('behind', 'zeta', 'Do the thing');
    await until(() => filings() > filed);
    const started = await Promise.all([source.upgrade('behind'), source.upgrade('behind')]);
    expect(started).toEqual(expect.arrayContaining([{ state: 'started' }, { state: 'refused', code: 'running' }]));
    expect(await source.disconnect('behind')).toBe('upgrading');
    await delay(200);
    expect(upgrades()).toBe(before);
    rmSync(join(behind, 'hold'));
    expect(await filing).toEqual({ state: 'written' });
    await until(() => upgrades() > before);
    writeFileSync(join(behind, 'go'), '');
    await ended('behind');
    expect(upgrades()).toBe(before + 1);
  });

  it('lets a disconnect sent with a start find the run, and keeps the project', async () => {
    rmSync(join(behind, 'go'), { force: true });
    const started = await Promise.all([source.upgrade('behind'), source.disconnect('behind')]);
    expect(started).toEqual([{ state: 'started' }, 'upgrading']);
    expect((await source.workspace()).map((p) => p.id)).toContain('behind');
    writeFileSync(join(behind, 'go'), '');
    await ended('behind');
  });
});

describe('localSource, self-update and Upgrade all', () => {
  const release = {
    kind: 'release-available',
    subject: { type: 'project', id: null },
    tasks: [],
    title: 'jig v0.36.0 is out',
    detail: null,
    todo: 'jig self-update',
    url: null,
    versions: { from: '0.35.0', to: '0.36.0' },
  };
  const upgradeItem = {
    kind: 'upgrade-available',
    subject: { type: 'project', id: null },
    tasks: [],
    title: 'Jig in this project is older than on this machine',
    detail: null,
    todo: 'jig upgrade',
    url: null,
    versions: { from: '0.34.0', to: '0.35.0' },
  };
  const outcome = {
    mode: 'copy',
    dry_run: false,
    from: '0.34.0',
    to: '0.35.0',
    outcome: 'upgraded',
    files: { placed: 1, kept: 1, removed: 0, conflicts: 0 },
    git: null,
    manual_steps: [],
    would_stop: [],
  };
  const behindStatus = { attention: [upgradeItem], housekeeping: null };
  let configs = 0;
  /** A fresh source and registry per test, so the machine's runs of one never reach another. */
  function fresh() {
    const config = join(root, `machine-config-${configs++}`);
    const source = localSource(config);
    return { source, config };
  }
  const behind = (name: string, more: Parameters<typeof project>[2] = {}) =>
    project(name, '0.48.0', { status: behindStatus, upgrade: outcome, ...more });
  const log = (dir: string, call: string) => calls(dir).filter((c) => c === call).length;
  const go = (dir: string) => writeFileSync(join(dir, 'go'), '');
  async function ended(source: ReturnType<typeof localSource>): Promise<void> {
    await until(() => source.machine().upgradeAll?.state === 'done');
  }

  it('shows nothing of the machine before it does anything', () => {
    expect(fresh().source.machine()).toEqual({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false });
  });

  describe('machineJig', () => {
    it('names the machine’s Jig with whether a project can update it, one Jig run for the reads asked meanwhile', async () => {
      let reads = 0;
      let answer: {
        installed: string;
        latest: string | null;
      } | null = { installed: '0.46.0', latest: '0.47.0' };
      const source = localSource(join(root, `machine-config-${configs++}`), {
        readJig: async () => {
          reads++;
          await delay(20);
          return answer;
        },
      });
      expect(await source.machineJig()).toEqual({ installed: '0.46.0', latest: '0.47.0', updatable: false });
      await source.connect(behind('mj-project'));
      reads = 0;
      const [a, b] = await Promise.all([source.machineJig(), source.machineJig()]);
      expect(a).toEqual({ installed: '0.46.0', latest: '0.47.0', updatable: true });
      expect(b).toBe(a);
      expect(reads).toBe(1);
      answer = null;
      expect(await source.machineJig()).toBeNull();
    });
  });

  describe('self-update', () => {
    it('runs through the first connected project with a Jig, says what Jig said, and reads every project again', async () => {
      const { source } = fresh();
      const first = project('su-first', '0.48.0', {
        status: { attention: [release], housekeeping: null },
        selfUpdate: { out: 'noise\nself-update: updated 0.35.0 -> 0.36.0 (abc1234)', statusAfter: behindStatus },
      });
      const second = project('su-second', '0.48.0');
      await source.connect(first);
      await source.connect(second);
      const secondReads = log(second, 'status --json');
      expect(await source.selfUpdate()).toEqual({ state: 'done', said: 'self-update: updated 0.35.0 -> 0.36.0 (abc1234)' });
      expect(calls(first)).toContain('self-update');
      expect(calls(second)).not.toContain('self-update');
      expect(source.machine().selfUpdate).toEqual({ state: 'done', at: expect.any(String), said: expect.any(String) });
      expect(log(second, 'status --json')).toBeGreaterThan(secondReads);
      // The project now shows the upgrade the new Jig makes.
      const shown = (await source.workspace()).find((p) => p.id === 'su-first');
      expect(shown).toMatchObject({ state: 'ready', attention: [expect.objectContaining({ kind: 'upgrade-available' })] });
    });

    it('skips a project without a Jig when it picks one to run through', async () => {
      const { source, config } = fresh();
      const bare = join(root, 'su-bare');
      mkdirSync(bare, { recursive: true });
      execFileSync('git', ['init', '-q'], { cwd: bare });
      await addProject(config, bare);
      const real = project('su-real', '0.48.0');
      await source.connect(real);
      expect(await source.selfUpdate()).toMatchObject({ state: 'done' });
      expect(calls(real)).toContain('self-update');
    });

    it('is refused as not-found when no project has a Jig, and runs nothing', async () => {
      const { source } = fresh();
      expect(await source.selfUpdate()).toEqual({ state: 'refused', code: 'not-found' });
      expect(source.machine().selfUpdate).toBeNull();
    });

    it('keeps why it failed, with no path', async () => {
      const { source } = fresh();
      await source.connect(
        project('su-fail', '0.48.0', {
          selfUpdate: { err: 'jig: error: self-update: cannot reach the remote at /Users/me/jig', code: 1 },
        }),
      );
      expect(await source.selfUpdate()).toEqual({ state: 'failed', reasons: ['cannot reach the remote at …'] });
      expect(source.machine().selfUpdate).toEqual({ state: 'failed', at: expect.any(String), reasons: ['cannot reach the remote at …'] });
      // A failed run does not hold the next one.
      expect(await source.selfUpdate()).toEqual({ state: 'failed', reasons: expect.any(Array) });
    });

    it('is under way until Jig ends, and holds the plan of a project upgrade meanwhile', async () => {
      const { source } = fresh();
      const dir = behind('su-hold');
      await source.connect(dir);
      writeFileSync(join(dir, 'hold-self'), '');
      const running = source.selfUpdate();
      await until(() => calls(dir).includes('self-update'));
      expect(source.machine().selfUpdate).toEqual({ state: 'running', since: expect.any(String) });
      expect(await source.planUpgrade('su-hold')).toEqual({ state: 'refused', code: 'running' });
      // Refused at once, not queued behind the run.
      expect(await source.selfUpdate()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.upgradeAll()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.upgrade('su-hold')).toEqual({ state: 'refused', code: 'running' });
      // Dismissing does not forget a run under way.
      source.dismissUpgradeAll();
      expect(source.machine().selfUpdate?.state).toBe('running');
      rmSync(join(dir, 'hold-self'));
      expect(await running).toMatchObject({ state: 'done' });
      expect(log(dir, 'upgrade --json')).toBe(0);
    });

    it('is refused while a project upgrade runs', async () => {
      const { source } = fresh();
      const dir = behind('su-while-upgrade');
      await source.connect(dir);
      expect(await source.upgrade('su-while-upgrade')).toEqual({ state: 'started' });
      expect(await source.selfUpdate()).toEqual({ state: 'refused', code: 'running' });
      go(dir);
      await until(() => source.machine() !== undefined && log(dir, 'upgrade --json') > 0);
    });
  });

  describe('Upgrade all', () => {
    it('answers at once and upgrades the projects that show an upgrade side by side, in the order connected', async () => {
      const { source } = fresh();
      const one = behind('ua-one');
      const two = behind('ua-two');
      await source.connect(one);
      await source.connect(two);
      expect(await source.upgradeAll()).toEqual({ state: 'started' });
      expect(source.machine().upgradeAll).toEqual({ state: 'running', since: expect.any(String), current: [], waiting: [], upgraded: [] });

      // Both runs are under way at once: the second does not wait for the first to end.
      await until(() => log(one, 'upgrade --json') > 0 && log(two, 'upgrade --json') > 0);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'running', current: ['ua-one', 'ua-two'], waiting: [], upgraded: [] });
      expect(await source.upgradeAll()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.selfUpdate()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.upgrade('ua-two')).toEqual({ state: 'refused', code: 'running' });
      expect(await source.planUpgrade('ua-two')).toEqual({ state: 'refused', code: 'running' });

      go(two);
      await until(() => source.machine().upgradeAll?.state === 'running' && source.machine().upgradeAll?.upgraded.length === 1);
      // The first is still under way: Upgrade all is not done, and still holds every other run.
      expect(source.machine().upgradeAll).toMatchObject({ state: 'running', current: ['ua-one'], upgraded: ['ua-two'] });
      expect(await source.upgradeAll()).toEqual({ state: 'refused', code: 'running' });
      go(one);
      await ended(source);
      expect(source.machine().upgradeAll).toEqual({
        state: 'done',
        at: expect.any(String),
        upgraded: ['ua-two', 'ua-one'],
        skipped: [],
        failed: null,
      });
      // No release was out: Jig is not updated.
      expect(calls(one)).not.toContain('self-update');
      expect(calls(two)).not.toContain('self-update');
      expect(log(one, 'upgrade --json')).toBe(1);
      expect(log(two, 'upgrade --json')).toBe(1);
    });

    it('runs no more than three at once, and takes the next in registry order when one ends', async () => {
      const { source } = fresh();
      const dirs = ['a', 'b', 'c', 'd', 'e'].map((n) => behind(`up-${n}`));
      for (const dir of dirs) await source.connect(dir);
      await source.upgradeAll();
      await until(() => dirs.slice(0, 3).every((d) => log(d, 'upgrade --json') > 0));
      await delay(250);
      expect(source.machine().upgradeAll).toMatchObject({
        state: 'running',
        current: ['up-a', 'up-b', 'up-c'],
        waiting: ['up-d', 'up-e'],
        upgraded: [],
      });
      expect(log(dirs[3]!, 'upgrade --json')).toBe(0);
      expect(log(dirs[4]!, 'upgrade --json')).toBe(0);

      go(dirs[1]!);
      await until(() => log(dirs[3]!, 'upgrade --json') > 0);
      expect(source.machine().upgradeAll).toMatchObject({ current: ['up-a', 'up-c', 'up-d'], waiting: ['up-e'], upgraded: ['up-b'] });
      expect(log(dirs[4]!, 'upgrade --json')).toBe(0);
      for (const dir of dirs) go(dir);
      await ended(source);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'done', skipped: [], failed: null });
      const done = (source.machine().upgradeAll as { upgraded: string[] }).upgraded;
      expect([...done].sort()).toEqual(['up-a', 'up-b', 'up-c', 'up-d', 'up-e']);
    });

    it('is done only after every run has ended, also when one run throws', async () => {
      const { source } = fresh();
      const one = behind('ur-one');
      const two = behind('ur-two');
      await source.connect(one);
      await source.connect(two);
      let armed = false;
      // The end of the first run throws where the source tells its listeners.
      const unsubscribe = source.subscribe((change) => {
        if (armed && change.id === 'ur-one') {
          armed = false;
          throw new Error('a listener failed');
        }
      });
      await source.upgradeAll();
      await until(() => log(one, 'upgrade --json') > 0 && log(two, 'upgrade --json') > 0);
      armed = true;
      go(one);
      await until(() => !armed);
      await delay(250);
      // The second is still under way: the failed run did not end Upgrade all, nor lift what it holds.
      expect(source.machine().upgradeAll).toMatchObject({ state: 'running', current: ['ur-two'] });
      expect(await source.upgradeAll()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.upgrade('ur-two')).toEqual({ state: 'refused', code: 'running' });
      go(two);
      await ended(source);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'done', failed: null });
      // The run that threw ran Jig: the summary keeps it.
      expect((source.machine().upgradeAll as { upgraded: string[] }).upgraded.sort()).toEqual(['ur-one', 'ur-two']);
      unsubscribe();
    });

    it("names the newest release any project's last read names, for every project", async () => {
      const { source } = fresh();
      await source.connect(project('rel-heard', '0.48.0', { status: { attention: [release], housekeeping: null } }));
      await source.connect(
        project('rel-newer', '0.48.0', { status: { attention: [{ ...release, title: 'jig v0.36.1 is out' }], housekeeping: null } }),
      );
      // Its housekeeping has not heard of either.
      await source.connect(project('rel-deaf', '0.48.0'));
      await source.workspace();
      expect(source.machine().release).toBe('0.36.1');
    });

    it('never upgrades a project disconnected while it waits its turn, and keeps the ones being upgraded', async () => {
      const { source } = fresh();
      const dirs = ['one', 'two', 'three', 'four'].map((n) => behind(`ud-${n}`));
      for (const dir of dirs) await source.connect(dir);
      await source.upgradeAll();
      await until(() => dirs.slice(0, 3).every((d) => log(d, 'upgrade --json') > 0));
      expect(await source.disconnect('ud-one')).toBe('upgrading');
      // Disconnected while the first three run: the fourth's turn finds it gone.
      expect(await source.disconnect('ud-four')).toBe(true);
      expect(source.machine().upgradeAll).toMatchObject({ waiting: ['ud-four'] });
      // Its turn comes when a place frees: it is gone, and no longer waits while the others still run.
      go(dirs[0]!);
      await until(() => (source.machine().upgradeAll as { waiting: string[] }).waiting.length === 0);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'running', current: ['ud-two', 'ud-three'] });
      for (const dir of dirs) go(dir);
      await ended(source);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'done', skipped: [] });
      expect((source.machine().upgradeAll as { upgraded: string[] }).upgraded.sort()).toEqual(['ud-one', 'ud-three', 'ud-two']);
      expect(log(dirs[3]!, 'upgrade --json')).toBe(0);
    });

    it('skips an up-to-date project and one it cannot read, and upgrades the rest', async () => {
      const { source } = fresh();
      const current = project('ua-current', '0.48.0');
      const broken = project('ua-broken', '0.48.0', { status: 'not json at all' });
      const needs = behind('ua-needs');
      for (const dir of [current, broken, needs]) await source.connect(dir);
      go(needs);
      expect(await source.upgradeAll()).toEqual({ state: 'started' });
      await ended(source);
      expect(source.machine().upgradeAll).toEqual({
        state: 'done',
        at: expect.any(String),
        upgraded: ['ua-needs'],
        skipped: ['ua-current', 'ua-broken'],
        failed: null,
      });
      expect(log(current, 'upgrade --json')).toBe(0);
      expect(log(broken, 'upgrade --json')).toBe(0);
      expect(log(needs, 'upgrade --json')).toBe(1);
    });

    it('ends done with everything skipped when no project is connected or none needs an upgrade', async () => {
      const empty = fresh().source;
      expect(await empty.upgradeAll()).toEqual({ state: 'started' });
      await ended(empty);
      expect(empty.machine().upgradeAll).toEqual({ state: 'done', at: expect.any(String), upgraded: [], skipped: [], failed: null });

      const { source } = fresh();
      await source.connect(project('ua-fine', '0.48.0'));
      await source.upgradeAll();
      await ended(source);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'done', upgraded: [], skipped: ['ua-fine'], failed: null });
    });

    it('updates this machine first when a release is out, then upgrades the projects that now show an upgrade', async () => {
      const { source } = fresh();
      // Its status shows the release; after self-update (run through it) it shows the upgrade, as a new Jig would.
      const first = project('ua-rel-first', '0.48.0', {
        status: { attention: [release], housekeeping: null },
        selfUpdate: { out: 'self-update: updated 0.35.0 -> 0.36.0 (abc1234)', statusAfter: behindStatus },
        upgrade: outcome,
      });
      const second = behind('ua-rel-second');
      go(first);
      go(second);
      await source.connect(first);
      await source.connect(second);
      await source.upgradeAll();
      await ended(source);
      expect(calls(first)).toContain('self-update');
      expect(calls(second)).not.toContain('self-update');
      expect(calls(first).indexOf('self-update')).toBeLessThan(calls(first).indexOf('upgrade --json'));
      expect(source.machine().upgradeAll).toEqual({
        state: 'done',
        at: expect.any(String),
        upgraded: ['ua-rel-first', 'ua-rel-second'],
        skipped: [],
        failed: null,
      });
      expect(source.machine().selfUpdate).toMatchObject({ state: 'done' });
    });

    it('stops before any project when the self-update fails, and says why', async () => {
      const { source } = fresh();
      const first = project('ua-fail-first', '0.48.0', {
        status: { attention: [release, upgradeItem], housekeeping: null },
        selfUpdate: { err: 'jig: error: self-update: cannot reach the remote', code: 1 },
        upgrade: outcome,
      });
      const second = behind('ua-fail-second');
      go(first);
      go(second);
      await source.connect(first);
      await source.connect(second);
      await source.upgradeAll();
      await ended(source);
      expect(source.machine().upgradeAll).toEqual({
        state: 'done',
        at: expect.any(String),
        upgraded: [],
        skipped: [],
        failed: ['cannot reach the remote'],
      });
      expect(source.machine().selfUpdate).toMatchObject({ state: 'failed' });
      expect(log(first, 'upgrade --json')).toBe(0);
      expect(log(second, 'upgrade --json')).toBe(0);
    });

    it('gives a reason of its own when the self-update fails without one', async () => {
      const { source } = fresh();
      await source.connect(
        project('ua-silent', '0.48.0', { status: { attention: [release], housekeeping: null }, selfUpdate: { code: 1 } }),
      );
      await source.upgradeAll();
      await ended(source);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'done', upgraded: [], failed: [expect.any(String)] });
    });

    it('does not update this machine when no release is out, even when a project is behind', async () => {
      const { source } = fresh();
      const dir = behind('ua-norel');
      go(dir);
      await source.connect(dir);
      await source.upgradeAll();
      await ended(source);
      expect(calls(dir)).not.toContain('self-update');
      expect(source.machine().selfUpdate).toBeNull();
    });

    it('continues past a project whose upgrade is refused', async () => {
      const { source } = fresh();
      const blocked = behind('ua-blocked', {
        upgrade: JSON.stringify({
          schema: 1,
          revision: 7,
          generated_at: 'x',
          error: { code: 'upgrade-blocked', message: 'upgrade: nothing was changed:\n  - dirty tree' },
        }),
      });
      const fine = behind('ua-fine-after');
      go(blocked);
      go(fine);
      await source.connect(blocked);
      await source.connect(fine);
      await source.upgradeAll();
      await ended(source);
      expect(log(fine, 'upgrade --json')).toBe(1);
      expect(source.machine().upgradeAll).toMatchObject({ state: 'done', failed: null });
    });

    it('keeps what it came to until dismissed, and may be started again afterwards', async () => {
      const { source } = fresh();
      const dir = behind('ua-again');
      go(dir);
      await source.connect(dir);
      await source.upgradeAll();
      await ended(source);
      expect(source.machine().upgradeAll?.state).toBe('done');
      source.dismissUpgradeAll();
      expect(source.machine()).toEqual({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false });
      // Dismissing nothing is harmless.
      source.dismissUpgradeAll();
      expect(source.machine()).toEqual({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false });
      expect(await source.upgradeAll()).toEqual({ state: 'started' });
      await ended(source);
    });

    it('clears a self-update result along with it', async () => {
      const { source } = fresh();
      await source.connect(project('ua-clear', '0.48.0'));
      await source.selfUpdate();
      expect(source.machine().selfUpdate?.state).toBe('done');
      source.dismissUpgradeAll();
      expect(source.machine().selfUpdate).toBeNull();
    });

    it('tells a listener when it starts, moves on and ends', async () => {
      const { source } = fresh();
      const dir = behind('ua-told');
      go(dir);
      await source.connect(dir);
      const changes: Change[] = [];
      const unsubscribe = source.subscribe((c) => changes.push(c));
      await settled(dir);
      const before = changes.length;
      await source.upgradeAll();
      await ended(source);
      expect(changes.length).toBeGreaterThan(before);
      unsubscribe();
    });
  });
});

describe('localSource, checking the merge of an upgrade pull request', () => {
  const waitingItem = {
    kind: 'upgrade-pull-request-waiting',
    subject: { type: 'project', id: null },
    tasks: [],
    title: 'An upgrade of Jig waits for its pull request to be merged',
    detail: 'jig/upgrade-9.9.9 into main, open as of 2026-10-20T10:00:00Z',
    todo: 'Review and merge the pull request, then run jig upgrade --land to bring it here.',
    url: 'https://github.com/o/r/pull/12',
    pull_request: { branch: 'jig/upgrade-9.9.9', base: 'main', state: 'open', fetched_at: '2026-10-20T10:00:00Z' },
    versions: { to: '9.9.9' },
  };
  const waitingStatus = { attention: [waitingItem], housekeeping: null };
  const landed = {
    mode: 'copy',
    dry_run: false,
    from: '0.38.1',
    to: '9.9.9',
    outcome: 'landed',
    files: null,
    git: {
      level: 'commit',
      branch: 'jig/upgrade-9.9.9',
      commit: 'af790d0',
      pushed: true,
      pull_request: 'https://github.com/example/example/pull/12',
      merged: true,
    },
    land: { base: 'main', branch_deleted: true, origin_branch_deleted: false },
    manual_steps: [],
    would_stop: [],
  };
  const nothing = { ...landed, from: '9.9.9', outcome: 'nothing-to-do', git: null, land: null };
  const refusal = (code: string, message: string) =>
    JSON.stringify({ schema: 1, revision: 7, generated_at: 'x', error: { code, message } });
  const notMerged = refusal(
    'not-merged',
    'upgrade --land: the pull request of jig/upgrade-9.9.9 is not merged yet; merge it. Nothing was changed',
  );
  const open = (name: string, more: Parameters<typeof project>[2] = {}, version = '0.48.0') =>
    project(name, version, { status: waitingStatus, land: landed, ...more });
  const log = (dir: string, call: string) => calls(dir).filter((c) => c === call).length;
  let configs = 0;
  function fresh() {
    return localSource(join(root, `land-config-${configs++}`));
  }
  const upgradeOf = async (source: ReturnType<typeof localSource>, id: string) =>
    (await source.workspace()).find((p) => p.id === id)?.upgrade;

  it('lands a project whose status names an upgrade pull request, and keeps what Jig answered', async () => {
    const source = fresh();
    const dir = open('land-ok');
    await source.connect(dir);
    const reads = log(dir, 'status --json');
    expect(await source.land('land-ok')).toEqual({ state: 'ended' });
    expect(log(dir, 'upgrade --land --json')).toBe(1);
    expect(log(dir, 'status --json')).toBeGreaterThan(reads);
    expect(await upgradeOf(source, 'land-ok')).toEqual({
      state: 'done',
      at: expect.any(String),
      upgrade: expect.objectContaining({ outcome: 'landed', from: '0.38.1', to: '9.9.9', land: expect.objectContaining({ base: 'main' }) }),
    });
  });

  it('keeps an answer of nothing to do', async () => {
    const source = fresh();
    const dir = open('land-nothing', { land: nothing });
    await source.connect(dir);
    expect(await source.land('land-nothing')).toEqual({ state: 'ended' });
    expect(await upgradeOf(source, 'land-nothing')).toMatchObject({ state: 'done', upgrade: { outcome: 'nothing-to-do' } });
  });

  it('shows the item with the pull request it carries', async () => {
    const source = fresh();
    await source.connect(open('land-item'));
    const shown = (await source.workspace()).find((p) => p.id === 'land-item');
    expect(shown).toMatchObject({
      state: 'ready',
      attention: [
        expect.objectContaining({
          kind: 'upgrade-pull-request-waiting',
          pullRequest: { branch: 'jig/upgrade-9.9.9', base: 'main', state: 'open', to: '9.9.9' },
        }),
      ],
    });
  });

  it('keeps a pull request that is not merged yet as a refusal with its code', async () => {
    const source = fresh();
    const dir = open('land-open', { land: notMerged });
    await source.connect(dir);
    expect(await source.land('land-open')).toEqual({ state: 'ended' });
    expect(await upgradeOf(source, 'land-open')).toEqual({
      state: 'refused',
      at: expect.any(String),
      code: 'not-merged',
      reasons: expect.any(Array),
    });
  });

  it('keeps a refusal to start, and a failure that is no refusal', async () => {
    const source = fresh();
    const blocked = open('land-blocked', {
      land: refusal('upgrade-blocked', 'upgrade --land: nothing was changed:\n  - the working tree has uncommitted changes; commit them'),
    });
    await source.connect(blocked);
    expect(await source.land('land-blocked')).toEqual({ state: 'ended' });
    expect(await upgradeOf(source, 'land-blocked')).toEqual({
      state: 'refused',
      at: expect.any(String),
      code: 'upgrade-blocked',
      reasons: ['the working tree has uncommitted changes; commit them'],
    });
    const broken = open('land-broken', { land: 'not json at all' });
    await source.connect(broken);
    expect(await source.land('land-broken')).toEqual({ state: 'ended' });
    expect(await upgradeOf(source, 'land-broken')).toMatchObject({ state: 'refused', code: 'failed' });
  });

  it('offers the landing after an upgrade of this page ended in an open pull request', async () => {
    const source = fresh();
    const item = {
      kind: 'upgrade-available',
      subject: { type: 'project', id: null },
      tasks: [],
      title: 't',
      detail: null,
      todo: 'jig upgrade',
      url: null,
      versions: { from: '0.39.0', to: '0.40.0' },
    };
    const git = { level: 'pr', branch: 'jig/upgrade-0.40.0', commit: 'abc', pushed: true, pull_request: 'https://x/pull/3', merged: false };
    const upgraded = {
      mode: 'copy',
      dry_run: false,
      from: '0.39.0',
      to: '0.40.0',
      outcome: 'upgraded',
      files: null,
      git,
      manual_steps: [],
      would_stop: [],
    };
    const dir = project('land-after-upgrade', '0.48.0', {
      status: { attention: [item], housekeeping: null },
      upgrade: upgraded,
      land: landed,
    });
    writeFileSync(join(dir, 'go'), '');
    await source.connect(dir);
    await source.upgrade('land-after-upgrade');
    for (let i = 0; i < 160 && (await upgradeOf(source, 'land-after-upgrade'))?.state !== 'done'; i++) await delay(25);
    expect(await source.land('land-after-upgrade')).toEqual({ state: 'ended' });
    expect(log(dir, 'upgrade --land --json')).toBe(1);
    expect(await upgradeOf(source, 'land-after-upgrade')).toMatchObject({ state: 'done', upgrade: { outcome: 'landed' } });
  });

  it('keeps the wait after Not merged yet, until a landing brings it here, and shows it on the workspace', async () => {
    const source = fresh();
    const item = {
      kind: 'upgrade-available',
      subject: { type: 'project', id: null },
      tasks: [],
      title: 't',
      detail: null,
      todo: 'jig upgrade',
      url: null,
      versions: { from: '0.39.0', to: '0.40.0' },
    };
    const git = { level: 'pr', branch: 'jig/upgrade-0.40.0', commit: 'abc', pushed: true, pull_request: 'https://x/pull/3', merged: false };
    const upgraded = {
      mode: 'copy',
      dry_run: false,
      from: '0.39.0',
      to: '0.40.0',
      outcome: 'upgraded',
      files: null,
      git,
      manual_steps: [],
      would_stop: [],
    };
    // Housekeeping has not heard of the pull request: Jig still says `upgrade-available`, and no item names it.
    const dir = project('land-kept', '0.48.0', { status: { attention: [item], housekeeping: null }, upgrade: upgraded, land: notMerged });
    writeFileSync(join(dir, 'go'), '');
    await source.connect(dir);
    const shown = async () => (await source.workspace()).find((p) => p.id === 'land-kept');
    expect((await shown())?.mergeWait).toBeUndefined();
    await source.upgrade('land-kept');
    for (let i = 0; i < 160 && (await shown())?.upgrade?.state !== 'done'; i++) await delay(25);
    expect((await shown())?.mergeWait).toEqual({ state: 'open', to: '0.40.0', url: 'https://x/pull/3' });

    expect(await source.land('land-kept')).toEqual({ state: 'ended' });
    expect((await shown())?.upgrade).toMatchObject({ state: 'refused', code: 'not-merged' });
    // Still waiting, still offered: no Upgrade… to cut a second branch.
    expect((await shown())?.mergeWait).toEqual({ state: 'open', to: '0.40.0', url: 'https://x/pull/3' });
    expect(await source.land('land-kept')).toEqual({ state: 'ended' });
    expect(log(dir, 'upgrade --land --json')).toBe(2);

    writeFileSync(join(dir, 'land.json'), JSON.stringify({ schema: 1, revision: 8, generated_at: 'x', data: landed }));
    expect(await source.land('land-kept')).toEqual({ state: 'ended' });
    expect((await shown())?.mergeWait).toBeUndefined();
  });

  it("shows Jig's item as the wait, open or merged, and none for a Jig before 0.39.0", async () => {
    const source = fresh();
    await source.connect(open('wait-open'));
    const mergedItem = {
      ...waitingItem,
      kind: 'upgrade-pull-request-merged',
      url: null,
      pull_request: { ...waitingItem.pull_request, state: 'merged' },
    };
    await source.connect(project('wait-merged', '0.48.0', { status: { attention: [mergedItem], housekeeping: null } }));
    await source.connect(open('wait-old', {}, '0.38.1'));
    const waits = Object.fromEntries((await source.workspace()).map((p) => [p.id, p.mergeWait]));
    expect(waits).toEqual({
      'wait-open': { state: 'open', to: '9.9.9', url: 'https://github.com/o/r/pull/12' },
      'wait-merged': { state: 'merged', to: '9.9.9', url: null },
      'wait-old': undefined,
    });
  });

  it('refuses a merged run, one without a pull request, and one already merged', async () => {
    const item = {
      kind: 'upgrade-available',
      subject: { type: 'project', id: null },
      tasks: [],
      title: 't',
      detail: null,
      todo: 'jig upgrade',
      url: null,
      versions: { from: '0.39.0', to: '0.40.0' },
    };
    const gitOf = (more: Record<string, unknown>) => ({
      level: 'pr',
      branch: 'b',
      commit: 'abc',
      pushed: true,
      pull_request: 'https://x/pull/3',
      merged: false,
      ...more,
    });
    for (const [name, git] of [
      ['merged', gitOf({ merged: true })],
      ['no-pr', gitOf({ pull_request: null })],
      ['no-git', null],
    ] as const) {
      const source = fresh();
      const upgraded = {
        mode: 'copy',
        dry_run: false,
        from: '0.39.0',
        to: '0.40.0',
        outcome: 'upgraded',
        files: null,
        git,
        manual_steps: [],
        would_stop: [],
      };
      const dir = project(`land-no-${name}`, '0.48.0', { status: { attention: [item], housekeeping: null }, upgrade: upgraded });
      writeFileSync(join(dir, 'go'), '');
      await source.connect(dir);
      await source.upgrade(`land-no-${name}`);
      for (let i = 0; i < 160 && (await upgradeOf(source, `land-no-${name}`))?.state !== 'done'; i++) await delay(25);
      expect(await source.land(`land-no-${name}`)).toEqual({ state: 'refused', code: 'not-found' });
      expect(log(dir, 'upgrade --land --json')).toBe(0);
    }
  });

  it('refuses where there is nothing to check, a project below the minimum, an unknown id and a project it cannot read', async () => {
    const source = fresh();
    const plain = project('land-plain', '0.48.0');
    const old = open('land-old', {}, '0.38.1');
    const unreadable = project('land-unreadable', '0.48.0', { status: 'garbage' });
    await source.connect(plain);
    await source.connect(old);
    await source.connect(unreadable);
    expect(await source.land('land-plain')).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.land('land-old')).toMatchObject({ state: 'unsupported' });
    expect(await source.land('land-unreadable')).toMatchObject({ state: 'unreadable' });
    expect(await source.land('nobody')).toBeUndefined();
    for (const dir of [plain, old, unreadable]) expect(calls(dir)).not.toContain('upgrade --land --json');
  });

  it('shows the run while Jig lands, refuses other starts meanwhile, and tells a listener', async () => {
    const source = fresh();
    const dir = open('land-hold');
    await source.connect(dir);
    const changes: Change[] = [];
    const unsubscribe = source.subscribe((c) => changes.push(c));
    await settled(dir, 200);
    writeFileSync(join(dir, 'hold-land'), '');
    const landing = source.land('land-hold');
    await until(() => log(dir, 'upgrade --land --json') > 0);
    expect(await upgradeOf(source, 'land-hold')).toEqual({ state: 'running', since: expect.any(String), to: '9.9.9', landing: true });
    expect(await source.land('land-hold')).toEqual({ state: 'refused', code: 'running' });
    expect(await source.upgrade('land-hold')).toEqual({ state: 'refused', code: 'running' });
    expect(await source.landAll()).toEqual({ state: 'refused', code: 'running' });
    expect(await source.upgradeAll()).toEqual({ state: 'refused', code: 'running' });
    expect(await source.selfUpdate()).toEqual({ state: 'refused', code: 'running' });
    expect(changes.filter((c) => c.id === 'land-hold').length).toBeGreaterThan(0);
    rmSync(join(dir, 'hold-land'));
    expect(await landing).toEqual({ state: 'ended' });
    expect(log(dir, 'upgrade --land --json')).toBe(1);
    expect((await upgradeOf(source, 'land-hold'))?.state).toBe('done');
    unsubscribe();
  });

  it('is refused while a self-update or Upgrade all runs', async () => {
    const source = fresh();
    const dir = open('land-vs-machine', { selfUpdate: {} });
    await source.connect(dir);
    writeFileSync(join(dir, 'hold-self'), '');
    const updating = source.selfUpdate();
    await until(() => calls(dir).includes('self-update'));
    expect(await source.land('land-vs-machine')).toEqual({ state: 'refused', code: 'running' });
    expect(await source.landAll()).toEqual({ state: 'refused', code: 'running' });
    rmSync(join(dir, 'hold-self'));
    await updating;
    expect(log(dir, 'upgrade --land --json')).toBe(0);
  });

  describe('Check all merges', () => {
    it('lands each project in turn and tells which landed, which wait and which stopped', async () => {
      const source = fresh();
      const dirs = [
        open('la-landed'),
        open('la-waiting', { land: notMerged }),
        open('la-stopped', { land: refusal('upgrade-blocked', 'upgrade --land: nothing was changed:\n  - dirty') }),
        open('la-failed', { land: 'garbage' }),
        project('la-plain', '0.48.0'),
        open('la-old', {}, '0.38.0'),
        project('la-unreadable', '0.48.0', { status: 'garbage' }),
      ];
      for (const dir of dirs) await source.connect(dir);
      expect(source.machine().landingAll).toBe(false);
      expect(await source.landAll()).toEqual({
        state: 'ended',
        landed: { landed: ['la-landed'], waiting: ['la-waiting'], stopped: ['la-stopped', 'la-failed'] },
      });
      expect(source.machine().landingAll).toBe(false);
      for (const dir of dirs.slice(4)) expect(calls(dir)).not.toContain('upgrade --land --json');
      for (const dir of dirs.slice(0, 4)) expect(log(dir, 'upgrade --land --json')).toBe(1);
    });

    it('ends with nothing landed when no project has a pull request', async () => {
      const source = fresh();
      expect(await source.landAll()).toEqual({ state: 'ended', landed: { landed: [], waiting: [], stopped: [] } });
      await source.connect(project('la-none', '0.48.0'));
      expect(await source.landAll()).toEqual({ state: 'ended', landed: { landed: [], waiting: [], stopped: [] } });
    });

    it('is under way for the machine, holds every upgrade, and lets go afterwards', async () => {
      const source = fresh();
      const one = open('lb-one');
      const two = open('lb-two');
      const behindItem = {
        kind: 'upgrade-available',
        subject: { type: 'project', id: null },
        tasks: [],
        title: 't',
        detail: null,
        todo: 'jig upgrade',
        url: null,
        versions: { from: '0.34.0', to: '0.35.0' },
      };
      const behind = project('lb-behind', '0.48.0', {
        status: { attention: [behindItem], housekeeping: null },
        plan: { ...nothing, dry_run: true, from: '0.34.0', to: '0.35.0', outcome: 'planned' },
      });
      await source.connect(one);
      await source.connect(two);
      await source.connect(behind);
      writeFileSync(join(one, 'hold-land'), '');
      const all = source.landAll();
      await until(() => log(one, 'upgrade --land --json') > 0);
      expect(source.machine().landingAll).toBe(true);
      expect(log(two, 'upgrade --land --json')).toBe(0);
      expect(await source.landAll()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.land('lb-two')).toEqual({ state: 'refused', code: 'running' });
      expect(await source.upgrade('lb-behind')).toEqual({ state: 'refused', code: 'running' });
      expect(await source.planUpgrade('lb-behind')).toEqual({ state: 'refused', code: 'running' });
      expect(await source.upgradeAll()).toEqual({ state: 'refused', code: 'running' });
      expect(await source.selfUpdate()).toEqual({ state: 'refused', code: 'running' });
      rmSync(join(one, 'hold-land'));
      expect(await all).toMatchObject({ state: 'ended', landed: { landed: ['lb-one', 'lb-two'] } });
      expect(source.machine().landingAll).toBe(false);
      expect(await source.planUpgrade('lb-behind')).toMatchObject({ state: 'planned' });
    });

    it('tells a listener when it starts and when it ends', async () => {
      const source = fresh();
      const dir = open('lc-told');
      await source.connect(dir);
      const seen: boolean[] = [];
      const unsubscribe = source.subscribe(() => seen.push(source.machine().landingAll));
      await settled(dir, 200);
      seen.length = 0;
      await source.landAll();
      expect(seen).toContain(true);
      expect(seen.at(-1)).toBe(false);
      unsubscribe();
    });
  });
});

describe("localSource, a person's writes on a task", () => {
  const source = localSource(join(root, 'person-writes-config'));
  const offered = (task: string, ...ids: string[]) => ids.map((id) => ({ id, command: `jig ${id} ${task}`, offered: true, reason: null }));
  const rows = [
    task('gated', 'active', false, {
      gate: { state: 'waiting', by: null },
      actions: offered('gated', 'approve-gate', 'answer-gate', 'abandon', 'archive'),
    }),
    task('plain', 'active', false, { actions: offered('plain', 'pause') }),
    // Jig offers the approval and no answer.
    task('approve-only', 'active', false, { gate: { state: 'waiting', by: null }, actions: offered('approve-only', 'approve-gate') }),
    task('dropped', 'abandoned', false, { actions: offered('dropped', 'archive', 'drop-item', 'reopen') }),
    task('put-away', 'archived', false, { actions: offered('put-away', 'unarchive') }),
  ];
  const answers = {
    tasks: { tasks: rows, hidden: 0, housekeeping: null },
    specs: {
      specs: [
        {
          id: 'shop',
          title: null,
          missing_files: [],
          release: null,
          epic: { branch: 'epic/shop', state: 'open', checked_out: false, missing: false, ref: null },
          progress: null,
          phases: [],
        },
      ],
    },
    queue: {
      items: [
        {
          ref: 'task:gated',
          kind: 'task',
          id: 'gated',
          level: null,
          position: 100,
          priority: null,
          depends_on: [{ on: 'task:plain', reason: 'Its form' }],
        },
      ],
    },
    write: { task: {} },
  };
  const writes = (dir: string) =>
    calls(dir).filter((c) => /^(task (gate|abandon|archive|unarchive)|spec drop|queue (depend|undepend)) /.test(c));

  it("runs a write Jig offers on a live task against the revision of the read, an abandon's reason with it", async () => {
    const dir = project('writes-live', '0.48.0', answers);
    await source.connect(dir);
    expect(await source.task('writes-live', 'gated')).toMatchObject({ revision: 7 });
    expect(await source.act('writes-live', 'gated', 'approve-gate', null, 7)).toEqual({ state: 'written' });
    expect(await source.act('writes-live', 'gated', 'answer-gate', 'Use a queue.', 7)).toEqual({ state: 'written' });
    expect(await source.act('writes-live', 'gated', 'abandon', 'lives elsewhere now', 7)).toEqual({ state: 'written' });
    expect(await source.act('writes-live', 'gated', 'archive', null, 7)).toEqual({ state: 'written' });
    expect(writes(dir)).toEqual([
      'task gate gated approved --revision 7 --json',
      'task gate gated answered --answer Use a queue. --revision 7 --json',
      'task abandon gated --reason lives elsewhere now --revision 7 --json',
      'task archive gated --revision 7 --json',
    ]);
  });

  it('refuses a write Jig does not offer, or on a task it does not know, without running Jig', async () => {
    const dir = project('writes-unoffered', '0.48.0', answers);
    await source.connect(dir);
    expect(await source.act('writes-unoffered', 'plain', 'approve-gate', null, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.act('writes-unoffered', 'plain', 'answer-gate', 'Why?', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.act('writes-unoffered', 'approve-only', 'answer-gate', 'Why?', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.act('writes-unoffered', '--all', 'archive', null, 7)).toEqual({ state: 'refused', code: 'not-found' });
    // A finished task's offers are the ones its list last read, and it was not read yet.
    expect(await source.act('writes-unoffered', 'dropped', 'archive', null, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual([]);
    expect(await source.act('nobody', 'gated', 'archive', null, 7)).toBeUndefined();
  });

  it('runs a finished task’s write as its last read list offered it, and lists the archived ones', async () => {
    const dir = project('writes-finished', '0.48.0', {
      ...answers,
      write: { spec: 'shop', task: 'dropped', item: {}, write: { note: 'agent.git is push: the pull request is yours' } },
    });
    await source.connect(dir);
    expect(await source.tasks('writes-finished')).toMatchObject({ finishedCount: 2 });
    expect(await source.finished('writes-finished')).toMatchObject({
      tasks: [
        { id: 'dropped', status: 'abandoned', offers: ['archive', 'drop-item'] },
        { id: 'put-away', status: 'archived', offers: ['unarchive'] },
      ],
      revision: 7,
    });
    expect(await source.act('writes-finished', 'dropped', 'drop-item', null, 7)).toEqual({
      state: 'written',
      note: 'agent.git is push: the pull request is yours',
    });
    expect(await source.act('writes-finished', 'put-away', 'archive', null, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.act('writes-finished', 'put-away', 'unarchive', null, 7)).toMatchObject({ state: 'written' });
    expect(writes(dir)).toEqual(['spec drop dropped --revision 7 --json', 'task unarchive put-away --revision 7 --json']);
  });

  it('adds a dependency on a live task or an open epic, and takes back only one of its own', async () => {
    const dir = project('writes-depends', '0.48.0', answers);
    await source.connect(dir);
    expect(await source.depend('writes-depends', 'plain', 'task:gated', 'Needs the gate', 7)).toEqual({ state: 'written' });
    expect(await source.depend('writes-depends', 'plain', 'epic:shop', 'Needs the cart', 7)).toEqual({ state: 'written' });
    expect(await source.undepend('writes-depends', 'gated', 'task:plain', 7)).toEqual({ state: 'written' });
    for (const refused of [
      source.depend('writes-depends', 'plain', 'task:gone', 'r', 7),
      source.depend('writes-depends', 'plain', 'epic:nothing', 'r', 7),
      source.depend('writes-depends', 'gone', 'task:plain', 'r', 7),
      source.undepend('writes-depends', 'gated', 'task:other', 7),
      source.undepend('writes-depends', 'plain', 'task:gated', 7),
    ]) {
      expect(await refused).toEqual({ state: 'refused', code: 'not-found' });
    }
    expect(writes(dir)).toEqual([
      'queue depend task:plain --on task:gated --reason Needs the gate --revision 7 --json',
      'queue depend task:plain --on epic:shop --reason Needs the cart --revision 7 --json',
      'queue undepend task:gated --on task:plain --revision 7 --json',
    ]);
  });
});

describe('localSource, a person merging from the card', () => {
  const source = localSource(join(root, 'merge-writes-config'));
  const offered = (task: string, ...ids: string[]) => ids.map((id) => ({ id, command: `jig ${id} ${task}`, offered: true, reason: null }));
  const pr = { url: 'https://github.com/o/r/pull/12', state: 'open', ci: 'green', fetched_at: '2026-11-19T16:00:00Z' };
  const rows = [
    task('ship-it', 'ready', false, { knowledge_consolidated: true, pull_request: pr, actions: offered('ship-it', 'merge', 'pr-status') }),
    task('red', 'ready', false, { pull_request: { ...pr, ci: 'red' }, actions: offered('red', 'pr-status') }),
    task('shipping', 'ready', false, {
      pull_request: pr,
      shipping: { since: '2026-11-19T16:00:00Z' },
      actions: offered('shipping', 'pr-status'),
    }),
    // Jig lists the row on a task with no pull request, not offered: a task's details keep only what it offers.
    task('no-pr', 'ready', false, {
      actions: [{ id: 'pr-status', command: 'jig task pr-status no-pr', offered: false, reason: 'no pull request' }],
    }),
  ];
  const item = (id: string, actions: unknown[]) => ({
    kind: 'pull-request-waiting',
    subject: { type: 'task', id },
    tasks: [id],
    title: 'A pull request is waiting for review',
    detail: null,
    todo: `Merge it: jig task merge-pr ${id} --by human`,
    url: pr.url,
    pull_request: { branch: `task/${id}`, base: 'main', ...pr, mergeable: 'mergeable', review: null },
    actions,
  });
  const answers = (more: Record<string, unknown> = {}) => ({
    tasks: { tasks: rows, hidden: 0, housekeeping: null },
    status: { attention: [item('ship-it', offered('ship-it', 'merge', 'pr-status'))], housekeeping: null },
    settings: {
      keys: [
        {
          key: 'agent.git',
          value: 'pr',
          set: true,
          source: 'local',
          scope: 'project',
          kind: 'enum',
          allowed: null,
          default: 'none',
          description: 'x',
          secret: false,
        },
      ],
    },
    ...more,
  });
  const writes = (dir: string) => calls(dir).filter((c) => /^task (merge-pr|pr-status) /.test(c));

  it('offers Merge where Jig offers it, Status where it cannot merge, and no close beside a merge', async () => {
    const dir = project('merge-offers', '0.48.0', answers());
    await source.connect(dir);
    const shown = await source.tasks('merge-offers');
    const flags = shown?.state === 'ready' ? shown.tasks.map((t) => [t.id, t.mergeable, t.statusable, t.closable]) : [];
    expect(flags).toEqual([
      ['ship-it', true, false, false],
      ['red', false, true, false],
      ['shipping', false, true, false],
      ['no-pr', false, false, false],
    ]);
  });

  it("says on the project which tasks the agent's ship merges itself, and the person's agent.git while an item needs it", async () => {
    const dir = project('merge-project', '0.48.0', answers());
    await source.connect(dir);
    expect(await source.project('merge-project')).toMatchObject({ state: 'ready', shipping: ['shipping'], agentGit: 'pr' });
    expect(calls(dir)).toContain('config keys --json');
    // No item about a task's pull request: nothing to word, and no settings read.
    const quiet = project('merge-project-quiet', '0.48.0', answers({ status: { attention: [], housekeeping: null } }));
    await source.connect(quiet);
    expect(await source.project('merge-project-quiet')).toMatchObject({ state: 'ready', agentGit: null });
    expect(calls(quiet)).not.toContain('config keys --json');
  });

  it('merges against the revision of the read, answering what Jig did', async () => {
    const dir = project(
      'merge-write',
      '0.48.0',
      answers({
        write: {
          task: {},
          merge: { pull_request: pr.url, outcome: 'merged', closed: false, close_blocked: 'knowledge-not-recorded' },
        },
      }),
    );
    await source.connect(dir);
    expect(await source.merge('merge-write', 'ship-it', 7)).toEqual({
      state: 'written',
      merged: { pullRequest: pr.url, outcome: 'merged', closed: false, closeBlocked: 'knowledge-not-recorded' },
    });
    expect(writes(dir)).toEqual(['task merge-pr ship-it --by human --revision 7 --json']);
  });

  it('refuses a merge Jig does not offer on the card, without running Jig, and carries its refusal', async () => {
    const dir = project('merge-unoffered', '0.48.0', answers({ write: 'ci-pending' }));
    await source.connect(dir);
    expect(await source.merge('merge-unoffered', 'red', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.merge('merge-unoffered', '--admin', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual([]);
    expect(await source.merge('merge-unoffered', 'ship-it', 7)).toEqual({ state: 'refused', code: 'ci-pending', reasons: ['refused'] });
  });

  it('reads where a pull request stands only for a task Jig offers it on, and carries why the forge was not asked', async () => {
    const status = {
      task_id: 'red',
      pull_request: { url: pr.url, state: 'open', draft: false, base: 'main', head: 'abc', mergeable: 'clean' },
      checks: { state: 'red', list: [] },
      review: { state: 'none', waiting_for: [] },
      protection: { merge_state: null, required_approvals: null, required_checks: null },
      blockers: ['ci-red'],
    };
    const dir = project('merge-status', '0.48.0', answers({ prStatus: status }));
    await source.connect(dir);
    expect(await source.prStatus('merge-status', 'red')).toMatchObject({ state: 'ready', checks: { state: 'red' }, blockers: ['ci-red'] });
    expect(await source.prStatus('merge-status', 'nobody')).toEqual({ state: 'refused', code: 'not-found', reasons: [] });
    expect(await source.prStatus('merge-status', 'no-pr')).toEqual({ state: 'refused', code: 'not-found', reasons: [] });
    expect(writes(dir)).toEqual(['task pr-status red --json']);
    const unasked = project('merge-status-forge', '0.48.0', answers({ prStatus: 'forge-unavailable' }));
    await source.connect(unasked);
    expect(await source.prStatus('merge-status-forge', 'red')).toEqual({
      state: 'refused',
      code: 'forge-unavailable',
      reasons: ['refused'],
    });
  });
});

describe('localSource, a person on the staging flow', () => {
  const source = localSource(join(root, 'staging-writes-config'));
  const offered = (task: string, ...ids: string[]) => ids.map((id) => ({ id, command: `jig ${id} ${task}`, offered: true, reason: null }));
  const flow = { staging: null, parked: null, promotion: null };
  const rows = [
    task('review-me', 'ready', false, {
      ...flow,
      parked: { reason: 'review', hint: 'landing', review: { state: 'approved', waiting_for: [] } },
      actions: offered('review-me', 'land', 'request-review'),
    }),
    task('tested', 'ready', false, {
      ...flow,
      staging: 'on',
      parked: { reason: 'signal', hint: null, review: null },
      actions: offered('tested', 'promote'),
    }),
    // Jig offers a review on every open pull request; the board asks only a Review card's.
    task('direct', 'ready', false, { ...flow, actions: offered('direct', 'request-review') }),
  ];
  const answers = (write: unknown) => ({
    tasks: { tasks: rows, hidden: 0, housekeeping: null },
    write,
    reviewers: {
      source: 'history',
      candidates: [
        { login: 'alice', name: 'Alice Smith', reviews: 2 },
        { login: 'bob', name: null, reviews: 1 },
      ],
    },
  });
  const writes = (dir: string) => calls(dir).filter((c) => /^(task (land|promote|request-review)|pr reviewers) /.test(c));

  it("offers on a card what Jig offers there, a review only on Review's", async () => {
    const dir = project('staging-offers', '0.48.0', answers({}));
    await source.connect(dir);
    const shown = await source.tasks('staging-offers');
    const flags = shown?.state === 'ready' ? shown.tasks.map((t) => [t.id, t.landable, t.reviewRequestable, t.promotable]) : [];
    expect(flags).toEqual([
      ['review-me', true, true, false],
      ['tested', false, false, true],
      ['direct', false, false, false],
    ]);
  });

  it('lands and prepares for prod against the revision of the read, answering what Jig did', async () => {
    const landing = project(
      'staging-land',
      '0.48.0',
      answers({
        task: {},
        land: { outcome: 'landed', pull_request: 'https://github.com/o/r/pull/7', staging: 'staging', without_review: 'person' },
      }),
    );
    await source.connect(landing);
    expect(await source.landOnStaging('staging-land', 'review-me', true, 7)).toEqual({
      state: 'written',
      landed: { outcome: 'landed', pullRequest: 'https://github.com/o/r/pull/7', withoutReview: 'person' },
    });
    expect(writes(landing)).toEqual(['task land review-me --by human --without-review --revision 7 --json']);
    const promoting = project(
      'staging-promote',
      '0.48.0',
      answers({
        task: {},
        promote: {
          pull_request: 'https://github.com/o/r/pull/9',
          already_open: false,
          pushed: true,
          tested_commit: 'abc',
          in_base: false,
          merge: { outcome: 'auto-merge-on', reason: 'git.promote_merge: auto' },
        },
      }),
    );
    await source.connect(promoting);
    expect(await source.promote('staging-promote', 'tested', 7)).toEqual({
      state: 'written',
      promoted: {
        pullRequest: 'https://github.com/o/r/pull/9',
        inBase: false,
        merge: { outcome: 'auto-merge-on', reason: 'git.promote_merge: auto' },
      },
    });
    expect(writes(promoting)).toEqual(['task promote tested --by human --revision 7 --json']);
  });

  it('refuses a landing or a promotion Jig does not offer on the card, without running Jig', async () => {
    const dir = project('staging-unoffered', '0.48.0', answers({}));
    await source.connect(dir);
    expect(await source.landOnStaging('staging-unoffered', 'tested', false, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.promote('staging-unoffered', 'review-me', 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.landOnStaging('staging-unoffered', '--all', false, 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual([]);
  });

  it("carries Jig's refusal of a landing with its words", async () => {
    const dir = project('staging-not-approved', '0.48.0', answers('not-approved'));
    await source.connect(dir);
    expect(await source.landOnStaging('staging-not-approved', 'review-me', false, 7)).toEqual({
      state: 'refused',
      code: 'not-approved',
      reasons: ['refused'],
    });
  });

  it('asks a review only of logins the last read of the reviewers offered, on a Review card', async () => {
    const dir = project(
      'staging-review',
      '0.48.0',
      answers({ task: {}, review_request: { pull_request: 'u', requested: ['alice'], author_left_out: false } }),
    );
    await source.connect(dir);
    // Nobody offered yet: no read of the reviewers.
    expect(await source.requestReview('staging-review', 'review-me', ['alice'], 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(await source.reviewers('staging-review')).toEqual({
      state: 'ready',
      source: 'history',
      candidates: [
        { login: 'alice', name: 'Alice Smith', reviews: 2 },
        { login: 'bob', name: null, reviews: 1 },
      ],
    });
    expect(await source.requestReview('staging-review', 'review-me', ['alice'], 7)).toEqual({ state: 'written', requested: ['alice'] });
    expect(await source.requestReview('staging-review', 'review-me', ['alice', 'mallory'], 7)).toEqual({
      state: 'refused',
      code: 'not-found',
    });
    expect(await source.requestReview('staging-review', 'direct', ['alice'], 7)).toEqual({ state: 'refused', code: 'not-found' });
    expect(writes(dir)).toEqual(['pr reviewers --json', 'task request-review review-me --reviewer alice --by human --revision 7 --json']);
  });

  it("answers a forge Jig could not ask with Jig's why", async () => {
    const dir = project('staging-no-forge', '0.48.0', { ...answers({}), reviewers: 'forge-unavailable' });
    await source.connect(dir);
    expect(await source.reviewers('staging-no-forge')).toEqual({ state: 'refused', code: 'forge-unavailable', reasons: ['refused'] });
    expect(await source.reviewers('nobody')).toBeUndefined();
  });
});

describe('localSource, keeping pull request facts current', () => {
  const open = { pull_request: { url: 'https://github.com/o/r/pull/1', state: 'open', ci: null, fetched_at: null } };
  const merged = { pull_request: { url: 'https://github.com/o/r/pull/1', state: 'merged', ci: null, fetched_at: null } };
  /** `until`, failing when the wait ran out. */
  async function reached(done: () => boolean, ms?: number): Promise<void> {
    await until(done, ms);
    expect(done()).toBe(true);
  }
  const forged = (dir: string) =>
    (existsSync(join(dir, 'calls.log')) ? calls(dir) : []).filter((c) => c === 'refresh --forge --json').length;
  const withTasks = (tasks: unknown[]) => ({ tasks, hidden: 0, housekeeping: null });
  const liveOf = async (source: ReturnType<typeof localSource>, id: string) =>
    (await source.workspace()).find((p) => p.id === id && p.state === 'ready');

  /** Follows one project for `ms` after its first read; how many times the forge was asked meanwhile. */
  async function askedWhileFollowing(name: string, version: string, tasks: unknown[], ms = 900, following = true): Promise<number> {
    const dir = project(name, version, { tasks: withTasks(tasks) });
    const config = join(root, `${name}-config`);
    await addProject(config, dir);
    const source = localSource(config, { forgeEveryMs: 200 });
    const stop = following ? source.subscribe(() => undefined) : () => undefined;
    await source.workspace();
    await delay(ms);
    stop();
    return forged(dir);
  }

  it('asks the forge for a followed project with a pull request that is open, again and again', async () => {
    const dir = project('forge-open', '1.1.0', { tasks: withTasks([task('a', 'active', false, open)]) });
    const config = join(root, 'forge-open-config');
    await addProject(config, dir);
    const source = localSource(config, { forgeEveryMs: 200 });
    const stop = source.subscribe(() => undefined);
    await source.workspace();
    await reached(() => forged(dir) >= 2);
    stop();
  });

  it('asks as well for a pull request the cache has no state for yet, and for a task being shipped', async () => {
    const unknown = { pull_request: { url: 'https://github.com/o/r/pull/1', state: null, ci: null, fetched_at: null } };
    expect(await askedWhileFollowing('forge-unknown', '1.1.0', [task('a', 'active', false, unknown)])).toBeGreaterThan(0);
    const shipping = task('a', 'active', false, { shipping: { since: '2026-12-16T10:00:00Z' } });
    expect(await askedWhileFollowing('forge-shipping', '1.1.0', [shipping])).toBeGreaterThan(0);
  });

  it('does not ask without a pull request that can still change', async () => {
    expect(await askedWhileFollowing('forge-none', '1.1.0', [task('a', 'active')])).toBe(0);
    expect(await askedWhileFollowing('forge-merged', '1.1.0', [task('a', 'active', false, merged)])).toBe(0);
  });

  it('does not ask a Jig that cannot refresh the forge', async () => {
    expect(await askedWhileFollowing('forge-old', '1.0.0', [task('a', 'active', false, open)])).toBe(0);
  });

  it('does not ask while nobody follows', async () => {
    expect(await askedWhileFollowing('forge-unfollowed', '1.1.0', [task('a', 'active', false, open)], 900, false)).toBe(0);
  });

  it('asks nothing once following stops', async () => {
    const dir = project('forge-stopped', '1.1.0', { tasks: withTasks([task('a', 'active', false, open)]) });
    const config = join(root, 'forge-stopped-config');
    await addProject(config, dir);
    const source = localSource(config, { forgeEveryMs: 200 });
    const stop = source.subscribe(() => undefined);
    await source.workspace();
    await reached(() => forged(dir) > 0);
    stop();
    await delay(300); // a round under way may end
    const after = forged(dir);
    await delay(700);
    expect(forged(dir)).toBe(after);
  });

  it('asks a project reopened within the interval once the interval since its last ask has passed, and not before', async () => {
    const dir = project('forge-reopened', '1.1.0', { tasks: withTasks([task('a', 'active', false, open)]) });
    const config = join(root, 'forge-reopened-config');
    await addProject(config, dir);
    // The tick is far shorter than the interval, so only the last ask's age holds a round back, not the timer's phase.
    const source = localSource(config, { forgeEveryMs: 2_000, forgeTickMs: 100 });
    let stop = source.subscribe(() => undefined);
    await source.workspace();
    await reached(() => forged(dir) === 1, 3_000);
    const asked = Date.now();
    await delay(1_500 - (Date.now() - asked));
    stop();
    stop = source.subscribe(() => undefined); // a reload, 1.5 s after the ask
    await source.workspace();
    await delay(1_850 - (Date.now() - asked));
    expect(forged(dir)).toBe(1); // asked less than an interval ago
    // Due at 2 s after the ask; a timer restarted by the reload would not ask before 3.5 s.
    await reached(() => forged(dir) === 2, 2_600 - (Date.now() - asked));
    stop();
  }, 15_000);

  it('calls the facts live only once the forge has written them, and again not live when it has stopped answering', async () => {
    const dir = project('forge-live', '1.1.0', { tasks: withTasks([task('a', 'active', false, open)]) });
    const config = join(root, 'forge-live-config');
    await addProject(config, dir);
    const source = localSource(config, { forgeEveryMs: 300 });
    const stop = source.subscribe(() => undefined);
    expect(await liveOf(source, 'forge-live')).toMatchObject({ forgeLive: false }); // supported, not asked yet
    await reached(() => forged(dir) > 0);
    for (
      let n = 0;
      n < 40 &&
      (await liveOf(source, 'forge-live'))?.state === 'ready' &&
      !((await liveOf(source, 'forge-live')) as { forgeLive: boolean }).forgeLive;
      n++
    )
      await delay(50);
    expect(await liveOf(source, 'forge-live')).toMatchObject({ forgeLive: true });
    stop();

    const mute = project('forge-mute', '1.1.0', { tasks: withTasks([task('a', 'active', false, open)]), forge: 'unavailable' });
    const quiet = join(root, 'forge-mute-config');
    await addProject(quiet, mute);
    const second = localSource(quiet, { forgeEveryMs: 300 });
    const stopped = second.subscribe(() => undefined);
    await second.workspace();
    await reached(() => forged(mute) > 1);
    expect(await liveOf(second, 'forge-mute')).toMatchObject({ forgeLive: false });
    stopped();
  });

  it('is waited for by an upgrade of the project: the upgrade starts once the ask has ended', async () => {
    const item = {
      kind: 'upgrade-available',
      subject: { type: 'project', id: null },
      tasks: [],
      title: 'Jig in this project is older than on this machine',
      detail: 'this project runs 1.1.0; this machine has 1.2.0',
      todo: 'jig upgrade',
      url: null,
      versions: { from: '1.1.0', to: '1.2.0' },
    };
    const planned = {
      mode: 'copy',
      dry_run: false,
      from: '1.1.0',
      to: '1.2.0',
      outcome: 'upgraded',
      files: { placed: 3, kept: 100, removed: 0, conflicts: 0 },
      git: null,
      manual_steps: [],
      would_stop: [],
    };
    const dir = project('forge-upgrade', '1.1.0', {
      tasks: withTasks([task('a', 'active', false, open)]),
      status: { attention: [item], housekeeping: null },
      upgrade: planned,
    });
    writeFileSync(join(dir, 'hold-forge'), '');
    const config = join(root, 'forge-upgrade-config');
    await addProject(config, dir);
    const source = localSource(config, { forgeEveryMs: 200 });
    const stop = source.subscribe(() => undefined);
    await source.workspace();
    await reached(() => forged(dir) > 0); // the ask is under way, held
    expect(await source.upgrade('forge-upgrade')).toEqual({ state: 'started' });
    await delay(500);
    expect(calls(dir)).not.toContain('upgrade --json');
    rmSync(join(dir, 'hold-forge'));
    writeFileSync(join(dir, 'go'), '');
    await reached(() => calls(dir).includes('upgrade --json'));
    stop();
  });

  describe('deciding whether the forge is worth asking', () => {
    const view = (more: Record<string, unknown> = {}) => ({ state: 'ready', jigVersion: '1.1.0', shipping: [], ...more });
    const tasks = (...cards: unknown[]) => ({ state: 'ready', tasks: cards });
    const card = (more: Record<string, unknown>) => ({ pullRequest: null, promotion: null, ...more });
    const wanted = (v: unknown, t: unknown, upgrading = false) => forgeFactsWanted({ view: v, tasks: t } as never, upgrading);

    it('wants it for a task whose pull request or promotion is not known over', () => {
      expect(wanted(view(), tasks(card({ pullRequest: { state: 'open' } })))).toBe(true);
      expect(wanted(view(), tasks(card({ pullRequest: { state: null } })))).toBe(true);
      expect(wanted(view(), tasks(card({ promotion: { state: 'open' } })))).toBe(true);
      expect(wanted(view({ shipping: ['a'] }), tasks(card({})))).toBe(true);
    });

    it('does not want it when every pull request is over, or there is none', () => {
      expect(wanted(view(), tasks())).toBe(false);
      expect(wanted(view(), tasks(card({})))).toBe(false);
      expect(wanted(view(), tasks(card({ pullRequest: { state: 'merged' }, promotion: { state: 'closed' } })))).toBe(false);
    });

    it('does not want it from an older Jig, an unread project, or during an upgrade', () => {
      const open = tasks(card({ pullRequest: { state: 'open' } }));
      expect(wanted(view({ jigVersion: '1.0.9' }), open)).toBe(false);
      expect(wanted({ state: 'unreadable' }, { state: 'unreadable' })).toBe(false);
      expect(wanted(view(), open, true)).toBe(false);
    });
  });
});

describe("localSource, the tasks Jig's journal keeps", () => {
  const config = join(root, 'past-config');
  const source = localSource(config, { quietMs: 30, maxWaitMs: 200 });
  const day = (from: Date, add = 0) => {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + add);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const today = day(new Date());
  const past = (id: string, more: Record<string, unknown> = {}) => ({
    task: id,
    live: false,
    class: 'T1',
    status: 'consolidated',
    created: '2026-01-01',
    closed: '2026-01-02',
    pr_url: null,
    ...more,
  });
  const ttl = {
    keys: [
      {
        key: 'housekeeping.trash_ttl',
        value: '7d',
        set: false,
        source: 'default',
        scope: 'local',
        kind: 'duration',
        allowed: null,
        default: '7d',
        description: 'How long trashed workspaces are kept.',
        secret: false,
      },
    ],
  };
  const listed = (ranAt: string | null, tasks = [task('a', 'active'), task('zed', 'consolidated')]) => ({
    tasks,
    hidden: 0,
    housekeeping: ranAt === null ? null : { ran_at: ranAt, forge: null },
  });
  // `old` is on the board again and `held` still has its workspace; `zed`, kept by Jig, is the journal's `live` one.
  const journal = { tasks: [past('gone'), past('old'), past('zed', { live: true }), past('held', { live: true })] };
  const metrics = (dir: string) => calls(dir).filter((c) => c === 'metrics --json').length;
  const count = async (id: string) => {
    const read = await source.tasks(id);
    return read?.state === 'ready' ? read.finishedCount : read?.state;
  };
  /** Waits for the background read to have landed in the project's count. */
  const counted = async (id: string, n: number) => {
    for (let waited = 0; (await count(id)) !== n && waited < 4_000; waited += 25) await delay(25);
    expect(await count(id)).toBe(n);
  };
  const rewrite = (dir: string, file: string, data: unknown) => writeFileSync(join(dir, file), envelope(data));

  it('lists them with those Jig keeps, each once, the workspace winning, with no write offered', async () => {
    const dir = project('past-list', '1.1.0', {
      tasks: listed(null),
      settings: ttl,
      past: {
        tasks: [
          past('gone', { closed: today, pr_url: 'https://github.com/o/r/pull/4' }),
          past('old', { class: null, status: 'abandoned', created: null }),
          past('zed'),
          past('held', { live: true }),
        ],
      },
    });
    await source.connect(dir);
    const read = await source.finished('past-list');
    expect(read).toEqual({
      state: 'ready',
      older: 'listed',
      revision: 7,
      tasks: [
        {
          id: 'gone',
          status: 'consolidated',
          class: 'T1',
          createdAt: '2026-01-01',
          goal: null,
          updatedAt: today,
          pullRequest: { url: 'https://github.com/o/r/pull/4', state: null },
          offers: [],
          gone: { trash: { day: day(new Date(), 7), over: false } },
        },
        {
          id: 'old',
          status: 'abandoned',
          class: null,
          createdAt: null,
          goal: null,
          updatedAt: '2026-01-02',
          pullRequest: null,
          offers: [],
          gone: { trash: { day: '2026-01-09', over: true } },
        },
        {
          id: 'zed',
          status: 'consolidated',
          class: 'T2',
          createdAt: '2026-10-17',
          goal: 'Goal of zed',
          updatedAt: '2026-10-17',
          pullRequest: null,
          offers: [],
          gone: null,
        },
      ],
    });
    for (const write of ['archive', 'unarchive', 'drop-item'] as const) {
      expect(await source.act('past-list', 'gone', write, null, 7)).toEqual({ state: 'refused', code: 'not-found' });
    }
    expect(calls(dir).filter((c) => /^(task (archive|unarchive)|spec drop) /.test(c))).toEqual([]);
  });

  it('names no day of the trash when Jig will not say how long it keeps it', async () => {
    const dir = project('past-ttl', '1.1.0', { past: { tasks: [past('gone', { closed: today })] }, settings: 'not json' });
    await source.connect(dir);
    expect(await source.finished('past-ttl')).toMatchObject({ older: 'listed', tasks: [{ gone: { trash: null } }] });
  });

  it('counts them beside those Jig keeps, each once, without making the board wait', async () => {
    const dir = project('past-count', '1.1.0', {
      tasks: listed('r1', [task('a', 'active'), task('old', 'active'), task('zed', 'consolidated')]),
      past: journal,
    });
    writeFileSync(join(dir, 'hold-metrics'), '');
    await source.connect(dir);
    // The board and the workspace answer while Jig still reads its journal.
    expect(await count('past-count')).toBe(1);
    expect(await source.project('past-count')).toMatchObject({ state: 'ready' });
    const changes: Change[] = [];
    const stop = source.subscribe((change) => changes.push(change));
    await until(() => metrics(dir) > 0);
    expect(await count('past-count')).toBe(1);
    changes.length = 0;
    rmSync(join(dir, 'hold-metrics'));
    // `zed`, which Jig keeps, and `gone`: not `old`, on the board again, nor the ones that still have a workspace.
    await counted('past-count', 2);
    await until(() => changes.some((c) => c.id === 'past-count'));
    expect(changes).toContainEqual({ id: 'past-count', revision: 7 });
    stop();
  });

  it("reads the journal once for each of housekeeping's runs, and again when a workspace goes", async () => {
    const dir = project('past-once', '1.1.0', { tasks: listed('r1'), past: { tasks: [past('gone')] } });
    await source.connect(dir);
    await counted('past-once', 2);
    await source.readAgain('past-once');
    await source.readAgain('past-once');
    rewrite(dir, 'metrics.json', { tasks: [past('gone'), past('more')] });
    rewrite(dir, 'tasks.json', lists(listed('r2')).live);
    await source.readAgain('past-once');
    await counted('past-once', 3);
    expect(metrics(dir)).toBe(2);
    // The same run, one workspace fewer: housekeeping writes its time before it moves them.
    rewrite(dir, 'metrics.json', { tasks: [past('gone'), past('more'), past('zed')] });
    rewrite(dir, 'tasks.json', lists(listed('r2', [task('a', 'active')])).live);
    await source.readAgain('past-once');
    for (let waited = 0; metrics(dir) < 3 && waited < 4_000; waited += 25) await delay(25);
    await counted('past-once', 3);
    expect(metrics(dir)).toBe(3);
  });

  it.each([
    ['refused', 'failed'],
    ['of another shape', { tasks: 'none' }],
  ])('keeps the list and the count as they were over a journal read %s, and asks again at the next read', async (name, answered) => {
    const id = `past-${name.replaceAll(' ', '-')}`;
    const dir = project(id, '1.1.0', { tasks: listed('r1'), past: answered });
    await source.connect(dir);
    expect(await source.finished(id)).toMatchObject({ state: 'ready', older: 'unread', tasks: [{ id: 'zed' }] });
    expect(await count(id)).toBe(1);
    expect(await source.project(id)).toMatchObject({ state: 'ready' });
    const before = metrics(dir);
    rewrite(dir, 'metrics.json', { tasks: [past('gone')] });
    for (let waited = 0; (await count(id)) !== 2 && waited < 4_000; waited += 100) {
      await source.readAgain(id);
      await delay(100);
    }
    expect(await count(id)).toBe(2);
    expect(metrics(dir)).toBeGreaterThan(before);
  });

  it('keeps the ids it read over a later journal read that fails', async () => {
    const dir = project('past-keeps', '1.1.0', { tasks: listed('r1'), past: { tasks: [past('gone')] } });
    await source.connect(dir);
    await counted('past-keeps', 2);
    writeFileSync(join(dir, 'metrics.json'), 'torn');
    rewrite(dir, 'tasks.json', lists(listed('r2')).live);
    await source.readAgain('past-keeps');
    for (let waited = 0; metrics(dir) < 2 && waited < 4_000; waited += 25) await delay(25);
    expect(await count('past-keeps')).toBe(2);
  });

  it('runs no `metrics` in a project whose Jig has no journal, and lists it as before', async () => {
    const dir = project('past-older', '1.0.0', { tasks: listed('r1'), past: { tasks: [past('gone')] } });
    await source.connect(dir);
    expect(await source.finished('past-older')).toMatchObject({ state: 'ready', older: 'none', tasks: [{ id: 'zed' }] });
    await source.readAgain('past-older');
    expect(await count('past-older')).toBe(1);
    expect(metrics(dir)).toBe(0);
  });

  it('forgets a project disconnected while its journal is read', async () => {
    const dir = project('past-gone', '1.1.0', { tasks: listed('r1'), past: { tasks: [past('gone')] } });
    writeFileSync(join(dir, 'hold-metrics'), '');
    await source.connect(dir);
    const changes: Change[] = [];
    const stop = source.subscribe((change) => changes.push(change));
    await source.tasks('past-gone');
    await until(() => metrics(dir) > 0);
    expect(metrics(dir)).toBe(1);
    await source.disconnect('past-gone');
    changes.length = 0;
    rmSync(join(dir, 'hold-metrics'));
    await until(() => existsSync(join(dir, 'metrics-done')));
    expect(existsSync(join(dir, 'metrics-done'))).toBe(true);
    // Nothing is left to wait for: a moment for the answer to be taken in, so a signal from it would be heard.
    await delay(300);
    expect(changes.filter((c) => c.id === 'past-gone')).toEqual([]);
    stop();
  });

  describe('while the project upgrades', () => {
    const item = {
      kind: 'upgrade-available',
      subject: { type: 'project', id: 'x' },
      tasks: [],
      title: 'Jig can be upgraded',
      detail: null,
      todo: 'jig upgrade',
      url: null,
      versions: { from: '1.1.0', to: '1.4.0' },
    };
    const behind = (id: string) =>
      project(id, '1.1.0', {
        status: { attention: [item], housekeeping: null },
        tasks: listed('r1'),
        past: { tasks: [past('gone')] },
        upgrade: 'torn',
      });
    const upgrades = (dir: string) => calls(dir).filter((c) => c === 'upgrade --json').length;
    const done = async (id: string) => {
      for (let waited = 0; waited < 4_000; waited += 25) {
        const run = await source.project(id);
        if (run && 'upgrade' in run && run.upgrade?.state !== 'running') return;
        await delay(25);
      }
    };

    it('starts the upgrade only once a journal read under way has ended', async () => {
      const dir = behind('past-upgrade-after');
      writeFileSync(join(dir, 'hold-metrics'), '');
      await source.connect(dir);
      await source.tasks('past-upgrade-after');
      await until(() => metrics(dir) > 0);
      expect(await source.upgrade('past-upgrade-after')).toEqual({ state: 'started' });
      await delay(300);
      expect(upgrades(dir)).toBe(0);
      rmSync(join(dir, 'hold-metrics'));
      await until(() => upgrades(dir) > 0);
      expect(upgrades(dir)).toBe(1);
      writeFileSync(join(dir, 'go'), '');
      await done('past-upgrade-after');
    });

    it('starts no journal read after a read that was under way when the upgrade started', async () => {
      const dir = behind('past-upgrade-during');
      await source.connect(dir);
      const stop = source.subscribe(() => undefined);
      await counted('past-upgrade-during', 2);
      writeFileSync(join(dir, 'hold-list'), '');
      rewrite(dir, 'tasks.json', lists(listed('r2')).live);
      const lists2 = () => calls(dir).filter((c) => c === 'task list --json').length;
      const before = lists2();
      writeFileSync(join(dir, '.ai', 'state'), 'changed');
      await until(() => lists2() > before);
      expect(await source.upgrade('past-upgrade-during')).toEqual({ state: 'started' });
      rmSync(join(dir, 'hold-list'));
      await until(() => upgrades(dir) > 0);
      // Jig is replacing its own scripts: nothing but the upgrade runs until it ends.
      await delay(300);
      expect(metrics(dir)).toBe(1);
      writeFileSync(join(dir, 'go'), '');
      await done('past-upgrade-during');
      stop();
    });
  });
});
