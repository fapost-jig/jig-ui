import { describe, expect, it } from 'vitest';
import type { Attention, Project } from '../api';
import {
  byName,
  chosen,
  closableTask,
  closeAllTasks,
  housekeepingOf,
  knowledgeWaiting,
  landed,
  matching,
  newerRead,
  prFactsNote,
  readOnes,
  readProgress,
  type Reading,
} from './projects';

const item: Attention = {
  kind: 'gate-waiting',
  subject: { type: 'task', id: 'a' },
  tasks: ['a'],
  title: 't',
  detail: null,
  todo: 'approve',
  url: null,
  versions: null,
};

const ready = (id: string, attention: Attention[] = [], closable: string[] = []): Project => ({
  id,
  state: 'ready',
  jigVersion: '0.37.0',
  counts: { active: 0, paused: 0, ready: 0 },
  attention,
  housekeepingStale: false,
  forgeLive: false,
  origin: null,
  stagingFlow: false,
  closable,
  shipping: [],
  agentGit: null,
  revision: 0,
  upgrade: null,
});

const quiet = ready('quiet');
const waiting = ready('Waiting-Room', [item]);
const moved: Project = { id: 'moved', state: 'unavailable', reason: 'missing', upgrade: null };
const slow: Reading = { id: 'slow', state: 'reading' };

describe('byName', () => {
  it('orders by id A–Z, case aside, numbers by value, and leaves the list it was given alone', () => {
    const given = [{ id: 'web' }, { id: 'App10' }, { id: 'api' }, { id: 'app2' }];
    expect(byName(given).map((p) => p.id)).toEqual(['api', 'app2', 'App10', 'web']);
    expect(given.map((p) => p.id)).toEqual(['web', 'App10', 'api', 'app2']);
  });
});

describe('matching', () => {
  it('keeps the projects whose id holds what was typed, whatever its case', () => {
    expect(matching([quiet, waiting, moved], ' room ')).toEqual([waiting]);
    expect(matching([quiet, waiting, moved], 'nothing')).toEqual([]);
  });

  it('keeps every project when nothing is typed', () => {
    expect(matching([quiet, waiting], '  ')).toEqual([quiet, waiting]);
  });
});

describe('chosen', () => {
  it('shows the project asked for', () => {
    expect(chosen([quiet, waiting], 'quiet')).toBe(quiet);
  });

  it('shows the first that needs the person when none or an unknown one is asked for', () => {
    expect(chosen([quiet, waiting], undefined)).toBe(waiting);
    expect(chosen([quiet, moved, waiting], 'gone')).toBe(moved);
  });

  it('shows the first when nothing needs the person, and none without projects', () => {
    expect(chosen([quiet, ready('second')], undefined)).toBe(quiet);
    expect(chosen([], undefined)).toBeUndefined();
  });
});

describe('while the projects are read', () => {
  it('shows the project asked for even before its read lands', () => {
    expect(chosen([quiet, slow], 'slow')).toBe(slow);
    expect(chosen([slow, waiting], 'Waiting-Room')).toBe(waiting);
  });

  it('chooses no card unasked until every read has landed', () => {
    expect(chosen([quiet, slow, waiting], undefined)).toBeUndefined();
    expect(chosen([quiet, waiting], undefined)).toBe(waiting);
  });

  it('counts the reads landed, and says nothing once all have', () => {
    expect(readProgress([quiet, slow, waiting])).toEqual({ read: 2, of: 3 });
    expect(readProgress([slow])).toEqual({ read: 0, of: 1 });
    expect(readProgress([quiet, waiting])).toBeUndefined();
    expect(readProgress([])).toBeUndefined();
  });

  it('finds a project being read by its id, and leaves it out of what needs every read', () => {
    expect(matching([quiet, slow], 'SLO')).toEqual([slow]);
    expect(readOnes([quiet, slow, moved])).toEqual([quiet, moved]);
  });

  it("puts a project's read in its place, and never over a project already read", () => {
    const read = { ...quiet, id: 'slow' };
    expect(landed([quiet, slow, waiting], read)).toEqual([quiet, read, waiting]);
    expect(landed([quiet, read], { ...waiting, id: 'slow' })).toEqual([quiet, read]);
    expect(landed([quiet], read)).toEqual([quiet]);
  });
});

describe('closableTask', () => {
  const merged: Attention = { ...item, kind: 'needs-consolidation', title: 'Merged: the task can be closed' };
  const closing = ready('p', [merged], ['a']);

  it("names the task of Jig's merged item when the project lists it as closable", () => {
    expect(closableTask(closing, merged)).toBe('a');
  });

  it('names none for a task the project does not list, another kind, an item about no task, or a project not read', () => {
    expect(closableTask(ready('p', [merged], ['b']), merged)).toBeUndefined();
    expect(closableTask(closing, item)).toBeUndefined();
    expect(closableTask(closing, { ...merged, subject: { type: 'project', id: null } })).toBeUndefined();
    expect(closableTask(moved, merged)).toBeUndefined();
  });
});

