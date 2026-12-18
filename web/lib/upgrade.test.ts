import { describe, expect, it } from 'vitest';
import type { Attention, Machine, Project } from '../api';
import {
  agentRequest,
  heldLine,
  jigNewer,
  jigReadKey,
  landedLine,
  machineBusy,
  machineLine,
  mergeWaitOf,
  needsUpgrade,
  older,
  releaseOf,
  upgradeAllPlan,
  upgradeAllProgress,
  upgradeLine,
  upgradeMark,
  upgradeOf,
  upgradeResult,
  upgradeStep,
  upgradingNow,
  type UpgradeRun,
} from './upgrade';

const item = (kind: string, versions: Attention['versions'] = null): Attention => ({
  kind,
  subject: { type: 'project', id: null },
  tasks: [],
  title: 't',
  detail: null,
  todo: 'jig upgrade',
  url: null,
  versions,
});

const ready = (id: string, attention: Attention[] = []): Project => ({
  id,
  state: 'ready',
  jigVersion: '0.34.0',
  counts: { active: 0, paused: 0, ready: 0 },
  attention,
  housekeepingStale: false,
  forgeLive: false,
  origin: null,
  stagingFlow: false,
  closable: [],
  shipping: [],
  agentGit: null,
  revision: 0,
  upgrade: null,
});

const behind = ready('behind', [item('gate-waiting'), item('upgrade-available', { from: '0.34.0', to: '0.35.0' })]);
const current = ready('current', [item('release-available')]);
const old: Project = { id: 'old', state: 'unsupported', jigVersion: '0.30.0', minimum: '0.48.0', upgrade: null };

describe('upgradeOf', () => {
  it("reads both versions from Jig's upgrade item", () => {
    expect(upgradeOf(behind)).toEqual({ from: '0.34.0', to: '0.35.0' });
  });

  it('finds none without the item, or where the project cannot be read', () => {
    expect(upgradeOf(current)).toBeUndefined();
    expect(upgradeOf(old)).toBeUndefined();
  });
});

describe('upgradeMark', () => {
  it("marks a project behind with its Jig and the machine's", () => {
    expect(upgradeMark(behind)).toBe('0.34.0 → 0.35.0 on this machine');
  });

  it('marks none that is not behind, or cannot be read', () => {
    expect(upgradeMark(current)).toBeUndefined();
    expect(upgradeMark(old)).toBeUndefined();
  });
});

describe('upgradeLine', () => {
  const behindToo = ready('behind-too', [item('upgrade-available', { from: '0.31.0', to: '0.35.0' })]);

  it.each([
    ['nothing when no project is behind', [current, old], undefined],
    ['one project', [behind, current], '1 project runs an older Jig than this machine: run jig upgrade in it.'],
    [
      'several, not one that cannot be read',
      [behind, behindToo, old],
      '2 projects run an older Jig than this machine: run jig upgrade in each.',
    ],
  ])('says %s', (_, projects, line) => {
    expect(upgradeLine(projects)).toBe(line);
  });
});

type Done = Extract<UpgradeRun, { state: 'done' }>;
const git = {
  level: 'pr',
  branch: 'jig/upgrade-0.35.0',
  commit: 'abc',
  pushed: true,
  pullRequest: 'https://github.com/o/r/pull/3',
  merged: false,
};
const done = (outcome: string, more: Partial<Done['upgrade']> = {}): Done => ({
  state: 'done',
  at: '2026-10-27T08:00:00Z',
  upgrade: { mode: 'copy', from: '0.34.0', to: '0.35.0', outcome, git: null, manualSteps: [], wouldStop: [], ...more },
});

