import { resetGestureDedupe } from "../src/input/gestures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeRoot, type FakeRoot } from "./fake-dom";

// Boots the real app against a fake bridge, so the lifecycle can be checked without hardware.
const harness = vi.hoisted(() => ({ bridge: null as unknown }));
vi.mock("@evenrealities/even_hub_sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()),
  waitForEvenAppBridge: async () => harness.bridge,
}));

interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void; }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const KEY = "quietglass.flowlist.v1";
const UI_KEY = "quietglass.flowlist.ui.v1";

/**
 * `screen` is where the glasses were left: most tests start inside the run ("run"); the exit tests start on the
 * start page, where 2× asks the exit dialog (QUS v1: in the run 2× goes one level up).
 */
function fakeBridge(stored: Record<string, unknown> | null = null, storage = new Map<string, string>(), screen: "run" | "start" = "run") {
  let handler: ((event: unknown) => void) | undefined;
  let statusHandler: ((status: unknown) => void) | undefined;
  if (stored) storage.set(KEY, JSON.stringify(stored));
  if (screen === "run" && !storage.has(UI_KEY)) storage.set(UI_KEY, JSON.stringify({ screen: "run" }));
  const bridge = {
    getLocalStorage: vi.fn(async (key: string) => storage.get(key) ?? ""),
    setLocalStorage: vi.fn(async (key: string, value: string) => { storage.set(key, value); return true; }),
    rebuildPageContainer: vi.fn(async () => true),
    createStartUpPageContainer: vi.fn(async (): Promise<number> => 0),
    textContainerUpgrade: vi.fn(async () => true),
    shutDownPageContainer: vi.fn(async () => true),
    updateImageRawData: vi.fn(async (): Promise<unknown> => "success"),
    onEvenHubEvent: (callback: (event: unknown) => void) => { handler = callback; return () => undefined; },
    onDeviceStatusChanged: (callback: (status: unknown) => void) => { statusHandler = callback; return () => undefined; },
  };
  return {
    bridge,
    reconnect: () => statusHandler?.({ connectType: "connected" }),
    menu: (itemID: number) => handler?.({ menuItemClickEvent: { itemID } }),
    emit: (eventType: number) => (resetGestureDedupe(), handler?.({ sysEvent: { eventType, eventSource: 1 } })),
    ready: () => handler !== undefined,
    storage,
  };
}

type Fake = ReturnType<typeof fakeBridge>;

/** Every body the glasses were sent, newest last — from page creation and from upgrades. */
function bodies(fake: Fake): string[] {
  const out: string[] = [];
  for (const call of fake.bridge.createStartUpPageContainer.mock.calls) {
    const page = (call as unknown as [{ textObject?: Array<{ containerID?: number; content?: string }> }])[0];
    const body = page.textObject?.find((t) => t.containerID === 2)?.content;
    if (body !== undefined) out.push(body);
  }
  for (const call of fake.bridge.textContainerUpgrade.mock.calls) {
    const upgrade = (call as unknown as [{ containerID?: number; content?: string }])[0];
    if (upgrade.containerID === 2) out.push(upgrade.content ?? "");
  }
  return out;
}

function lastBody(fake: Fake): string {
  const calls = fake.bridge.textContainerUpgrade.mock.calls
    .map((call) => (call as unknown as [{ containerID?: number; content?: string }])[0])
    .filter((upgrade) => upgrade.containerID === 2);
  return calls[calls.length - 1]?.content ?? "";
}

