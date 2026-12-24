import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  addItem,
  cancelPause,
  closeTask,
  decideKnowledge,
  fileItem,
  fileNewItem,
  fileTask,
  FORGE_REFRESH_JIG_VERSION,
  hasJig,
  housekeeping,
  housekeepingSummary,
  JigRefusal,
  JOURNAL_JIG_VERSION,
  JigShapeError,
  landTask,
  mergePr,
  landUpgrade,
  jigVersion,
  MIN_JIG_VERSION,
  moveInQueue,
  moveItem,
  planUpgrade,
  promoteTask,
  type QueueItem,
  readArtifact,
  readArtifacts,
  readKnowledge,
  readKnowledgeText,
  readQueue,
  readPrStatus,
  readReviewers,
  readSettings,
  readSourceDiff,
  readSpecText,
  readSpecs,
  readStatus,
  refresh as refreshClone,
  refreshForge,
  checkoutBase,
  ackStaging,
  readOwnStaging,
  readFinishedTasks,
  readPastTasks,
  readPastTasksInTurn,
  trashedUntil,
  type PastTask,
  depend as dependOn,
  undepend as undependOn,
  writeTask,
  readMachineJig,
  type MachineJig,
  readTasks,
  releaseNamed,
  pauseTask,
  requestPause,
  requestReview,
  resumeTask,
  runUpgrade,
  selfUpdate as runSelfUpdate,
  setPriority,
  setSetting,
  supports,
  type TaskSummary,
  unsetSetting,
  watchDir,
  writtenByReads,
} from '../jig/client.js';
import { personsAttention } from './attention.js';
import { addProject, type Project, readProjects, removeProject } from '../registry/projects.js';
import { type Watch, watchTree } from '../watch/watch.js';
import { mainCheckout } from './checkout.js';
import { scanFolder, tilde } from './scan.js';
import type {
  Attention,
  Change,
  DocumentDecision,
  FinishedTask,
  LandedAll,
  MergeWait,
  Machine,
  ProjectSource,
  ProjectSpecs,
  ProjectTasks,
  ProjectView,
  Refreshed,
  Refusal,
  SelfUpdateRun,
  ShownSpec,
  Spec,
  SpecPhase,
  Task,
  TaskCounts,
  TaskDetails,
  UpgradeRun,
  WorkspaceProject,
  Written,
} from './project-source.js';

/** Jig's version in the checkout: `null` when Jig is there but names no version Jig UI can read. A Jig too slow to answer throws its JigRefusal. */
async function version(root: string): Promise<string | null | undefined> {
  try {
    return await jigVersion(root);
  } catch (error) {
    if (error instanceof JigRefusal) throw error;
    return null;
  }
}

/** The main checkout `path` names, or why it cannot be connected. A Jig below the minimum can. */
async function connectable(path: string): Promise<{ root: string } | Refusal> {
  const checkout = await mainCheckout(path);
  if (checkout.kind === 'not-a-repository') {
    return { code: 'not-a-repository', message: 'This is not a directory inside a git repository.' };
  }
  if (checkout.kind === 'worktree') {
    return { code: 'worktree', message: "This is a worktree. Connect its clone's main checkout instead." };
  }
  if (!hasJig(checkout.root)) {
    return { code: 'no-jig', message: 'There is no Jig in this repository. Run jig init in it first.' };
  }
  return { root: checkout.root };
}

function count(tasks: TaskSummary[]): TaskCounts {
  return {
    active: tasks.filter((t) => t.status === 'active' && !t.paused).length,
    paused: tasks.filter((t) => t.paused).length,
    ready: tasks.filter((t) => t.status === 'ready' && !t.paused).length,
  };
}

type NotReady = Exclude<ProjectView, { state: 'ready' }>;

/** One read of a project: what the workspace, the board, each task's details and the specs show, and the revision it came from. */
type Read = {
  view: ProjectView;
  tasks: ProjectTasks;
  details: TaskDetails[];
  specs: ProjectSpecs;
  revision: number | null;
  /**
   * Set where the project's Jig has a journal of ended tasks. `kept` is how many finished tasks Jig keeps a workspace
   * of; `key` changes when the journal may have a task more that it does not keep, so it is worth reading again.
   */
  journal?: {
    kept: number;
    key: string;
  };
};

type Live = TaskSummary & { status: Task['status'] };

/** A roadmap item of `phases` by its handle. */
const itemIn = (phases: SpecPhase[], item: string) => phases.flatMap((p) => p.items).find((i) => i.id === item);
type Finished = TaskSummary & { status: FinishedTask['status'] };

/**
 * How many projects Upgrade all upgrades at once: each run mostly waits for CI in its own repository, but the first run on a
 * machine may raise a Keychain dialog for git or `gh`, and each is a copy of Jig and git.
 */
const UPGRADE_ALL_AT_ONCE = 3;

/** The writes on a finished task the page runs. */
const FINISHED_WRITES = ['archive', 'unarchive', 'drop-item'] as const;

/** A finished task as the list of them shows it, with the writes Jig offers on it. */
const fromWorkspace = (t: Finished): FinishedTask => ({
  id: t.id,
  status: t.status,
  offers: FINISHED_WRITES.filter((w) => t.actions.some((a) => a.id === w && a.offered)),
  class: t.class,
  createdAt: t.createdAt,
  goal: t.goal,
  updatedAt: t.updatedAt,
  pullRequest: t.pullRequest && { url: t.pullRequest.url, state: t.pullRequest.state },
  gone: null,
});

/** A task of Jig's journal as the list shows it: nothing that needs its workspace is offered on it. */
const fromJournal = (t: PastTask, trashTtl: string | null, now: Date): FinishedTask => ({
  id: t.id,
  status: t.status,
  offers: [],
  class: t.class,
  createdAt: t.createdAt,
  goal: null,
  updatedAt: t.closedAt,
  pullRequest: t.prUrl === null ? null : { url: t.prUrl, state: null },
  gone: { trash: trashedUntil(t.closedAt, trashTtl, now) },
});

const offers = (t: Live, action: string): boolean => t.actions.some((a) => a.id === action && a.offered);

/**
 * Ready and closable as done: Jig offers `close`, or the only thing between them is its forge cache — the knowledge
 * decision is recorded and the pull request is not known to be closed unmerged. The cache is written only by
 * `jig housekeeping`, so a project that has not run it lately offers no close for a merged task; the command asks the
 * forge itself and refuses one that has not merged.
 *
 * On the staging flow (`stagingFlow`) the pull request is the one into staging, and Jig 0.45.0's close command
 * closes the task once that one merged, before the work reached the base (fapost-lab/jig#509). There only housekeeping's `needs-consolidation`,
 * a merge into the base, makes a task closable.
 */
function closable(t: Live): boolean {
  if (t.status !== 'ready') return false;
  if (t.stagingFlow) return t.knowledgeConsolidated && t.parked === null && t.housekeepingFlags.includes('needs-consolidation');
  if (t.actions.some((a) => a.id === 'close' && a.offered)) return true;
  // Jig offers to merge its open pull request, which closes the task too: no second way beside it.
  if (offers(t, 'merge')) return false;
  return t.knowledgeConsolidated && t.pullRequest !== null && t.pullRequest.state !== 'closed';
}

/** What a card's dependencies are read against: the queue as shown, and the items still open in it. */
interface Waiting {
  queue: ShownQueue;
  open: ReadonlySet<string>;
}

/**
 * A live task as a board's card shows it, with its place in the queue if it has one. `waiting` holds the queue items
 * still open — live tasks (`task:<id>`) and open epics (`epic:<spec>`) —: a dependency on one of them, the task's own or its
 * epic's, is not met yet.
 */
const card = (t: Live, q: QueueItem | undefined, waiting: Waiting): Task => ({
  id: t.id,
  class: t.class,
  status: t.status,
  goal: t.goal,
  paused: t.paused,
  pauseRequest: t.pauseRequest,
  pauseRequestable: offers(t, 'request-pause'),
  // Jig also withholds the request, offering `pause`, from a started task whose pause is asked already: an agent
  // may be in one of its stages, so only a task nobody started is paused at once.
  pausable: t.branch === null && offers(t, 'pause') && !offers(t, 'request-pause'),
  resumable: offers(t, 'resume'),
  closable: closable(t),
  landable: offers(t, 'land'),
  // The gate is the person's only where Jig offers them `approve-gate`; under an unattended autopilot run it is the agent's.
  gateApprovable: offers(t, 'approve-gate'),
  // Jig offers it on every open pull request; on the board only a Review card's, the one into staging, asks.
  reviewRequestable: t.parked?.reason === 'review' && offers(t, 'request-review'),
  promotable: offers(t, 'promote'),
  mergeable: offers(t, 'merge'),
  // The forge is asked only when pressed; on the card only while the task can be neither merged nor landed from there.
  statusable: offers(t, 'pr-status') && !offers(t, 'merge') && !offers(t, 'land'),
  staging: t.staging,
  parked: t.parked,
  stagingFlow: t.stagingFlow,
  promotion: t.promotion,
  started: t.branch !== null,
  gate: t.gate?.state ?? null,
  autopilot: t.autopilot?.state ?? null,
  stage: t.autopilot?.state === 'on' || t.autopilot?.state === 'stopped' ? (t.autopilot.stage ?? null) : null,
  updatedAt: t.updatedAt,
  waitsFor: q
    ? [
        ...new Set(
          waitsFor(waiting.queue, q)
            .map((d) => d.on)
            .filter((on) => waiting.open.has(on)),
        ),
      ]
    : [],
  pullRequest: t.pullRequest,
  priority: q?.priority ?? null,
  queue: q ? { level: q.level, position: q.position } : null,
  spec: t.spec,
});