describe('upgradeResult', () => {
  it.each([
    ['merged', done('upgraded', { git: { ...git, merged: true } }), 'Upgraded to 0.35.0 and merged.', 'good', git.pullRequest],
    [
      'with a pull request',
      done('upgraded', { git }),
      'Upgraded to 0.35.0 on branch jig/upgrade-0.35.0: its pull request waits for review.',
      'attention',
      git.pullRequest,
    ],
    [
      'pushed',
      done('upgraded', { git: { ...git, pullRequest: null } }),
      'Upgraded to 0.35.0 and pushed branch jig/upgrade-0.35.0; open a pull request from it.',
      'attention',
      null,
    ],
    [
      'committed on one branch',
      done('upgraded', { git: { ...git, branch: null, pushed: false, pullRequest: null } }),
      "Upgraded to 0.35.0, committed on the project's branch in the project; push it when you are ready.",
      'attention',
      null,
    ],
    [
      'staged',
      done('staged', { git: { ...git, commit: null, pushed: false, pullRequest: null } }),
      "Staged the upgrade to 0.35.0 on branch jig/upgrade-0.35.0, and the project's main checkout is left on it. Commit it there: git commit -F .ai/runtime/upgrade/message",
      'attention',
      null,
    ],
    ['with nothing to do', done('nothing-to-do'), 'Nothing to upgrade: the project already has 0.35.0.', 'quiet', null],
    [
      'incomplete',
      done('incomplete'),
      "Jig's check after placing the files failed, so nothing was committed. Run the upgrade again.",
      'bad',
      null,
    ],
    ['linked', done('linked'), "Linked to Jig's source; nothing to commit.", 'good', null],
    ['an outcome this page does not know', done('brand-new'), 'Jig ended the upgrade: brand-new.', 'quiet', null],
  ] as const)('says what an upgrade %s came to', (_, run, text, tone, url) => {
    expect(upgradeResult(run)).toMatchObject({ text, tone, url });
  });

  it('asks for a look when a merged upgrade leaves steps by hand, and not without them', () => {
    expect(upgradeResult(done('upgraded', { git: { ...git, merged: true }, manualSteps: ['Restart your agent.'] })).tone).toBe('attention');
    expect(upgradeResult(done('upgraded', { git: { ...git, merged: true }, manualSteps: [] })).tone).toBe('good');
  });

  it('carries the steps the release asks for by hand', () => {
    expect(upgradeResult(done('upgraded', { git, manualSteps: ['Restart your agent.'] })).steps).toEqual(['Restart your agent.']);
  });

  it("gives Jig's reasons for not starting, and says where to look when it failed", () => {
    const blocked = upgradeResult({ state: 'refused', at: 'x', code: 'upgrade-blocked', reasons: ['uncommitted changes'] });
    expect(blocked).toMatchObject({
      text: 'Jig did not start the upgrade; nothing changed:',
      tone: 'attention',
      reasons: ['uncommitted changes'],
    });
    expect(upgradeResult({ state: 'refused', at: 'x', code: 'failed', reasons: [] })).toMatchObject({ tone: 'bad', reasons: [] });
  });
});

describe('agentRequest', () => {
  it('names the project', () => {
    expect(agentRequest('shop')).toBe('Upgrade Jig in shop');
  });
});

describe('releaseOf and needsUpgrade', () => {
  const released = ready('released', [{ ...item('release-available'), title: 'jig v0.38.0 is out' }]);

  it("reads Jig's line that a newer release is out", () => {
    expect(releaseOf(released)).toBe('jig v0.38.0 is out');
    expect(releaseOf(behind)).toBeUndefined();
    expect(releaseOf(old)).toBeUndefined();
  });

  it('needs an upgrade behind the machine or behind a release, not where it cannot be read', () => {
    expect(needsUpgrade(behind)).toBe(true);
    expect(needsUpgrade(released)).toBe(true);
    expect(needsUpgrade(ready('fresh'))).toBe(false);
    expect(needsUpgrade(old)).toBe(false);
  });

  it('counts a project older than the newest release another project names, whatever it says itself', () => {
    const deaf = ready('deaf');
    expect(releaseOf(deaf, '0.38.0')).toBe('jig v0.38.0 is out');
    expect(releaseOf(deaf, '0.34.0')).toBeUndefined();
    expect(releaseOf(deaf)).toBeUndefined();
    expect(needsUpgrade(deaf, '0.34.1')).toBe(true);
    expect(upgradeAllPlan([deaf, old], '0.38.0')).toEqual({ selfUpdate: true, projects: ['deaf'] });
  });

  it('plans Upgrade all: a self-update only when a release is out, and every project with an upgrade', () => {
    expect(upgradeAllPlan([behind, ready('fresh'), old])).toEqual({ selfUpdate: false, projects: ['behind'] });
    expect(upgradeAllPlan([behind, released])).toEqual({ selfUpdate: true, projects: ['behind', 'released'] });
  });
});

