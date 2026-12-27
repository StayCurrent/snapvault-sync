/** 从系统自动生成的冲突副本路径还原原文件；普通用户文件名不会误判。 */
export function originalPathFromConflict(copyPath: string): string | null {
  const original = copyPath.replace(/\.sync-conflict-\d{8}-\d{6,9}-[A-Za-z0-9_-]+(?:-\d+)?(?=$|\.[^.]+$)/, "");
  return original !== copyPath ? original : null;
}
export function isMergeableTextConflict(path: string): boolean { return /\.(md|canvas)$/i.test(path); }

/** Union authoritative adapter scan with paths returned by the just-committed sync. */
export function collectConflictCandidates(scanned: Iterable<string>, known: Iterable<string>): string[] {
  return [...new Set([...known, ...scanned])].filter((path) => path.includes(".sync-conflict-") && originalPathFromConflict(path) !== null).sort();
}