/**
 * The queue as the page shows it: the live tasks and the open epics. Jig keeps a finished task, or a finished epic, in
 * its queue until `jig queue remove`, which nothing runs for it.
 */
interface ShownQueue {
  tasks: QueueItem[];
  epics: QueueItem[];
}

/** A queued task's place among the tasks and epics of its level: 1 the first. */
function placeIn(
  queue: ShownQueue,
  q: QueueItem,
): {
  rank: number;
  of: number;
} {
  const level = [...queue.tasks, ...queue.epics].filter((i) => i.level === q.level).sort((a, b) => a.position - b.position);
  return { rank: level.indexOf(q) + 1, of: level.length };
}

/** What a queued task waits for, as Jig declares it, met or not: its own dependencies, then its epic's. */
const waitsFor = (queue: ShownQueue, q: QueueItem): TaskDetails['dependsOn'] => [
  ...q.dependsOn.map((d) => ({ ...d, through: null })),
  ...(queue.epics.find((e) => `epic:${e.id}` === q.level)?.dependsOn.map((d) => ({ ...d, through: q.level })) ?? []),
];

/** A live task in full; where its worktree is was never read, and an action Jig refuses is left out. */
const details = (t: Live, q: QueueItem | undefined, queue: ShownQueue, attention: Attention[], waiting: Waiting): TaskDetails => ({
  ...card(t, q, waiting),
  issue: t.issue,
  branch: t.branch,
  baseBranch: t.baseBranch,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
  knowledgeConsolidated: t.knowledgeConsolidated,
  worktree: t.worktree,
  gateBy: t.gate?.by ?? null,
  run: t.autopilot && {
    mode: t.autopilot.mode,
    stage: t.autopilot.stage,
    stageAt: t.autopilot.stageAt,
    stopReason: t.autopilot.stopReason,
    stopAt: t.autopilot.stopAt,
    phase: t.autopilot.phase,
  },
  housekeepingFlags: t.housekeepingFlags,
  actions: t.actions.filter((a) => a.offered).map(({ id, command }) => ({ id, command })),
  attention: attention.filter((a) => a.tasks.includes(t.id)),
  place: q ? placeIn(queue, q) : null,
  dependsOn: q ? waitsFor(queue, q) : [],
});

/**
 * Runs `read` on a connected project whose Jig Jig UI reads; a project gone, below the minimum, or
 * refusing the read comes back as its state instead.
 */
async function reading<T>({ id, path }: Project, read: (root: string, jigVersion: string) => Promise<T>): Promise<T | NotReady> {
  if (!existsSync(path)) return { id, state: 'unavailable', reason: 'missing' };
  let v: string | null | undefined;
  try {
    v = await version(path);
  } catch (error) {
    return { id, state: 'unreadable', code: (error as JigRefusal).code };
  }
  if (v === undefined) return { id, state: 'unavailable', reason: 'no-jig' };
  if (v === null || !supports(v)) return { id, state: 'unsupported', jigVersion: v, minimum: MIN_JIG_VERSION };
  try {
    return await read(path, v);
  } catch (error) {
    if (error instanceof JigShapeError) return { id, state: 'incompatible', jigVersion: v };
    // Only the code goes on: Jig's message may name a path.
    return { id, state: 'unreadable', code: error instanceof JigRefusal ? error.code : 'failed' };
  }
}

async function readProject(project: Project): Promise<Read> {
  const read = await reading(project, async (root, jigVersion) => {
    const [status, list, queue, specs] = await Promise.all([readStatus(root), readTasks(root), readQueue(root), readSpecs(root)]);
    // Every task Jig lists on the staging flow says so; a project with none listed tells it only in its settings.
    const stagingFlow = list.tasks.length > 0 ? list.tasks.some((t) => t.stagingFlow) : await settingsSayStaging(root);
    // Who merges a task's pull request depends on the person's `agent.git`: read only for an item about one to word.
    const agentGit = !stagingFlow && status.attention.some((a) => a.taskPullRequest !== undefined) ? await agentGitOf(root) : null;
    return { status, list, queue, specs, stagingFlow, agentGit, jigVersion };
  });
  if (!('list' in read)) return { view: read, tasks: read, details: [], specs: read, revision: null };
  const { status, list, queue, specs, stagingFlow, agentGit, jigVersion } = read;
  const open = new Set(specs.specs.filter((s) => s.epic?.state === 'open').map((s) => s.id));
  // Jig's own list holds the live ones; `finished` counts the closed and abandoned ones it left out, read on demand. A
  // task nobody started goes into its spec's epic only while the epic is open: Jig names a finished one too, and cuts
  // nothing from it.
  const live = list.tasks
    .filter((t): t is Live => t.status === 'active' || t.status === 'ready')
    .map((t) => (t.spec?.epic && t.branch === null && !open.has(t.spec.id) ? { ...t, spec: { ...t.spec, epic: false } } : t));
  const queued = new Map(queue.items.map((q) => [q.id, q]));
  const shownQueue = {
    tasks: queue.items.filter((q) => live.some((t) => t.id === q.id)),
    epics: queue.epics.filter((e) => open.has(e.id)),
  };
  const waiting = {
    queue: shownQueue,
    open: new Set([...live.map((t) => `task:${t.id}`), ...shownQueue.epics.map((e) => `epic:${e.id}`)]),
  };
  // The oldest of the reads the board is made of: a write against it is refused if anything was written after any of them.
  const revision = Math.min(status.revision, list.revision, queue.revision);
  // The list of finished tasks holds the archived ones too: the page brings them back from there.
  const kept = list.finished + list.archived;
  // A gate Jig lists but does not offer the person is the agent's: neither the count nor the task's page shows it.
  const attention = personsAttention(status.attention, (id) => live.some((t) => t.id === id && offers(t, 'approve-gate')));
  return {
    view: {
      id: project.id,
      state: 'ready',
      jigVersion,
      counts: count(live),
      attention,
      housekeepingStale: status.housekeepingStale,
      // Set from the project's last forge ask when the adapter keeps the read (`withForge`).
      forgeLive: false,
      origin: status.origin,
      stagingFlow,
      closable: live.filter(closable).map((t) => t.id),
      shipping: live.filter((t) => t.shipping !== null).map((t) => t.id),
      agentGit,
      revision,
    },
    tasks: {
      state: 'ready',
      tasks: live.map((t) => card(t, queued.get(t.id), waiting)),
      // With the journal's tasks once they are read, when the adapter keeps the read (`withPast`).
      finishedCount: kept,
      stagingFlow,
      revision,
    },
    details: live.map((t) => details(t, queued.get(t.id), shownQueue, attention, waiting)),
    // The specs are read beside the queue: a write of an epic carries the older of the two reads, or of the board's.
    specs: {
      state: 'ready',
      specs: ordered(specs.specs, queue.epics),
      revision: Math.min(revision, specs.revision),
    },
    revision,
    // Housekeeping writes its time as it starts and moves the workspaces after, so how many Jig keeps is in the key too.
    journal: supports(jigVersion, JOURNAL_JIG_VERSION) ? { kept, key: `${list.housekeepingRanAt ?? ''} ${kept}` } : undefined,
  };
}

/**
 * Whether a project's settings put it on Jig's staging flow (`git.flow`): one more Jig run, made only
 * for a project with no task listed, so its board shows Review and On staging before its first task. A read Jig refuses
 * leaves the two columns out, not the board; an answer in a shape JigClient does not read fails the read, as any does.
 */
async function settingsSayStaging(root: string): Promise<boolean> {
  const settings = await readSettings(root).catch((error: unknown) => {
    if (error instanceof JigRefusal) return null;
    throw error;
  });
  return settings?.keys.some((k) => k.key === 'git.flow' && k.value === 'staging') ?? false;
}

/** The person's `agent.git` in the clone, as `config keys` answers it; `null` when Jig refuses to say. */
async function agentGitOf(root: string): Promise<string | null> {
  const settings = await readSettings(root).catch((error: unknown) => {
    if (error instanceof JigRefusal) return null;
    throw error;
  });
  return settings?.keys.find((k) => k.key === 'agent.git')?.value ?? null;
}