describe('machineLine', () => {
  const at = '2026-10-29T10:00:00Z';
  const m = (machine: Partial<Machine>): Machine => ({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false, ...machine });

  it('says nothing when nothing ran', () => {
    expect(machineLine(m({}))).toBeUndefined();
    expect(machineLine(undefined)).toBeUndefined();
    expect(machineBusy(m({}))).toBe(false);
    expect(machineBusy(undefined)).toBe(true); // not read yet
  });

  it('follows Upgrade all through the self-update and each project', () => {
    const updating = m({
      selfUpdate: { state: 'running', since: at },
      upgradeAll: { state: 'running', since: at, current: [], waiting: [], upgraded: [] },
    });
    expect(machineLine(updating)?.text).toBe('Upgrade all: updating Jig on this machine…');
    expect(machineBusy(updating)).toBe(true);
    const second = m({ upgradeAll: { state: 'running', since: at, current: ['b', 'c'], waiting: ['d', 'e'], upgraded: ['a'] } });
    expect(machineLine(second)).toEqual({
      text: 'Upgrade all: upgrading b, c; 2 waiting; 1 done…',
      tone: 'quiet',
      reasons: [],
      ended: false,
    });
    const reading = m({ upgradeAll: { state: 'running', since: at, current: [], waiting: [], upgraded: [] } });
    expect(machineLine(reading)?.text).toBe('Upgrade all: reading the projects…');
  });

  it('says what Upgrade all came to, and why it stopped', () => {
    const done = m({ upgradeAll: { state: 'done', at, upgraded: ['a', 'b'], skipped: ['c'], failed: null } });
    expect(machineLine(done)?.text).toBe('Upgrade all ran the upgrade in a, b; left c alone. Each card says what its upgrade came to.');
    expect(machineLine(done)?.ended).toBe(true);
    const stopped = m({ upgradeAll: { state: 'done', at, upgraded: [], skipped: [], failed: ['cannot reach the remote'] } });
    expect(machineLine(stopped)).toEqual({
      text: 'Upgrade all stopped: Jig could not update itself on this machine.',
      tone: 'bad',
      reasons: ['cannot reach the remote'],
      ended: true,
    });
  });

  it('says how many projects wait for the person when it ends, and points at the marks', () => {
    const done = m({ upgradeAll: { state: 'done', at, upgraded: ['a', 'b', 'c'], skipped: [], failed: null } });
    const stopped = (id: string): Project => ({ ...ready(id), upgrade: { state: 'refused', at, code: 'failed', reasons: [] } });
    expect(machineLine(done, [stopped('a'), stopped('b'), ready('c')])?.text).toBe(
      'Upgrade all ran the upgrade in a, b, c; 2 wait for you: see the marks in the list. Each card says what its upgrade came to.',
    );
    expect(machineLine(done, [stopped('a'), ready('b')])?.text).toContain('1 waits for you: see the marks in the list');
    expect(machineLine(done, [ready('a')])?.text).not.toContain('for you');
  });

  it('counts only the projects that wait for the person for another reason than a pull request', () => {
    const done = m({ upgradeAll: { state: 'done', at, upgraded: ['w', 'x'], skipped: [], failed: null } });
    const stopped: Project = { ...ready('x'), upgrade: { state: 'refused', at, code: 'failed', reasons: [] } };
    const waiting: Project = { ...ready('w'), mergeWait: { state: 'open', to: '0.35.0', url: null } };
    expect(machineLine(done, [waiting, stopped])?.text).toBe(
      'Upgrade all ran the upgrade in w, x; w waits for a pull request: Check merge once merged; 1 waits for you: see the marks in the list. Each card says what its upgrade came to.',
    );
  });

  it('shows a self-update started from a card, over what an earlier Upgrade all came to', () => {
    expect(machineLine(m({ selfUpdate: { state: 'running', since: at } }))?.text).toBe('Updating Jig on this machine…');
    const after = m({
      selfUpdate: { state: 'running', since: at },
      upgradeAll: { state: 'done', at, upgraded: ['a'], skipped: [], failed: null },
    });
    expect(machineLine(after)).toMatchObject({ text: 'Updating Jig on this machine…', ended: false });
  });
});

