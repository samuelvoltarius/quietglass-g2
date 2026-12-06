/**
 * Even Hub dashboard card (NextStop 1.0.2, Even App 2.5.0+, SDK 0.0.16).
 * Written to dist/widget/{manifest,layout}.json at build time (vite.config.ts).
 *
 * The Even App polls GET <WIDGET_URL>?stop=…&lang=…&tz=… natively (no WebView) about once a minute, also while
 * NextStop is closed. The three values come from the SDK store, written by the app (src/widget.ts) whenever the
 * board shows another stop: only the public stop id, the language and the phone's time zone - no position.
 * The server (examples/nextstop-widget.mjs) turns the stop's departures into finished text rows, because a
 * widget can only bind strings. No pictures: nothing to reject.
 *
 * Card 352x288: stop / six departures / live-or-timetable + "as of". Expanded 576x288: seven with the track.
 * Text is fixed size 20, line height 28.
 */
export const WIDGET_URL = "https://glass.serveone.at/nextstop/widget";
export const WIDGET_SECONDS = 60;

/** The SDK storage keys the card reads its settings from (src/widget.ts writes them). */
export const WIDGET_KEYS = {
  stop: "nextstop.widget.stop",
  lang: "nextstop.widget.lang",
  tz: "nextstop.widget.tz",
} as const;

const FIELDS = ["head", "list", "wide", "note"] as const;

type Box = [name: string, x: number, y: number, width: number, height: number];

function view(texts: Box[]) {
  let id = 0;
  return {
    containerTotalNum: texts.length,
    textObject: texts.map(([containerName, xPosition, yPosition, width, height]) =>
      ({ containerID: ++id, containerName, xPosition, yPosition, width, height, content: "" })),
    imageObject: [],
  };
}

export function widgetLayout() {
  return {
    card: view([["head", 16, 4, 320, 28], ["list", 16, 36, 320, 168], ["note", 16, 252, 320, 28]]),
    expanded: view([["head", 24, 4, 528, 28], ["wide", 24, 36, 528, 196], ["note", 24, 252, 528, 28]]),
  };
}

export function widgetManifest(url: string = WIDGET_URL) {
  return {
    layout: "layout.json",
    config: {
      stop: { type: "string", source: { localStorage: WIDGET_KEYS.stop }, required: true },
      lang: { type: "string", source: { localStorage: WIDGET_KEYS.lang }, required: false, enum: ["de", "en"] },
      tz: { type: "string", source: { localStorage: WIDGET_KEYS.tz }, required: false },
    },
    interval: { seconds: WIDGET_SECONDS },
    data: {
      interval: WIDGET_SECONDS,
      endpoint: url,
      request: {
        method: "GET",
        url,
        query: {
          stop: { from: "config.stop" },
          lang: { from: "config.lang" },
          tz: { from: "config.tz" },
        },
      },
      responseMap: Object.fromEntries(FIELDS.map((field) => [field, `$.${field}`])),
    },
    defaultData: {
      // Representative values (the Hub rejects an empty required setting): Salzburg Mirabellplatz on Transitous.
      config: { stop: "de-DELFI_at:45:50003:0:8", lang: "en", tz: "Europe/Vienna" },
      response: { head: "NextStop", list: "Open NextStop once", wide: "Open NextStop once", note: "" },
    },
    bindings: Object.fromEntries(FIELDS.map((field) => [field, { from: `data.${field}` }])),
  };
}
