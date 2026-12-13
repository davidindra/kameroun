/** The camera page: the device next to the baby. */
import { CameraStation } from "./camera-station";
import { plural, t } from "./i18n";
import { icons } from "./icons";
import { updateSettings, type Pair } from "./store";
import { techDialog } from "./tech";
import { confirmDialog, defaultName, dialog, keepScreenOn, pairedDialog, popupMenu, qrPanel, safetyCodeBlock, scanDialog, topBar, type PageContext } from "./ui";
import { h, svg } from "./util";

export async function cameraPage(root: HTMLElement, ctx: PageContext) {
  const settings = await updateSettings({ lastMode: "camera" });
  let cameraName = settings.cameraName || defaultName("camera");
  if (!settings.cameraName) await updateSettings({ cameraName });

  const preview = h("video", { class: "preview", autoplay: true, playsinline: true, muted: true });
  const badge = h("div", { class: "live-badge" });
  const talkBadge = h("div", { class: "talk-badge", hidden: true }, svg(icons.mic), t("A parent is talking"));
  const controls = h("div", { class: "controls" });
  const error = h("div", { class: "error", hidden: true });
  const audioBanner = h("button", { class: "banner", hidden: true }, t("Tap here to allow the voice of the parent on this phone."));
  const list = h("ul", { class: "peer-list" });
  const addArea = h("div", { class: "add-area" });
  const nameInput = h("input", { type: "text", value: cameraName, maxlength: 40, "aria-label": t("Name of this camera") });
  const night = h("div", { class: "night", hidden: true }, h("p", {}, t("Kameroun is on. Tap the screen to show it.")));

  const monitorsSection = h("section", { class: "monitors" }, h("h2", {}, t("Monitors")), list, addArea);
  const station = new CameraStation(() => render());
  ctx.cleanup(() => station.stop());
  const screen = keepScreenOn(ctx);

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

  nameInput.addEventListener("change", () => {
    cameraName = nameInput.value.trim() || defaultName("camera");
    nameInput.value = cameraName;
    void station.rename(cameraName);
  });
  audioBanner.onclick = () => station.unblockAudio();
  night.onclick = () => (night.hidden = true);

  const nightBtn = h("button", { class: "icon-btn", "aria-label": t("Black screen"), title: t("Black screen"), onclick: () => (night.hidden = false) }, svg(icons.moon));

  root.append(
    topBar(t("Camera"), ctx, nightBtn),
    h(
      "main",
      { class: "page camera-page" },
      error,
      audioBanner,
      h("div", { class: "preview-wrap" }, preview, badge, talkBadge),
      controls,
      h("label", { class: "field" }, h("span", {}, t("Name of this camera")), nameInput),
      monitorsSection,
      h(
        "p",
        { class: "muted small" },
        t("Keep this page open and connect the phone to a charger. The screen stays on; use the moon button to make it black."),
      ),
    ),
    night,
  );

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
    const connected = viewers.filter((v) => v.connected).length;
    badge.textContent = connected ? plural(connected, "Live: {0} monitor", "Live: {0} monitors") : t("Waiting for a monitor");
    badge.classList.toggle("on", connected > 0);
    talkBadge.hidden = !station.state.talking;
    audioBanner.hidden = !station.state.audioBlocked;

    controls.replaceChildren(
      ...(station.state.torchAvailable
        ? [h("button", { class: `btn ${station.state.torch ? "active" : ""}`, onclick: () => void station.setTorch(!station.state.torch) }, svg(icons.torch), station.state.torch ? t("Torch off") : t("Torch on"))]
        : []),
      ...(station.state.canSwitch ? [h("button", { class: "btn", onclick: () => void station.switchCamera().catch(showError) }, svg(icons.switch), t("Switch camera"))] : []),
      ...(screen.active() ? [h("span", { class: "muted small" }, t("The screen stays on."))] : []),
    );

    list.replaceChildren(
      ...viewers.map((v) =>
        h(
          "li",
          { class: "peer" },
          h("span", { class: `dot ${v.connected ? "live" : v.online ? "online" : ""}` }),
          h(
            "div",
            { class: "peer-main" },
            h("div", { class: "peer-name" }, v.pair.peerName || t("Monitor")),
            h(
              "div",
              { class: "muted small" },
              v.connected ? (v.path === "server" ? t("Watching, through the server") : t("Watching, direct connection")) : v.online ? t("Online") : t("Offline"),
              v.talking ? ` · ${t("talking")}` : "",
            ),
          ),
          h("button", { class: "icon-btn", "aria-label": t("More"), onclick: (e: Event) => peerMenu(e.currentTarget as HTMLElement, v.pair) }, svg(icons.more)),
        ),
      ),
    );

    // Without monitors, show the QR code at once: it is the next step for the user.
    const pairsKey = viewers.map((v) => v.pair.channel).join();
    if (pairsKey !== lastPairs) {
      lastPairs = pairsKey;
      // Without monitors, the QR code is the most important part: show it at the top.
      monitorsSection.classList.toggle("first", viewers.length === 0);
      qr?.stop();
      qr = null;
      if (viewers.length === 0) {
        qr = qrPanel("camera", () => cameraName, onPaired);
        addArea.replaceChildren(
          h("p", {}, t("No monitor is paired yet. Scan this QR code with the parent's phone.")),
          qr.el,
          h("button", { class: "btn link", onclick: () => void scanMonitor() }, svg(icons.scan), t("Or scan the QR code of the monitor")),
        );
      } else {
        addArea.replaceChildren(h("button", { class: "btn", onclick: showAddDialog, "data-testid": "add-monitor" }, svg(icons.plus), t("Add a monitor")));
      }
    }
  }

  function peerMenu(anchor: HTMLElement, pair: Pair) {
    const name = pair.peerName || t("Monitor");
    popupMenu(anchor, [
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

  render();
  try {
    await station.start();
  } catch (e) {
    showError(e);
  }
  render();
}
