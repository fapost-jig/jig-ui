import { describe, expect, it } from 'vitest';
import { effectScope } from 'vue';
import { type CloseOutcome, type CloseReport, closeBusy, closeReportLine, closeStateOf, holds, refusesOnlyTask, useCloses } from './closes';

/** Closes the test lets end when it says: each send is held until `end(outcome)`. */
function writes(options: { blocked?: () => boolean } = {}) {
  const sent: string[] = [];
  const ends: ((outcome: CloseOutcome) => void)[] = [];
  const reports: CloseReport[] = [];
  const send = (_project: string, task: string) => {
    sent.push(task);
    return new Promise<CloseOutcome>((resolve) => ends.push(resolve));
  };
  const end = async (outcome: CloseOutcome = 'closed') => {
    ends.shift()!(outcome);
    await new Promise((resolve) => setTimeout(resolve));
  };
  const closes = useCloses(send, options.blocked ?? (() => false), (_project, report) => reports.push(report));
  return { sent, reports, end, closes };
}

const refused = (message: string, stops = false): CloseOutcome => ({ refused: message, stops });

describe('useCloses', () => {
  it('writes a press at once, and the presses made while it runs one after another', async () => {
    const { sent, reports, end, closes } = writes();
    closes.close('p', 'a');
    closes.close('p', 'b');
    closes.closeAll('p', ['c', 'd']);
    expect(sent).toEqual(['a']);
    expect(closes.sending.value.p).toBe('a');
    expect(closes.queued.value.p).toEqual(['b', 'c', 'd']);
    await end();
    expect(sent).toEqual(['a', 'b']);
    await end();
    await end();
    expect(reports).toEqual([]);
    await end();
    expect(sent).toEqual(['a', 'b', 'c', 'd']);
    expect(reports).toEqual([{ closed: ['a', 'b', 'c', 'd'], refused: [], givenBack: 0 }]);
    expect(closes.busy('p')).toBe(false);
  });

  it('does not queue a task twice, queued or being written', async () => {
    const { sent, end, closes } = writes();
    closes.close('p', 'a');
    closes.close('p', 'a');
    closes.close('p', 'b');
    closes.closeAll('p', ['a', 'b', 'c']);
    expect(closes.queued.value.p).toEqual(['b', 'c']);
    await end();
    await end();
    await end();
    expect(sent).toEqual(['a', 'b', 'c']);
  });

  it('takes a queued task back, not the one being written', async () => {
    const { sent, reports, end, closes } = writes();
    closes.closeAll('p', ['a', 'b', 'c']);
    closes.takeBack('p', 'a');
    closes.takeBack('p', 'b');
    closes.takeBack('p', 'c');
    await end();
    expect(sent).toEqual(['a']);
    expect(reports).toEqual([{ closed: ['a'], refused: [], givenBack: 0 }]);
  });

  it('goes on after a refusal about the task alone, and names it in the report', async () => {
    const { sent, reports, end, closes } = writes();
    closes.closeAll('p', ['a', 'b', 'c']);
    await end(refused('a is not merged'));
    await end();
    await end(refused('c has no decision'));
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(reports).toEqual([
      {
        closed: ['b'],
        refused: [
          { task: 'a', message: 'a is not merged' },
          { task: 'c', message: 'c has no decision' },
        ],
        givenBack: 0,
      },
    ]);
  });

  it('stops at a refusal that would refuse the rest, giving back what waited', async () => {
    const { sent, reports, end, closes } = writes();
    closes.closeAll('p', ['a', 'b', 'c', 'd']);
    await end();
    await end(refused('the project changed', true));
    expect(sent).toEqual(['a', 'b']);
    expect(reports).toEqual([{ closed: ['a'], refused: [{ task: 'b', message: 'the project changed' }], givenBack: 2 }]);
    expect(closes.queued.value.p).toEqual([]);
    expect(closes.busy('p')).toBe(false);
    closes.close('p', 'c');
    expect(sent).toEqual(['a', 'b', 'c']);
    await end();
  });

  it('stops when a write fails to answer at all', async () => {
    const reports: CloseReport[] = [];
    const sent: string[] = [];
    const closes = useCloses(
      (_p, task) => {
        sent.push(task);
        return Promise.reject(new Error('down'));
      },
      () => false,
      (_p, r) => reports.push(r),
    );
    closes.closeAll('p', ['a', 'b']);
    await new Promise((resolve) => setTimeout(resolve));
    expect(sent).toEqual(['a']);
    expect(reports[0]).toMatchObject({ closed: [], givenBack: 1 });
    expect(reports[0]!.refused).toHaveLength(1);
  });

  it('keeps the queues of two projects apart', async () => {
    const { sent, end, closes } = writes();
    closes.close('p', 'a');
    closes.close('q', 'b');
    expect(sent).toEqual(['a', 'b']);
    await end();
    await end();
  });

  it('starts no write while the project has a merge or a landing under way, and goes on when kicked', async () => {
    let held = true;
    const { sent, reports, end, closes } = writes({ blocked: () => held });
    closes.closeAll('p', ['a', 'b']);
    expect(sent).toEqual([]);
    expect(closes.busy('p')).toBe(true);
    held = false;
    closes.kick('p');
    expect(sent).toEqual(['a']);
    await end();
    held = true;
    await end();
    expect(sent).toEqual(['a', 'b']);
    expect(reports).toHaveLength(1);
  });

  it('holds the report of a run that waits for a merge, and gives it when the last is taken back', async () => {
    let held = false;
    const { reports, end, closes } = writes({ blocked: () => held });
    closes.closeAll('p', ['a', 'b']);
    held = true;
    await end();
    expect(reports).toEqual([]);
    closes.takeBack('p', 'b');
    expect(reports).toEqual([{ closed: ['a'], refused: [], givenBack: 0 }]);
  });

  it('drops what waits, and reports nothing, when the page that holds it ends', async () => {
    const reports: CloseReport[] = [];
    const sent: string[] = [];
    const ends: (() => void)[] = [];
    const scope = effectScope();
    const closes = scope.run(() =>
      useCloses(
        (_p, task) => {
          sent.push(task);
          return new Promise<CloseOutcome>((resolve) => ends.push(() => resolve('closed')));
        },
        () => false,
        (_p, r) => reports.push(r),
      ),
    )!;
    closes.closeAll('p', ['a', 'b']);
    scope.stop();
    ends.shift()!();
    await new Promise((resolve) => setTimeout(resolve));
    expect(sent).toEqual(['a']);
    expect(reports).toEqual([]);
  });
});

