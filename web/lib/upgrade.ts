import type { LandedAll, Machine, Project, UpgradePlan } from '../api';
import type { Listed } from './projects';
import type { Tone } from './tones';

/**
 * The project's Jig and the machine's, when Jig says the project's is older — its `upgrade-available` item; a project
 * that cannot be read, or is below the minimum, has none.
 */
export function upgradeOf(project: Project):
  | {
      from: string;
      to: string;
    }
  | undefined {
  if (project.state !== 'ready') return undefined;
  return project.attention.find((a) => a.kind === 'upgrade-available')?.versions ?? undefined;
}

/** `a` is an older version than `b`, both as `0.38.0`; a build's `+<sha>` (Jig run from its source) takes no part. */
export function older(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('+')[0]!.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/**
 * Jig's line that a newer release than this machine's is out, as `jig v0.38.0 is out`: the project's upgrade waits for
 * `jig self-update`, which moves this machine's Jig. A project hears of a release only at its own housekeeping, so one
 * on a Jig older than `release` — the newest any connected project names — is behind it too, whatever it says itself.
 */
export function releaseOf(project: Project, release: string | null = null): string | undefined {
  if (project.state !== 'ready') return undefined;
  const said = project.attention.find((a) => a.kind === 'release-available')?.title;
  if (said !== undefined) return said;
  return release !== null && older(project.jigVersion, release) ? `jig v${release} is out` : undefined;
}

/** An upgrade of the project that waits for its pull request, as the server works it out (the project's own Jig lands it). */
export type MergeWait = NonNullable<Project['mergeWait']>;

/** The project's upgrade that waits for its pull request — open, or merged and not here yet; none otherwise. */
export const mergeWaitOf = (project: Project): MergeWait | undefined => project.mergeWait;

/** The project has an upgrade to make: now, or once this machine's Jig is updated — not while one waits to be merged. */
export const needsUpgrade = (project: Project, release: string | null = null): boolean =>
  mergeWaitOf(project) === undefined && (upgradeOf(project) !== undefined || releaseOf(project, release) !== undefined);

/** What Upgrade all would do: update this machine's Jig first when a release is out, then upgrade these projects. */
export function upgradeAllPlan(
  projects: Project[],
  release: string | null = null,
): {
  selfUpdate: boolean;
  projects: string[];
} {
  return {
    selfUpdate: projects.some((p) => releaseOf(p, release) !== undefined),
    projects: projects.filter((p) => needsUpgrade(p, release)).map((p) => p.id),
  };
}

/**
 * A run that changes this machine's Jig or every project is under way, or the machine is not read yet — a card opened
 * during the first load waits for the workspace read: no other upgrade starts meanwhile.
 */
export const machineBusy = (machine: Machine | undefined): boolean =>
  machine === undefined || machine.landingAll || machine.selfUpdate?.state === 'running' || machine.upgradeAll?.state === 'running';

/**
 * Why a card that has an upgrade to make, or one waiting for its pull request, offers neither **Upgrade…** nor **Check
 * merge** just now: a run of the machine holds every card's upgrade (`machineBusy`), and a button that is simply gone
 * reads as a fault. None while the machine is not read yet — a moment of the first load — or the project has nothing to
 * upgrade, or its own upgrade runs and says so itself.
 */
export function heldLine(machine: Machine | undefined, project: Project, release: string | null = null): string | undefined {
  if (machine === undefined || !machineBusy(machine) || project.state !== 'ready' || project.upgrade) return undefined;
  if (!needsUpgrade(project, release) && mergeWaitOf(project) === undefined) return undefined;
  const run = machine.upgradeAll;
  if (run?.state === 'running') {
    if (run.current.includes(project.id)) return 'Upgrade all is upgrading this project now.';
    if (run.waiting.includes(project.id)) return 'This project waits its turn in Upgrade all: its upgrade starts when a place is free.';
    return run.current.length === 0
      ? 'Upgrade all is under way: the upgrade waits for it to end.'
      : `Upgrade all is under way, now on ${run.current.join(', ')}: the upgrade waits for it to end.`;
  }
  if (machine.selfUpdate?.state === 'running') return "This machine's Jig is being updated: the upgrade waits for it to end.";
  return 'Check all merges is under way: the upgrade waits for it to end.';
}

/**
 * How far Upgrade all has got while it runs: the projects it is on (none while this machine's Jig is updated or the
 * projects are read), how many wait for a place, how many it has upgraded, and of how many, in a line. The run knows only
 * what it has done, so the rest are the projects the page reads as still having an upgrade to make — those under way among
 * them —, which is what it goes on to.
 */
export function upgradeAllProgress(
  machine: Machine | undefined,
  projects: Project[],
):
  | {
      current: string[];
      waiting: number;
      done: number;
      of: number;
      text: string;
    }
  | undefined {
  const all = machine?.upgradeAll;
  if (all?.state !== 'running') return undefined;
  const left = projects.filter(
    (p) => !all.upgraded.includes(p.id) && (all.current.includes(p.id) || needsUpgrade(p, machine?.release ?? null)),
  );
  const done = all.upgraded.length;
  const of = Math.max(done + left.length, done + all.current.length + all.waiting.length);
  const parts = [`upgrading ${all.current.join(', ')}`];
  if (all.waiting.length) parts.push(`${all.waiting.length} waiting`);
  if (done) parts.push(`${done} done`);
  const text = all.current.length === 0 ? 'Upgrade all: getting ready…' : `Upgrade all: ${parts.join('; ')}`;
  return { current: all.current, waiting: all.waiting.length, done, of, text };
}

/**
 * The projects whose upgrade runs now, for the list beside the card: each one's own run, and the ones Upgrade all is on,
 * which may not show their run yet.
 */
export function upgradingNow(machine: Machine | undefined, projects: Project[]): string[] {
  const ids = projects.filter((p) => p.upgrade?.state === 'running').map((p) => p.id);
  const current = machine?.upgradeAll?.state === 'running' ? machine.upgradeAll.current : [];
  return [...ids, ...current.filter((id) => !ids.includes(id))];
}

/** What the page says of Upgrade all and of a self-update: under way, or what it came to; none when nothing ran. */
export function machineLine(
  machine: Machine | undefined,
  projects: Project[] = [],
):
  | {
      text: string;
      tone: Tone;
      reasons: string[];
      ended: boolean;
    }
  | undefined {
  const all = machine?.upgradeAll;
  const listed = (ids: string[]) => ids.join(', ');
  // A self-update from a card comes before what an earlier Upgrade all came to.
  if (machine?.selfUpdate?.state === 'running' && all?.state !== 'running') {
    return { text: 'Updating Jig on this machine…', tone: 'quiet', reasons: [], ended: false };
  }
  if (machine?.landingAll) return { text: 'Checking the merges of upgrade pull requests…', tone: 'quiet', reasons: [], ended: false };
  if (all?.state === 'running') {
    if (all.current.length === 0) {
      const text =
        machine?.selfUpdate?.state === 'running' ? 'Upgrade all: updating Jig on this machine…' : 'Upgrade all: reading the projects…';
      return { text, tone: 'quiet', reasons: [], ended: false };
    }
    const text = upgradeAllProgress(machine, projects)?.text ?? 'Upgrade all: getting ready…';
    return { text: `${text}…`, tone: 'quiet', reasons: [], ended: false };
  }
  if (all?.state === 'done') {
    if (all.failed)
      return { text: 'Upgrade all stopped: Jig could not update itself on this machine.', tone: 'bad', reasons: all.failed, ended: true };
    const parts = [all.upgraded.length ? `ran the upgrade in ${listed(all.upgraded)}` : 'had no project to upgrade'];
    // Where the upgrade ended in a pull request, the project is not upgraded until it is merged and brought here.
    const waiting = projects.filter((p) => all.upgraded.includes(p.id) && mergeWaitOf(p) !== undefined).map((p) => p.id);
    if (waiting.length)
      parts.push(`${listed(waiting)} ${waiting.length === 1 ? 'waits' : 'wait'} for a pull request: Check merge once merged`);
    if (all.skipped.length) parts.push(`left ${listed(all.skipped)} alone`);
    // The marks in the list say which, and what each waits for; those named above as waiting for a pull request are not counted again.
    const wait = projects.filter((p) => all.upgraded.includes(p.id) && !waiting.includes(p.id) && upgradeStep(p, machine)?.waits).length;
    if (wait) parts.push(`${wait} ${wait === 1 ? 'waits' : 'wait'} for you: see the marks in the list`);
    return { text: `Upgrade all ${parts.join('; ')}. Each card says what its upgrade came to.`, tone: 'quiet', reasons: [], ended: true };
  }
  return undefined;
}

/** A card's mark of a project behind the machine's Jig, both versions; none when it is not behind. */
export function upgradeMark(project: Project): string | undefined {
  const versions = upgradeOf(project);
  return versions && `${versions.from} → ${versions.to} on this machine`;
}

/** The line above the projects when some run an older Jig than the machine's; none when no project does. */
export function upgradeLine(projects: Project[]): string | undefined {
  const n = projects.filter((p) => upgradeOf(p) !== undefined).length;
  if (n === 0) return undefined;
  return `${n} ${n === 1 ? 'project runs' : 'projects run'} an older Jig than this machine: run jig upgrade in ${n === 1 ? 'it' : 'each'}.`;
}

/** An upgrade started from the page: under way, what Jig did, or why it did not get there. */
export type UpgradeRun = NonNullable<Project['upgrade']>;

/**
 * The upgrade panel of a card before a run: asking to update this machine's Jig first, that update under way, Jig's dry
 * run being read, its plan, or why there is none.
 */
export type PlanState =
  | {
      state: 'confirm-self-update';
      release: string;
    }
  | { state: 'self-updating' }
  | { state: 'reading' }
  | {
      state: 'planned';
      plan: UpgradePlan;
    }
  | {
      state: 'refused';
      message: string;
      /** Jig's own reasons, when it gave any. */
      reasons?: string[];
    };

/** What a card says an upgrade came to: a line, how loud, its pull request, the steps left by hand, Jig's reasons. */
export interface UpgradeResult {
  text: string;
  tone: Tone;
  url: string | null;
  steps: string[];
  reasons: string[];
}

/** What the card says once an upgrade has ended, by what Jig answered. */
export function upgradeResult(run: Exclude<UpgradeRun, { state: 'running' }>): UpgradeResult {
  if (run.state === 'refused') {
    if (run.code === 'not-merged') {
      return {
        text: 'Not merged yet: the pull request is still open, and nothing changed here.',
        tone: 'attention',
        url: null,
        steps: [],
        reasons: [],
      };
    }
    if (run.code === 'upgrade-blocked') {
      return { text: 'Jig did not start the upgrade; nothing changed:', tone: 'attention', url: null, steps: [], reasons: run.reasons };
    }
    // Jig's own words, when it gave any, say why; without them the person runs it to see.
    const text = run.reasons.length
      ? 'Jig could not finish the upgrade. If it got as far as a commit, the branch is there and the push or the pull request is left to you. Jig said:'
      : 'Jig could not finish the upgrade. If it got as far as a commit, the branch is there and the push or the pull request is left to you: run jig upgrade in the project to see why.';
    return { text, tone: 'bad', url: null, steps: [], reasons: run.reasons };
  }
  const { outcome, git, manualSteps: steps } = run.upgrade;
  const to = run.upgrade.to ?? "this machine's Jig";
  const on = git?.branch ? `branch ${git.branch}` : "the project's branch";
  // Steps the release asks for by hand need a look, however the upgrade itself ended: the result stays until closed.
  const said = (text: string, tone: Tone, url: string | null = null): UpgradeResult => ({
    text,
    tone: steps.length > 0 && (tone === 'good' || tone === 'quiet') ? 'attention' : tone,
    url,
    steps,
    reasons: [],
  });
  switch (outcome) {
    case 'upgraded':
      if (git?.merged) return said(`Upgraded to ${to} and merged.`, 'good', git.pullRequest);
      if (git?.pullRequest) return said(`Upgraded to ${to} on ${on}: its pull request waits for review.`, 'attention', git.pullRequest);
      if (git?.pushed) return said(`Upgraded to ${to} and pushed ${on}; open a pull request from it.`, 'attention');
      return said(`Upgraded to ${to}, committed on ${on} in the project; push it when you are ready.`, 'attention');
    case 'staged': {
      const left = git?.branch ? ", and the project's main checkout is left on it" : '';
      return said(`Staged the upgrade to ${to} on ${on}${left}. Commit it there: git commit -F .ai/runtime/upgrade/message`, 'attention');
    }
    case 'nothing-to-do':
      return said(`Nothing to upgrade: the project already has ${to}.`, 'quiet');
    case 'incomplete':
      return said("Jig's check after placing the files failed, so nothing was committed. Run the upgrade again.", 'bad');
    case 'landed': {
      const base = run.upgrade.land?.base ?? "the project's base branch";
      return said(`Merged and brought here: ${base} now runs Jig ${to}.`, 'good', git?.pullRequest ?? null);
    }
    case 'linked':
      return said("Linked to Jig's source; nothing to commit.", 'good');
    default:
      return said(`Jig ended the upgrade: ${outcome}.`, 'quiet');
  }
}

/** Where a project's upgrade stands, as the mark beside its name says it. */
export type UpgradeStepKind = 'queued' | 'upgrading' | 'pr' | 'merged' | 'needs-you' | 'failed' | 'done';

/** A project's step in an upgrade: a word for the mark, a sentence for its hover and label, and whether it waits for the person. */
export interface UpgradeStep {
  kind: UpgradeStepKind;
  /** The short word the mark shows. */
  word: string;
  /** The whole sentence, for the mark's hover and its label. */
  text: string;
  /** The step waits for the person: they merge, check the merge, or look at what the upgrade came to. */
  waits: boolean;
  tone: Tone;
}

/**
 * Where the project's upgrade stands, from what the server already sends: a run of Upgrade all or its own that is under
 * way, a place waiting for it in Upgrade all, the pull request it waits for, or what its last run came to — until the
 * person dismisses that. None when nothing runs and nothing waits. A step that waits for the person is `attention`; the
 * words of `needs-you`, `failed` and `done` are the card's own (`upgradeResult`), so the list and the card never differ.
 */
export function upgradeStep(project: Listed, machine: Machine | undefined): UpgradeStep | undefined {
  if (project.state === 'reading') return undefined;
  if (upgradingNow(machine, [project]).includes(project.id)) {
    const landing = project.upgrade?.state === 'running' && project.upgrade.landing === true;
    const text = landing ? 'Upgrade: Jig is checking the merge of its pull request.' : 'Upgrade: Jig is upgrading this project now.';
    return { kind: 'upgrading', word: 'upgrading', text, waits: false, tone: 'quiet' };
  }
  const all = machine?.upgradeAll;
  if (all?.state === 'running' && all.waiting.includes(project.id)) {
    return { kind: 'queued', word: 'queued', text: 'Upgrade: waits its turn in Upgrade all.', waits: false, tone: 'quiet' };
  }
  const wait = mergeWaitOf(project);
  if (wait?.state === 'open') {
    return { kind: 'pr', word: 'PR', text: 'Upgrade: its pull request waits for a merge.', waits: true, tone: 'attention' };
  }
  if (wait?.state === 'merged') {
    return {
      kind: 'merged',
      word: 'merged',
      text: 'Upgrade: its pull request is merged; Check merge brings the upgrade here.',
      waits: true,
      tone: 'attention',
    };
  }
  if (!project.upgrade || project.upgrade.state === 'running') return undefined;
  const result = upgradeResult(project.upgrade);
  switch (result.tone) {
    case 'good':
      return { kind: 'done', word: '✓', text: `Upgrade: ${result.text}`, waits: false, tone: 'good' };
    case 'attention':
      return { kind: 'needs-you', word: 'needs you', text: result.text, waits: true, tone: 'attention' };
    case 'bad':
      return { kind: 'failed', word: 'failed', text: result.text, waits: true, tone: 'attention' };
    default:
      return undefined;
  }
}

/** What to ask an agent for, so that it upgrades the project and does the steps the release asks for by hand. */
export const agentRequest = (project: string): string => `Upgrade Jig in ${project}`;

/** What Check all merges came to, in a line: landed, still waiting for a merge, and stopped on their card. */
export function landedLine(all: LandedAll): string {
  const parts: string[] = [];
  if (all.landed.length) parts.push(`brought ${all.landed.join(', ')} up to date`);
  if (all.waiting.length) parts.push(`${all.waiting.join(', ')} still ${all.waiting.length === 1 ? 'waits' : 'wait'} for a merge`);
  if (all.stopped.length)
    parts.push(`${all.stopped.join(', ')} could not be brought here: see ${all.stopped.length === 1 ? 'its card' : 'their cards'}`);
  return parts.length ? `Check all merges ${parts.join('; ')}.` : 'Check all merges found no upgrade pull request to check.';
}

/** The newest Jig released, where it is newer than this machine's: the header marks it and offers the update. */
export const jigNewer = (
  jig: {
    installed: string;
    latest: string | null;
  } | null,
): string | null => (jig?.latest && older(jig.installed, jig.latest) ? jig.latest : null);

/**
 * What the header reads this machine's Jig again for, as one key: the last self-update's end, the release a project
 * heard of, and the connected projects, which decide whether one can run the update. A project's other changes leave it.
 */
export const jigReadKey = (projects: { id: string }[], machine: Pick<Machine, 'selfUpdate' | 'release'>): string =>
  [machine.selfUpdate?.state === 'done' ? machine.selfUpdate.at : '', machine.release ?? '', ...projects.map((p) => p.id).sort()].join(' ');
