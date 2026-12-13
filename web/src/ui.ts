/** Shared user interface parts: the page frame, dialogs, the QR panel and the scanner. */
import { plural, t } from "./i18n";
import { icons } from "./icons";
import { pairAsGuest, parsePairingLink, PairingHost } from "./pairing";
import { qrSvg, scanQr } from "./qr";
import { signaling } from "./signaling";
import type { Pair, Role } from "./store";
import { h, svg } from "./util";

export type Navigate = (path: string) => void;

/** The context of the page that is visible now. */
export interface PageContext {
  navigate: Navigate;
  /** Adds a function that runs when the user leaves the page. */
  cleanup(fn: () => void): void;
}

/** Shows a modal dialog. Returns a function that closes it. */
export function dialog(content: Node, onClose?: () => void): () => void {
  const close = () => {
    backdrop.remove();
    document.removeEventListener("keydown", onKey);
    onClose?.();
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  const backdrop = h(
    "div",
    { class: "backdrop", onclick: (e: Event) => e.target === backdrop && close() },
    h("div", { class: "dialog", role: "dialog" }, h("button", { class: "icon-btn dialog-close", "aria-label": t("Close"), onclick: close }, "✕"), content),
  );
  document.addEventListener("keydown", onKey);
  document.body.append(backdrop);
  return close;
}

export function confirmDialog(text: string, action: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const close = dialog(
      h(
        "div",
        { class: "stack" },
        h("p", {}, text),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn", onclick: () => close() }, t("Cancel")),
          h("button", { class: "btn danger", onclick: () => { answered = true; resolve(true); close(); } }, action),
        ),
      ),
      () => answered || resolve(false),
    );
  });
}

export function safetyCodeBlock(pair: Pair): HTMLElement {
  return h(
    "div",
    { class: "safety" },
    h("div", { class: "safety-code", "data-testid": "safety-code" }, pair.safetyCode),
    h("p", { class: "muted small" }, t("Safety code. The other device shows the same emoji. If it does, nobody is between the two devices.")),
  );
}

/**
 * The QR panel: shows a QR code for pairing and makes a new QR code when it expires or after
 * a successful pairing. The host role is the role of this device.
 */
export function qrPanel(role: Role, name: () => string, onPaired: (pair: Pair) => void): { el: HTMLElement; stop(): void } {
  const code = h("div", { class: "qr" });
  const timer = h("p", { class: "muted small" });
  const copyBtn = h("button", { class: "btn small" }, svg(icons.copy), t("Copy the link"));
  const el = h(
    "div",
    { class: "qr-panel" },
    code,
    h(
      "p",
      { class: "qr-hint" },
      role === "camera"
        ? t("Scan this code with the camera app of the parent's phone.")
        : t("Scan this code with the phone that will be the camera."),
    ),
    timer,
    copyBtn,
  );
  let host: PairingHost | null = null;
  let stopped = false;
  let tick: ReturnType<typeof setInterval> | null = null;

  const renew = async () => {
    host?.stop();
    if (stopped) return;
    host = await PairingHost.create(role, name(), (pair) => {
      onPaired(pair);
      void renew();
    });
    if (stopped) return host.stop();
    code.innerHTML = await qrSvg(host.link);
    code.dataset.link = host.link;
  };
  copyBtn.onclick = async () => {
    if (!host) return;
    try {
      await navigator.clipboard.writeText(host.link);
      copyBtn.lastChild!.textContent = t("Copied");
      setTimeout(() => (copyBtn.lastChild!.textContent = t("Copy the link")), 2000);
    } catch {
      prompt(t("Copy the link"), host.link);
    }
  };
  tick = setInterval(() => {
    if (!host) return;
    const s = Math.max(0, Math.round((host.expires - Date.now()) / 1000));
    if (s === 0) void renew();
    timer.textContent = plural(Math.ceil(s / 60), "The code is valid for {0} more minute.", "The code is valid for {0} more minutes.");
  }, 1000);
  void renew();
  return {
    el,
    stop() {
      stopped = true;
      host?.stop();
      if (tick) clearInterval(tick);
    },
  };
}