describe('mergeWaitOf', () => {
  // The server works the wait out (Jig 0.39.0, its item or the page's last run): the page only reads it.
  const wait = { state: 'open' as const, to: '0.40.0', url: 'https://github.com/o/r/pull/12' };
  const waiting: Project = { ...ready('p', [item('upgrade-available', { from: '0.39.0', to: '0.40.0' })]), mergeWait: wait };

  it('reads the wait the server sends, and none without one', () => {
    expect(mergeWaitOf(waiting)).toEqual(wait);
    expect(mergeWaitOf(ready('p'))).toBeUndefined();
    expect(mergeWaitOf(old)).toBeUndefined();
  });

  it('keeps needsUpgrade false while a merge waits, so no second upgrade branch is cut', () => {
    expect(needsUpgrade(waiting)).toBe(false);
    expect(needsUpgrade(waiting, '0.41.0')).toBe(false);
    expect(needsUpgrade({ ...waiting, mergeWait: undefined })).toBe(true);
    expect(upgradeAllPlan([waiting, behind])).toEqual({ selfUpdate: false, projects: ['behind'] });
  });
});

describe('Check all merges', () => {
  const at = '2026-10-29T10:00:00Z';
  const m = (machine: Partial<Machine>): Machine => ({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false, ...machine });
  const waiting: Project = {
    ...(ready('w') as Extract<Project, { state: 'ready' }>),
    jigVersion: '0.39.0',
    mergeWait: { state: 'open', to: '0.40.0', url: 'https://x/pull/1' },
  };
  const plain: Project = { ...(ready('plain') as Extract<Project, { state: 'ready' }>), jigVersion: '0.39.0' };

  it('is busy and says so while it runs, over what an Upgrade all came to', () => {
    const checking = m({ landingAll: true, upgradeAll: { state: 'done', at, upgraded: ['w'], skipped: [], failed: null } });
    expect(machineBusy(checking)).toBe(true);
    expect(machineLine(checking, [waiting])).toEqual({
      text: 'Checking the merges of upgrade pull requests…',
      tone: 'quiet',
      reasons: [],
      ended: false,
    });
  });

  it('names the upgraded projects that wait for a pull request after Upgrade all', () => {
    const one = m({ upgradeAll: { state: 'done', at, upgraded: ['w', 'plain'], skipped: [], failed: null } });
    expect(machineLine(one, [waiting, plain])?.text).toBe(
      'Upgrade all ran the upgrade in w, plain; w waits for a pull request: Check merge once merged. Each card says what its upgrade came to.',
    );
    const two = m({ upgradeAll: { state: 'done', at, upgraded: ['w', 'w2'], skipped: ['c'], failed: null } });
    expect(machineLine(two, [waiting, { ...waiting, id: 'w2' }])?.text).toBe(
      'Upgrade all ran the upgrade in w, w2; w, w2 wait for a pull request: Check merge once merged; left c alone. Each card says what its upgrade came to.',
    );
  });

  it('names none that was not upgraded by it, or none at all without projects', () => {
    const done = m({ upgradeAll: { state: 'done', at, upgraded: ['plain'], skipped: ['w'], failed: null } });
    expect(machineLine(done, [waiting, plain])?.text).toBe(
      'Upgrade all ran the upgrade in plain; left w alone. Each card says what its upgrade came to.',
    );
    expect(machineLine(done)?.text).not.toContain('pull request');
  });

  it('says what a landing came to', () => {
    const landed = (outcome: string): Extract<UpgradeRun, { state: 'done' }> =>
      done(outcome, { git: { ...git, merged: true }, land: { base: 'main', branchDeleted: true, originBranchDeleted: false } } as never);
    expect(upgradeResult(landed('landed'))).toMatchObject({
      text: 'Merged and brought here: main now runs Jig 0.35.0.',
      tone: 'good',
      url: git.pullRequest,
    });
    expect(upgradeResult(done('landed'))).toMatchObject({
      text: "Merged and brought here: the project's base branch now runs Jig 0.35.0.",
      tone: 'good',
      url: null,
    });
    expect(upgradeResult({ state: 'refused', at: 'x', code: 'not-merged', reasons: ['the pull request is open'] })).toEqual({
      text: 'Not merged yet: the pull request is still open, and nothing changed here.',
      tone: 'attention',
      url: null,
      steps: [],
      reasons: [],
    });
  });

  it('says what Check all merges came to', () => {
    expect(landedLine({ landed: [], waiting: [], stopped: [] })).toBe('Check all merges found no upgrade pull request to check.');
    expect(landedLine({ landed: ['a', 'b'], waiting: [], stopped: [] })).toBe('Check all merges brought a, b up to date.');
    expect(landedLine({ landed: ['a'], waiting: ['b'], stopped: ['c'] })).toBe(
      'Check all merges brought a up to date; b still waits for a merge; c could not be brought here: see its card.',
    );
    expect(landedLine({ landed: [], waiting: ['b', 'd'], stopped: ['c', 'e'] })).toBe(
      'Check all merges b, d still wait for a merge; c, e could not be brought here: see their cards.',
    );
  });
});