/** Enough of a canvas for the progress bar to encode. */
function fakeCanvas() {
  return {
    width: 0,
    height: 0,
    getContext: () => ({
      imageSmoothingEnabled: false, fillStyle: "", font: "", textBaseline: "", fillRect: () => undefined, fillText: () => undefined, clearRect: () => undefined,
      measureText: (text: string) => ({ width: text.length * 20 }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    }),
    toBlob: (done: (blob: Blob | null) => void) => done(new Blob([new Uint8Array(4)])),
  };
}

async function boot(fake: Fake): Promise<FakeRoot> {
  const root = fakeRoot();
  vi.stubGlobal("document", { getElementById: () => root, createElement: () => fakeCanvas() });
  harness.bridge = fake.bridge;
  vi.resetModules();
  await import("../src/main");
  await vi.waitFor(() => expect(fake.ready()).toBe(true));
  await vi.waitFor(() => expect(root.renders).toBeGreaterThan(0));
  return root;
}

const STEPS = Array.from({ length: 12 }, (_, i) => ({ id: "s" + (i + 1), text: "Step number " + (i + 1), kind: "normal" }));

function data(settings: Record<string, unknown> = {}, steps: unknown[] = STEPS) {
  return {
    lists: [{ id: "l1", title: "Run", steps }],
    activeId: "l1",
    settings: { showNext: true, lineWidth: 56, invertScroll: false, ...settings },
  };
}

describe("flowlist lifecycle", () => {
  beforeEach(() => {
  resetGestureDedupe(); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const drawCount = (fake: ReturnType<typeof fakeBridge>): number =>
    fake.bridge.createStartUpPageContainer.mock.calls.length + fake.bridge.rebuildPageContainer.mock.calls.length + fake.bridge.textContainerUpgrade.mock.calls.length;

  it("regression: a failed exit call on double tap is not an unhandled rejection, and the run continues", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    fake.bridge.shutDownPageContainer.mockRejectedValue(new Error("already closed"));
    await boot(fake);
    fake.emit(3);
    fake.emit(3);
    await sleep(20);
    expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledTimes(1);
    expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1);
    const drawn = drawCount(fake);
    fake.emit(0); // tap: complete the step
    await vi.waitFor(() => expect(drawCount(fake)).toBeGreaterThan(drawn));
  });

  it("regression: stops redrawing once the system ends the app (sysEvent 7) after the exit dialog", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    await boot(fake);
    fake.emit(3);
    await sleep(20);
    expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1);
    fake.emit(7);
    await sleep(20);
    const drawn = drawCount(fake);
    fake.emit(0);
    await sleep(1300);
    expect(drawCount(fake)).toBe(drawn);
  });

  it("keeps the run going when the exit call resolves true (dialog shown, not confirmed)", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    fake.bridge.shutDownPageContainer.mockResolvedValue(true);
    await boot(fake);
    fake.emit(3);
    await sleep(20);
    expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1);
    const drawn = drawCount(fake);
    fake.emit(0); // tap: complete the step
    await vi.waitFor(() => expect(drawCount(fake)).toBeGreaterThan(drawn));
  });

  it("no timer, poll or stream draws while the exit dialog may be on screen; a single 2x right after restores the page first and asks the dialog only then", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    // The call resolves true as soon as the dialog is SHOWN, whatever the user answers later.
    fake.bridge.shutDownPageContainer.mockResolvedValue(true);
    await boot(fake);
    await vi.waitFor(() => expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1));
    fake.emit(3);
    await vi.waitFor(() => expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledTimes(1));
    const pageCalls = (): number => ["createStartUpPageContainer", "rebuildPageContainer", "textContainerUpgrade", "updateImageRawData"].reduce((sum, name) => sum + ((fake.bridge as unknown as Record<string, { mock?: { calls: unknown[] } } | undefined>)[name]?.mock?.calls.length ?? 0), 0);
    const callsAtAsk = pageCalls();
    await new Promise((done) => setTimeout(done, 1500));
    // Timers, polls and streams keep collecting data but make no page call while the dialog may be on screen.
    expect(pageCalls()).toBe(callsAtAsk);
    expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
    // "No", then a single 2x as the very first event: the restore (create) must finish BEFORE the dialog is asked again
    // (hardware, Klipper 0.5.8: a dialog call issued while the page is being created is lost).
    const order: string[] = [];
    let releaseCreate!: () => void;
    const gate = new Promise<void>((done) => { releaseCreate = done; });
    const host = fake.bridge as unknown as Record<string, (...args: unknown[]) => unknown>;
    const realCreate = host["createStartUpPageContainer"]!;
    const realShutDown = host["shutDownPageContainer"]!;
    host["createStartUpPageContainer"] = async (...args: unknown[]) => { order.push("create:start"); await gate; const result = await realCreate.apply(fake.bridge, args); order.push("create:done"); return result; };
    host["shutDownPageContainer"] = (...args: unknown[]) => { order.push("shutdown"); return realShutDown.apply(fake.bridge, args); };
    fake.emit(3);
    await new Promise((done) => setTimeout(done, 500));
    expect(order).toEqual(["create:start"]); // the dialog is not asked while the page is still being created
    releaseCreate();
    await new Promise((done) => setTimeout(done, 1500));
    expect(order).toEqual(["create:start", "create:done", "shutdown"]); // restore first, then the dialog, exactly once more
  });

  it("hardware order (step log): 4 = dialog up -> nothing drawn; 5 = dialog gone after No -> page up again without a gesture, clock on, next 2x asks", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    fake.bridge.shutDownPageContainer.mockResolvedValue(true);
    await boot(fake);
    await vi.waitFor(() => expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1));
    const pageCalls = (): number => ["createStartUpPageContainer", "rebuildPageContainer", "textContainerUpgrade", "updateImageRawData"].reduce((sum, name) => sum + ((fake.bridge as unknown as Record<string, { mock?: { calls: unknown[] } } | undefined>)[name]?.mock?.calls.length ?? 0), 0);
    fake.emit(3);
    await vi.waitFor(() => expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledTimes(1));
    fake.emit(4); // the dialog is on screen
    const atShown = pageCalls();
    await sleep(1600);
    expect(pageCalls()).toBe(atShown); // nothing drawn over the dialog
    fake.emit(5); // "No": the dialog is gone
    await vi.waitFor(() => expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(2)); // page created again, no gesture needed
    await sleep(200);
    fake.emit(3);
    await vi.waitFor(() => expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledTimes(2)); // the very first 2x opens the dialog again
  });

  it("a 2x while the app is in the background (real 5, no dialog) comes back, rebuilds the page and asks the dialog, never swallowed", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    fake.bridge.shutDownPageContainer.mockResolvedValue(true);
    await boot(fake);
    await vi.waitFor(() => expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1));
    fake.emit(5); // genuinely backgrounded
    await sleep(100);
    const rebuilds = fake.bridge.rebuildPageContainer.mock.calls.length + fake.bridge.createStartUpPageContainer.mock.calls.length;
    fake.emit(3);
    await vi.waitFor(() => expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1));
    expect(fake.bridge.rebuildPageContainer.mock.calls.length + fake.bridge.createStartUpPageContainer.mock.calls.length).toBeGreaterThan(rebuilds); // restore draw came first
    expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledTimes(1);
  });

  it("regression: rebuilds the page after a reconnect even when nothing changed", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    fake.reconnect();
    // One creation per run (after one first rebuild call); the page comes back by rebuild.
    await vi.waitFor(() => expect(fake.bridge.rebuildPageContainer).toHaveBeenCalledTimes(2));
    expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
  });

  it("regression: does not create the page twice while a creation is in flight", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    const creating = deferred<boolean>();
    fake.bridge.rebuildPageContainer.mockImplementationOnce(() => creating.promise);
    fake.reconnect();
    await vi.waitFor(() => expect(fake.bridge.rebuildPageContainer).toHaveBeenCalledTimes(2));
    fake.emit(0);
    fake.emit(0);
    await sleep(20);
    expect(fake.bridge.rebuildPageContainer).toHaveBeenCalledTimes(2);
    expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
    creating.resolve(true);
    // The step itself is a picture now; the body shows the step after it.
    await vi.waitFor(() => expect(lastBody(fake)).toContain("Step number 4"));
  });

  it("regression: changing a display setting on the phone keeps the run going", async () => {
    // Every phone save restarted the run, so toggling "show next" mid-task
    // threw away the completed steps.
    const fake = fakeBridge(data());
    const root = await boot(fake);
    fake.emit(0);
    fake.emit(0);
    fake.emit(0);
    await sleep(50);
    expect(lastBody(fake)).toContain("Step number 5");

    root.get("#invert").checked = true;
    root.get("#invert").fire("change");
    await sleep(50);
    expect(lastBody(fake)).toContain("Step number 5");
  });

  it("sends the progress bar with the page, and again only when a step is done", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    const barWrites = (): number => fake.bridge.updateImageRawData.mock.calls.filter((call) => (call as unknown as [{ containerName?: string }])[0].containerName === "progress").length;
    await vi.waitFor(() => expect(barWrites()).toBe(1));
    const page = (fake.bridge.createStartUpPageContainer.mock.calls[0] as unknown as [{ imageObject?: Array<{ width?: number; height?: number; containerName?: string }> }])[0];
    expect(page.imageObject?.[0]).toMatchObject({ containerName: "progress", width: 280, height: 24 });
    expect(page.imageObject?.slice(1)).toMatchObject([{ containerName: "step-left", width: 288, height: 96 }, { containerName: "step-right", width: 288, height: 96 }]);
    await sleep(1300); // clock ticks change the footer, not the bar
    expect(barWrites()).toBe(1);
    fake.emit(0);
    await vi.waitFor(() => expect(barWrites()).toBe(2));
  });

  it("the progress bar never holds up the text, even when its transfer hangs", async () => {
    const fake = fakeBridge(data());
    fake.bridge.updateImageRawData.mockImplementation(() => new Promise(() => undefined));
    await boot(fake);
    // The bar and the step picture each hang on their own lane (one call each).
    await vi.waitFor(() => expect(fake.bridge.updateImageRawData).toHaveBeenCalledTimes(2));
    fake.emit(0);
    fake.emit(0);
    await vi.waitFor(() => expect(lastBody(fake)).toContain("Step number 4"));
    expect(fake.bridge.updateImageRawData).toHaveBeenCalledTimes(2);
  });

  it("regression: never sends more body rows than the display holds", async () => {
    const long = "word ".repeat(80).trim();
    const fake = fakeBridge(data({}, [{ id: "a", text: long, kind: "normal", detail: long }, { id: "b", text: long, kind: "normal" }]));
    await boot(fake);
    const rows = (bodies(fake)[0] ?? "").split("\n");
    expect(rows.length).toBeLessThanOrEqual(4);
  });

  it("continues the run at the same step after a restart (phone locked, app unloaded)", async () => {
    const first = fakeBridge(data());
    await boot(first);
    first.emit(0);
    first.emit(0);
    first.emit(0);
    await vi.waitFor(() => expect(lastBody(first)).toContain("Step number 5"));
    await vi.waitFor(() => expect(first.storage.get("quietglass.flowlist.run.v1")).toContain('"currentId":"s4"'));

    const second = fakeBridge(null, new Map(first.storage));
    await boot(second);
    // Step 4 is the picture; the body shows the step after it.
    expect(bodies(second)[0]).toContain("Step number 5");
  });

  it("a different list on the phone starts its own run instead of restoring", async () => {
    const first = fakeBridge(data());
    await boot(first);
    first.emit(0);
    await vi.waitFor(() => expect(first.storage.get("quietglass.flowlist.run.v1")).toContain('"currentId":"s2"'));
    const other = { ...data(), lists: [{ id: "l2", title: "Other", steps: STEPS }], activeId: "l2" };
    const storage = new Map(first.storage);
    storage.set(KEY, JSON.stringify(other));
    const second = fakeBridge(null, storage);
    await boot(second);
    expect(bodies(second)[0]).toContain("Step number 2");
  });

  it("pauses the clock in the background and rebuilds the page when it comes back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeBridge(data());
      await boot(fake);
      fake.emit(0);
      await vi.waitFor(() => expect(fake.storage.get("quietglass.flowlist.run.v1")).toContain('"currentId":"s2"'));
      fake.bridge.setLocalStorage.mockClear();
      fake.emit(5);
      await vi.waitFor(() => expect(fake.bridge.setLocalStorage).toHaveBeenCalled());
      // Every call into the glasses is bounded (a few more ticks): let a draw already running finish first.
      await vi.advanceTimersByTimeAsync(100);
      const calls = drawCount(fake);
      await vi.advanceTimersByTimeAsync(5000);
      expect(drawCount(fake)).toBe(calls);

      const rebuilds = fake.bridge.rebuildPageContainer.mock.calls.length;
      fake.emit(4);
      await vi.waitFor(() => expect(fake.bridge.rebuildPageContainer.mock.calls.length).toBe(rebuilds + 1));
      expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops drawing after a system exit and keeps the run saved", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    fake.emit(0);
    fake.emit(7);
    await sleep(30);
    const calls = drawCount(fake);
    fake.emit(0);
    await sleep(1200);
    expect(drawCount(fake)).toBe(calls);
    expect(fake.storage.get("quietglass.flowlist.run.v1")).toContain('"currentId":"s2"');
  });
});

