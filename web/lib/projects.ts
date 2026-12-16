import type { Attention, HousekeepingAnswer, Project } from '../api';
import { type CloseQueue, holds } from './closes';
import { reasonsOf } from './refusal';
import type { Tone } from './tones';

/** A connected project whose read has not landed yet: the Projects page lists it at once. */
export interface Reading {
  id: string;
  state: 'reading';
}

/** A project in the Projects page's list: read, or still being read. */
export type Listed = Project | Reading;

const isRead = (p: Listed): p is Project => p.state !== 'reading';

/** A person's write on a task from an item on a project's card: merging its pull request, landing it on staging. Closes have a queue of their own. */
export type ItemWrite = 'merge' | 'land';

/**
 * A write on a task from a project's card: under way, what Jig did, or what it refused, until dismissed; `board` when
 * the next step is on the project's Board — a landing Jig refused as not approved, which only the Board lands without review.
 */
export type ItemWriteState =
  | {
      task: string;
      write: ItemWrite;
      state: 'running';
    }
  | {
      task: string;
      write: ItemWrite;
      state: 'done';
      message: string;
    }
  | {
      task: string;
      write: ItemWrite;
      state: 'refused';
      message: string;
      board?: boolean;
    };

/**
 * The task an attention item on a project's card offers to close as done: Jig's "Merged: the task can be closed"
 * (`needs-consolidation`), for a task the project lists as closable, as its card on the board is.
 */
export function closableTask(project: Project, item: Attention): string | undefined {
  const task = item.subject.id;
  return project.state === 'ready' && item.kind === 'needs-consolidation' && task !== null && project.closable.includes(task)
    ? task
    : undefined;
}

/** Close all merged is offered from this many closable tasks on: one is Close task's. */
const CLOSE_ALL_FROM = 2;

/**
 * The tasks Close all merged would queue: those the card offers to close that the queue does not hold, or none when
 * fewer than `CLOSE_ALL_FROM` are left, so the button and its question agree.
 */
export function closeAllTasks(project: Project, items: readonly Attention[], queue: CloseQueue | undefined): string[] {
  const tasks = items.map((item) => closableTask(project, item)).filter((t): t is string => t !== undefined && !holds(queue, t));
  return tasks.length >= CLOSE_ALL_FROM ? tasks : [];
}

/**
 * The read to show once a write has been read after: the read taken, when it is ready and its revision is past the one
 * shown, which only grows. A read that a later one superseded never landed, and the next write must not go on the
 * revision it was made at. The same test as `newer` in `web/lib/knowledge.ts`, over a project's read.
 */
export function newerRead(read: Project | undefined, shown: Listed | undefined): Project | undefined {
  if (read?.state !== 'ready') return undefined;
  return shown?.state === 'ready' && shown.revision >= read.revision ? undefined : read;
}

/**
 * How many knowledge documents and changed linked files wait for the person's decision, as the project's own items say:
 * Jig gives the numbers only in their detail (`4 document(s) proposed`, `2 file(s)`). 0 with neither item.
 */
export const knowledgeWaiting = (attention: readonly Attention[]): number =>
  attention
    .filter((a) => a.kind === 'knowledge-proposed' || a.kind === 'sources-changed')
    .reduce((n, a) => n + (Number.parseInt(a.detail ?? '', 10) || 0), 0);

/** Housekeeping run from a project's card: under way, Jig's report once it ran, or why it did not, with Jig's reasons. */
export type HousekeepingState =
  | { state: 'running' }
  | {
      state: 'done';
      report: string[];
      /** What it changed, in a few words the server read from the report; `null` when it changed nothing. */
      summary: string | null;
    }
  | {
      state: 'refused';
      message: string;
      reasons: string[];
    };

/** Housekeeping's answer as a card and a project's page show it: Jig's report, or why it did not run, with Jig's reasons. */
export function housekeepingOf(answer: HousekeepingAnswer): HousekeepingState | undefined {
  if ('report' in answer) return { state: 'done', report: answer.report, summary: answer.summary };
  if ('error' in answer) return { state: 'refused', message: answer.error.message, reasons: reasonsOf(answer.error) };
  return undefined;
}

/** Refresh from a project's card: under way, what came of it in the page's words (`refreshReport`), or why it did not run. */
export type RefreshState =
  | { state: 'running' }
  | {
      state: 'done';
      tone: Tone;
      lines: string[];
    }
  | {
      state: 'refused';
      message: string;
    };

/** The projects by id, A–Z: case aside, and numbers by value, so `app2` comes before `app10`. */
export const byName = <P extends { id: string }>(projects: P[]): P[] =>
  [...projects].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true, sensitivity: 'base' }));

/** The projects whose id holds what was typed, whatever its case; every project when nothing is. */
export function matching<P extends { id: string }>(projects: P[], query: string): P[] {
  const typed = query.trim().toLowerCase();
  return typed ? projects.filter((p) => p.id.toLowerCase().includes(typed)) : projects;
}

/** Something to do there, or not readable. */
const needsYou = (p: Project): boolean => p.state !== 'ready' || p.attention.length > 0;

/**
 * The project whose card the workspace shows: the one asked for, if connected, even while it is read; else, once every
 * read has landed, the first that needs the person; else the first. Waiting keeps the card from jumping as reads land.
 */
export function chosen(projects: Listed[], wanted: string | undefined): Listed | undefined {
  const asked = projects.find((p) => p.id === wanted);
  if (asked || !projects.every(isRead)) return asked;
  return projects.find((p) => isRead(p) && needsYou(p)) ?? projects[0];
}

/** How far the first read of the projects has come; `undefined` once every one has landed. */
export function readProgress(projects: Listed[]):
  | {
      read: number;
      of: number;
    }
  | undefined {
  const read = projects.filter(isRead).length;
  return read < projects.length ? { read, of: projects.length } : undefined;
}

/**
 * The list with a project's own read in its place, while that place still waits for it. The first load's reads do not
 * go through `lastWins`: each answers for one project, and a project already there came from a workspace read, which
 * is as new or newer, so it stays.
 */
export const landed = (projects: Listed[], project: Project): Listed[] =>
  projects.map((p) => (p.id === project.id && !isRead(p) ? project : p));

/** The projects read so far, for what is worked out over read projects only (the upgrade lines, Upgrade all). */
export const readOnes = (projects: Listed[]): Project[] => projects.filter(isRead);

/**
 * The note on a project's card that its pull request facts may be old: Jig's housekeeping is stale and Jig UI is not
 * keeping them current — it does only for a Jig that rereads them and a forge that answered lately.
 */
export function prFactsNote(project: Project): string | null {
  if (project.state !== 'ready' || !project.housekeepingStale || project.forgeLive) return null;
  return 'Pull request facts may be out of date until Housekeeping runs.';
}
