import { describe, expect, it } from "vitest";
import { threeWayMergeText } from "../src/core/text-merge";

describe("conservative three-way text merge", () => {
  it("merges changes on different lines and preserves CRLF line endings", () => {
    const base = "one\r\ntwo\r\nthree\r\nfour\r\n";
    const merged = threeWayMergeText(base, "ONE\r\ntwo\r\nthree\r\nfour\r\n", "one\r\ntwo\r\nthree\r\nFOUR\r\n");
    expect(merged).toEqual({ status: "merged", text: "ONE\r\ntwo\r\nthree\r\nFOUR\r\n" });
  });

  it("merges non-overlapping additions and deletions", () => {
    const base = "a\nb\nc\nd\n";
    expect(threeWayMergeText(base, "a\nb\nLOCAL\nc\nd\n", "a\nb\nc\nd\nREMOTE\n")).toEqual({ status: "merged", text: "a\nb\nLOCAL\nc\nd\nREMOTE\n" });
    expect(threeWayMergeText(base, "a\nc\nd\n", "a\nb\nc\nD\n")).toEqual({ status: "merged", text: "a\nc\nD\n" });
  });

  it("deduplicates an identical change made on both sides", () => {
    expect(threeWayMergeText("a\nb\nc\n", "a\nSAME\nc\n", "a\nSAME\nc\n")).toEqual({ status: "merged", text: "a\nSAME\nc\n" });
  });

  it("falls back when both sides changed the same region differently", () => {
    expect(threeWayMergeText("a\nb\nc\n", "a\nLOCAL\nc\n", "a\nREMOTE\nc\n")).toEqual({ status: "fallback", reason: "conflict" });
    expect(threeWayMergeText("a\nb\nc\n", "a\nLOCAL1\nLOCAL2\nc\n", "a\nREMOTE1\nc\n")).toEqual({ status: "fallback", reason: "conflict" });
    expect(threeWayMergeText("a\nb\nc\n", "a\nb\nLOCAL\nc\n", "a\nb\nREMOTE\nc\n")).toEqual({ status: "fallback", reason: "conflict" });
  });

  it("rejects binary content and oversized line sets instead of guessing", () => {
    expect(threeWayMergeText("a\nb", "a\0b", "a\nc")).toEqual({ status: "fallback", reason: "binary" });
    const huge = Array.from({ length: 2100 }, (_, index) => `line-${index}`).join("\n");
    expect(threeWayMergeText(huge, `${huge}\nlocal`, `${huge}\nremote`)).toEqual({ status: "fallback", reason: "too-large" });
  });
});
