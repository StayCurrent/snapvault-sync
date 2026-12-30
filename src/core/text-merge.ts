const AUTO_MERGE_MAX_BYTES = 2 * 1024 * 1024;
const AUTO_MERGE_MAX_LINES = 2000;
const MAX_DIFF_CELLS = 4_000_000;

interface Hunk { start: number; end: number; replacement: string[]; }
export type TextMergeResult =
  | { status: "merged"; text: string }
  | { status: "fallback"; reason: "binary" | "too-large" | "complex" | "conflict" };

function sameHunk(a: Hunk, b: Hunk): boolean {
  return a.start === b.start && a.end === b.end && a.replacement.length === b.replacement.length && a.replacement.every((line, index) => line === b.replacement[index]);
}

function conflicts(a: Hunk, b: Hunk): boolean {
  if (sameHunk(a, b)) return false;
  const aInsert = a.start === a.end; const bInsert = b.start === b.end;
  if (aInsert && bInsert) return a.start === b.start;
  if (aInsert) return a.start >= b.start && a.start <= b.end;
  if (bInsert) return b.start >= a.start && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

function diffHunks(base: string[], variant: string[]): Hunk[] | null {
  const n = base.length; const m = variant.length; const width = m + 1;
  if ((n + 1) * (m + 1) > MAX_DIFF_CELLS) return null;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i * width + j] = base[i] === variant[j]
        ? 1 + lcs[(i + 1) * width + j + 1]!
        : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  const hunks: Hunk[] = []; let i = 0; let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === variant[j]) { i += 1; j += 1; continue; }
    const start = i; const replacement: string[] = [];
    while (i < n || j < m) {
      if (i < n && j < m && base[i] === variant[j]) break;
      const skipBase = i < n && (j === m || lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!);
      if (skipBase) i += 1; else { replacement.push(variant[j]!); j += 1; }
    }
    hunks.push({ start, end: i, replacement });
  }
  return hunks;
}

/**
 * Conservative line-level three-way merge. It only auto-merges when both sides
 * made non-overlapping changes against the same saved base. Any ambiguity falls
 * back to the manual conflict center.
 */
export function threeWayMergeText(baseText: string, localText: string, remoteText: string): TextMergeResult {
  if ([baseText, localText, remoteText].some((value) => value.includes("\0"))) return { status: "fallback", reason: "binary" };
  if ([baseText, localText, remoteText].some((value) => value.length > AUTO_MERGE_MAX_BYTES)) return { status: "fallback", reason: "too-large" };
  const eol = [baseText, localText, remoteText].some((value) => value.includes("\r\n")) ? "\r\n" : "\n";
  const normalize = (value: string): string => value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const base = normalize(baseText).split("\n"); const local = normalize(localText).split("\n"); const remote = normalize(remoteText).split("\n");
  if (Math.max(base.length, local.length, remote.length) > AUTO_MERGE_MAX_LINES) return { status: "fallback", reason: "too-large" };
  const localHunks = diffHunks(base, local); const remoteHunks = diffHunks(base, remote);
  if (!localHunks || !remoteHunks) return { status: "fallback", reason: "complex" };
  for (const localHunk of localHunks) {
    for (const remoteHunk of remoteHunks) {
      if (conflicts(localHunk, remoteHunk)) return { status: "fallback", reason: "conflict" };
    }
  }
  const hunks: Hunk[] = [];
  for (const hunk of [...localHunks, ...remoteHunks]) if (!hunks.some((existing) => sameHunk(existing, hunk))) hunks.push(hunk);
  hunks.sort((a, b) => a.start - b.start || a.end - b.end);
  const output: string[] = []; let cursor = 0;
  for (const hunk of hunks) {
    if (hunk.start < cursor) return { status: "fallback", reason: "complex" };
    output.push(...base.slice(cursor, hunk.start), ...hunk.replacement); cursor = hunk.end;
  }
  output.push(...base.slice(cursor));
  return { status: "merged", text: output.join(eol) };
}