/** Shows a scanner dialog and pairs with the scanned QR code. */
export function scanDialog(expectedHostRole: Role, name: string, onPaired: (pair: Pair) => void, onClosed?: () => void) {
  const video = h("video", { class: "scan-video", playsinline: true, muted: true });
  const status = h("p", { class: "muted" }, t("Point the camera at the QR code."));
  const abort = new AbortController();
  const close = dialog(h("div", { class: "stack" }, h("h2", {}, t("Scan the QR code")), h("div", { class: "scan-frame" }, video), status), () => {
    abort.abort();
    onClosed?.();
  });
  void (async () => {
    try {
      const text = await scanQr(video, (v) => parsePairingLink(v) !== null, abort.signal);
      const link = parsePairingLink(text)!;
      if (link.hostRole !== expectedHostRole) {
        status.textContent =
          expectedHostRole === "camera" ? t("This code is from a monitor. Scan the code on the camera.") : t("This code is from a camera. Scan the code on the monitor.");
        return;
      }
      status.textContent = t("Pairing…");
      const pair = await pairAsGuest(link.secret, link.hostRole, name, abort.signal);
      close();
      onPaired(pair);
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      console.error(e);
      status.textContent =
        (e as Error).name === "NotAllowedError" ? t("Kameroun cannot use the camera. Allow the camera in the browser settings.") : t("The pairing failed. Try again with a new code.");
    }
  })();
}

export function pairedDialog(pair: Pair, then?: () => void) {
  const close = dialog(
    h(
      "div",
      { class: "stack center" },
      h("div", { class: "big-check" }, "✓"),
      h("h2", { "data-testid": "paired" }, pair.peerName ? t("Paired with {0}", pair.peerName) : t("Paired")),
      safetyCodeBlock(pair),
      h("button", { class: "btn primary", onclick: () => close() }, t("Continue")),
    ),
    then,
  );
}

/**
 * Keeps the screen on while the page is open and the lock is enabled. The browser releases
 * the lock when the page is hidden, thus the lock is requested again when it is visible.
 */
export function keepScreenOn(ctx: PageContext, enabled = true): { active(): boolean; set(on: boolean): void; enabled(): boolean } {
  let lock: WakeLockSentinel | null = null;
  let stopped = false;
  let on = enabled;
  const request = async () => {
    if (stopped || !on || lock || document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    try {
      lock = await navigator.wakeLock.request("screen");
      lock.addEventListener("release", () => (lock = null));
    } catch {
      lock = null;
    }
  };
  const onVisible = () => void request();
  document.addEventListener("visibilitychange", onVisible);
  void request();
  ctx.cleanup(() => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisible);
    void lock?.release();
  });
  return {
    active: () => lock !== null,
    enabled: () => on,
    set(value: boolean) {
      on = value;
      if (on) void request();
      else void lock?.release().catch(() => {});
    },
  };
}

export function defaultName(role: Role): string {
  if (role === "camera") return t("Baby room");
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? t("Android phone") : t("Android tablet");
  return t("Computer");
}

export interface MenuItem {
  label: string;
  icon?: string;
  /** A second line with less important text. */
  hint?: string;
  danger?: boolean;
  checked?: boolean;
  /** A status dot in front of the label. */
  dot?: "live" | "online" | "off";
  testid?: string;
  action(): void;
}

/** A menu entry: an item, a heading or a separator ("-"). */
export type MenuEntry = MenuItem | { heading: string } | "-";

