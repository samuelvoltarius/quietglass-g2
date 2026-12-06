import { describe, expect, it, vi } from "vitest";
import { WIDGET_KEYS, WIDGET_URL, widgetLayout, widgetManifest } from "../widget.config";
import { WIDGET_LANG_KEY, WIDGET_STOP_KEY, WIDGET_TZ_KEY, widgetSync } from "../src/widget";
import app from "../app.json";

describe("dashboard card: manifest and layout", () => {
  const manifest = widgetManifest();
  const layout = widgetLayout();

  it("both views stay inside the limits: ≤ 8 text, no pictures, inside 352×288 / 576×288, heights of 28", () => {
    for (const [name, view, width] of [["card", layout.card, 352], ["expanded", layout.expanded, 576]] as const) {
      expect(view.textObject.length, name).toBeLessThanOrEqual(8);
      expect(view.imageObject).toHaveLength(0);
      expect(view.containerTotalNum).toBe(view.textObject.length);
      for (const box of view.textObject) {
        expect(box.xPosition + box.width, `${name} ${box.containerName}`).toBeLessThanOrEqual(width);
        expect(box.yPosition + box.height, `${name} ${box.containerName}`).toBeLessThanOrEqual(288);
        expect(box.height % 28).toBe(0);
      }
      expect(new Set(view.textObject.map((box) => box.containerID)).size).toBe(view.textObject.length);
    }
  });

  it("every bound field comes from the response map; the defaults fit the 32-byte initial text", () => {
    const names = new Set([...layout.card.textObject, ...layout.expanded.textObject].map((box) => box.containerName));
    for (const name of names) {
      expect(manifest.bindings[name]).toEqual({ from: `data.${name}` });
      expect(manifest.data.responseMap[name]).toBe(`$.${name}`);
      const value = (manifest.defaultData.response as Record<string, string>)[name] ?? "";
      expect(new TextEncoder().encode(value).length).toBeLessThanOrEqual(32);
    }
  });

  it("GET with the three settings as query, from the keys the app writes; endpoint fields match; ≥ 60 s", () => {
    expect(manifest.data.request.method).toBe("GET");
    expect(manifest.data.endpoint).toBe(WIDGET_URL);
    expect(manifest.data.request.url).toBe(WIDGET_URL);
    expect(manifest.interval.seconds).toBe(manifest.data.interval);
    expect(manifest.data.interval).toBeGreaterThanOrEqual(60);
    expect(manifest.config.stop.source.localStorage).toBe(WIDGET_STOP_KEY);
    expect(WIDGET_KEYS).toEqual({ stop: WIDGET_STOP_KEY, lang: WIDGET_LANG_KEY, tz: WIDGET_TZ_KEY });
    // Every required setting has a valid example in defaultData (an empty one: "violates config constraints").
    for (const [name, setting] of Object.entries(manifest.config)) {
      const example = (manifest.defaultData.config as Record<string, string>)[name] ?? "";
      if (setting.required) expect(example, name).not.toBe("");
      if ("enum" in setting) expect(setting.enum).toContain(example);
    }
    expect(manifest.data.request.query).toEqual({ stop: { from: "config.stop" }, lang: { from: "config.lang" }, tz: { from: "config.tz" } });
  });

  it("the card server's origin is in the network whitelist", () => {
    const network = app.permissions.find((entry) => entry.name === "network");
    expect(network?.whitelist).toContain(new URL(WIDGET_URL).origin);
    expect(network?.desc.length).toBeLessThanOrEqual(300);
  });
});

describe("dashboard card: the app writes its settings", () => {
  it("writes stop, language and zone once, again only what changed; nothing without a stop", async () => {
    const setLocalStorage = vi.fn(async () => true);
    const sync = widgetSync({ setLocalStorage });
    expect(await sync({ stop: "", lang: "de", tz: "Europe/Vienna" })).toEqual([]);
    expect(await sync({ stop: "s1", lang: "de", tz: "Europe/Vienna" })).toEqual([WIDGET_STOP_KEY, WIDGET_LANG_KEY, WIDGET_TZ_KEY]);
    expect(await sync({ stop: "s1", lang: "de", tz: "Europe/Vienna" })).toEqual([]);
    expect(await sync({ stop: "s2", lang: "de", tz: "Europe/Vienna" })).toEqual([WIDGET_STOP_KEY]);
    expect(setLocalStorage).toHaveBeenCalledTimes(4);
  });

  it("a failed write is tried again next time", async () => {
    let ok = false;
    const sync = widgetSync({ setLocalStorage: async () => ok });
    expect(await sync({ stop: "s1", lang: "en", tz: "UTC" })).toEqual([]);
    ok = true;
    expect(await sync({ stop: "s1", lang: "en", tz: "UTC" })).toHaveLength(3);
  });
});
