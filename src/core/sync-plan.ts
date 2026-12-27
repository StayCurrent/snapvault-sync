export type SyncStrategy = "bidirectional" | "local-to-remote" | "remote-to-local";

export interface SyncEntry {
  path: string;
  hash: string;
  size: number;
  /** 加密仓库中对应密文对象的摘要；仅规划时不需要，真实同步清单携带。 */
  objectDigest?: string;
}

/** One path from the last successful sync. Its hash is the common ancestor. */
export interface SyncBaseline {
  /** dormant means the path was outside the local filter scope; it is never used for delete inference until re-entry. */
  entries: Record<string, { hash: string; size: number; dormant?: boolean }>;
}

export type SyncActionKind = "upload" | "download" | "delete-local" | "delete-remote" | "conflict";
export type ConflictReason = "both-modified" | "delete-vs-modify-local" | "delete-vs-modify-remote";

export interface SyncAction {
  kind: SyncActionKind;
  path: string;
  size?: number;
  localHash?: string;
  remoteHash?: string;
  baseHash?: string;
  added?: boolean;
  reason?: ConflictReason;
  /** For conflicts: both versions must survive. */
  keepBoth?: boolean;
}

export interface SyncPlan {
  strategy: SyncStrategy;
  actions: SyncAction[];
  counts: Record<SyncActionKind | "unchanged", number>;
  baselineCount: number;
  changedExisting: number;
  addedCount: number;
  changeRatio: number;
  requiresLargeChangeConfirmation: boolean;
}

function mapEntries(entries: SyncEntry[]): Map<string, SyncEntry> {
  const map = new Map<string, SyncEntry>();
  for (const entry of entries) {
    if (!entry.path || entry.path.includes("\\") || entry.path.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new Error(`Invalid sync path: ${entry.path}`);
    }
    if (map.has(entry.path)) throw new Error(`Duplicate sync path: ${entry.path}`);
    map.set(entry.path, entry);
  }
  return map;
}

/**
 * Pure, non-mutating three-way planner. Additions never count toward the
 * >50% warning numerator; all changed/deleted baseline items do.
 */
export function planSync(
  strategy: SyncStrategy,
  localEntries: SyncEntry[],
  remoteEntries: SyncEntry[],
  baseline: SyncBaseline,
): SyncPlan {
  const local = mapEntries(localEntries);
  const remote = mapEntries(remoteEntries);
  const base = baseline.entries;
  const paths = [...new Set([...local.keys(), ...remote.keys(), ...Object.keys(base)])].sort();
  const actions: SyncAction[] = [];
  for (const path of paths) {
    const l = local.get(path);
    const r = remote.get(path);
    const b = base[path];
    const baseAction = { path, baseHash: b?.hash, localHash: l?.hash, remoteHash: r?.hash };
    if (strategy === "local-to-remote") {
      if (l && (!r || l.hash !== r.hash)) actions.push({ kind: "upload", ...baseAction, size: l.size, added: !b });
      else if (!l && r) actions.push({ kind: "delete-remote", ...baseAction, size: r.size, added: !b });
      continue;
    }
    if (strategy === "remote-to-local") {
      if (r && (!l || r.hash !== l.hash)) actions.push({ kind: "download", ...baseAction, size: r.size, added: !b });
      else if (!r && l) actions.push({ kind: "delete-local", ...baseAction, size: l.size, added: !b });
      continue;
    }
    if (l && r) {
      if (l.hash === r.hash) continue;
      const localUnchanged = !!b && l.hash === b.hash;
      const remoteUnchanged = !!b && r.hash === b.hash;
      if (localUnchanged) actions.push({ kind: "download", ...baseAction, size: r.size });
      else if (remoteUnchanged) actions.push({ kind: "upload", ...baseAction, size: l.size });
      else actions.push({ kind: "conflict", ...baseAction, size: Math.max(l.size, r.size), reason: "both-modified", keepBoth: true });
      continue;
    }
    if (l && !r) {
      if (!b) actions.push({ kind: "upload", ...baseAction, size: l.size, added: true });
      else if (l.hash === b.hash) actions.push({ kind: "delete-local", ...baseAction, size: l.size });
      else actions.push({ kind: "conflict", ...baseAction, size: l.size, reason: "delete-vs-modify-local", keepBoth: true });
      continue;
    }
    if (r && !l) {
      if (!b) actions.push({ kind: "download", ...baseAction, size: r.size, added: true });
      else if (r.hash === b.hash) actions.push({ kind: "delete-remote", ...baseAction, size: r.size });
      else actions.push({ kind: "conflict", ...baseAction, size: r.size, reason: "delete-vs-modify-remote", keepBoth: true });
    }
  }
  const counts: SyncPlan["counts"] = { upload: 0, download: 0, "delete-local": 0, "delete-remote": 0, conflict: 0, unchanged: 0 };
  for (const action of actions) counts[action.kind] += 1;
  counts.unchanged = paths.length - actions.length;
  const baselineCount = Object.keys(base).length;
  const changedExisting = actions.filter((action) => !action.added && action.path in base).length;
  const addedCount = actions.filter((action) => action.added).length;
  const changeRatio = baselineCount === 0 ? 0 : changedExisting / baselineCount;
  return {
    strategy,
    actions,
    counts,
    baselineCount,
    changedExisting,
    addedCount,
    changeRatio,
    requiresLargeChangeConfirmation: baselineCount > 0 && changedExisting > baselineCount * 0.5,
  };
}

export function nextBaseline(localEntries: SyncEntry[], remoteEntries: SyncEntry[], conflicts: Set<string>): SyncBaseline {
  const local = mapEntries(localEntries);
  const remote = mapEntries(remoteEntries);
  const entries: SyncBaseline["entries"] = {};
  for (const [path, l] of local) {
    const r = remote.get(path);
    if (r && r.hash === l.hash && !conflicts.has(path)) entries[path] = { hash: l.hash, size: l.size };
  }
  return { entries };
}