describe('upgradeResult, a run Jig could not finish', () => {
  it('says what Jig said when it said why, and sends the person to the terminal when it did not', () => {
    const at = '2026-10-29T10:00:00Z';
    const said = upgradeResult({ state: 'refused', at, code: 'failed', reasons: ['pass --from <dir>'] });
    expect(said).toMatchObject({ tone: 'bad', reasons: ['pass --from <dir>'] });
    expect(said.text).toMatch(/Jig said:$/);
    expect(upgradeResult({ state: 'refused', at, code: 'failed', reasons: [] }).text).toMatch(/run jig upgrade in the project/);
  });
});

describe('older', () => {
  it('orders by the release numbers, a build of the source by its own', () => {
    expect(older('0.46.0', '0.47.0')).toBe(true);
    expect(older('0.46.0', '0.46.0')).toBe(false);
    expect(older('0.46.0+abc1234', '0.47.0')).toBe(true);
    expect(older('0.47.0+abc1234', '0.47.0')).toBe(false);
    expect(older('0.10.0', '0.9.0')).toBe(false);
  });
});

describe('jigNewer', () => {
  it('names the newest release where it is newer than the machine’s Jig', () => {
    expect(jigNewer({ installed: '0.46.0', latest: '0.47.0' })).toBe('0.47.0');
    expect(jigNewer({ installed: '0.47.0+abc1234', latest: '0.47.0' })).toBeNull();
    expect(jigNewer({ installed: '0.48.0', latest: '0.47.0' })).toBeNull();
  });

  it('names none while the newest is unknown, or the machine’s Jig cannot be told', () => {
    expect(jigNewer({ installed: '0.46.0', latest: null })).toBeNull();
    expect(jigNewer(null)).toBeNull();
  });
});

