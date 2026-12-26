import { describe, expect, it } from "vitest";
import { planSync, type SyncBaseline, type SyncEntry } from "../src/core/sync-plan";

const e = (path: string, hash: string, size = 10): SyncEntry => ({ path, hash, size });
const baseOf = (...entries: SyncEntry[]): SyncBaseline => ({ entries: Object.fromEntries(entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) });

describe("three-way sync planning safety", () => {
  it("plans bidirectional additions, independent modifications and unchanged files", () => {
    const base = baseOf(e("a.md", "a1"), e("b.md", "b1"), e("gone.md", "g1"));
    const plan = planSync("bidirectional", [e("a.md", "a1"), e("b.md", "b2"), e("gone.md", "g1"), e("new-local.md", "nl")], [e("a.md", "a2"), e("b.md", "b1"), e("gone.md", "g1"), e("new-remote.md", "nr")], base);
    expect(plan.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "download", path: "a.md" }),
      expect.objectContaining({ kind: "upload", path: "b.md" }),
      expect.objectContaining({ kind: "upload", path: "new-local.md", added: true }),
      expect.objectContaining({ kind: "download", path: "new-remote.md", added: true }),
    ]));
    expect(plan.counts).toMatchObject({ upload: 2, download: 2, conflict: 0, unchanged: 1 });
    expect(plan.addedCount).toBe(2);
    expect(plan.changedExisting).toBe(2);
    expect(plan.requiresLargeChangeConfirmation).toBe(true); // 2 of 3 baseline files changed
  });

  it("never silently overwrites concurrent edits; both versions survive", () => {
    const plan = planSync("bidirectional", [e("shared.md", "local-v2")], [e("shared.md", "remote-v2")], baseOf(e("shared.md", "base")));
    expect(plan.actions).toEqual([expect.objectContaining({ kind: "conflict", path: "shared.md", reason: "both-modified", keepBoth: true })]);
    expect(plan.actions[0].localHash).toBe("local-v2");
    expect(plan.actions[0].remoteHash).toBe("remote-v2");
  });

  it("propagates clean deletions but keeps a file modified on the other side", () => {
    const base = baseOf(e("clean-delete.md", "x"), e("remote-deleted.md", "w"), e("changed-local.md", "y"), e("changed-remote.md", "z"));
    const plan = planSync(
      "bidirectional",
      [e("remote-deleted.md", "w"), e("changed-local.md", "y2")],
      [e("clean-delete.md", "x"), e("changed-remote.md", "z2")],
      base,
    );
    expect(plan.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "delete-remote", path: "clean-delete.md" }),
      expect.objectContaining({ kind: "delete-local", path: "remote-deleted.md" }),
      expect.objectContaining({ kind: "conflict", path: "changed-local.md", reason: "delete-vs-modify-local", keepBoth: true }),
      expect.objectContaining({ kind: "conflict", path: "changed-remote.md", reason: "delete-vs-modify-remote", keepBoth: true }),
    ]));
    expect(plan.actions.some((action) => action.kind === "delete-remote" && action.path !== "clean-delete.md")).toBe(false);
    expect(plan.actions.some((action) => action.kind === "delete-local" && action.path !== "remote-deleted.md")).toBe(false);
  });

  it("supports both one-way mirror modes and previews overwrites/deletions explicitly", () => {
    const local = [e("same.md", "s"), e("changed.md", "local"), e("local-only.md", "l")];
    const remote = [e("same.md", "s"), e("changed.md", "remote"), e("remote-only.md", "r")];
    const push = planSync("local-to-remote", local, remote, { entries: {} });
    expect(push.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "upload", path: "changed.md" }),
      expect.objectContaining({ kind: "upload", path: "local-only.md" }),
      expect.objectContaining({ kind: "delete-remote", path: "remote-only.md" }),
    ]));
    expect(push.actions.some((action) => action.kind === "download" || action.kind === "delete-local")).toBe(false);
    const pull = planSync("remote-to-local", local, remote, { entries: {} });
    expect(pull.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "download", path: "changed.md" }),
      expect.objectContaining({ kind: "download", path: "remote-only.md" }),
      expect.objectContaining({ kind: "delete-local", path: "local-only.md" }),
    ]));
  });

  it("warns only when modified/deleted existing files exceed 50%; new files are excluded from numerator", () => {
    const base = baseOf(...Array.from({ length: 10 }, (_, index) => e(`${index}.md`, `h${index}`)));
    const remote = Array.from({ length: 10 }, (_, index) => e(`${index}.md`, `h${index}`));
    const atHalf = planSync("bidirectional", Array.from({ length: 10 }, (_, index) => e(`${index}.md`, index < 5 ? `new${index}` : `h${index}`)).concat(Array.from({ length: 20 }, (_, index) => e(`added${index}.md`, `a${index}`))), remote, base);
    expect(atHalf.changedExisting).toBe(5);
    expect(atHalf.addedCount).toBe(20);
    expect(atHalf.requiresLargeChangeConfirmation).toBe(false); // strictly greater than 50%
    const overHalf = planSync("bidirectional", Array.from({ length: 10 }, (_, index) => e(`${index}.md`, index < 6 ? `new${index}` : `h${index}`)), remote, base);
    expect(overHalf.changedExisting).toBe(6);
    expect(overHalf.changeRatio).toBe(0.6);
    expect(overHalf.requiresLargeChangeConfirmation).toBe(true);
  });

  it("does not treat an empty baseline as a mass deletion and rejects unsafe paths", () => {
    const fresh = planSync("bidirectional", [e("a.md", "a")], [e("b.md", "b")], { entries: {} });
    expect(fresh.requiresLargeChangeConfirmation).toBe(false);
    expect(fresh.addedCount).toBe(2);
    expect(() => planSync("bidirectional", [e("../escape.md", "x")], [], { entries: {} })).toThrow(/Invalid sync path/);
  });
});
