import { link, type Task } from '../api';
import { ago } from './ago';
import type { Tone } from './tones';

/** The icon a card's note leads with: what kind of wait it is. */
export type NoteIcon = 'gate' | 'ask' | 'pause' | 'wait' | 'bot' | 'pull' | 'staging';

/**
 * What a card says about where its task waits — the gate, the autopilot run, a pause, what it depends on, where it
 * stands on Jig's staging flow, the pull request — how loud, with what icon, and the pull request's link when the note
 * is about it. `ref` is the first queue item it waits for (`task:<id>`, `epic:<spec>`). The first rule that fits wins.
 */
export function waits(task: Omit<Task, 'resumesTo'>):
  | {
      text: string;
      tone: Tone;
      icon: NoteIcon;
      url?: string;
      ref?: string;
      /** How many more open items it waits for beside `ref`. */
      more?: number;
    }
  | undefined {
  // Only a gate the person may approve is theirs to wait on; under an unattended run the agent approves it.
  if (task.gate === 'waiting' && task.gateApprovable) return { text: 'Design waits at its gate', tone: 'attention', icon: 'gate' };
  if (task.gate === 'changed' && task.gateApprovable) return { text: 'Design changed after approval', tone: 'attention', icon: 'gate' };
  // Answered from the board: the agent reworks the design when it resumes the task, and comes back to the gate.
  if (task.gate === 'answered') return { text: 'Gate answered; waits for the design to be reworked', tone: 'quiet', icon: 'gate' };
  if (task.autopilot === 'stopped') return { text: 'Autopilot stopped with a question', tone: 'attention', icon: 'ask' };
  // Where Jig offers no `resume` the page names the command.
  if (task.paused) return { text: task.resumable ? 'Paused' : `Paused — jig task resume ${task.id}`, tone: 'quiet', icon: 'pause' };
  // The first of what it still waits for in Jig's queue; the rest are on its page.
  const on = task.waitsFor[0];
  if (on) return { text: 'Waits for', tone: 'quiet', icon: 'wait', ref: on, more: task.waitsFor.length - 1 };
  const pr = task.pullRequest;
  // On Jig's staging flow the pull request is the one into staging: merged, the work is still not in the base.
  if (task.parked?.reason === 'review') return { ...inReview(task.parked), icon: 'staging', url: link(pr?.url ?? null) };
  if (task.parked?.reason === 'signal') return { text: 'On staging, waits for prepare for prod', tone: 'quiet', icon: 'staging' };
  if (task.staging === 'behind') return { text: 'Fix not on staging yet', tone: 'quiet', icon: 'staging' };
  // `jig task promote` records the promotion's link; its state waits for the next housekeeping run.
  const promotion = task.promotion;
  if (promotion?.state || promotion?.url) {
    return {
      text: `Promotion ${promotion.state ?? 'opened'}${ci(promotion)}`,
      tone: tone(promotion),
      icon: 'pull',
      url: link(promotion.url),
    };
  }
  if (task.staging === 'on') return { text: 'On staging', tone: 'quiet', icon: 'staging' };
  // A run's last stage stays `consolidate` from the knowledge decision through the ship to the merge: once its pull
  // request is open, what the run waits for is the pull request's.
  if (task.autopilot === 'on' && task.stage === 'consolidate' && pr)
    return { text: `Autopilot · ${shipped(pr)}`, tone: tone(pr), icon: 'bot' };
  // A run at work says where it is; its pull request is on the card's footer.
  if (task.autopilot === 'on') return { text: task.stage ? `Autopilot · ${task.stage}` : 'On autopilot', tone: 'quiet', icon: 'bot' };
  if (pr) return { text: `Pull request ${pr.state ?? 'opened'}${ci(pr)}`, tone: tone(pr), icon: 'pull', url: link(pr.url) };
  if (task.status === 'ready') return { text: 'No pull request yet', tone: 'quiet', icon: 'pull' };
  return undefined;
}

type Pull = {
  state: string | null;
  ci: string | null;
};

/** Jig's CI is green, red, pending or none (its housekeeping); `none` is not said. */
const ci = (p: Pull): string => (p.ci && p.ci !== 'none' ? `, CI ${p.ci}` : '');

