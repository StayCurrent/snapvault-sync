import { afterEach, describe, expect, it } from "vitest";
import { endLiveSyncProgress, startLiveSyncProgress, updateLiveSyncProgress } from "../src/ui/sync-live-progress";
import { renderSyncHero } from "../src/ui/sync-hero";

class FakeElement {
  connected: boolean;
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  text = "";

  constructor(private readonly parent: FakeElement | null = null, connected = true) {
    this.connected = connected;
  }

  get isConnected(): boolean {
    return this.parent ? this.parent.isConnected : this.connected;
  }

  private child(tag: string, options?: { cls?: string; text?: string }): FakeElement {
    const element = new FakeElement(this);
    element.tag = tag;
    element.className = options?.cls ?? "";
    element.text = options?.text ?? "";
    this.children.push(element);
    return element;
  }

  tag = "div";
  className = "";

  createDiv(options?: { cls?: string }): FakeElement { return this.child("div", options); }
  createSpan(options?: { cls?: string; text?: string }): FakeElement { return this.child("span", options); }
  createEl(tag: string, options?: { cls?: string; text?: string }): FakeElement { return this.child(tag, options); }
  setAttribute(name: string, value: string): void { this.attributes[name] = value; }
  setText(text: string): void { this.text = text; }
}

const input = { target: "Alibaba Cloud OSS", targetDetail: "Bucket / Prefix", deviceName: "iPad" };

function render(root: FakeElement): FakeElement {
  return renderSyncHero(root as unknown as HTMLElement, input) as unknown as FakeElement;
}

afterEach(() => {
  endLiveSyncProgress(false);
});

describe("sync status hero live progress", () => {
  it("renders into a detached container without referencing an uninitialized unsubscribe handle", () => {
    const detached = new FakeElement(null, false);
    expect(() => render(detached)).not.toThrow();
  });

  it("updates its icon while connected and stops when its container is removed", () => {
    const root = new FakeElement();
    const hero = render(root);
    const icon = hero.children[0]!;
    expect(icon.isConnected).toBe(true);

    startLiveSyncProgress();
    expect(icon.dataset.syncPhase).toBe("checking");
    expect(icon.text).toBe("…");

    updateLiveSyncProgress({ phase: "uploading", completed: 1, total: 2, bytes: 5, totalBytes: 10 });
    expect(icon.dataset.syncPhase).toBe("uploading");
    expect(icon.text).toBe("↑");

    root.connected = false;
    expect(() => endLiveSyncProgress(false)).not.toThrow();

    // The disconnected card unsubscribed itself instead of leaking a listener.
    root.connected = true;
    startLiveSyncProgress();
    expect(icon.dataset.syncPhase).toBe("uploading");
  });
});
