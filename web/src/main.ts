/** The entry point: a small router for the four pages. */
import "./styles.css";
import { cameraPage } from "./camera-page";
import { t } from "./i18n";
import { landingPage } from "./landing";
import { monitorPage } from "./monitor-page";
import { pairPage } from "./pair-page";
import { getSettings, listPairs } from "./store";
import type { PageContext } from "./ui";
import { h } from "./util";

type Page = (root: HTMLElement, ctx: PageContext) => Promise<void>;
const pages: Record<string, Page> = { "/": landingPage, "/camera": cameraPage, "/monitor": monitorPage, "/pair": pairPage };

// The service worker shows the sound alerts as notifications (see public/sw.js).
if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("kameroun: service worker", e));

const root = document.getElementById("app")!;
let cleanups: (() => void)[] = [];

async function render() {
  for (const fn of cleanups.splice(0)) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
  document.querySelectorAll(".backdrop").forEach((d) => d.remove());
  root.replaceChildren();
  const page = pages[location.pathname] ?? landingPage;
  const ctx: PageContext = { navigate, cleanup: (fn) => cleanups.push(fn) };
  try {
    await page(root, ctx);
  } catch (e) {
    console.error(e);
    root.append(h("main", { class: "page" }, h("div", { class: "error" }, t("Something went wrong: {0}", (e as Error)?.message ?? String(e)))));
  }
}

function navigate(path: string) {
  if (path !== location.pathname) history.pushState(null, "", path);
  void render();
}

addEventListener("popstate", () => void render());

async function boot() {
  if (!window.isSecureContext || !navigator.mediaDevices || !window.indexedDB) {
    root.append(h("main", { class: "page" }, h("div", { class: "error" }, t("Kameroun needs a modern browser and a secure (HTTPS) connection."))));
    return;
  }
  // The installed app opens "/?app": continue in the last mode, if the device has pairs.
  if (location.pathname === "/" && new URLSearchParams(location.search).has("app")) {
    const s = await getSettings();
    const pairs = await listPairs(s.lastMode);
    if (s.lastMode && pairs.length) history.replaceState(null, "", `/${s.lastMode}`);
  }
  await render();
}

void boot();