/** The specs as the page shows them (`ProjectSpecs`): the queued epics by position, then the other open epics, then the rest. */
function ordered(specs: Spec[], epics: QueueItem[]): ShownSpec[] {
  const queued = new Map(epics.map((e) => [e.id, e]));
  const shown = specs.map((s) => {
    const q = s.epic?.state === 'open' ? queued.get(s.id) : undefined;
    return { ...s, queue: q ? { position: q.position, priority: q.priority } : null };
  });
  const rank = (s: ShownSpec) => (s.queue ? 0 : s.epic?.state === 'open' ? 1 : 2);
  return shown.sort((a, b) => rank(a) - rank(b) || (a.queue && b.queue ? a.queue.position - b.queue.position : 0));
}

/** The version Jig's `upgrade-available` item in a read names for this machine; none without the item. */
const upgradeTo = (read: Read): string | undefined =>
  read.view.state === 'ready' ? (read.view.attention.find((a) => a.kind === 'upgrade-available')?.versions?.to ?? undefined) : undefined;

/** Jig says a newer release than this machine's is out: `jig self-update` comes before the project's upgrade. */
const releaseOut = (read: Read): boolean => read.view.state === 'ready' && read.view.attention.some((a) => a.kind === 'release-available');

/** A read that may have caught Jig mid-write: worth one more try before it is believed. */
const torn = (read: Read): boolean => read.view.state === 'unreadable' || read.view.state === 'incompatible';

/**
 * Whether a project's pull request facts are worth asking the forge for now: its Jig rereads them on request, none of its
 * upgrades runs, and a live task has a pull request that may still change — one the cache does not know to be merged or
 * closed (a state not yet read counts) — or is being shipped. Without one the forge is not asked: nothing there can move.
 */
export function forgeFactsWanted(read: Pick<Read, 'view' | 'tasks'>, upgrading = false): boolean {
  const { view, tasks } = read;
  if (upgrading || view.state !== 'ready' || tasks.state !== 'ready' || !supports(view.jigVersion, FORGE_REFRESH_JIG_VERSION)) return false;
  const over = (state: string | null | undefined) => state === 'merged' || state === 'closed';
  return (
    view.shipping.length > 0 ||
    tasks.tasks.some((t) => (t.pullRequest !== null && !over(t.pullRequest.state)) || (t.promotion !== null && !over(t.promotion.state)))
  );
}

/** What the adapter knows of one connected project. */
interface Entry {
  project: Project;
  /** What the project shows now. */
  shown?: Read;
  /** The following `shown` was read in; a read from before it, or while not following, is not served from. */
  readIn?: number;
  /** `shown` was kept over one torn read; the next torn read is believed. */
  held: boolean;
  watch?: Watch;
  /** The read under way; a change meanwhile sets `dirty` for one more after it. */
  reading?: Promise<void>;
  dirty: boolean;
  /** Registered since the page last read the workspace: its first read is signalled too. */
  news: boolean;
  /** The upgrade started from the page, kept until dismissed or the next one starts. */
  upgrade?: UpgradeRun;
  /** The writes, and the on-demand reads (a task's documents, the settings, the finished tasks), under way: an upgrade starts once they have ended. */
  writes: Set<Promise<unknown>>;
  /**
   * The tasks of Jig's journal that the board's count adds to the ones Jig keeps, read in the background and kept over a
   * failed read; `key` is the read's they were read for.
   */
  past?: {
    key: string;
    ids: Set<string>;
  };
  /** A background read of the journal is under way: one at a time. */
  readingPast?: boolean;
  /** What the last read of the finished tasks offered on each: a write on one runs only when it is there. */
  finished?: Map<string, FinishedTask['offers']>;
  /**
   * The forge asks, kept over a stop and the next start: a page reopened within the interval asks no sooner than one
   * kept open. `written` is when Jig last answered that it wrote the forge cache.
   */
  forgeAsk?: {
    at: number;
    written?: number;
  };
  /** The logins the last read of the reviewers offered: a review is asked only of them. */
  reviewers?: Set<string>;
  /**
   * The pull request the page's last upgrade left open, kept until a landing brings it here: before housekeeping hears
   * of it, it is all that says the project waits — a `not-merged` Check merge must not forget it.
   */
  openPullRequest?: {
    to: string | null;
    url: string;
  };
}

export interface LocalOptions {
  /** How often every followed project is read again, for changes the system watcher dropped. */
  rescanMs?: number;
  quietMs?: number;
  maxWaitMs?: number;
  /** How often, while followed, the forge is asked for the pull requests of the projects that have one open. */
  forgeEveryMs?: number;
  /** How often the round looks for a project whose last ask is older than `forgeEveryMs`; a test gives its own. */
  forgeTickMs?: number;
  /** How this machine's Jig is read; a test gives its own. */
  readJig?: () => Promise<MachineJig | null>;
}

/**
 * The local adapter: the registry in the config directory, Jig run in each main checkout, and a
 * Watcher on each project's `.ai/` while someone listens. Then reads are served from what the
 * watch last read, and a change is signalled only when a new read differs from it.
 */
