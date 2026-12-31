import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("1.0.30 card geometry and nested settings containment", () => {
  it("uses a transparent configuration stack with one padded, clipped card per item", async () => {
    const css = await fs.readFile(path.join(process.cwd(), "styles.css"), "utf8");
    expect(css).toContain("/* ===== 1.0.30: aligned configuration cards and containment =====");
    expect(css).toContain(".snapvault-sync-view .snapvault-sync-zone.snapvault-sync-config {");
    const configZone = css.slice(css.indexOf(".snapvault-sync-view .snapvault-sync-zone.snapvault-sync-config {"));
    expect(configZone.slice(0, 420)).toContain("padding: 0;");
    expect(configZone.slice(0, 420)).toContain("border: 0;");
    expect(configZone.slice(0, 420)).toContain("background: transparent;");
    expect(configZone.slice(0, 420)).toContain("overflow: visible;");
    const itemRule = css.slice(css.indexOf(".snapvault-sync-view .snapvault-sync-config > .setting-item:not(.snapvault-sync-setting-heading) {"));
    expect(itemRule.slice(0, 700)).toContain("padding: 13px 15px;");
    expect(itemRule.slice(0, 700)).toContain("border: 1px solid var(--sv-card-border);");
    expect(itemRule.slice(0, 700)).toContain("border-radius: var(--sv-config-item-radius);");
    expect(itemRule.slice(0, 700)).toContain("overflow: hidden;");
    expect(itemRule.slice(0, 700)).toContain("overflow: clip;");
    expect(css).not.toContain(".snapvault-sync-config > .setting-item { border-bottom: 0 !important; }");
  });

  it("keeps full-width mobile action buttons inside the card padding and covers container queries", async () => {
    const css = await fs.readFile(path.join(process.cwd(), "styles.css"), "utf8");
    const mobile = css.slice(css.indexOf("@media (max-width: 720px)", css.indexOf("/* ===== 1.0.30: aligned configuration cards")));
    expect(mobile.slice(0, 1200)).toContain("padding: 12px 13px;");
    expect(mobile.slice(0, 1200)).toContain("width: 100%;");
    expect(mobile.slice(0, 1200)).toContain("min-height: 40px;");
    expect(css).toContain("@container (max-width: 400px) {");
    expect(css).toContain(".snapvault-sync-view .snapvault-sync-zone {\n  overflow: hidden;\n  overflow: clip;\n}");
  });
});
