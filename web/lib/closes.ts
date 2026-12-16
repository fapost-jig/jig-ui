import { onScopeDispose, ref } from 'vue';
import { closeUnanswered } from './refusal';

/** A project's closes as the page holds them: the tasks waiting for their write, in the order pressed, and the one being written. */
export interface CloseQueue {
  queued: string[];
  sending?: string;
}

/** Whether a task is queued or being written: the one place that says so, for the queue, the card and its items. */
export const holds = (queue: CloseQueue | undefined, task: string): boolean =>
  queue?.sending === task || queue?.queued.includes(task) === true;

/** Whether a project has a close queued or being written: its merges and landings wait for it. */
export const closeBusy = (queue: CloseQueue | undefined): boolean => (queue?.queued.length ?? 0) > 0 || queue?.sending !== undefined;

/** Where a task's close stands in the queue: waiting its turn, or on its way to Jig. */
export const closeStateOf = (queue: CloseQueue | undefined, task: string | undefined): 'queued' | 'closing' | undefined =>
  task === undefined ? undefined : queue?.sending === task ? 'closing' : queue?.queued.includes(task) ? 'queued' : undefined;

/** What one close came to: Jig closed it, or refused it in the page's words; `stops` when the refusal would hold for the tasks behind it too. */
export type CloseOutcome =
  | 'closed'
  | {
      refused: string;
      stops: boolean;
    };

/** What a run of closes came to, once the queue it worked is empty: the tasks closed, each one refused with its line, and how many were given back. */
export interface CloseReport {
  closed: string[];
  refused: {
    task: string;
    message: string;
  }[];
  /** Queued tasks no write was made for, because a refusal stopped the queue: they are back on the card to close again. */
  givenBack: number;
}

/**
 * Whether a refusal is about the task alone, so the tasks behind it can still be closed: its pull request is not merged
 * or its knowledge decision not recorded (`not-closable`, or any answer with Jig's reasons), or it is gone. What holds
 * for the whole project — the revision that moved, no commits allowed, an upgrade, no answer, a Jig this page does not
 * read — would refuse the rest as well, and they are not sent into it.
 */
export function refusesOnlyTask(code: string, reasons: string[]): boolean {
  if (['stale-revision', 'git-not-allowed', 'upgrading', 'timeout', 'incompatible', 'failed'].includes(code)) return false;
  return code === 'not-closable' || code === 'not-found' || reasons.length > 0;
}

/**
 * A report as a toast says it: what was closed, each refusal in its own line, and the tasks given back; `ok` when nothing
 * was refused, which goes by itself, while anything refused stays until closed.
 */
export function closeReportLine(report: CloseReport): {
  ok: boolean;
  title: string;
  description?: string;
} {
  const { closed, refused, givenBack } = report;
  const tasks = (n: number) => `${n} task${n === 1 ? '' : 's'}`;
  const done = closed.length === 1 ? `Closed ${closed[0]}.` : `Closed ${tasks(closed.length)}.`;
  if (refused.length === 0 && givenBack === 0) return { ok: true, title: done };
  const lines = refused.map((r) => `• ${r.message}`);
  if (givenBack > 0) {
    lines.push(
      `${tasks(givenBack)} not tried, ${givenBack === 1 ? 'it is' : 'they are'} back on the card: press Close task again once the cause is dealt with.`,
    );
  }
  return {
    ok: false,
    title: closed.length === 0 ? 'Nothing was closed.' : done,
    description: lines.join('\n'),
  };
}

/**
 * Task closes in the background, a queue for each project: a press queues its task at once, and the tasks go to Jig one
 * write at a time — every close raises the clone's revision, so the next goes with the revision of the read the page made
 * after the last, which `send` makes before it answers. A queued task can be taken back until its write starts. A refusal
 * about the task alone (`stops` false) goes on to the next; any other gives back everything still queued, since Jig would
 * refuse it as well. What came of the run is one report, when the queue empties.
 *
 * `blocked` says a project has another write of its own under way — a merge or a landing —: its queue starts no close
 * meanwhile, and `kick` starts it again when that write has ended. The queues end with the page that holds them: what waits
 * is dropped, never sent behind a page nobody sees, and the write under way is let to finish.
 */
export function useCloses(
  send: (project: string, task: string) => Promise<CloseOutcome>,
  blocked: (project: string) => boolean,
  report: (project: string, report: CloseReport) => void,
) {
  /** The tasks waiting for their write, in the order they were pressed, and the one being written, by project. */
  const queued = ref<Record<string, string[]>>({});
  const sending = ref<Record<string, string | undefined>>({});
  /** What the run under way has done so far, by project: reported when it ends. */
  const done = new Map<string, CloseReport>();
  const running = new Set<string>();
  let disposed = false;

  onScopeDispose(() => {
    disposed = true;
    queued.value = {};
    done.clear();
  }, true);

  const reportOf = (project: string): CloseReport => {
    let r = done.get(project);
    if (!r) done.set(project, (r = { closed: [], refused: [], givenBack: 0 }));
    return r;
  };

  /** The run is over for good when nothing waits and nothing is written: what it did is reported. */
  function settle(project: string): void {
    const r = done.get(project);
    if (!r || running.has(project) || (queued.value[project]?.length ?? 0) > 0) return;
    done.delete(project);
    if (!disposed) report(project, r);
  }

  async function run(project: string): Promise<void> {
    if (running.has(project)) return;
    running.add(project);
    while (!disposed && !blocked(project)) {
      const task = queued.value[project]?.shift();
      if (task === undefined) break;
      sending.value[project] = task;
      const outcome = await send(project, task).catch((): CloseOutcome => ({
        refused: closeUnanswered(task),
        stops: true,
      }));
      sending.value[project] = undefined;
      if (disposed) break;
      const r = reportOf(project);
      if (outcome === 'closed') r.closed.push(task);
      else {
        r.refused.push({ task, message: outcome.refused });
        if (outcome.stops) {
          r.givenBack += queued.value[project]?.length ?? 0;
          queued.value[project] = [];
        }
      }
    }
    running.delete(project);
    settle(project);
  }

  const queueOf = (project: string): CloseQueue => ({ queued: queued.value[project] ?? [], sending: sending.value[project] });

  function add(project: string, tasks: string[]): void {
    for (const task of tasks) {
      if (holds(queueOf(project), task)) continue;
      (queued.value[project] ??= []).push(task);
    }
    if (!running.has(project) && (queued.value[project]?.length ?? 0) > 0) void run(project);
  }

  return {
    queued,
    sending,
    /** Queues one task, unless it is queued or being written already. */
    close: (project: string, task: string): void => add(project, [task]),
    /** Queues several at once, in order, leaving out those queued or being written already. */
    closeAll: add,
    /** Takes a queued task back; one whose write has started is past it. */
    takeBack(project: string, task: string): void {
      const waiting = queued.value[project];
      if (!waiting) return;
      queued.value[project] = waiting.filter((t) => t !== task);
      settle(project);
    },
    /** Starts a queue again after the write that held it has ended. */
    kick(project: string): void {
      if (!running.has(project)) void run(project);
    },
    /** Whether a project has a close queued or being written: its merges and landings wait for it. */
    busy: (project: string): boolean => closeBusy(queueOf(project)),
  };
}
