import { describe, expect, it } from 'vitest';
import { foldsOf, isFolded, withFold } from './fold';

describe('isFolded', () => {
  it('folds only Paused by default', () => {
    expect(isFolded('paused', {})).toBe(true);
    expect(isFolded('needs-you', {})).toBe(false);
    expect(isFolded('ready', {})).toBe(false);
  });

  it('lets a choice override the default both ways', () => {
    expect(isFolded('paused', { paused: false })).toBe(false);
    expect(isFolded('ready', { ready: true })).toBe(true);
    expect(isFolded('needs-you', { 'needs-you': true })).toBe(true);
  });

  it('gives a column absent from the choices its default', () => {
    expect(isFolded('paused', { ready: true })).toBe(true);
    expect(isFolded('backlog', { ready: true })).toBe(false);
  });
});

describe('withFold and foldsOf', () => {
  it('stores a choice for a project and reads it back', () => {
    const raw = withFold(null, 'jig-ui', 'ready', true);
    expect(foldsOf(raw, 'jig-ui')).toEqual({ ready: true });
  });

  it("keeps other projects' choices and the project's other columns", () => {
    const first = withFold(null, 'a', 'ready', true);
    const second = withFold(first, 'b', 'paused', false);
    const third = withFold(second, 'a', 'backlog', true);
    expect(foldsOf(third, 'a')).toEqual({ ready: true, backlog: true });
    expect(foldsOf(third, 'b')).toEqual({ paused: false });
  });

  it("does not apply one project's choice to another", () => {
    const raw = withFold(null, 'a', 'ready', true);
    expect(foldsOf(raw, 'b')).toEqual({});
  });

  it('reads malformed storage as no choices', () => {
    for (const raw of [null, '{', '[]', '"x"', 'null', '{"p":[]}', '{"p":"x"}']) {
      expect(foldsOf(raw, 'p')).toEqual({});
    }
  });

  it('drops values that are not booleans', () => {
    expect(foldsOf('{"p":{"x":"yes","y":true,"z":1}}', 'p')).toEqual({ y: true });
  });

  it('recovers from malformed storage when a choice is made', () => {
    for (const raw of [null, '{', '[]', '{"p":"x"}']) {
      expect(foldsOf(withFold(raw, 'p', 'ready', true), 'p')).toEqual({ ready: true });
    }
  });

  it('gives defaults for a column when storage is malformed', () => {
    expect(isFolded('paused', foldsOf('{', 'p'))).toBe(true);
    expect(isFolded('needs-you', foldsOf('{', 'p'))).toBe(false);
  });
});