describe('closeAllTasks', () => {
  const merged = (id: string): Attention => ({ ...item, kind: 'needs-consolidation', subject: { type: 'task', id }, tasks: [id] });
  const project = ready('p', [merged('a'), merged('b'), merged('c')], ['a', 'b', 'c']);
  const items = project.state === 'ready' ? project.attention : [];

  it('names every closable task when two or more are offered', () => {
    expect(closeAllTasks(project, items, undefined)).toEqual(['a', 'b', 'c']);
  });

  it('leaves out what the queue holds, queued or being written', () => {
    expect(closeAllTasks(project, items, { queued: ['b'], sending: 'a' })).toEqual([]);
    expect(closeAllTasks(project, items, { queued: ['c'] })).toEqual(['a', 'b']);
  });

  it('names none when fewer than two are left, or none is closable', () => {
    expect(closeAllTasks(project, items, { queued: ['a', 'b'] })).toEqual([]);
    expect(closeAllTasks(ready('p', items, ['a']), items, undefined)).toEqual([]);
    expect(closeAllTasks(moved, items, undefined)).toEqual([]);
  });
});

describe('newerRead', () => {
  const at = (revision: number): Project => ({ ...(ready('p') as Extract<Project, { state: 'ready' }>), revision });

  it('takes the read when its revision is past the one shown, or nothing is shown yet', () => {
    expect(newerRead(at(5), at(4))).toEqual(at(5));
    expect(newerRead(at(5), slow)).toEqual(at(5));
    expect(newerRead(at(5), undefined)).toEqual(at(5));
  });

  it('takes none that is as old as the one shown, nor a read that is not ready or missing', () => {
    expect(newerRead(at(5), at(5))).toBeUndefined();
    expect(newerRead(at(4), at(5))).toBeUndefined();
    expect(newerRead(moved, at(5))).toBeUndefined();
    expect(newerRead(undefined, at(5))).toBeUndefined();
  });
});

describe('knowledgeWaiting', () => {
  const proposed: Attention = { ...item, kind: 'knowledge-proposed', detail: '4 document(s) proposed' };
  const sources: Attention = { ...item, kind: 'sources-changed', detail: '2 file(s)' };

  it("adds the documents proposed and the linked files changed, as Jig's items count them", () => {
    expect(knowledgeWaiting([item, proposed, sources])).toBe(6);
    expect(knowledgeWaiting([sources])).toBe(2);
  });

  it('counts none without either item, or from a detail that gives no number', () => {
    expect(knowledgeWaiting([item])).toBe(0);
    expect(
      knowledgeWaiting([
        { ...proposed, detail: null },
        { ...sources, detail: 'some files' },
      ]),
    ).toBe(0);
  });
});

describe('housekeepingOf', () => {
  it("shows Jig's report, or why it did not run with Jig's reasons", () => {
    expect(housekeepingOf({ report: ['closed a'], summary: 'removed 1' })).toEqual({
      state: 'done',
      report: ['closed a'],
      summary: 'removed 1',
    });
    // Jig's failure carries its reasons (server/http/app.ts), which the client's type of the answer leaves out.
    const failed = { error: { code: 'failed', message: "Jig's housekeeping failed.", reasons: ['a lock is held'] } };
    expect(housekeepingOf(failed)).toEqual({ state: 'refused', message: "Jig's housekeeping failed.", reasons: ['a lock is held'] });
    expect(housekeepingOf({ error: { code: 'upgrading', message: 'An upgrade is under way.' } })).toEqual({
      state: 'refused',
      message: 'An upgrade is under way.',
      reasons: [],
    });
  });
});

describe('the note on pull request facts', () => {
  type Facts = Pick<Extract<Project, { state: 'ready' }>, 'housekeepingStale' | 'forgeLive'>;
  const project = (more: Partial<Facts>): Project => ({ ...ready('p'), ...more });

  it('shows for stale housekeeping and a Jig UI that does not keep the facts current', () => {
    expect(prFactsNote(project({ housekeepingStale: true }))).toMatch(/out of date/);
  });

  it('is gone while Jig UI keeps them current, and when housekeeping is fresh', () => {
    expect(prFactsNote(project({ housekeepingStale: true, forgeLive: true }))).toBeNull();
    expect(prFactsNote(project({ housekeepingStale: false }))).toBeNull();
    expect(prFactsNote(moved)).toBeNull();
  });
});