describe('jigReadKey', () => {
  const quiet = { selfUpdate: null, release: null };
  const key = jigReadKey([{ id: 'a' }, { id: 'b' }], quiet);

  it('stays while nothing that changes the machine’s Jig did, in whatever order the projects come', () => {
    expect(jigReadKey([{ id: 'b' }, { id: 'a' }], quiet)).toBe(key);
    expect(jigReadKey([{ id: 'a' }, { id: 'b' }], { ...quiet, selfUpdate: { state: 'running', since: 't0' } })).toBe(key);
    expect(jigReadKey([{ id: 'a' }, { id: 'b' }], { ...quiet, selfUpdate: { state: 'failed', at: 't1', reasons: ['no remote'] } })).toBe(
      key,
    );
  });

  it('moves when a self-update ends, a project hears of a release, or a project is connected or disconnected', () => {
    const done = { state: 'done' as const, at: 't1', said: 'self-update: updated 0.46.0 -> 0.47.0' };
    expect(jigReadKey([{ id: 'a' }, { id: 'b' }], { ...quiet, selfUpdate: done })).not.toBe(key);
    expect(jigReadKey([{ id: 'a' }, { id: 'b' }], { ...quiet, release: '0.47.0' })).not.toBe(key);
    expect(jigReadKey([{ id: 'a' }], quiet)).not.toBe(key);
    expect(jigReadKey([{ id: 'a' }, { id: 'b' }, { id: 'c' }], quiet)).not.toBe(key);
  });
});

describe('heldLine', () => {
  const at = '2026-12-16T13:14:39Z';
  const m = (machine: Partial<Machine>): Machine => ({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false, ...machine });
  const all = (current: string[], waiting: string[] = []) =>
    m({ upgradeAll: { state: 'running', since: at, current, waiting, upgraded: [] } });
  const waiting: Project = {
    ...(ready('w') as Extract<Project, { state: 'ready' }>),
    mergeWait: { state: 'open', to: '0.35.0', url: 'https://x/pull/1' },
  };

  it('says which run holds the upgrade of a project that has one to make', () => {
    expect(heldLine(all(['jig-ui', 'api']), behind)).toBe('Upgrade all is under way, now on jig-ui, api: the upgrade waits for it to end.');
    expect(heldLine(all([]), behind)).toBe('Upgrade all is under way: the upgrade waits for it to end.');
    expect(heldLine(all(['jig-ui', 'behind']), behind)).toBe('Upgrade all is upgrading this project now.');
    expect(heldLine(all(['jig-ui'], ['behind']), behind)).toBe(
      'This project waits its turn in Upgrade all: its upgrade starts when a place is free.',
    );
    expect(heldLine(m({ selfUpdate: { state: 'running', since: at } }), behind)).toBe(
      "This machine's Jig is being updated: the upgrade waits for it to end.",
    );
    expect(heldLine(m({ landingAll: true }), waiting)).toBe('Check all merges is under way: the upgrade waits for it to end.');
  });

  it('a release out counts as an upgrade to make', () => {
    expect(heldLine(all(['a']), behind, null)).toBeDefined();
    expect(heldLine(all(['a']), { ...(ready('r') as Extract<Project, { state: 'ready' }>), jigVersion: '0.34.0' }, '0.35.0')).toBeDefined();
  });

  it('says nothing while nothing holds it, the machine is not read, or there is nothing to upgrade', () => {
    expect(heldLine(m({}), behind)).toBeUndefined();
    expect(heldLine(undefined, behind)).toBeUndefined();
    expect(heldLine(all(['a']), ready('fresh'))).toBeUndefined();
    expect(heldLine(all(['a']), old)).toBeUndefined();
  });

  it('says nothing of a project whose own upgrade is there to say it', () => {
    const upgrading = { ...behind, upgrade: { state: 'running', since: at } } as Project;
    expect(heldLine(all(['behind']), upgrading)).toBeUndefined();
  });
});

