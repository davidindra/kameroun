/**
 * The camera page: the device next to the baby. The camera image fills the page, the controls
 * float on it. The "More" menu has the list of the monitors and the settings.
 */
import { CameraStation } from "./camera-station";
import { plural, t } from "./i18n";
import { icons } from "./icons";
import { updateSettings, type Pair } from "./store";
import { techDialog } from "./tech";
import {
  autoHide, confirmDialog, defaultName, dialog, fullscreenButton, hudButton, keepScreenOn, menuOpen, pairedDialog, popupMenu,
  qrPanel, safetyCodeBlock, scanDialog, serverDot, type MenuEntry, type PageContext,
} from "./ui";
import { h, svg } from "./util";

export async function cameraPage(root: HTMLElement, ctx: PageContext) {
  const settings = await updateSettings({ lastMode: "camera" });
  let cameraName = settings.cameraName || defaultName("camera");
  if (!settings.cameraName) await updateSettings({ cameraName });

  const preview = h("video", { class: "preview", autoplay: true, playsinline: true, muted: true });
  const badge = h("div", { class: "live-badge", "data-testid": "camera-live" });
  const talkBadge = h("div", { class: "talk-badge", hidden: true }, svg(icons.mic), t("A parent is talking"));
  const error = h("div", { class: "error", hidden: true });
  const audioBanner = h("button", { class: "banner", hidden: true }, t("Tap here to allow the voice of the parent on this phone."));
  const pairCard = h("div", { class: "pair-card", hidden: true });
  const standby = h(
    "div",
    { class: "standby", hidden: true, "data-testid": "standby" },
    h("span", { class: "standby-icon" }, svg(icons.moon)),
    h("strong", {}, t("Power saving")),
    h("p", {}, t("No monitor watches, thus the camera is off. It starts again when a monitor connects.")),
    h("button", { class: "btn small", onclick: () => void station.showPreview().catch(showError) }, svg(icons.camera), t("Show the preview")),
  );
  const night = h("div", { class: "night", hidden: true }, h("p", {}, t("Kameroun is on. Tap the screen to show it.")));

  const station = new CameraStation(() => render());
  ctx.cleanup(() => station.stop());
  // The camera must stay on: the browser stops the camera when the screen is off.
  keepScreenOn(ctx);

  const torchBtn = hudButton(t("Torch"), icons.torch);
  const switchBtn = hudButton(t("Switch camera"), icons.switch);
  const nightBtn = hudButton(t("Black screen"), icons.moon);
  const moreBtn = hudButton(t("More"), icons.more, { "data-testid": "camera-more" });
  const bar = h("div", { class: "hud hud-bar" }, torchBtn, switchBtn, nightBtn, fullscreenButton(ctx), moreBtn);
  const stage = h(
    "main",
    { class: "stage camera-stage" },
    preview,
    h("div", { class: "hud hud-top" }, h("div", { class: "hud-chip" }, h("div", { class: "hud-title" }, badge, serverDot(ctx)))),
    h("div", { class: "hud-alerts" }, error, audioBanner),
    talkBadge,
    standby,
    pairCard,
    bar,
    night,
  );
  root.append(stage);
  autoHide(ctx, stage, () => menuOpen() || !pairCard.hidden || !error.hidden);

  let qr: ReturnType<typeof qrPanel> | null = null;
  ctx.cleanup(() => qr?.stop());

  const onPaired = (pair: Pair) => pairedDialog(pair);

  const showAddDialog = () => {
    const panel = qrPanel("camera", () => cameraName, (pair) => {
      close();
      onPaired(pair);
    });
    const close = dialog(
      h(
        "div",
        { class: "stack" },
        h("h2", {}, t("Add a monitor")),
        panel.el,
        h("button", { class: "btn link", onclick: () => { close(); void scanMonitor(); } }, svg(icons.scan), t("Or scan the QR code of the monitor")),
      ),
      () => panel.stop(),
    );
  };

  const scanMonitor = async () => {
    // The scanner needs the camera, thus stop the capture for a moment.
    await station.pauseCapture();
    scanDialog("monitor", cameraName, onPaired, () => void station.resumeCapture().catch(showError));
  };

  const renameDialog = () => {
    const input = h("input", { type: "text", value: cameraName, maxlength: 40, "aria-label": t("Name of this camera") }) as HTMLInputElement;
    const save = () => {
      cameraName = input.value.trim() || defaultName("camera");
      void station.rename(cameraName);
      close();
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && save());
    const close = dialog(
      h(
        "div",
        { class: "stack" },
        h("h2", {}, t("Name of this camera")),
        input,
        h("div", { class: "row" }, h("button", { class: "btn primary", onclick: save }, t("Save"))),
      ),
    );
    input.focus();
  };

  const showError = (e: unknown) => {
    const name = (e as Error)?.name;
    error.hidden = false;
    error.textContent =
      name === "NotAllowedError"
        ? t("Kameroun cannot use the camera or the microphone. Allow them in the browser settings and reload the page.")
        : name === "NotFoundError"
          ? t("This device has no camera.")
          : t("The camera does not start: {0}", (e as Error)?.message ?? String(e));
  };

  audioBanner.onclick = () => station.unblockAudio();
  night.onclick = () => (night.hidden = true);
  nightBtn.onclick = () => (night.hidden = false);
  torchBtn.onclick = () => void station.setTorch(!station.state.torch);
  switchBtn.onclick = () => void station.switchCamera().catch(showError);

  moreBtn.onclick = () => {
    const viewers = station.viewers();
    const entries: MenuEntry[] = [{ heading: t("Monitors") }];
    for (const v of viewers) {
      entries.push({
        label: v.pair.peerName || t("Monitor"),
        hint:
          (v.connected ? (v.path === "server" ? t("Watching, through the server") : t("Watching, direct connection")) : v.online ? t("Online") : t("Offline")) +
          (v.talking ? ` · ${t("talking")}` : ""),
        dot: v.connected ? "live" : v.online ? "online" : "off",
        action: () => peerMenu(v.pair),
      });
    }
    entries.push(
      { label: t("Add a monitor"), icon: icons.plus, testid: "add-monitor", action: showAddDialog },
      "-",
      { label: t("Name of this camera"), hint: cameraName, icon: icons.pencil, action: renameDialog },
      { label: t("Start page"), icon: icons.home, action: () => ctx.navigate("/") },
    );
    popupMenu(moreBtn, entries);
  };

  function peerMenu(pair: Pair) {
    const name = pair.peerName || t("Monitor");
    popupMenu(moreBtn, [
      { heading: name },
      {
        label: t("Technical information"),
        icon: icons.info,
        action: () => techDialog(name, (rates) => station.techInfo(pair.channel, rates)),
      },
      { label: t("Safety code"), icon: icons.lock, action: () => dialog(h("div", { class: "stack" }, h("h2", {}, name), safetyCodeBlock(pair))) },
      {
        label: t("Remove the pairing"),
        icon: icons.trash,
        danger: true,
        action: async () => {
          if (await confirmDialog(t("Remove the pairing with {0}? The monitor cannot connect again without a new QR code.", name), t("Remove")))
            await station.unpair(pair.channel);
        },
      },
    ]);
  }

  let lastPairs: string | null = null;
  let previewSource: MediaStream | null = null;
  function render() {
    // The preview shows only the video. If it also played the microphone, the camera would
    // hear itself and send an echo to the monitors.
    if (previewSource !== station.stream) {
      previewSource = station.stream;
      preview.srcObject = station.stream ? new MediaStream(station.stream.getVideoTracks()) : null;
    }
    const viewers = station.viewers();
    const connected = viewers.filter((v) => v.connected);
    badge.textContent = connected.length
      ? plural(connected.length, "Live: {0} monitor", "Live: {0} monitors")
      : station.standby
        ? t("Power saving")
        : t("Waiting for a monitor");
    standby.hidden = !station.standby;
    badge.classList.toggle("on", connected.length > 0);
    badge.dataset.paths = connected.map((v) => v.path).join(",");
    talkBadge.hidden = !station.state.talking;
    audioBanner.hidden = !station.state.audioBlocked;
    torchBtn.hidden = !station.state.torchAvailable;
    torchBtn.classList.toggle("active", !!station.state.torch);
    switchBtn.hidden = !station.state.canSwitch;

    // Without monitors, the QR code is the next step for the user: show it on the video.
    const pairsKey = viewers.map((v) => v.pair.channel).join();
    if (pairsKey !== lastPairs) {
      lastPairs = pairsKey;
      qr?.stop();
      qr = null;
      pairCard.hidden = viewers.length > 0;
      if (viewers.length === 0) {
        qr = qrPanel("camera", () => cameraName, onPaired);
        pairCard.replaceChildren(
          h("p", {}, t("No monitor is paired yet. Scan this QR code with the parent's phone.")),
          qr.el,
          h("button", { class: "btn link", onclick: () => void scanMonitor() }, svg(icons.scan), t("Or scan the QR code of the monitor")),
        );
      } else {
        pairCard.replaceChildren();
      }
    }
  }

  render();
  try {
    await station.start();
  } catch (e) {
    showError(e);
  }
  render();
}