/**
 * Where a run's shipped pull request stands: its CI — `null` until Jig's housekeeping first hears it, `none` where the
 * project has none — and a conflict with its base, which no CI run clears.
 */
function shipped(p: Pull & { mergeable?: string | null }): string {
  if (p.state && p.state !== 'open') return `pull request ${p.state}`;
  const said = p.ci === null ? 'waits for CI' : p.ci === 'none' ? 'pull request open' : `CI ${p.ci}`;
  return p.mergeable === 'conflicting' ? `${said}, conflicting` : said;
}

/** A merge is good whatever CI said. */
const tone = (p: Pull): Tone => (p.ci === 'red' ? 'bad' : p.ci === 'green' || p.state === 'merged' ? 'good' : 'quiet');

/**
 * What a card in Review says: the review of its pull request into staging as Jig last heard it from the forge
 * (Jig 0.46.0), loud when it is the person's move — theirs to land, or changes asked of their agent — and, where Jig
 * cannot say, that it waits for one.
 */
function inReview(parked: NonNullable<Task['parked']>): {
  text: string;
  tone: Tone;
} {
  const review = parked.review;
  if (parked.hint === 'landing') {
    return {
      text: review?.state === 'approved' ? 'Approved — yours to land' : 'Pull request into staging — yours to land',
      tone: 'attention',
    };
  }
  if (review?.state === 'waiting') {
    return {
      text: review.waitingFor.length > 0 ? `Waits for review from ${review.waitingFor.join(', ')}` : 'Waits for review',
      tone: 'quiet',
    };
  }
  if (review?.state === 'changes') return { text: 'Changes requested', tone: 'attention' };
  if (review?.state === 'approved') return { text: 'Approved', tone: 'good' };
  if (review?.state === 'none') return { text: 'No review requested yet', tone: 'quiet' };
  return { text: 'Pull request into staging waits for review', tone: 'quiet' };
}

/**
 * A task's pull request as its details show it. On Jig's staging flow, once the task waits at the staging branch or its
 * work went there, the pull request into staging and the promotion into the base are shown apart, each with its own
 * state, CI, link and the time Jig's housekeeping heard it.
 * Elsewhere, one pull request.
 */
export function pullRequests(task: Pick<Task, 'pullRequest' | 'staging' | 'parked' | 'promotion'>): {
  title: string;
  text: string | null;
  url: string | null;
  fetchedAt: string | null;
}[] {
  const pr = task.pullRequest;
  const promotion = task.promotion;
  const said = (p: Pull) => `${p.state ?? 'state not known yet'}${ci(p)}`;
  if (task.staging === null && task.parked === null && !promotion)
    return pr ? [{ title: 'Pull request', text: said(pr), url: pr.url, fetchedAt: pr.fetchedAt }] : [];
  return [
    ...(pr ? [{ title: 'Pull request into staging', text: pr.state ? said(pr) : null, url: pr.url, fetchedAt: pr.fetchedAt }] : []),
    ...(promotion?.state || promotion?.url
      ? [{ title: 'Promotion', text: said(promotion), url: promotion.url, fetchedAt: promotion.fetchedAt }]
      : []),
  ];
}

/** What a card says of a pause asked of its task, with how long ago; shown beside any note `waits` gives. */
export function requested(task: Task, now = Date.now()): string | undefined {
  return task.pauseRequest ? `Pause requested ${ago(task.pauseRequest.requestedAt, now)}` : undefined;
}

/** A queue reference (`task:<id>`, `epic:<spec>`) as its kind and id; a reference that is not a task's is an epic's. */
export function parseRef(ref: string): {
  kind: 'task' | 'epic';
  id: string;
} {
  const [kind, ...rest] = ref.split(':');
  return { kind: kind === 'task' ? 'task' : 'epic', id: rest.join(':') };
}

/** What a card shows as its note: `waits`, unless all it says is the pull request the card's footer already shows. */
export function cardNote(task: Omit<Task, 'resumesTo'>, footerShowsPull: boolean): ReturnType<typeof waits> {
  const note = waits(task);
  return note?.icon === 'pull' && footerShowsPull ? undefined : note;
}
