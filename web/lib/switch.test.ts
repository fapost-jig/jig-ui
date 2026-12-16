import { describe, expect, it } from 'vitest';
import type { Switched } from '../api';
import { blockedWords, switchedLine, switchOf } from './switch';

const switched = (more: Partial<Switched> = {}): Switched => ({
  from: 'task/fix-login',
  to: 'main',
  task: 'fix-login',
  finished: 'abandoned',
  head: '9fe2e2b',
  fastForwarded: false,
  ...more,
});

describe('blockedWords', () => {
  it.each([
    ['uncommitted-changes', 'This checkout has changes that are not committed: commit them or set them aside, then switch.'],
    ['verify-running', 'A verification is running in this checkout: switch once it has finished.'],
    ['checkout-in-use', 'Another Jig run is using this checkout: switch once it has finished.'],
    ['base-elsewhere', 'main is checked out in another worktree of this clone, so this checkout cannot switch to it.'],
    ['base-missing', 'There is no main here to switch to.'],
    ['unpushed-commits', 'It holds commits nothing else has, so housekeeping leaves it; you can still switch.'],
  ])('says %s in words', (blocked, line) => {
    expect(blockedWords(blocked, 'main')).toBe(line);
  });

  it('says nothing where nothing stops it, or what this Jig UI does not know', () => {
    expect(blockedWords(null, 'main')).toBeUndefined();
    expect(blockedWords('a-later-reason', 'main')).toBeUndefined();
    expect(blockedWords('toString', 'main')).toBeUndefined();
  });
});

describe('switchedLine', () => {
  it('says where the checkout is and why it left', () => {
    expect(switchedLine(switched())).toBe('Switched to main: task/fix-login is finished (abandoned).');
  });

  it('adds that the base came up to origin', () => {
    expect(switchedLine(switched({ fastForwarded: true }))).toBe(
      'Switched to main: task/fix-login is finished (abandoned). main brought up to origin.',
    );
  });
});

describe('switchOf', () => {
  it("turns each answer into the card's state", () => {
    expect(switchOf({ switched: switched() }, 'task/fix-login', 'main')).toEqual({
      state: 'done',
      message: 'Switched to main: task/fix-login is finished (abandoned).',
    });
    expect(switchOf({ error: { code: 'checkout-moved', message: 'Jig refused the change.' } }, 'task/fix-login', 'main')).toEqual({
      state: 'refused',
      message: 'The checkout is no longer on task/fix-login: the card is shown as it is now.',
    });
    expect(switchOf({ project: { id: 'x', state: 'unreadable', code: 'timeout' } } as never, 'task/fix-login', 'main')).toBeUndefined();
  });
});
