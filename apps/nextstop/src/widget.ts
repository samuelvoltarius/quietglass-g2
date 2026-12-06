/**
 * Settings of the dashboard card (widget.config.ts): the app writes the stop the board shows, the language and
 * the phone's time zone into the SDK store; the Even App reads them from there and sends them as query to the
 * card server. Only these three values - a public stop id, not a position. Written only when one changed.
 */

/** Same keys as WIDGET_KEYS in widget.config.ts (that file is build-time only). */
export const WIDGET_STOP_KEY = "nextstop.widget.stop";
export const WIDGET_LANG_KEY = "nextstop.widget.lang";
export const WIDGET_TZ_KEY = "nextstop.widget.tz";

export interface WidgetStore {
  setLocalStorage(key: string, value: string): Promise<boolean>;
}

export interface WidgetValues {
  readonly stop: string;
  readonly lang: "de" | "en";
  readonly tz: string;
}

export function phoneZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Vienna";
  } catch {
    return "Europe/Vienna";
  }
}

/**
 * Remembers what was written; `sync` writes only changed values, and a failed write is tried again on the next
 * call. Resolves to the keys written.
 */
export function widgetSync(store: WidgetStore): (values: WidgetValues) => Promise<string[]> {
  const written = new Map<string, string>();
  let busy = false;
  return async (values) => {
    if (busy || !values.stop) return [];
    busy = true;
    const done: string[] = [];
    try {
      const wanted: [string, string][] = [
        [WIDGET_STOP_KEY, values.stop], [WIDGET_LANG_KEY, values.lang], [WIDGET_TZ_KEY, values.tz],
      ];
      for (const [key, value] of wanted) {
        if (written.get(key) === value) continue;
        const ok = await store.setLocalStorage(key, value).catch(() => false);
        if (ok !== false) { written.set(key, value); done.push(key); }
      }
    } finally {
      busy = false;
    }
    return done;
  };
}
