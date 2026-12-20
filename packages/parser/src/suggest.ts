import type { OptionDescriptor } from "./command.ts";

export interface SuggestionCandidate {
  readonly match: string;
  readonly display: string;
}

const DEFAULT_SUGGESTION_LIMIT = 3;

function maxEditDistance(codePointLength: number): number {
  if (codePointLength <= 2) return 0;
  if (codePointLength <= 5) return 1;
  return 2;
}

/** Case-sensitive Optimal String Alignment distance (adjacent transposition = 1). */
export function optimalStringAlignmentDistance(a: readonly string[], b: readonly string[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev2 = Array.from({ length: n + 1 }, () => 0);
  let prev = Array.from({ length: n + 1 }, (_, index) => index);
  let curr = Array.from({ length: n + 1 }, () => 0);

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ai = a[i - 1];
    const aiPrev = i > 1 ? a[i - 2] : undefined;
    for (let j = 1; j <= n; j += 1) {
      const bj = b[j - 1];
      const cost = ai === bj ? 0 : 1;
      let best = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && ai === b[j - 2] && aiPrev === bj) {
        best = Math.min(best, prev2[j - 2]! + 1);
      }
      curr[j] = best;
    }
    const recycled = prev2;
    prev2 = prev;
    prev = curr;
    curr = recycled;
  }

  return prev[n]!;
}

function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const limit = Math.min(left.length, right.length);
  for (let i = 0; i < limit; i += 1) {
    const diff = left[i]!.codePointAt(0)! - right[i]!.codePointAt(0)!;
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

/**
 * Rank close candidates for `input` using case-sensitive Optimal String Alignment.
 * Returns up to `limit` unique display strings sorted by distance ascending, then code-point order.
 */
export function rankSuggestions(
  input: string,
  candidates: readonly SuggestionCandidate[],
  limit = DEFAULT_SUGGESTION_LIMIT,
): readonly string[] {
  const inputChars = Array.from(input);
  const maxDistance = maxEditDistance(inputChars.length);
  if (maxDistance === 0 || limit <= 0) return [];

  const bestByDisplay = new Map<string, number>();
  for (const { match, display } of candidates) {
    const candidateChars = Array.from(match);
    if (Math.abs(inputChars.length - candidateChars.length) > maxDistance) continue;
    const distance = optimalStringAlignmentDistance(inputChars, candidateChars);
    if (distance === 0 || distance > maxDistance) continue;
    const previous = bestByDisplay.get(display);
    if (previous === undefined || distance < previous) {
      bestByDisplay.set(display, distance);
    }
  }

  return [...bestByDisplay.entries()]
    .sort(([leftDisplay, leftDist], [rightDisplay, rightDist]) =>
      leftDist !== rightDist ? leftDist - rightDist : compareCodePoints(leftDisplay, rightDisplay),
    )
    .slice(0, limit)
    .map(([display]) => display);
}

/** Suggest close visible subcommand names for an unknown command token. */
export function suggestCommands(
  token: string,
  visibleCommands: readonly string[],
): readonly string[] {
  return rankSuggestions(
    token,
    visibleCommands.map((name) => ({ match: name, display: name })),
  );
}

/**
 * Suggest close valid long options for an unknown argument token.
 * Non-long-option tokens (short flags, positionals) return an empty array.
 */
export function suggestLongOptions(
  rawArg: string,
  options: readonly OptionDescriptor[],
  builtins: readonly string[] = [],
): readonly string[] {
  if (!rawArg.startsWith("--")) return [];
  const withoutPrefix = rawArg.slice(2);
  const equals = withoutPrefix.indexOf("=");
  const name = equals === -1 ? withoutPrefix : withoutPrefix.slice(0, equals);

  const candidates: SuggestionCandidate[] = [];
  for (const option of options) {
    const display = `--${option.kebabName}`;
    candidates.push({ match: option.kebabName, display });
    if (option.key !== option.kebabName) {
      candidates.push({ match: option.key, display });
    }
    if (!option.takesValue) {
      const negatedDisplay = `--no-${option.kebabName}`;
      candidates.push({ match: `no-${option.kebabName}`, display: negatedDisplay });
      if (option.key !== option.kebabName) {
        candidates.push({ match: `no-${option.key}`, display: negatedDisplay });
      }
    }
  }
  for (const builtin of builtins) {
    candidates.push({ match: builtin, display: `--${builtin}` });
  }

  return rankSuggestions(name, candidates);
}

/** Format a non-empty suggestion list preserving order. */
export function formatSuggestionList(
  suggestions: readonly string[],
  formatItem: (item: string) => string = (item) => item,
): string {
  const items = suggestions.map(formatItem);
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} or ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`;
}