/** Newest text sent to one container (page creation, rebuild or upgrade), in the order the calls were made. */
function lastText(fake: Fake, containerID: number): string {
  const sent: Array<{ order: number; text: string }> = [];
  const pages = [fake.bridge.createStartUpPageContainer, fake.bridge.rebuildPageContainer];
  for (const mock of pages) {
    mock.mock.calls.forEach((call, index) => {
      const page = (call as unknown as [{ textObject?: Array<{ containerID?: number; content?: string }> }])[0];
      const text = page?.textObject?.find((t) => t.containerID === containerID)?.content;
      if (text !== undefined) sent.push({ order: mock.mock.invocationCallOrder[index]!, text });
    });
  }
  fake.bridge.textContainerUpgrade.mock.calls.forEach((call, index) => {
    const upgrade = (call as unknown as [{ containerID?: number; content?: string }])[0];
    if (upgrade.containerID === containerID) sent.push({ order: fake.bridge.textContainerUpgrade.mock.invocationCallOrder[index]!, text: upgrade.content ?? "" });
  });
  sent.sort((x, y) => x.order - y.order);
  return sent[sent.length - 1]?.text ?? "";
}

describe("flowlist QIS v1", () => {
  beforeEach(() => { resetGestureDedupe(); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const optionalData = (): ReturnType<typeof data> => data({}, [
    { id: "s1", text: "Sunscreen", kind: "optional" },
    { id: "s2", text: "Second step", kind: "normal" },
  ]);
  const runStep = (fake: Fake): string => fake.storage.get("quietglass.flowlist.run.v1") ?? "";

  it("pages carry no side menu while its clicks do not arrive on the real glasses (step log 15.10.)", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/12"));
    const pages = [
      ...(fake.bridge.createStartUpPageContainer.mock.calls as unknown as unknown[][]),
      ...(fake.bridge.rebuildPageContainer.mock.calls as unknown as unknown[][]),
    ].map((call) => call[0] as { menuObject?: unknown });
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages) expect(page.menuObject).toBeUndefined();
  });

  it("a swipe down on an optional step asks to skip; the second tap skips it, a swipe cancels (no side menu)", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.emit(2);
    await vi.waitFor(() => expect(lastText(fake, 3)).toBe("Nochmal tippen = auslassen · Wischen/2× = abbrechen"));
    expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?");
    expect(runStep(fake)).not.toContain("skipped");
    fake.emit(1); // swipe: cancels
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    fake.emit(2);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?"));
    fake.emit(0); // the confirming tap
    await vi.waitFor(() => expect(runStep(fake)).toContain('"s1":"skipped"'));
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
  });

  it("a swipe up asks to go a step back; the second tap does it, a swipe cancels (no side menu)", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.emit(1); // first step: nothing to undo
    await sleep(60);
    expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2");
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
    fake.emit(1);
    await vi.waitFor(() => expect(lastText(fake, 3)).toBe("Nochmal tippen = Schritt zurück · Wischen/2× = abbrechen"));
    expect(runStep(fake)).toContain('"s1":"done"');
    fake.emit(2); // swipe: cancels, changes nothing
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
    expect(runStep(fake)).toContain('"s1":"done"');
    fake.emit(1);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Zurück?"));
    fake.emit(0); // the confirming tap
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    expect(runStep(fake)).not.toContain('"s1":"done"');
  });

  it("QIS v1.2: menu Step back is armed; a tap carries it out, a swipe cancels it", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
    fake.menu(3);
    await vi.waitFor(() => expect(lastText(fake, 3)).toBe("Nochmal tippen = Schritt zurück · Wischen/2× = abbrechen"));
    expect(lastText(fake, 1)).toBe("FLOWLIST · Zurück?");
    expect(runStep(fake)).toContain('"s1":"done"');
    fake.emit(1); // swipe: cancels
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
    expect(runStep(fake)).toContain('"s1":"done"');
    fake.menu(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Zurück?"));
    fake.emit(0); // the confirming tap
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    expect(runStep(fake)).not.toContain('"s1":"done"');
  });

  it("QIS v1.2: a second click of the menu item also carries it out", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
    fake.menu(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Zurück?"));
    fake.menu(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
  });

  it("QIS v1.2: menu Step back at the first step does nothing", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.menu(3);
    await sleep(60);
    expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2");
    expect(lastText(fake, 3)).not.toContain("Nochmal");
  });

  it("menu Skip step on an optional step only asks; the second tap skips it", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.menu(4);
    await vi.waitFor(() => expect(lastText(fake, 3)).toBe("Nochmal tippen = auslassen · Wischen/2× = abbrechen"));
    expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?");
    expect(runStep(fake)).not.toContain('"currentId":"s2"');
    fake.emit(0); // the confirming tap
    await vi.waitFor(() => expect(runStep(fake)).toContain('"currentId":"s2"'));
    expect(runStep(fake)).toContain('"s1":"skipped"');
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
  });

  it("a swipe or 2× cancels the question; 2× does not leave the app", async () => {
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.menu(4);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?"));
    fake.emit(3); // 2×
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
    fake.menu(4);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?"));
    fake.emit(1); // swipe up
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    expect(runStep(fake)).not.toContain('"s1":"skipped"');
  });

  it("the question lapses after 4 seconds without input", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fake = fakeBridge(optionalData());
    await boot(fake);
    fake.menu(4);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(lastText(fake, 1)).toBe("FLOWLIST · Auslassen?");
    await vi.advanceTimersByTimeAsync(2500);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    fake.emit(0); // a late tap now completes the step normally instead of skipping it
    await vi.waitFor(() => expect(runStep(fake)).toContain('"s1":"done"'));
  });

  it("R1-ring extra: a hold opens the help; tap, 2× or hold close it, 2× never exits there", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    expect(lastText(fake, 1)).toBe("FLOWLIST · 1/12");
    fake.emit(9);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Hilfe"));
    await vi.waitFor(() => expect(lastText(fake, 3)).toBe("Tippen = zurück · 2× = zurück"));
    fake.emit(2); // swipes change nothing in the help
    await sleep(30);
    expect(lastText(fake, 1)).toBe("FLOWLIST · Hilfe");
    fake.emit(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/12"));
    expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
    expect(runStep(fake)).not.toContain('"currentId":"s2"');
  });

  it("finishing and tapping again asks before it starts over", async () => {
    const fake = fakeBridge(data({}, [{ id: "s1", text: "Only step", kind: "normal" }]));
    await boot(fake);
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · fertig"));
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 3)).toBe("Nochmal tippen = neu starten · Wischen/2× = abbrechen"));
    fake.emit(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · fertig"));
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · Neustart?"));
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/1"));
  });
});

