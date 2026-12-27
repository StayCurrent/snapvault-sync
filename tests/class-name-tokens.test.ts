import { describe, expect, it } from "vitest";
import { splitClassTokens } from "../src/ui/class-name-tokens";

describe("section heading class names", () => {
  it("splits a combined class string into DOMTokenList-safe tokens", () => {
    const tokens = splitClassTokens("snapvault-sync-quick-join-title snapvault-sync-plain-heading");
    expect(tokens).toEqual(["snapvault-sync-quick-join-title", "snapvault-sync-plain-heading"]);
    const added = new Set<string>();
    for (const token of tokens) {
      if (/\s/.test(token)) throw new Error("class token contains whitespace");
      added.add(token);
    }
    expect([...added]).toEqual(["snapvault-sync-quick-join-title", "snapvault-sync-plain-heading"]);
  });

  it("ignores surrounding, repeated and non-space whitespace", () => {
    expect(splitClassTokens("  one\ttwo\nthree  ")).toEqual(["one", "two", "three"]);
    expect(splitClassTokens("")).toEqual([]);
  });
});
