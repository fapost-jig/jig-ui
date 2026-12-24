import { describe, expect, it } from 'vitest';
import type { Finished } from '../api';
import { finished, type FinishedTask, goneLine, latestFirst, noFinished, settleFinished } from './finished';

const task = (more: Partial<FinishedTask> = {}): FinishedTask => ({
  id: 'fix-typo',
  status: 'consolidated',
  goal: 'Fix the typo.',
  updatedAt: '2026-10-24',
  pullRequest: null,
  offers: [],
  class: 'T1',
  createdAt: '2026-10-20',
  gone: null,
  ...more,
});

describe('finished', () => {
  it('says a closed task went well and an abandoned one quietly', () => {
    expect(finished(task())).toEqual({ word: 'closed', tone: 'good', pr: undefined });
    expect(finished(task({ status: 'abandoned' }))).toEqual({ word: 'abandoned', tone: 'quiet', pr: undefined });
    expect(finished(task({ status: 'archived' }))).toEqual({ word: 'archived', tone: 'quiet', pr: undefined });
  });

  it('names a pull request by its number and state, with its link', () => {
    const pr = { url: 'https://github.com/o/r/pull/40', state: 'merged' };
    expect(finished(task({ pullRequest: pr })).pr).toEqual({ text: '#40 merged', url: pr.url });
    const mr = { url: 'https://gitlab.com/o/r/-/merge_requests/7', state: null };
    expect(finished(task({ pullRequest: mr })).pr).toEqual({ text: '#7', url: mr.url });
  });

  it('names a pull request it cannot number, and gives no link the page would not open', () => {
    expect(finished(task({ pullRequest: { url: 'http://forge.local/x', state: 'closed' } })).pr).toEqual({
      text: 'Pull request closed',
      url: undefined,
    });
  });
});

describe('goneLine', () => {
  it('says nothing for a task whose workspace Jig keeps', () => {
    expect(goneLine(task())).toBeUndefined();
  });

  it("says when it was filed, and until which day Jig's trash has it", () => {
    expect(goneLine(task({ gone: { trash: { day: '2026-12-29', over: false } } }))).toBe(
      "Filed 2026-10-20 · in Jig's trash until 2026-12-29",
    );
    expect(goneLine(task({ gone: { trash: { day: '2026-12-29', over: true } } }))).toBe(
      'Filed 2026-10-20 · Jig no longer keeps its documents',
    );
  });

  it('leaves out a filing day Jig does not have', () => {
    expect(goneLine(task({ createdAt: null, gone: { trash: { day: '2026-12-29', over: false } } }))).toBe(
      "In Jig's trash until 2026-12-29",
    );
    expect(goneLine(task({ createdAt: null, gone: { trash: { day: '2026-12-29', over: true } } }))).toBe(
      'Jig no longer keeps its documents',
    );
  });

  it('says only that it went to the trash when the day is not known', () => {
    expect(goneLine(task({ gone: { trash: null } }))).toBe("Filed 2026-10-20 · moved to Jig's trash");
    expect(goneLine(task({ createdAt: null, gone: { trash: null } }))).toBe("Moved to Jig's trash");
  });
});

describe('latestFirst', () => {
  it('puts the latest finished first, keeps Jig’s order within a day, and a task without a day last', () => {
    const tasks = [
      task({ id: 'a', updatedAt: '2026-10-17' }),
      task({ id: 'b', updatedAt: '2026-10-25' }),
      task({ id: 'c', updatedAt: null }),
      task({ id: 'd', updatedAt: '2026-10-25' }),
    ];
    expect(latestFirst(tasks).map((t) => t.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('noFinished', () => {
  it('says why there is no list, and nothing when there is one', () => {
    expect(noFinished({ state: 'ready', tasks: [task()], older: 'listed', revision: 1 })).toBeUndefined();
    expect(noFinished({ state: 'ready', tasks: [], older: 'listed', revision: 1 })).toContain('no finished tasks');
    expect(noFinished({ state: 'ready', tasks: [], older: 'none', revision: 1 })).toContain('no finished tasks');
    // Those it could not list may be there: the list says that instead of saying there are none.
    expect(noFinished({ state: 'ready', tasks: [], older: 'unread', revision: 1 })).toBeUndefined();
    expect(noFinished({ id: 'x', state: 'unreadable', code: 'failed' })).toBe('Jig could not list the finished tasks.');
    expect(noFinished({ id: 'x', state: 'unreadable', code: 'timeout' })).toContain('in time');
    expect(noFinished({ id: 'x', state: 'unreadable', code: 'upgrading' })).toContain('being upgraded');
    expect(noFinished({ id: 'x', state: 'incompatible', jigVersion: '0.50.0' })).toContain('0.50.0');
    expect(noFinished({ id: 'x', state: 'unavailable', reason: 'missing' })).toBe('The project cannot be read.');
  });
});

describe('settleFinished', () => {
  const ready = { id: 'p', state: 'ready', tasks: [task()], older: 'listed', revision: 1 } as Finished;
  const unreadable = { id: 'p', state: 'unreadable', code: 'failed' } as Finished;
  const incompatible = { id: 'p', state: 'incompatible', jigVersion: '9.0.0' } as Finished;

  it('holds a ready list over one unreadable read', () => {
    expect(settleFinished(ready, unreadable, false)).toEqual({ shown: ready, held: true });
  });

  it('holds a ready list over one incompatible read', () => {
    expect(settleFinished(ready, incompatible, false)).toEqual({ shown: ready, held: true });
  });

  it('holds a list with the older tasks over one read that could not list them, and believes the next', () => {
    const without = { ...ready, tasks: [], older: 'unread' } as Finished;
    expect(settleFinished(ready, without, false)).toEqual({ shown: ready, held: true });
    expect(settleFinished(ready, without, true)).toEqual({ shown: without, held: false });
    expect(settleFinished(undefined, without, false)).toEqual({ shown: without, held: false });
  });

  it('believes the second torn read in a row', () => {
    expect(settleFinished(ready, unreadable, true)).toEqual({ shown: unreadable, held: false });
  });

  it('shows a ready read and lets a later single torn read be held again', () => {
    const fresh = { ...ready, tasks: [] } as Finished;
    const settled = settleFinished(ready, fresh, true);
    expect(settled).toEqual({ shown: fresh, held: false });
    expect(settleFinished(settled.shown, unreadable, settled.held)).toEqual({ shown: fresh, held: true });
  });

  it('believes a torn read at once when nothing good is shown', () => {
    expect(settleFinished(undefined, unreadable, false)).toEqual({ shown: unreadable, held: false });
    expect(settleFinished(incompatible, unreadable, false)).toEqual({ shown: unreadable, held: false });
  });
});
