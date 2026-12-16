import type { SwitchAnswer, Switched } from '../api';
import { switchRefusal } from './refusal';

/** Switch to the base from a project's card: under way, what came of it in the page's words, or why Jig did not switch. */
export type SwitchState =
  | { state: 'running' }
  | {
      state: 'done';
      message: string;
    }
  | {
      state: 'refused';
      message: string;
    };

/**
 * Why the checkout on a finished task's branch was not switched by housekeeping, or why the button is not offered, in
 * Jig UI's words; `unpushed-commits` stops only housekeeping. `undefined` where Jig says nothing stops it, or says what
 * this Jig UI does not know: the item's own detail still gives Jig's words.
 */
export function blockedWords(blocked: string | null, base: string): string | undefined {
  if (blocked === null) return undefined;
  // Own keys only: `blocked` is Jig's text, and `toString` is not a reason.
  const words: Record<string, string> = {
    'uncommitted-changes': 'This checkout has changes that are not committed: commit them or set them aside, then switch.',
    'verify-running': 'A verification is running in this checkout: switch once it has finished.',
    'checkout-in-use': 'Another Jig run is using this checkout: switch once it has finished.',
    'base-elsewhere': `${base} is checked out in another worktree of this clone, so this checkout cannot switch to it.`,
    'base-missing': `There is no ${base} here to switch to.`,
    'unpushed-commits': 'It holds commits nothing else has, so housekeeping leaves it; you can still switch.',
  };
  return Object.hasOwn(words, blocked) ? words[blocked] : undefined;
}

/** What a switch did, in a line: where the checkout is now, why it left, and whether the base came up to origin. */
export function switchedLine(s: Switched): string {
  return `Switched to ${s.to}: ${s.from} is finished (${s.finished}).${s.fastForwarded ? ` ${s.to} brought up to origin.` : ''}`;
}

/** Switch's answer as the card shows it; `undefined` where the project cannot be read now and its state says why. */
export function switchOf(answer: SwitchAnswer, branch: string, base: string): SwitchState | undefined {
  if ('switched' in answer) return { state: 'done', message: switchedLine(answer.switched) };
  if ('error' in answer) return { state: 'refused', message: switchRefusal(answer.error.code, branch, base) };
  return undefined;
}