describe('refusesOnlyTask', () => {
  it.each([
    ['not-closable', [], true],
    ['not-found', [], true],
    ['some-new-code', ['pull request not merged'], true],
    ['some-new-code', [], false],
    ['stale-revision', [], false],
    ['stale-revision', ['moved'], false],
    ['git-not-allowed', ['agent.git'], false],
    ['upgrading', [], false],
    ['timeout', [], false],
    ['failed', ['x'], false],
  ])('%s with %j: %s', (code, reasons, only) => {
    expect(refusesOnlyTask(code, reasons)).toBe(only);
  });
});

describe('closeReportLine', () => {
  it('says what went through alone, for a toast that goes by itself', () => {
    expect(closeReportLine({ closed: ['a'], refused: [], givenBack: 0 })).toEqual({ ok: true, title: 'Closed a.' });
    expect(closeReportLine({ closed: ['a', 'b'], refused: [], givenBack: 0 })).toEqual({ ok: true, title: 'Closed 2 tasks.' });
  });

  it('names each refusal and says how many were given back', () => {
    expect(
      closeReportLine({
        closed: ['a'],
        refused: [
          { task: 'b', message: 'b is not merged' },
          { task: 'c', message: 'the project changed' },
        ],
        givenBack: 2,
      }),
    ).toEqual({
      ok: false,
      title: 'Closed a.',
      description:
        '• b is not merged\n• the project changed\n2 tasks not tried, they are back on the card: press Close task again once the cause is dealt with.',
    });
  });

  it('says nothing was closed, and a single task given back in the singular', () => {
    expect(closeReportLine({ closed: [], refused: [{ task: 'b', message: 'no' }], givenBack: 1 })).toEqual({
      ok: false,
      title: 'Nothing was closed.',
      description: '• no\n1 task not tried, it is back on the card: press Close task again once the cause is dealt with.',
    });
  });
});

describe('what the queue holds', () => {
  const queue = { queued: ['b', 'c'], sending: 'a' };

  it('holds a task queued or being written', () => {
    expect(['a', 'b', 'c', 'd'].map((t) => holds(queue, t))).toEqual([true, true, true, false]);
    expect(holds(undefined, 'a')).toBe(false);
  });

  it('is busy while anything is queued or written', () => {
    expect(closeBusy(queue)).toBe(true);
    expect(closeBusy({ queued: [] })).toBe(false);
    expect(closeBusy({ queued: [], sending: 'a' })).toBe(true);
    expect(closeBusy(undefined)).toBe(false);
  });

  it('says where a task stands', () => {
    expect(closeStateOf(queue, 'a')).toBe('closing');
    expect(closeStateOf(queue, 'b')).toBe('queued');
    expect(closeStateOf(queue, 'd')).toBeUndefined();
    expect(closeStateOf(queue, undefined)).toBeUndefined();
  });
});
