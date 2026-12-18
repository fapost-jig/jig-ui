/** Where this browser keeps which board columns a person folded or unfolded, as JSON: project, then column. */
export const FOLDS = 'jig-ui.board-folds';

/** The stored choices of every project, whatever the raw text is: anything that is not an object of objects reads as none. */
function stored(raw: string | null): Record<string, Record<string, unknown>> {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const projects: Record<string, Record<string, unknown>> = {};
    for (const [project, choices] of Object.entries(parsed)) {
      if (typeof choices === 'object' && choices !== null && !Array.isArray(choices))
        projects[project] = choices as Record<string, unknown>;
    }
    return projects;
  } catch {
    return {};
  }
}

/** One project's explicit choices, `true` for a column folded and `false` for one opened; values of any other kind are dropped. */
export function foldsOf(raw: string | null, project: string): Record<string, boolean> {
  const choices: Record<string, boolean> = {};
  for (const [column, choice] of Object.entries(stored(raw)[project] ?? {})) {
    if (typeof choice === 'boolean') choices[column] = choice;
  }
  return choices;
}

/** The stored text with one more choice; other projects' choices stay, and unreadable storage starts over. */
export function withFold(raw: string | null, project: string, column: string, folded: boolean): string {
  const projects = stored(raw);
  return JSON.stringify({ ...projects, [project]: { ...foldsOf(raw, project), [column]: folded } });
}

/**
 * Whether a column shows as a strip: the person's choice wins. Without one only Paused is folded — a card that arrives in
 * any other column, Needs you included, must not hide in a strip.
 */
export function isFolded(column: string, choices: Record<string, boolean>): boolean {
  return choices[column] ?? column === 'paused';
}