describe('upgradeAllProgress and upgradingNow', () => {
  const at = '2026-12-16T13:14:39Z';
  const m = (machine: Partial<Machine>): Machine => ({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false, ...machine });
  const up = (id: string) => ready(id, [item('upgrade-available', { from: '0.34.0', to: '0.35.0' })]);
  const fresh = ready('fresh');

  const run = (current: string[], waiting: string[], upgraded: string[]) =>
    m({ upgradeAll: { state: 'running', since: at, current, waiting, upgraded } });

  it('counts what was upgraded and what still has an upgrade to make, those under way among them', () => {
    // `a` is upgraded but not read again yet: it still shows its upgrade, and is counted once.
    const two = run(['b', 'c'], ['d'], ['a']);
    expect(upgradeAllProgress(two, [up('a'), up('b'), up('c'), up('d'), fresh])).toEqual({
      current: ['b', 'c'],
      waiting: 1,
      done: 1,
      of: 4,
      text: 'Upgrade all: upgrading b, c; 1 waiting; 1 done',
    });
    expect(machineLine(two, [up('a'), up('b'), up('c'), up('d'), fresh])?.text).toBe('Upgrade all: upgrading b, c; 1 waiting; 1 done…');
  });

  it('counts the projects under way even when their reads no longer show the upgrade', () => {
    expect(upgradeAllProgress(run(['b'], [], []), [ready('b'), up('c')])).toMatchObject({ done: 0, of: 2 });
    expect(upgradeAllProgress(run(['b', 'c'], ['d'], []), [ready('b')])).toMatchObject({ done: 0, of: 3 });
  });

  it('says it gets ready while nothing is under way', () => {
    expect(upgradeAllProgress(run([], [], []), [up('a')])).toMatchObject({ current: [], text: 'Upgrade all: getting ready…' });
  });

  it('has none when Upgrade all does not run', () => {
    expect(upgradeAllProgress(m({}), [up('a')])).toBeUndefined();
    expect(upgradeAllProgress(undefined, [up('a')])).toBeUndefined();
    expect(upgradeAllProgress(m({ upgradeAll: { state: 'done', at, upgraded: ['a'], skipped: [], failed: null } }), [])).toBeUndefined();
  });

  it("marks each project's own run and every one Upgrade all is on, once", () => {
    const running = { ...up('a'), upgrade: { state: 'running', since: at, to: '0.35.0' } } as Project;
    expect(upgradingNow(run(['b', 'a'], [], []), [running, up('b')])).toEqual(['a', 'b']);
    expect(upgradingNow(run(['a'], [], []), [running])).toEqual(['a']);
    expect(upgradingNow(run([], [], []), [up('b')])).toEqual([]);
    expect(upgradingNow(undefined, [up('b')])).toEqual([]);
  });
});