interface SentPage { textObject?: Array<{ containerID?: number; content?: string }>; imageObject?: Array<{ containerName?: string; width?: number; height?: number }> }
const pagesOf = (fake: Fake): SentPage[] => [
  ...(fake.bridge.createStartUpPageContainer.mock.calls as unknown as unknown[][]),
  ...(fake.bridge.rebuildPageContainer.mock.calls as unknown as unknown[][]),
].map((call) => call[0] as SentPage);
const tileNames = (fake: Fake): string[] => fake.bridge.updateImageRawData.mock.calls.map((call) => (call as unknown as [{ containerName?: string }])[0].containerName ?? "");

describe("flowlist QUS v1 on the glasses", () => {
  beforeEach(() => { resetGestureDedupe(); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("starts on the start page: three big entries, header with ● live, one footer line, no images", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    await boot(fake);
    await vi.waitFor(() => expect(fake.bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1));
    expect(lastText(fake, 1)).toBe("FLOWLIST · ● live");
    expect(lastText(fake, 2).split("\n")).toEqual(["● Ablauf · Run · 1/12", "  Heute · 1 Liste", "  Übersicht · 12 offen"]);
    expect(lastText(fake, 3)).toBe("Tippen = öffnen · Wischen = wählen · 2× = Ende");
    const page = pagesOf(fake).find((p) => p.textObject?.some((t) => t.containerID === 2));
    expect(page?.imageObject).toBeUndefined();
  });

  it("tap opens the run; 2× there goes back to the start page and never asks the exit dialog; 2× on the start page does", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    fake.bridge.shutDownPageContainer.mockResolvedValue(true);
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · ● live"));
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/12"));
    expect(lastText(fake, 3)).toContain("2× = zurück");
    fake.emit(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · ● live"));
    await sleep(40);
    expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
    fake.emit(3);
    await vi.waitFor(() => expect(fake.bridge.shutDownPageContainer).toHaveBeenCalledWith(1));
  });

  it("the overview is a cockpit image of four tiles; the clock tick sends nothing; tap goes to the run, 2× to the start page", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · ● live"));
    fake.emit(2); // down to the overview
    fake.emit(2);
    await vi.waitFor(() => expect(lastText(fake, 2)).toContain("● Übersicht"));
    fake.emit(0);
    await vi.waitFor(() => expect(tileNames(fake)).toEqual(["flowlist-nw", "flowlist-ne", "flowlist-sw", "flowlist-se"]));
    const cockpit = pagesOf(fake).find((p) => (p.imageObject?.length ?? 0) === 4);
    expect(cockpit?.imageObject?.every((tile) => tile.width === 288 && tile.height === 144)).toBe(true);
    await sleep(1400); // the 1 s clock redraws, but an unchanged cockpit crosses Bluetooth never again
    expect(tileNames(fake)).toHaveLength(4);
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/12"));
    expect(tileNames(fake)).toHaveLength(4);
    fake.emit(3);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · ● live"));
    expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
  });

  it("2× on the overview goes back to the start page", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · ● live"));
    fake.emit(2);
    fake.emit(2);
    fake.emit(0);
    await vi.waitFor(() => expect(tileNames(fake).length).toBe(4));
    fake.emit(3);
    await vi.waitFor(() => expect(lastText(fake, 2)).toContain("● Übersicht"));
    expect(fake.bridge.shutDownPageContainer).not.toHaveBeenCalled();
  });

  it("the task list hangs under the overview: five rows with ●; a swipe moves the dot and changes nothing in the run", async () => {
    const fake = fakeBridge(data(), undefined, "start");
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · ● live"));
    fake.emit(2);
    fake.emit(2);
    fake.emit(0);
    await vi.waitFor(() => expect(tileNames(fake).length).toBe(4));
    fake.emit(2); // a swipe on the overview opens the steps
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("Aufgaben · ● live"));
    expect(lastText(fake, 2).split("\n")).toEqual(["● → Step number 1", "    Step number 2", "    Step number 3", "    Step number 4", "    Step number 5"]);
    fake.emit(2);
    await vi.waitFor(() => expect(lastText(fake, 2).split("\n")[1]).toBe("●   Step number 2"));
    expect(lastText(fake, 3)).toBe("Tippen = Ablauf · Wischen = blättern · 2× = zurück");
    expect(fake.storage.get("quietglass.flowlist.run.v1") ?? "").not.toContain('"currentId":"s2"');
    const tiles = tileNames(fake).length;
    fake.emit(3); // back to the overview
    await vi.waitFor(() => expect(tileNames(fake).length).toBeGreaterThan(tiles));
  });

  it("comes back where it was left: the overview after a restart", async () => {
    const first = fakeBridge(data(), undefined, "start");
    await boot(first);
    await vi.waitFor(() => expect(lastText(first, 1)).toBe("FLOWLIST · ● live"));
    first.emit(2);
    first.emit(2);
    first.emit(0);
    await vi.waitFor(() => expect(first.storage.get("quietglass.flowlist.ui.v1")).toContain('"screen":"cockpit"'));
    const second = fakeBridge(null, new Map(first.storage), "start");
    await boot(second);
    await vi.waitFor(() => expect(tileNames(second).length).toBe(4));
    expect(pagesOf(second).some((p) => (p.imageObject?.length ?? 0) === 4)).toBe(true);
  });

  it("the elapsed time in the run keeps ticking", async () => {
    const fake = fakeBridge(data());
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 3)).toMatch(/^0:0\d · /));
    const first = lastText(fake, 3);
    await sleep(1300);
    await vi.waitFor(() => expect(lastText(fake, 3)).not.toBe(first));
  });

  it("an empty list leaves the start page with its hint and no entries", async () => {
    const fake = fakeBridge({ lists: [], activeId: null, settings: { showNext: true, lineWidth: 56, invertScroll: false } }, undefined, "start");
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 2)).toBe("Noch keine Checkliste.\nLeg am Handy in FlowList eine an."));
    fake.emit(0); // nothing to open
    await sleep(40);
    expect(lastText(fake, 1)).toBe("FLOWLIST · ● live");
  });
});