/** Shows a small menu next to a button. A click outside or Escape closes it. */
export function popupMenu(anchor: HTMLElement, entries: MenuEntry[]) {
  document.querySelectorAll(".popup-menu").forEach((m) => m.remove());
  const menu = h(
    "div",
    { class: "popup-menu", role: "menu" },
    ...entries.map((entry) => {
      if (entry === "-") return h("hr", { class: "menu-sep" });
      if ("heading" in entry) return h("div", { class: "menu-heading" }, entry.heading);
      const item = entry;
      return h(
        "button",
        {
          class: `menu-item ${item.danger ? "danger" : ""} ${item.checked ? "checked" : ""}`,
          role: "menuitem",
          "data-testid": item.testid,
          onclick: () => {
            close();
            item.action();
          },
        },
        item.dot ? h("span", { class: `dot ${item.dot}` }) : item.icon ? svg(item.icon) : h("span", { class: "icon" }),
        h("span", { class: "menu-label" }, item.label, item.hint ? h("span", { class: "menu-hint" }, item.hint) : null),
        item.checked ? svg(icons.check) : null,
      );
    }),
  );
  const close = () => {
    menu.remove();
    anchor.classList.remove("open");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey);
  };
  const outside = (e: Event) => {
    if (!menu.contains(e.target as Node) && e.target !== anchor && !anchor.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  document.body.append(menu);
  anchor.classList.add("open");
  // Put the menu below the button, or above it if there is no space below.
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const hgt = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  menu.style.top = `${r.bottom + 4 + hgt > window.innerHeight ? Math.max(8, r.top - hgt - 6) : r.bottom + 4}px`;
  document.addEventListener("keydown", onKey);
  // Later: the pointer event that opened the menu must not close it.
  setTimeout(() => document.addEventListener("pointerdown", outside, true));
}

export function menuOpen(): boolean {
  return document.querySelector(".popup-menu") !== null;
}

/** A round button on the video, with an icon and a label for screen readers. */
export function hudButton(label: string, icon: string, attrs: Record<string, unknown> = {}): HTMLButtonElement {
  return h("button", { class: "hud-btn", "aria-label": label, title: label, ...attrs }, svg(icon)) as HTMLButtonElement;
}

/** The connection state of the signaling server, as a small dot. */
export function serverDot(ctx: PageContext): HTMLElement {
  const dot = h("span", { class: "server-dot" });
  const update = () => {
    dot.dataset.state = signaling.state;
    dot.title =
      signaling.state === "open"
        ? t("Connected to the server")
        : signaling.state === "connecting"
          ? t("Connecting to the server…")
          : t("No connection to the server");
  };
  update();
  ctx.cleanup(signaling.onState(update));
  ctx.cleanup(signaling.hold());
  return dot;
}

/** Full screen for the whole page. Returns null if the browser cannot do it (iPhone). */
export function fullscreenButton(ctx: PageContext): HTMLButtonElement | null {
  if (!document.fullscreenEnabled) return null;
  const btn = hudButton(t("Full screen"), icons.fullscreen);
  const update = () => btn.replaceChildren(svg(document.fullscreenElement ? icons.exitFullscreen : icons.fullscreen));
  btn.onclick = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen().catch(() => {});
  };
  document.addEventListener("fullscreenchange", update);
  ctx.cleanup(() => {
    document.removeEventListener("fullscreenchange", update);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  });
  return btn;
}

/**
 * Hides the controls on the video after a time without user input. When the controls are
 * hidden, the first tap only shows them: thus a tap on the dark screen does not operate a
 * button that the user cannot see.
 */
export function autoHide(ctx: PageContext, stage: HTMLElement, keep: () => boolean, ms = 5000): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let swallow = false;
  const show = () => {
    stage.classList.remove("idle");
    if (timer) clearTimeout(timer);
    timer = setTimeout(hide, ms);
  };
  const hide = () => {
    if (keep()) return show();
    stage.classList.add("idle");
  };
  stage.addEventListener(
    "pointerdown",
    (e) => {
      swallow = stage.classList.contains("idle") && !!(e.target as Element).closest(".hud");
      if (swallow) {
        e.preventDefault();
        e.stopPropagation();
      }
      show();
    },
    true,
  );
  stage.addEventListener(
    "click",
    (e) => {
      if (!swallow) return;
      swallow = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  stage.addEventListener("pointermove", (e) => e.pointerType === "mouse" && show());
  document.addEventListener("keydown", show);
  show();
  ctx.cleanup(() => {
    if (timer) clearTimeout(timer);
    document.removeEventListener("keydown", show);
  });
  return show;
}