describe('upgradeStep', () => {
  const at = '2026-12-18T10:00:00Z';
  const m = (machine: Partial<Machine>): Machine => ({ release: null, selfUpdate: null, upgradeAll: null, landingAll: false, ...machine });
  const all = (current: string[], waiting: string[]) => m({ upgradeAll: { state: 'running', since: at, current, waiting, upgraded: [] } });
  const p = (more: Partial<Extract<Project, { state: 'ready' }>> = {}): Project => ({
    ...(ready('p') as Extract<Project, { state: 'ready' }>),
    ...more,
  });
  const merged = (gitMore = {}) => done('upgraded', { git: { ...git, merged: true, ...gitMore } });

  it('says it is upgrading for a run of its own and for one Upgrade all is on', () => {
    const own = p({ upgrade: { state: 'running', since: at, to: '0.35.0' } });
    expect(upgradeStep(own, m({}))).toEqual({
      kind: 'upgrading',
      word: 'upgrading',
      text: 'Upgrade: Jig is upgrading this project now.',
      waits: false,
      tone: 'quiet',
    });
    expect(upgradeStep(p(), all(['p', 'q'], []))?.kind).toBe('upgrading');
    const landing = p({ upgrade: { state: 'running', since: at, to: '0.35.0', landing: true } });
    expect(upgradeStep(landing, m({}))).toMatchObject({
      kind: 'upgrading',
      text: 'Upgrade: Jig is checking the merge of its pull request.',
    });
  });

  it('says it is queued while Upgrade all keeps a place for it', () => {
    expect(upgradeStep(p(), all(['q'], ['p']))).toEqual({
      kind: 'queued',
      word: 'queued',
      text: 'Upgrade: waits its turn in Upgrade all.',
      waits: false,
      tone: 'quiet',
    });
    expect(upgradeStep(p(), all(['q'], ['r']))).toBeUndefined();
  });

  it('waits for the person while its pull request is open or merged and not here yet', () => {
    const open = p({ mergeWait: { state: 'open', to: '0.35.0', url: 'https://x/pull/1' } });
    expect(upgradeStep(open, m({}))).toMatchObject({ kind: 'pr', word: 'PR', waits: true, tone: 'attention' });
    const gone = p({ mergeWait: { state: 'merged', to: '0.35.0', url: 'https://x/pull/1' } });
    expect(upgradeStep(gone, m({}))).toMatchObject({ kind: 'merged', word: 'merged', waits: true, tone: 'attention' });
  });

  it('takes a run before a place in the queue, and a queue before a pull request, and a pull request before a result', () => {
    const waiting = p({ mergeWait: { state: 'open', to: '0.35.0', url: null }, upgrade: done('upgraded', { git }) });
    expect(upgradeStep(waiting, all(['p'], []))?.kind).toBe('upgrading');
    expect(upgradeStep(waiting, all([], ['p']))?.kind).toBe('queued');
    expect(upgradeStep(waiting, m({}))?.kind).toBe('pr');
    // Check merge answers not-merged while the pull request is open: still the pull request, not a stop.
    const notMerged = p({
      mergeWait: { state: 'open', to: '0.35.0', url: null },
      upgrade: { state: 'refused', at, code: 'not-merged', reasons: [] },
    });
    expect(upgradeStep(notMerged, m({}))?.kind).toBe('pr');
  });

  it("reads a result by the card's own tone and words", () => {
    const good = p({ upgrade: merged() });
    expect(upgradeStep(good, m({}))).toEqual({
      kind: 'done',
      word: '✓',
      text: `Upgrade: ${upgradeResult(good.upgrade as Exclude<UpgradeRun, { state: 'running' }>).text}`,
      waits: false,
      tone: 'good',
    });
    const steps = p({ upgrade: done('upgraded', { git: { ...git, merged: true }, manualSteps: ['run npm install'] }) });
    expect(upgradeStep(steps, m({}))).toMatchObject({ kind: 'needs-you', word: 'needs you', waits: true, tone: 'attention' });
    const staged = p({ upgrade: done('staged', { git: { ...git, branch: 'jig/upgrade-0.35.0' } }) });
    expect(upgradeStep(staged, m({}))?.text).toBe(upgradeResult(staged.upgrade as Exclude<UpgradeRun, { state: 'running' }>).text);
    const blocked = p({ upgrade: { state: 'refused', at, code: 'upgrade-blocked', reasons: ['dirty tree'] } });
    expect(upgradeStep(blocked, m({}))).toMatchObject({ kind: 'needs-you', waits: true });
    const incomplete = p({ upgrade: done('incomplete') });
    expect(upgradeStep(incomplete, m({}))).toMatchObject({ kind: 'failed', word: 'failed', waits: true, tone: 'attention' });
    const failed = p({ upgrade: { state: 'refused', at, code: 'failed', reasons: [] } });
    const text = upgradeStep(failed, m({}))?.text;
    expect(text).toBe(upgradeResult(failed.upgrade as Exclude<UpgradeRun, { state: 'running' }>).text);
    expect(text).not.toMatch(/stopped/);
  });

  it('has none when nothing runs and nothing waits, for a result that needs nothing, and for a project not read', () => {
    expect(upgradeStep(p(), m({}))).toBeUndefined();
    expect(upgradeStep(p(), undefined)).toBeUndefined();
    expect(upgradeStep(p({ upgrade: done('nothing-to-do') }), m({}))).toBeUndefined();
    expect(upgradeStep({ id: 'slow', state: 'reading' }, all(['slow'], ['slow']))).toBeUndefined();
  });
});