export function localSource(
  configDir: string,
  {
    rescanMs = 60_000,
    quietMs,
    maxWaitMs,
    forgeEveryMs = 3 * 60_000,
    forgeTickMs = Math.min(forgeEveryMs, 30_000),
    readJig = readMachineJig,
  }: LocalOptions = {},
): ProjectSource {
  const entries = new Map<string, Entry>();
  /** The last upgrade start or disconnect: they run one at a time, each checking what the one before changed. */
  let changing: Promise<unknown> = Promise.resolve();
  function oneAtATime<T>(change: () => Promise<T>): Promise<T> {
    const done = changing.then(change);
    changing = done.catch(() => undefined);
    return done;
  }
  /** The runs that change this machine's Jig or every project, kept until dismissed or the next one starts. */
  const machine: Omit<Machine, 'release' | 'landingAll'> = { selfUpdate: null, upgradeAll: null };
  /** Check all merges is under way. */
  let landingAll = false;

  /** The newest release any connected project's last read names. */
  function newestRelease(): string | null {
    let newest: string | null = null;
    for (const entry of entries.values()) {
      const read = entry.shown;
      if (read?.view.state !== 'ready') continue;
      for (const item of read.view.attention) {
        const named = releaseNamed(item);
        // `supports(a, b)` is a ≥ b.
        if (named && (newest === null || !supports(newest, named))) newest = named;
      }
    }
    return newest;
  }
  const listeners = new Set<(change: Change) => void>();
  let rescan: NodeJS.Timeout | undefined;
  let forge: NodeJS.Timeout | undefined;
  /** Facts the forge last wrote are called live for two rounds: one missed round is no reason to show the note. */
  const forgeLive = (entry: Entry): boolean =>
    entry.forgeAsk?.written !== undefined && Date.now() - entry.forgeAsk.written <= 2 * forgeEveryMs;
  /** A read as the page shows it: `forgeLive` is the adapter's to say, not Jig's version's. */
  const withForge = (entry: Entry, read: Read): Read =>
    read.view.state === 'ready' ? { ...read, view: { ...read.view, forgeLive: forgeLive(entry) } } : read;
  /** A read with the journal's tasks counted among the finished ones; one that is live on the board again is not. */
  const withPast = (entry: Entry, read: Read): Read => {
    if (!read.journal || read.tasks.state !== 'ready') return read;
    for (const task of read.tasks.tasks) entry.past?.ids.delete(task.id);
    return { ...read, tasks: { ...read.tasks, finishedCount: read.journal.kept + (entry.past?.ids.size ?? 0) } };
  };
  /** The forge round under way: the next tick does not start another beside it. */
  let asking = false;
  /** Counts the times following started; a read that finishes after a stop belongs to none. */
  let session = 0;
  const following = (): boolean => rescan !== undefined;
  /** The ids the last sweep of this following found registered; none before its first. */
  let known: Set<string> | undefined;

  const entryOf = (project: Project): Entry => {
    let entry = entries.get(project.id);
    if (!entry) entries.set(project.id, (entry = { project, held: false, dirty: false, news: false, writes: new Set() }));
    return entry;
  };

  /** Keeps what was shown over one torn read; otherwise the read is what the project shows. */
  function settle(entry: Entry, read: Read): void {
    // While following, only a read this following showed is kept: one from before it was never shown through it.
    const ours = !following() || entry.readIn === session;
    if (torn(read) && entry.shown && !torn(entry.shown) && !entry.held && ours) {
      entry.held = true;
      return;
    }
    entry.held = false;
    entry.shown = read;
    entry.readIn = following() ? session : undefined;
  }

  /**
   * Reads the project again — one read at a time — and signals when what it shows changed. The
   * first read since following started signals nothing: every page reads when its stream opens.
   */
  function refresh(entry: Entry, news = false): Promise<void> {
    entry.news ||= news;
    // Jig replaces its own scripts while it upgrades: a read could run one half placed. The run reads once it ends.
    if (entry.upgrade?.state === 'running' && entry.shown) return Promise.resolve();
    if (entry.reading) {
      entry.dirty = true;
      return entry.reading;
    }
    entry.reading = (async () => {
      do {
        entry.dirty = false;
        const was = entry.readIn;
        const read = await readProject(entry.project);
        // Taken just before the read is kept: the journal's count may have landed while Jig ran.
        const before = JSON.stringify(entry.shown);
        settle(entry, withPast(entry, withForge(entry, read)));
        // Compared only with a read of this following, checked once the read is in: one from before
        // it, or from a following that ended meanwhile, was never shown through this one.
        const changed = following() && was === session && JSON.stringify(entry.shown) !== before;
        // News lasts one read: one made while nobody listens tells nobody, and must not tell the next listener.
        const news = entry.news;
        entry.news = false;
        if (following() && entries.get(entry.project.id) === entry && (news || changed)) {
          signal({ id: entry.project.id, revision: entry.shown?.revision ?? null });
        }
        readPast(entry);
      } while (entry.dirty);
    })().finally(() => (entry.reading = undefined));
    return entry.reading;
  }

  /**
   * Reads Jig's journal in the background when what the project shows says it may hold tasks not yet counted. Nothing
   * waits for it but an upgrade, which finds it among the writes; its failure is silent and the next read tries again.
   */
  function readPast(entry: Entry): void {
    const key = entry.shown?.journal?.key;
    // Asked again once a slot is free: an upgrade may have started, or the project been disconnected, meanwhile.
    const wanted = () => entry.upgrade?.state !== 'running' && entries.get(entry.project.id) === entry;
    if (key === undefined || entry.past?.key === key || entry.readingPast || !wanted()) return;
    entry.readingPast = true;
    const run: Promise<void> = readPastTasksInTurn(entry.project.path, wanted)
      .then((tasks) => {
        entry.readingPast = false;
        if (!tasks) return;
        entry.past = { key, ids: new Set(tasks.map((t) => t.id)) };
        showPast(entry);
        readPast(entry);
      })
      .catch(() => {
        entry.readingPast = false;
      })
      .finally(() => entry.writes.delete(run));
    entry.writes.add(run);
  }

  /** Counts the journal just read in what the project shows, and signals when the number there changed. */
  function showPast(entry: Entry): void {
    const shown = entry.shown;
    if (!shown || shown.tasks.state !== 'ready') return;
    const count = shown.tasks.finishedCount;
    entry.shown = withPast(entry, shown);
    if (entry.shown.tasks.state !== 'ready' || entry.shown.tasks.finishedCount === count) return;
    if (following() && entry.readIn === session && entries.get(entry.project.id) === entry) {
      signal({ id: entry.project.id, revision: entry.shown.revision });
    }
  }

  function signal(change: Change): void {
    for (const listener of listeners) listener(change);
  }

  /** Tells the listeners that what the project shows beyond Jig's read — its upgrade — changed. */
  function signalUpgrade(entry: Entry): void {
    if (following() && entries.get(entry.project.id) === entry) signal({ id: entry.project.id, revision: entry.shown?.revision ?? null });
  }

  /** A self-update, an Upgrade all or a project's upgrade is under way: the next one waits for it to end. */
  const anyRunning = (): boolean =>
    landingAll ||
    machine.selfUpdate?.state === 'running' ||
    machine.upgradeAll?.state === 'running' ||
    [...entries.values()].some((e) => e.upgrade?.state === 'running');

  /** Tells the listeners that the machine's runs changed: through every project followed, the page reads the workspace. */
  function signalMachine(): void {
    if (!following()) return;
    for (const [id, entry] of entries) signal({ id, revision: entry.shown?.revision ?? null });
  }

  /** The machine's Jig being read, shared by every read asked meanwhile. */
  let reading: Promise<(MachineJig & { updatable: boolean }) | null> | undefined;

  /**
   * The main checkout whose Jig hands `jig self-update` to the machine's: one whose last read says a release is out —
   * a Jig that knows the command — else the first connected project with a Jig.
   */
  async function selfUpdateRoot(): Promise<string | undefined> {
    const projects = (await readProjects(configDir).catch(() => [])).filter((p) => hasJig(p.path));
    const saysRelease = (id: string): boolean => {
      const read = entries.get(id)?.shown;
      return read !== undefined && releaseOut(read);
    };
    return (projects.find((p) => saysRelease(p.id)) ?? projects[0])?.path;
  }

  /**
   * Updates this machine's Jig through the project in `root`, then reads every connected project again: each now shows
   * the upgrade the new Jig makes. The run is marked at once, before the first await.
   */
  async function updatingMachine(root: string): Promise<Exclude<SelfUpdateRun, { state: 'running' }>> {
    machine.selfUpdate = { state: 'running', since: new Date().toISOString() };
    signalMachine();
    let run: Exclude<SelfUpdateRun, { state: 'running' }>;
    try {
      run = { state: 'done', at: '', said: await runSelfUpdate(root) };
    } catch (error) {
      run = { state: 'failed', at: '', reasons: error instanceof JigRefusal ? error.reasons : [] };
    }
    run = { ...run, at: new Date().toISOString() };
    machine.selfUpdate = run;
    const projects = await readProjects(configDir).catch(() => []);
    await Promise.allSettled(projects.map((p) => refresh(entryOf(p))));
    signalMachine();
    return run;
  }

  /**
   * Upgrades every connected project that shows an upgrade, up to `UPGRADE_ALL_AT_ONCE` side by side, after this
   * machine's Jig when a release is out. It ends only when every run it started has.
   */
  async function upgradingAll(): Promise<void> {
    const upgraded: string[] = [];
    const skipped: string[] = [];
    let failed: string[] | null = null;
    const since = machine.upgradeAll?.state === 'running' ? machine.upgradeAll.since : new Date().toISOString();
    /** The projects whose run is under way, and those that wait for a place in the pool. */
    const running: string[] = [];
    let waiting: string[] = [];
    const progress = (): void => {
      machine.upgradeAll = { state: 'running', since, current: [...running], waiting: [...waiting], upgraded: [...upgraded] };
      signalMachine();
    };
    try {
      const projects = await readProjects(configDir).catch(() => []);
      if ((await Promise.all(projects.map(shown))).some(releaseOut)) {
        const root = await selfUpdateRoot();
        const run = root ? await updatingMachine(root) : undefined;
        if (!run) failed = ['No connected project has a Jig to run jig self-update through.'];
        else if (run.state === 'failed') failed = run.reasons.length ? run.reasons : ['jig self-update failed.'];
      }
      if (!failed) {
        const todo = [...projects];
        // Those that show an upgrade wait for a place; the others are left alone when their turn comes.
        const wanted = new Set<string>();
        for (const project of projects) if (upgradeTo(await shown(project)) !== undefined) wanted.add(project.id);
        const queued = (): string[] => todo.filter((p) => wanted.has(p.id)).map((p) => p.id);
        waiting = queued();
        progress();
        /** A project that is no longer in the queue, disconnected or left alone at its turn, no longer waits. */
        const leftQueue = (): undefined => {
          waiting = queued();
          progress();
          return undefined;
        };
        /** Takes the next project in turn until none is left; one whose run throws has ended, and the others go on. */
        const work = async (): Promise<void> => {
          for (let project = todo.shift(); project; project = todo.shift()) {
            const id = project.id;
            const picking = project;
            try {
              // Picked in turn with disconnects, as a single upgrade starts: one disconnected meanwhile is never upgraded,
              // and one marked running cannot be disconnected.
              const entry = await oneAtATime(async () => {
                if (!(await readProjects(configDir).catch(() => [])).some((p) => p.id === id)) return leftQueue();
                const picked = entryOf(picking);
                const to = upgradeTo(await shown(picking));
                if (to === undefined || picked.upgrade?.state === 'running') {
                  skipped.push(id);
                  return leftQueue();
                }
                running.push(id);
                waiting = queued();
                progress();
                picked.upgrade = { state: 'running', since: new Date().toISOString(), to };
                signalUpgrade(picked);
                return picked;
              });
              if (!entry) continue;
              try {
                await upgrading(entry);
              } finally {
                // Jig ran in it, whatever came after: the summary keeps it, and its card says what it came to.
                upgraded.push(id);
                running.splice(running.indexOf(id), 1);
                progress();
              }
            } catch {
              // This run is over, as far as Upgrade all goes: what it came to is on the project's card.
            }
          }
        };
        await Promise.allSettled(Array.from({ length: Math.min(UPGRADE_ALL_AT_ONCE, todo.length) }, work));
      }
    } finally {
      machine.upgradeAll = { state: 'done', at: new Date().toISOString(), upgraded, skipped, failed };
      signalMachine();
    }
  }

  /** The project's last read when an upgrade may start from it: ready and naming a version to upgrade to. */
  async function upgradable(id: string): Promise<
    | {
        entry: Entry;
        to: string;
      }
    | {
        state: 'refused';
        code: string;
      }
    | NotReady
    | undefined
  > {
    const project = (await readProjects(configDir)).find((p) => p.id === id);
    if (!project) return undefined;
    const read = await shown(project);
    if (read.view.state !== 'ready') return read.view;
    const entry = entryOf(project);
    // One upgrade at a time on this machine: a self-update or an Upgrade all under way holds every project's.
    if (
      entry.upgrade?.state === 'running' ||
      machine.selfUpdate?.state === 'running' ||
      machine.upgradeAll?.state === 'running' ||
      landingAll
    ) {
      return { state: 'refused', code: 'running' };
    }
    const to = upgradeTo(read);
    return to === undefined ? { state: 'refused', code: 'not-found' } : { entry, to };
  }

  /**
   * The project's upgrade that waits for its pull request: Jig's item for it (the project's own Jig), or the pull
   * request the page's last upgrade left open — before housekeeping hears of it.
   */
  function mergeWaitOf(read: Read, entry: Entry): MergeWait | undefined {
    if (read.view.state !== 'ready') return undefined;
    const item = read.view.attention.find((a) => a.kind === 'upgrade-pull-request-waiting' || a.kind === 'upgrade-pull-request-merged');
    if (item?.pullRequest)
      return { state: item.kind === 'upgrade-pull-request-merged' ? 'merged' : 'open', to: item.pullRequest.to, url: item.url };
    return entry.openPullRequest && { state: 'open', ...entry.openPullRequest };
  }

  /** The project when its upgrade pull request may be checked now, marked running before the first await by the caller. */
  async function landable(
    id: string,
    checkAll: boolean,
  ): Promise<
    | {
        entry: Entry;
        to: string;
      }
    | {
        state: 'refused';
        code: string;
      }
    | NotReady
    | undefined
  > {
    const project = (await readProjects(configDir)).find((p) => p.id === id);
    if (!project) return undefined;
    const read = await shown(project);
    if (read.view.state !== 'ready') return read.view;
    const entry = entryOf(project);
    const busy = entry.upgrade?.state === 'running' || machine.selfUpdate?.state === 'running' || machine.upgradeAll?.state === 'running';
    if (busy || (!checkAll && landingAll)) return { state: 'refused', code: 'running' };
    const wait = mergeWaitOf(read, entry);
    return wait === undefined ? { state: 'refused', code: 'not-found' } : { entry, to: wait.to ?? '' };
  }

  /** Lands the upgrade, then keeps what it came to — refused `not-merged` included — and reads the project again. */
  async function landing(entry: Entry): Promise<Exclude<UpgradeRun, { state: 'running' }>> {
    await Promise.allSettled([entry.reading, ...entry.writes]);
    let run: Exclude<UpgradeRun, { state: 'running' }>;
    try {
      run = { state: 'done', at: '', upgrade: await landUpgrade(entry.project.path) };
    } catch (error) {
      run =
        error instanceof JigRefusal
          ? { state: 'refused', at: '', code: error.code, reasons: error.reasons }
          : { state: 'refused', at: '', code: 'failed', reasons: [] };
    }
    run = { ...run, at: new Date().toISOString() };
    entry.upgrade = run;
    // Brought here, or nothing left to bring: the pull request no longer waits. A refusal leaves it waiting.
    if (run.state === 'done') entry.openPullRequest = undefined;
    await refresh(entry);
    signalUpgrade(entry);
    return run;
  }

  /** Marks the project landing and starts it; one at a time with upgrade starts and disconnects. */
  function startLanding(id: string, checkAll = false) {
    return oneAtATime(
      async (): Promise<
        | { run: ReturnType<typeof landing> }
        | {
            state: 'refused';
            code: string;
          }
        | NotReady
        | undefined
      > => {
        const found = await landable(id, checkAll);
        if (!found || !('entry' in found)) return found;
        found.entry.upgrade = { state: 'running', since: new Date().toISOString(), to: found.to, landing: true };
        signalUpgrade(found.entry);
        return { run: landing(found.entry) };
      },
    );
  }

  /** Runs the upgrade to its end, then keeps what it came to and reads the project again. */
  async function upgrading(entry: Entry): Promise<void> {
    // A read or a write under way runs Jig in the same checkout.
    await Promise.allSettled([entry.reading, ...entry.writes]);
    let run: UpgradeRun;
    try {
      run = { state: 'done', at: '', upgrade: await runUpgrade(entry.project.path) };
    } catch (error) {
      run =
        error instanceof JigRefusal
          ? { state: 'refused', at: '', code: error.code, reasons: error.reasons }
          : { state: 'refused', at: '', code: 'failed', reasons: [] };
    }
    entry.upgrade = { ...run, at: new Date().toISOString() };
    const git = run.state === 'done' ? run.upgrade.git : null;
    if (run.state === 'done' && git?.pullRequest && !git.merged) entry.openPullRequest = { to: run.upgrade.to, url: git.pullRequest };
    await refresh(entry);
    signalUpgrade(entry);
  }

  /** What the project shows: from the watch while following, read through Jig otherwise. */
  async function shown(project: Project): Promise<Read> {
    const entry = entryOf(project);
    if (!(following() && entry.shown && entry.readIn === session)) await (entry.reading ?? refresh(entry));
    return entry.shown as Read;
  }

  function follow(entry: Entry): void {
    if (entry.watch?.open) return;
    entry.watch = watchTree(watchDir(entry.project.path), {
      ignore: writtenByReads,
      onChange: () => void refresh(entry),
      quietMs,
      maxWaitMs,
    });
  }

  /**
   * Follows every registered project and reads it again; forgets one no longer registered, such as
   * one a read in flight brought back after its disconnect.
   */
  async function sweep(): Promise<void> {
    // An unreadable registry is the page's to show, through its own read.
    const projects = await readProjects(configDir).catch(() => undefined);
    if (!projects || !following()) return;
    const ids = new Set(projects.map((p) => p.id));
    const before = known;
    known = ids;
    for (const [id, entry] of entries) {
      if (ids.has(id)) continue;
      entry.watch?.close();
      entries.delete(id);
    }
    for (const project of projects) {
      const entry = entryOf(project);
      follow(entry); // a watcher that failed, or a directory that came back
      void refresh(entry, before !== undefined && !before.has(project.id)); // one another Jig UI connected
    }
  }

  /**
   * Asks the forge, one project at a time, for the pull requests of those that have one open and were last asked longer
   * than an interval ago. Nothing is read again here but for the note's sake: Jig writes the forge cache, and the clone's
   * revision rises only if a fact changed — the watch then reads the project. A failure, or a forge that cannot be asked,
   * is the next round's to try again.
   */
  async function askForge(): Promise<void> {
    if (asking) return;
    asking = true;
    const of = session;
    try {
      for (const entry of [...entries.values()]) {
        if (!following() || session !== of) return;
        if (entries.get(entry.project.id) !== entry) continue;
        const read = entry.shown;
        if (!read || entry.readIn !== of || !forgeFactsWanted(read, entry.upgrade?.state === 'running')) continue;
        if (entry.forgeAsk && Date.now() - entry.forgeAsk.at < forgeEveryMs) continue;
        // A read or a write under way runs Jig in the same checkout.
        await Promise.allSettled([entry.reading, ...entry.writes]);
        if (!following() || session !== of || entry.upgrade?.state === 'running') continue;
        // Kept among the writes, so an upgrade or a landing starts once the ask has ended.
        const ask = refreshForge(entry.project.path).catch(() => undefined);
        entry.writes.add(ask);
        const answer = await ask.finally(() => entry.writes.delete(ask));
        const now = Date.now();
        const wasLive = forgeLive(entry);
        entry.forgeAsk = { at: now, written: answer?.outcome === 'written' ? now : entry.forgeAsk?.written };
        // The note goes once the facts are live; a changed fact reads the project by itself, this one changes none.
        if (forgeLive(entry) !== wasLive && entries.get(entry.project.id) === entry) await refresh(entry);
      }
    } finally {
      asking = false;
    }
  }

  function start(): void {
    session++;
    known = undefined;
    rescan = setInterval(() => void sweep(), rescanMs);
    rescan.unref();
    // Often enough that a page opened and closed within the interval still gets its round; each project is asked once per interval.
    forge = setInterval(() => void askForge(), forgeTickMs);
    forge.unref();
    void sweep();
  }

  /** Stops following; what was read while following may be old by the next subscribe, so it goes. */
  function stop(): void {
    clearInterval(rescan);
    rescan = undefined;
    clearInterval(forge);
    forge = undefined;
    for (const entry of entries.values()) {
      entry.watch?.close();
      entry.watch = undefined;
      // A project being upgraded keeps its read: it is read again only once the upgrade ends.
      if (entry.upgrade?.state !== 'running') entry.shown = undefined;
      entry.held = false;
    }
  }

  /**
   * Runs a write in a project once every task it names is live in what the project shows — so nothing but an id
   * Jig itself listed reaches Jig's arguments; a new task's id names none, and the HTTP boundary checks it against
   * Jig's grammar instead — then reads the project again, refused or not: the page reads next. `taskIds` are among
   * the live tasks of the last read and pass `allowed` there, `specIds` among its specs with an open epic; `write` gets
   * that read for checks of its own. A note it answers goes on with `written`.
   */
  async function writing(
    id: string,
    taskIds: string[],
    write: (root: string, read: Read) => Promise<string | string[] | Refreshed | Extract<Written, { state: 'written' }> | null | void>,
    specIds: string[] = [],
    allowed: (task: Task) => boolean = () => true,
  ): Promise<Written | undefined> {
    const project = (await readProjects(configDir)).find((p) => p.id === id);
    if (!project) return undefined;
    const read = await shown(project);
    const { view, tasks, specs } = read;
    if (view.state !== 'ready') return view;
    if (tasks.state !== 'ready') return tasks;
    const open = specs.state === 'ready' ? specs.specs.filter((s) => s.epic?.state === 'open').map((s) => s.id) : [];
    if (!taskIds.every((t) => tasks.tasks.some((live) => live.id === t && allowed(live))) || !specIds.every((s) => open.includes(s))) {
      return { state: 'refused', code: 'not-found' };
    }
    const entry = entryOf(project);
    // Jig replaces its own scripts while it upgrades: the write waits for the person to try again.
    if (entry.upgrade?.state === 'running') return { state: 'refused', code: 'upgrading' };
    let written: Written = { state: 'written' };
    const run = write(project.path, read);
    entry.writes.add(run);
    try {
      const note = await run;
      if (Array.isArray(note)) written = { state: 'written', report: note };
      else if (typeof note === 'object' && note) written = 'state' in note ? note : { state: 'written', refreshed: note };
      else if (note) written = { state: 'written', note };
    } catch (error) {
      // Only the code goes on, and reasons Jig UI cut the paths out of: Jig's message may name a path. An answer in a
      // form this Jig UI does not read came from a later Jig, which may have made the change: `incompatible`.
      written =
        error instanceof JigRefusal && error.reasons.length > 0
          ? { state: 'refused', code: error.code, reasons: error.reasons }
          : {
              state: 'refused',
              code: error instanceof JigRefusal ? error.code : error instanceof JigShapeError ? 'incompatible' : 'failed',
            };
    } finally {
      entry.writes.delete(run);
    }
    await refresh(entry);
    return written;
  }

  /**
   * A roadmap write, run only once the last read shows the spec, and in the roadmap the
   * page shows — the one waiting on the spec's branch when there is one, where Jig resolves an item — what `names`
   * checks: the phase, the items. Anything else is `not-found`, Jig not run.
   */
  function roadmapWriting(
    id: string,
    specId: string,
    names: (phases: SpecPhase[]) => boolean,
    write: (root: string, read: Read) => Promise<string | null>,
  ): Promise<Written | undefined> {
    return writing(id, [], async (root, read) => {
      const spec = read.specs.state === 'ready' ? read.specs.specs.find((s) => s.id === specId) : undefined;
      if (!spec || !names(spec.waiting?.phases ?? spec.phases)) throw new JigRefusal('not-found');
      return write(root, read);
    });
  }

  /**
   * Reads through the project's Jig in its main checkout on demand, as the board's read holds none: a task's documents —
   * Jig finds a worktree task's workspace itself —, the settings or the finished tasks; kept nowhere, so a failure is its
   * answer and leaves what the project shows alone. With `taskId`, `null` for a task not live in the last
   * read, Jig not run, or a document Jig does not have. Ready, it answers with the project's Jig version; a project
   * below the minimum answers as it is read, `unsupported`. While the project upgrades it runs no Jig there
   * (`unreadable`, `upgrading`), and an upgrade waits for a read under way.
   */
  async function onDemand<T>(
    id: string,
    read: (root: string, jigVersion: string) => Promise<T>,
    taskId?: string,
    /** The action Jig must offer on that task in the last read, for a read the action is. */
    action?: string,
  ): Promise<
    | {
        state: 'ready';
        read: T | null;
        jigVersion: string;
      }
    | Exclude<ProjectView, { state: 'ready' }>
    | undefined
  > {
    const project = (await readProjects(configDir)).find((p) => p.id === id);
    if (!project) return undefined;
    const { view, details } = await shown(project);
    if (view.state !== 'ready') return view;
    const { jigVersion } = view;
    // Only a live task's id reaches Jig, never one the address made up (`--help`).
    const live = details.find((t) => t.id === taskId);
    if (taskId !== undefined && (!live || (action !== undefined && !live.actions.some((a) => a.id === action)))) {
      return { state: 'ready', read: null, jigVersion };
    }
    const entry = entryOf(project);
    // Jig replaces its own scripts while it upgrades (adr-20261027-upgrading-a-project-runs-in-the-background).
    if (entry.upgrade?.state === 'running') return { id, state: 'unreadable', code: 'upgrading' };
    const run = read(project.path, jigVersion);
    const held = run.then(
      () => {},
      () => {},
    );
    entry.writes.add(held);
    try {
      return { state: 'ready', read: await run, jigVersion };
    } catch (error) {
      if (error instanceof JigRefusal && error.code === 'not-found') return { state: 'ready', read: null, jigVersion };
      if (error instanceof JigShapeError) return { id, state: 'incompatible', jigVersion };
      // Only the code goes on: Jig's message may name a path.
      return { id, state: 'unreadable', code: error instanceof JigRefusal ? error.code : 'failed' };
    } finally {
      entry.writes.delete(held);
    }
  }

  /** A project as the workspace shows it: what its read says, and the upgrade started from the page. */
  const listed = async (project: Project): Promise<WorkspaceProject> => {
    const read = await shown(project);
    const entry = entryOf(project);
    const wait = mergeWaitOf(read, entry);
    return { ...read.view, upgrade: entry.upgrade ?? null, ...(wait ? { mergeWait: wait } : {}) };
  };

  return {
    async workspace() {
      return Promise.all((await readProjects(configDir)).map(listed));
    },
    async connected() {
      return (await readProjects(configDir)).map((p) => p.id);
    },
    async project(id) {
      const project = (await readProjects(configDir)).find((p) => p.id === id);
      return project && listed(project);
    },
    async connect(path) {
      const found = await connectable(path);
      if ('code' in found) return found;
      const { project, created } = await addProject(configDir, found.root);
      const entry = entryOf(project);
      if (following()) follow(entry);
      // News too when another Jig UI registered it since the last sweep: this page has not heard of it.
      const news = created || (known !== undefined && !known.has(project.id));
      known?.add(project.id);
      await refresh(entry, news);
      return { project: (entry.shown as Read).view, created };
    },
    async scan(folder) {
      const root = await realpath(folder ?? homedir()).catch(() => undefined);
      if (root === undefined || !(await stat(root).catch(() => undefined))?.isDirectory()) {
        return { code: 'not-a-folder', message: 'There is no folder at this path.' };
      }
      const home = await realpath(homedir()).catch(() => homedir());
      const connected = new Set((await readProjects(configDir)).map((p) => p.path));
      const { found, ...rest } = await scanFolder(root, { home, connected });
      return { folder: tilde(root, home), found: found.map((path) => ({ path: tilde(path, home) })), ...rest };
    },
    async tasks(id) {
      const project = (await readProjects(configDir)).find((p) => p.id === id);
      return project && (await shown(project)).tasks;
    },
    async task(id, taskId) {
      const project = (await readProjects(configDir)).find((p) => p.id === id);
      if (!project) return undefined;
      const read = await shown(project);
      if (read.tasks.state !== 'ready') return read.tasks;
      return {
        state: 'ready',
        task: read.details.find((t) => t.id === taskId) ?? null,
        revision: read.tasks.revision,
      };
    },
    async finished(id) {
      const answer = await onDemand(id, async (root, jigVersion) => {
        const journal = supports(jigVersion, JOURNAL_JIG_VERSION);
        // All are waited for, as `readFinishedTasks` waits for its runs: an upgrade must find no Jig still running.
        const [list, ended, settings] = await Promise.allSettled([
          readFinishedTasks(root),
          journal ? readPastTasks(root) : null,
          journal ? readSettings(root) : null,
        ]);
        // Only the lists' failure is the read's: without the journal the list is what Jig keeps.
        if (list.status === 'rejected') throw list.reason;
        const setting = settings.status === 'fulfilled' ? settings.value?.keys.find((k) => k.key === 'housekeeping.trash_ttl') : undefined;
        return {
          list: list.value,
          journal: ended.status === 'fulfilled' ? ended.value : null,
          older: !journal ? ('none' as const) : ended.status === 'fulfilled' ? ('listed' as const) : ('unread' as const),
          trashTtl: setting?.value ?? setting?.default ?? null,
        };
      });
      if (answer?.state !== 'ready') return answer;
      // Named no task, the read is `null` only when Jig refused the lists as `not-found`: an empty list then.
      const read = answer.read ?? { list: { tasks: [], revision: 0 }, journal: null, older: 'none' as const, trashTtl: null };
      const kept = read.list.tasks
        .filter((t): t is Finished => t.status === 'consolidated' || t.status === 'abandoned' || t.status === 'archived')
        .map(fromWorkspace);
      // A task Jig still keeps a workspace of is shown from it, whatever the journal says.
      const ids = new Set(kept.map((t) => t.id));
      const now = new Date();
      const older = (read.journal ?? []).filter((t) => !ids.has(t.id)).map((t) => fromJournal(t, read.trashTtl, now));
      const tasks = [...kept, ...older].sort((a, b) => (a.id < b.id ? -1 : 1));
      const entry = entries.get(id);
      if (entry) entry.finished = new Map(tasks.map((t) => [t.id, t.offers]));
      return { state: 'ready', tasks, older: read.older, revision: read.list.revision };
    },
    async artifacts(id, taskId) {
      const answer = await onDemand(id, (root) => readArtifacts(root, taskId), taskId);
      return answer?.state === 'ready' ? { state: 'ready', artifacts: answer.read } : answer;
    },
    async artifact(id, taskId, kind) {
      const answer = await onDemand(id, (root) => readArtifact(root, taskId, kind), taskId);
      return answer?.state === 'ready' ? { state: 'ready', artifact: answer.read && { ...answer.read, kind } } : answer;
    },
    async specs(id) {
      const project = (await readProjects(configDir)).find((p) => p.id === id);
      return project && (await shown(project)).specs;
    },
    async readAgain(id) {
      const project = (await readProjects(configDir)).find((p) => p.id === id);
      if (!project) return undefined;
      const entry = entryOf(project);
      await refresh(entry);
      return (entry.shown as Read).view;
    },
    move(id, taskId, place, revision) {
      const named = typeof place === 'object' ? [taskId, 'after' in place ? place.after : place.before] : [taskId];
      return writing(id, named, (root) => moveInQueue(root, `task:${taskId}`, place, revision));
    },
    moveEpic(id, specId, place, revision) {
      const named = typeof place === 'object' ? [specId, 'after' in place ? place.after : place.before] : [specId];
      return writing(id, [], (root) => moveInQueue(root, `epic:${specId}`, place, revision), named);
    },
    prioritiseEpic(id, specId, priority, revision) {
      return writing(id, [], (root) => setPriority(root, `epic:${specId}`, priority, revision), [specId]);
    },
    prioritise(id, taskId, priority, revision) {
      return writing(id, [taskId], (root) => setPriority(root, `task:${taskId}`, priority, revision));
    },
    requestPause(id, taskId, revision) {
      return writing(id, [taskId], (root) => requestPause(root, taskId, revision));
    },
    pause(id, taskId, revision) {
      return writing(
        id,
        [taskId],
        (root) => pauseTask(root, taskId, revision),
        [],
        (t) => t.pausable,
      );
    },
    cancelPause(id, taskId, revision) {
      return writing(id, [taskId], (root) => cancelPause(root, taskId, revision));
    },
    resume(id, taskId, revision) {
      return writing(id, [taskId], (root) => resumeTask(root, taskId, revision));
    },
    close(id, taskId, revision) {
      return writing(
        id,
        [taskId],
        (root) => closeTask(root, taskId, revision),
        [],
        (t) => t.closable,
      );
    },
    act(id, taskId, write, reason, revision) {
      return writing(id, [], async (root, read) => {
        // A live task's offer is the board's; one that is not live, the last finished read's.
        const live = read.details.find((t) => t.id === taskId);
        const offers: string[] = live ? live.actions.map((a) => a.id) : (entries.get(id)?.finished?.get(taskId) ?? []);
        // Each write runs only where the last read offered Jig's own action for it (`answer-gate`).
        if (!offers.includes(write)) throw new JigRefusal('not-found');
        return writeTask(root, taskId, write, write === 'abandon' || write === 'answer-gate' ? reason : null, revision);
      });
    },
    landOnStaging(id, taskId, withoutReview, revision) {
      return writing(
        id,
        [taskId],
        async (root) => ({ state: 'written', landed: await landTask(root, taskId, withoutReview, revision) }),
        [],
        (t) => t.landable,
      );
    },
    promote(id, taskId, revision) {
      return writing(
        id,
        [taskId],
        async (root) => ({ state: 'written', promoted: await promoteTask(root, taskId, revision) }),
        [],
        (t) => t.promotable,
      );
    },
    requestReview(id, taskId, logins, revision) {
      return writing(
        id,
        [taskId],
        async (root) => {
          // Only a login the forge offered reaches Jig's arguments, never one the page made up (`--by`).
          const offered = entries.get(id)?.reviewers;
          if (!logins.every((l) => offered?.has(l))) throw new JigRefusal('not-found');
          return { state: 'written', requested: await requestReview(root, taskId, logins, revision) };
        },
        [],
        (t) => t.reviewRequestable,
      );
    },
    async reviewers(id) {
      const answer = await onDemand(id, (root) =>
        readReviewers(root).catch((error: unknown) => {
          // The forge not asked is the panel's to say, with Jig's why: a missing CLI or sign-in, not a broken project.
          if (error instanceof JigRefusal && error.code === 'forge-unavailable') return error;
          throw error;
        }),
      );
      if (answer?.state !== 'ready') return answer;
      const read = answer.read;
      if (read === null || read instanceof JigRefusal) {
        return { state: 'refused', code: read?.code ?? 'failed', reasons: read?.reasons ?? [] };
      }
      const entry = entries.get(id);
      if (entry) entry.reviewers = new Set(read.candidates.map((c) => c.login));
      return { state: 'ready', ...read };
    },
    merge(id, taskId, revision) {
      return writing(
        id,
        [taskId],
        async (root) => ({ state: 'written', merged: await mergePr(root, taskId, revision) }),
        [],
        (t) => t.mergeable,
      );
    },
    async prStatus(id, taskId) {
      const answer = await onDemand(
        id,
        (root) =>
          readPrStatus(root, taskId).catch((error: unknown) => {
            // The forge not asked, or no pull request to ask about, is the panel's to say with Jig's why.
            if (error instanceof JigRefusal && (error.code === 'forge-unavailable' || error.code === 'no-pull-request')) return error;
            throw error;
          }),
        taskId,
        'pr-status',
      );
      if (answer?.state !== 'ready') return answer;
      const read = answer.read;
      if (read === null || read instanceof JigRefusal) {
        return { state: 'refused', code: read?.code ?? 'not-found', reasons: read?.reasons ?? [] };
      }
      return { state: 'ready', ...read };
    },
    depend(id, taskId, on, reason, revision) {
      const [kind, other] = on.split(':') as [string, string];
      return writing(
        id,
        kind === 'task' ? [taskId, other] : [taskId],
        async (root) => {
          await dependOn(root, taskId, on, reason, revision);
        },
        kind === 'epic' ? [other] : [],
      );
    },
    undepend(id, taskId, on, revision) {
      return writing(id, [taskId], async (root, read) => {
        // Only its own: one its epic gives it is the epic's to take back.
        const own = read.details.find((t) => t.id === taskId)?.dependsOn.some((d) => d.on === on && d.through === null);
        if (!own) throw new JigRefusal('not-found');
        await undependOn(root, taskId, on, revision);
      });
    },
    fileTask(id, taskId, goal) {
      // A new id names no live task: Jig itself refuses a taken one.
      return writing(id, [], (root) => fileTask(root, taskId, goal));
    },
    housekeeping(id) {
      return writing(id, [], async (root) => {
        const report = await housekeeping(root);
        return { state: 'written' as const, report, summary: housekeepingSummary(report) };
      });
    },
    refresh(id) {
      return writing(id, [], (root) => refreshClone(root));
    },
    switchToBase(id, branch) {
      return writing(id, [], async (root, read) => {
        // Only a branch the last read lists reaches Jig's arguments; one the card no longer shows is a moved checkout.
        const listed =
          read.view.state === 'ready' &&
          read.view.attention.some((a) => a.kind === 'checkout-on-finished-branch' && a.finishedBranch?.branch === branch);
        if (!listed) throw new JigRefusal('checkout-moved');
        return { state: 'written' as const, switched: await checkoutBase(root, branch) };
      });
    },
    ackStaging(id, expect, shas) {
      return writing(id, [], async (root) => {
        // Jig checks the count alone: a commit shown that reached the base while another arrived would leave it the same,
        // and the new one would be marked unseen. A fetch from a terminal reads nothing again, so the list is read here.
        const now = await readOwnStaging(root);
        const listed = new Set(now?.list.map((c) => c.sha));
        if ((now?.commits ?? 0) !== expect || listed.size !== new Set(shas).size || !shas.every((s) => listed.has(s))) {
          throw new JigRefusal('stale-revision');
        }
        await ackStaging(root, expect);
      });
    },
    addItem(id, specId, phase, text, revision) {
      return roadmapWriting(
        id,
        specId,
        (phases) => phases.some((p) => p.phase === phase),
        (root) => addItem(root, specId, phase, text, revision),
      );
    },
    moveItem(id, specId, item, place, revision) {
      return roadmapWriting(
        id,
        specId,
        (phases) =>
          itemIn(phases, item) !== undefined &&
          (place === 'top' || ('after' in place ? itemIn(phases, place.after) !== undefined : phases.some((p) => p.phase === place.phase))),
        (root) => moveItem(root, specId, item, place, revision),
      );
    },
    async fileItem(id, specId, item, taskId, goal, revision) {
      let fresh = false;
      const written = await roadmapWriting(
        id,
        specId,
        (phases) => {
          const named = itemIn(phases, item);
          return named !== undefined && !named.checked && named.task === null;
        },
        async (root, read) => {
          // A task filed earlier is named as it is, against the read the person saw.
          if (read.tasks.state === 'ready' && read.tasks.tasks.some((t) => t.id === taskId)) {
            return fileItem(root, specId, item, taskId, revision);
          }
          if (goal === null) throw new JigRefusal('usage');
          // One write files the task and names it, against the read the person saw; a refusal files nothing.
          fresh = true;
          return fileNewItem(root, specId, item, taskId, goal, revision);
        },
      );
      // An item that names a task already is `already-filed`: `already-exists` is the id, taken.
      return fresh && written?.state === 'refused' && written.code === 'already-exists' ? { ...written, taken: true } : written;
    },
    async settings(id) {
      const answer = await onDemand(id, (root) => readSettings(root));
      if (answer?.state !== 'ready') return answer;
      // `config keys` names nothing that could be missing: a `not-found` from it is a Jig that failed.
      return answer.read ? { state: 'ready', ...answer.read } : { id, state: 'unreadable', code: 'failed' };
    },
    setSetting(id, key, value, revision) {
      return writing(id, [], (root) => setSetting(root, key, value, revision));
    },
    unsetSetting(id, key, revision) {
      return writing(id, [], (root) => unsetSetting(root, key, revision));
    },
    async knowledge(id) {
      const answer = await onDemand(id, (root) => readKnowledge(root));
      if (answer?.state !== 'ready') return answer;
      // The lists name nothing that could be missing: a `not-found` from them is a Jig that failed.
      if (!answer.read) return { id, state: 'unreadable', code: 'failed' };
      return { state: 'ready', ...answer.read };
    },
    async knowledgeDiff(id, docId) {
      const answer = await onDemand(id, async (root) =>
        // Only a stub Jig itself listed with a changed file reaches Jig's arguments.
        (await readKnowledge(root)).sources.some((s) => s.id === docId && s.state === 'changed') ? readSourceDiff(root, docId) : null,
      );
      return answer?.state === 'ready' ? { state: 'ready', diff: answer.read } : answer;
    },
    async knowledgeText(id, docId) {
      const answer = await onDemand(id, async (root) =>
        // Only a document Jig itself listed as proposed reaches Jig's arguments.
        (await readKnowledge(root)).proposals.some((p) => p.id === docId) ? readKnowledgeText(root, docId) : null,
      );
      return answer?.state === 'ready' ? { state: 'ready', text: answer.read } : answer;
    },
    async specText(id, specId, kind) {
      const answer = await onDemand(id, async (root) =>
        // Only a spec Jig itself lists reaches Jig's arguments.
        (await readSpecs(root)).specs.some((s) => s.id === specId) ? readSpecText(root, specId, kind) : null,
      );
      return answer?.state === 'ready' ? { state: 'ready', text: answer.read } : answer;
    },
    async decideKnowledge(id, decisions, revision) {
      let doc: string | null = null;
      const written = await writing(id, [], async (root) => {
        // No held read lists knowledge: Jig's own lists, read now, name what each decision may take.
        const { proposals, sources } = await readKnowledge(root);
        // `reject` also drops the link of a stub listed as changed, unrecorded or missing.
        const open = ({ doc, decision }: DocumentDecision) =>
          decision === 'reviewed'
            ? sources.some((s) => s.id === doc && s.state !== 'missing' && s.waiting === null)
            : proposals.some((p) => p.id === doc && p.waiting === null) ||
              (decision === 'reject' && sources.some((s) => s.id === doc && s.waiting === null));
        doc = decisions.find((d) => !open(d))?.doc ?? null;
        if (doc !== null) throw new JigRefusal('not-found');
        try {
          return await decideKnowledge(root, decisions, revision);
        } catch (error) {
          if (error instanceof JigRefusal) doc = error.doc ?? null;
          throw error;
        }
      });
      // A write of one decision is about that one, whether Jig's line names it or not.
      return written?.state === 'refused' ? { ...written, doc: doc ?? (decisions.length === 1 ? decisions[0]!.doc : null) } : written;
    },
    async planUpgrade(id) {
      const found = await upgradable(id);
      if (!found || !('entry' in found)) return found;
      try {
        return { state: 'planned', plan: await planUpgrade(found.entry.project.path) };
      } catch (error) {
        if (!(error instanceof JigRefusal)) return { state: 'refused', code: 'failed' };
        return error.reasons.length
          ? { state: 'refused', code: error.code, reasons: error.reasons }
          : { state: 'refused', code: error.code };
      }
    },
    upgrade(id) {
      // Two starts at once make one run; a disconnect sent with a start finds the run, or the start no project.
      return oneAtATime(async () => {
        const found = await upgradable(id);
        if (!found || !('entry' in found)) return found;
        found.entry.upgrade = { state: 'running', since: new Date().toISOString(), to: found.to };
        signalUpgrade(found.entry);
        void upgrading(found.entry);
        return { state: 'started' } as const;
      });
    },
    async land(id) {
      const started = await startLanding(id);
      if (!started || !('run' in started)) return started;
      await started.run;
      return { state: 'ended' } as const;
    },
    async landAll() {
      // Marked in turn with the other runs' starts: a self-update between its check and its mark cannot slip past.
      const started = await oneAtATime(async () => {
        if (anyRunning()) return false;
        landingAll = true;
        return true;
      });
      if (!started) return { state: 'refused', code: 'running' } as const;
      signalMachine();
      const landed: LandedAll = { landed: [], waiting: [], stopped: [] };
      try {
        for (const project of await readProjects(configDir).catch(() => [])) {
          const started = await startLanding(project.id, true);
          if (!started || !('run' in started)) continue; // nothing to check there, or it cannot be read
          const run = await started.run;
          if (run.state === 'done') landed.landed.push(project.id);
          else (run.code === 'not-merged' ? landed.waiting : landed.stopped).push(project.id);
        }
      } finally {
        landingAll = false;
        signalMachine();
      }
      return { state: 'ended', landed } as const;
    },
    async dismissUpgrade(id) {
      const project = (await readProjects(configDir)).find((p) => p.id === id);
      if (!project) return false;
      const entry = entryOf(project);
      if (entry.upgrade && entry.upgrade.state !== 'running') {
        entry.upgrade = undefined;
        signalUpgrade(entry);
      }
      return true;
    },
    machine() {
      return { ...machine, release: newestRelease(), landingAll };
    },
    machineJig() {
      // Every tab reads it on its stream's open and after a self-update: one Jig run answers all of them at once.
      reading ??= Promise.all([readJig(), selfUpdateRoot()])
        .then(([jig, root]) => (jig ? { ...jig, updatable: root !== undefined } : null))
        .finally(() => (reading = undefined));
      return reading;
    },
    async selfUpdate() {
      // Started in turn with upgrade starts and disconnects, and awaited after it: a call meanwhile is refused, not queued.
      const started = await oneAtATime(
        async (): Promise<
          | { run: ReturnType<typeof updatingMachine> }
          | {
              state: 'refused';
              code: string;
            }
        > => {
          if (anyRunning()) return { state: 'refused', code: 'running' };
          const root = await selfUpdateRoot();
          if (!root) return { state: 'refused', code: 'not-found' };
          return { run: updatingMachine(root) }; // marked running before its first await
        },
      );
      if ('state' in started) return started;
      const run = await started.run;
      return run.state === 'done' ? { state: 'done', said: run.said } : { state: 'failed', reasons: run.reasons };
    },
    upgradeAll() {
      return oneAtATime(async () => {
        if (anyRunning()) return { state: 'refused', code: 'running' } as const;
        machine.upgradeAll = { state: 'running', since: new Date().toISOString(), current: [], waiting: [], upgraded: [] };
        signalMachine();
        void upgradingAll().catch(() => undefined); // its `finally` has kept what it came to
        return { state: 'started' } as const;
      });
    },
    dismissUpgradeAll() {
      if (machine.upgradeAll?.state === 'running' || machine.selfUpdate?.state === 'running') return;
      machine.upgradeAll = null;
      machine.selfUpdate = null;
      signalMachine();
    },
    disconnect(id) {
      return oneAtATime(async () => {
        // The run is the entry's: without it a project connected again would be read, and upgraded, meanwhile.
        if (entries.get(id)?.upgrade?.state === 'running') return 'upgrading' as const;
        if (!(await removeProject(configDir, id))) return false;
        entries.get(id)?.watch?.close();
        entries.delete(id);
        known?.delete(id); // connected again before the next sweep, it is news again
        if (following()) signal({ id, revision: null });
        return true;
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!following()) start();
      return () => {
        if (listeners.delete(listener) && listeners.size === 0) stop();
      };
    },
  };
}