describe("flowlist routines on the glasses", () => {
  beforeEach(() => { resetGestureDedupe(); vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  const LOG = "quietglass.flowlist.log.v1";
  const today = (): string => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  /** A plain list "Run" (active) and a daily routine "Morning" that is due from midnight. */
  const withRoutine = () => ({
    lists: [
      { id: "l1", title: "Run", steps: STEPS },
      { id: "r1", title: "Morning", routine: { days: [0, 1, 2, 3, 4, 5, 6], time: "00:00" }, steps: [{ id: "a", text: "Water", kind: "normal" }, { id: "b", text: "Stretch", kind: "normal" }] },
    ],
    activeId: "l1",
    settings: { showNext: true, lineWidth: 56, invertScroll: false },
  });

  it("opening FlowList puts the routine that is due now on the glasses", async () => {
    const fake = fakeBridge(withRoutine(), undefined, "start");
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 2).split("\n")[0]).toBe("● Ablauf · Morning · 1/2"));
    expect(lastText(fake, 2).split("\n")[1]).toBe("  Heute · 0 von 1 erledigt");
    await vi.waitFor(() => expect(JSON.parse(fake.storage.get("quietglass.flowlist.v1") ?? "{}").activeId).toBe("r1"));
  });

  it("never pulls a list away in the middle of a run", async () => {
    const storage = new Map<string, string>();
    const state = { listId: "l1", currentId: "s3", status: { s1: "done", s2: "done" }, history: ["s1", "s2"], awaitingConfirm: false, choiceIndex: 0, startedAt: Date.now() - 60_000, finishedAt: null };
    storage.set("quietglass.flowlist.run.v1", JSON.stringify({ state, savedAt: Date.now() - 1000 }));
    const fake = fakeBridge(withRoutine(), storage, "start");
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 2).split("\n")[0]).toBe("● Ablauf · Run · 3/12"));
  });

  it("Heute lists today's routines first and switches lists on the glasses", async () => {
    const storage = new Map<string, string>([[LOG, JSON.stringify({ r1: [today()] })]]);
    const fake = fakeBridge(withRoutine(), storage, "start");
    await boot(fake);
    // Done today: nothing is picked, the plain list stays.
    await vi.waitFor(() => expect(lastText(fake, 2).split("\n")[1]).toBe("  Heute · 1 von 1 erledigt"));
    fake.emit(2);
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("Heute · 1/1 · ● live"));
    expect(lastText(fake, 2).split("\n")).toEqual(["  Morning · 00:00 · erledigt · Serie 1", "● → Run"]);
    expect(lastText(fake, 3)).toBe("Tippen = starten · Wischen = wählen · 2× = zurück");
    fake.emit(1); // up to the routine
    await vi.waitFor(() => expect(lastText(fake, 2).split("\n")[0]).toBe("● Morning · 00:00 · erledigt · Serie 1"));
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    await vi.waitFor(() => expect(JSON.parse(fake.storage.get("quietglass.flowlist.v1") ?? "{}").activeId).toBe("r1"));
  });

  it("running a routine to the end counts the day and shows the streak", async () => {
    const yesterday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
    const storage = new Map<string, string>([[LOG, JSON.stringify({ r1: [yesterday] })]]);
    const fake = fakeBridge({ ...withRoutine(), activeId: "r1" }, storage);
    await boot(fake);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 1/2"));
    fake.emit(0);
    await vi.waitFor(() => expect(lastText(fake, 1)).toBe("FLOWLIST · 2/2"));
    fake.emit(0);
    await vi.waitFor(() => expect(JSON.parse(fake.storage.get(LOG) ?? "{}").r1).toEqual([yesterday, today()]));
    await vi.waitFor(() => expect(lastText(fake, 2).split("\n")[0]).toBe("2. Tag in Folge · Rekord 2"));
  });
});
