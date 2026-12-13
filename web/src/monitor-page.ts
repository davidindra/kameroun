/**
 * The monitor page: the video of one camera fills the page. The controls float on the video
 * and hide after a few seconds. The "More" menu has the list of the cameras and the rest.
 */
import { t } from "./i18n";
import { barsIcon, batteryIcon, icons } from "./icons";
import { MonitorStation, type CameraView } from "./monitor-station";
import { DEFAULT_QUALITY, QUALITY_PRESETS, type QualityPreset } from "./quality";
import { getSettings, updateSettings, type Pair } from "./store";
import { techDialog } from "./tech";
import {
  autoHide, confirmDialog, defaultName, dialog, fullscreenButton, hudButton, keepScreenOn, menuOpen, pairedDialog, popupMenu,
  qrPanel, safetyCodeBlock, scanDialog, serverDot, type MenuEntry, type PageContext,
} from "./ui";
import { h, svg } from "./util";

/** The media and the sound of one camera. The monitor keeps the sound of all cameras. */
interface Feed {
  video: HTMLVideoElement;
  stream: MediaStream | null;
  tracks: number;
  analyser: AnalyserNode;
  /** The volume of the relay sound: 0 when the sound is off or the parent talks. */
  gain: GainNode;
  source: MediaStreamAudioSourceNode | null;
  relayAudio: AudioNode | null;
  relayCanvas: HTMLCanvasElement | null;
}

const QUALITY_ICON: Record<QualityPreset, string> = {
  high: barsIcon(3),
  normal: barsIcon(2),
  saver: barsIcon(1),
  audio: icons.headphones,
};

export async function monitorPage(root: HTMLElement, ctx: PageContext) {
  const settings = await updateSettings({ lastMode: "monitor" });
  const monitorName = settings.monitorName || defaultName("monitor");
  if (!settings.monitorName) await updateSettings({ monitorName });
  let activeChannel = settings.activeCamera ?? "";

  const station = new MonitorStation(() => render());
  ctx.cleanup(() => station.stop());
  const audioCtx = station.audioCtx;
  const feeds = new Map<string, Feed>();
  let muted = true;
  const screen = keepScreenOn(ctx, (await getSettings()).keepScreenOn ?? false);

  // ---- elements ----
  const media = h("div", { class: "media" });
  const status = h("div", { class: "tile-status" });
  const statusText = h("p", {});
  const retryBtn = h("button", { class: "btn small" }, t("Try again"));
  // A large animation shows the state: a text alone is easy to miss on a dark screen.
  const statusArt = h(
    "div",
    { class: "status-art", "aria-hidden": "true" },
    h("span", { class: "ripple" }),
    h("span", { class: "ripple" }),
    h("span", { class: "ripple" }),
    h("span", { class: "orbit" }),
    h("span", { class: "status-icon" }, svg(icons.camera)),
    h("span", { class: "eq" }, ...Array.from({ length: 7 }, (_, i) => h("i", { style: `--i:${i}` }))),
  );
  status.append(statusArt, statusText, retryBtn);
  const name = h("div", { class: "hud-name" });
  const path = h("span", { class: "path" });
  const meter = h("div", { class: "meter-bar" });
  const battery = h("span", { class: "battery", "data-testid": "battery", hidden: true });
  const notice = h("div", { class: "hud-notice", hidden: true });
  const lowBattery = h("div", { class: "low-battery", hidden: true }, svg(batteryIcon(0.1, false)), t("The camera battery is almost empty. Connect a charger."));
  const talkPill = h("div", { class: "talk-pill", hidden: true }, svg(icons.mic), t("Talking…"));
  const unmute = h("button", { class: "unmute", "data-testid": "unmute" }, svg(icons.speaker), t("Turn on the sound"));

  const soundBtn = hudButton(t("Sound"), icons.muted);
  const talkBtn = hudButton(t("Hold to talk"), icons.mic, { "data-testid": "talk", class: "hud-btn talk" });
  const rotateBtn = hudButton(t("Rotate the video"), icons.rotate, { "data-testid": "rotate" });
  const qualityBtn = hudButton(t("Video quality"), barsIcon(2), { "data-testid": "quality" });
  const fullBtn = fullscreenButton(ctx);
  const screenBtn = hudButton(t("Keep the screen on"), icons.screenOn, { "data-testid": "screen-on" });
  const moreBtn = hudButton(t("More"), icons.more, { "data-testid": "more" });

  const empty = h(
    "div",
    { class: "empty", hidden: true },
    h("h2", {}, t("No camera yet")),
    h("p", {}, t("On the phone next to the baby, open Kameroun and select \"Make this device a Kameroun\". Then scan its QR code with this device.")),
    h("p", { class: "muted small" }, t("Does this device have no camera, for example a computer? Show a QR code here and scan it with the camera phone.")),
    h(
      "div",
      { class: "stack" },
      h("button", { class: "btn primary", onclick: () => scanCamera(), "data-testid": "scan-camera" }, svg(icons.scan), t("Scan the QR code of the camera")),
      h("button", { class: "btn", onclick: () => showQr(), "data-testid": "show-qr" }, svg(icons.qr), t("Show a QR code for the camera")),
      h("button", { class: "btn link", onclick: () => ctx.navigate("/") }, svg(icons.home), t("Start page")),
    ),
  );

  const hudTop = h(
    "div",
    { class: "hud hud-top" },
    h("div", { class: "hud-chip" }, h("div", { class: "hud-title" }, name, battery, serverDot(ctx)), h("div", { class: "hud-sub" }, svg(icons.lock), path), h("div", { class: "meter" }, meter)),
  );
  const bar = h("div", { class: "hud hud-bar" }, soundBtn, talkBtn, rotateBtn, qualityBtn, fullBtn, screenBtn, moreBtn);
  const stage = h("main", { class: "stage tile" }, media, status, notice, lowBattery, talkPill, unmute, hudTop, bar, empty);
  root.append(stage);
  const showControls = autoHide(ctx, stage, () => menuOpen() || talking() || stage.dataset.status !== "live" || !unmute.hidden);

  // ---- actions ----
  const onPaired = (pair: Pair) => {
    void select(pair.channel);
    pairedDialog(pair);
  };
  const scanCamera = () => scanDialog("camera", monitorName, onPaired);
  const showQr = () => {
    const panel = qrPanel("monitor", () => monitorName, (pair) => {
      close();
      onPaired(pair);
    });
    const close = dialog(h("div", { class: "stack" }, h("h2", {}, t("Pair with a camera")), panel.el), () => panel.stop());
  };
  const addDialog = () => {
    const close = dialog(
      h(
        "div",
        { class: "stack" },
        h("h2", {}, t("Add a camera")),
        h("button", { class: "btn primary", onclick: () => { close(); scanCamera(); } }, svg(icons.scan), t("Scan the QR code of the camera")),
        h("button", { class: "btn", onclick: () => { close(); showQr(); } }, svg(icons.qr), t("Show a QR code for the camera")),
      ),
    );
  };

  const current = (): CameraView | undefined => {
    const views = station.cameras();
    return views.find((v) => v.pair.channel === activeChannel) ?? views[0];
  };
  const talking = () => current()?.talking ?? false;

  async function select(channel: string) {
    activeChannel = channel;
    await updateSettings({ activeCamera: channel });
    render();
  }

  /** Turns the sound on or off for all cameras. The first tap also allows the audio context. */
  const setMuted = (m: boolean) => {
    muted = m;
    if (!m) void audioCtx.resume().catch(() => {});
    for (const f of feeds.values()) {
      f.video.muted = muted;
      if (!muted) void f.video.play().catch(() => {});
    }
    render();
  };
  soundBtn.onclick = () => setMuted(!muted);
  unmute.onclick = () => setMuted(false);
  retryBtn.onclick = () => {
    const v = current();
    if (v) station.retry(v.pair.channel);
  };

  // Push to talk: the microphone sends only while the button is pressed.
  const talk = (on: boolean) => (e: Event) => {
    e.preventDefault();
    const v = current();
    if (!v || (on && v.status !== "live")) return;
    void station.talk(v.pair.channel, on).catch((err) => {
      if ((err as Error).name === "NotAllowedError") alert(t("Kameroun cannot use the microphone. Allow it in the browser settings."));
    });
  };
  talkBtn.addEventListener("pointerdown", talk(true));
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) talkBtn.addEventListener(ev, talk(false));
  talkBtn.addEventListener("contextmenu", (e) => e.preventDefault());

  rotateBtn.onclick = () => {
    const v = current();
    if (v) void station.setRotation(v.pair.channel, ((v.pair.rotation ?? 0) + 90) % 360);
  };

  screenBtn.onclick = async () => {
    const on = !screen.enabled();
    screen.set(on);
    await updateSettings({ keepScreenOn: on });
    render();
  };

  qualityBtn.onclick = () => {
    const v = current();
    if (!v) return;
    const now = v.pair.quality ?? DEFAULT_QUALITY;
    const text: Record<QualityPreset, [string, string]> = {
      high: [t("High"), t("1080p, 30 fps")],
      normal: [t("Normal"), t("1080p, 20 fps")],
      saver: [t("Saver"), t("1080p, 8 fps")],
      audio: [t("Sound only"), t("no video")],
    };
    popupMenu(qualityBtn, [
      { heading: t("Video quality") },
      ...QUALITY_PRESETS.map((preset) => ({
        label: text[preset][0],
        hint: text[preset][1],
        icon: QUALITY_ICON[preset],
        checked: preset === now,
        testid: `quality-${preset}`,
        action: () => void station.setQuality(v.pair.channel, preset),
      })),
    ]);
  };

  moreBtn.onclick = () => {
    const views = station.cameras();
    const v = current();
    const entries: MenuEntry[] = [{ heading: t("Cameras") }];
    for (const cam of views) {
      entries.push({
        label: cam.pair.peerName || t("Camera"),
        hint: cam.status === "live" ? (cam.path === "server" ? t("Live, through the server") : t("Live, direct")) : cam.status === "connecting" ? t("Connecting…") : t("Offline"),
        dot: cam.status === "live" ? "live" : cam.status === "connecting" ? "online" : "off",
        checked: cam === v && views.length > 1,
        action: () => void select(cam.pair.channel),
      });
    }
    entries.push({ label: t("Add a camera"), icon: icons.plus, testid: "add-camera", action: addDialog });
    if (v) {
      const camName = v.pair.peerName || t("Camera");
      entries.push("-", { heading: camName });
      if (v.status === "live" && v.state.torchAvailable)
        entries.push({ label: t("Torch"), icon: icons.torch, checked: !!v.state.torch, action: () => station.setTorch(v.pair.channel, !v.state.torch) });
      if (v.status === "live" && v.state.canSwitch)
        entries.push({ label: t("Switch camera"), icon: icons.switch, action: () => station.switchCamera(v.pair.channel) });
      entries.push(
        {
          label: t("Technical information"),
          icon: icons.info,
          testid: "tech-info",
          action: () => techDialog(camName, (rates) => station.techInfo(v.pair.channel, rates), () => station.connectionLog(v.pair.channel)),
        },
        { label: t("Safety code"), icon: icons.lock, action: () => dialog(h("div", { class: "stack" }, h("h2", {}, camName), safetyCodeBlock(v.pair))) },
        {
          label: t("Remove the pairing"),
          icon: icons.trash,
          danger: true,
          testid: "unpair",
          action: async () => {
            if (await confirmDialog(t("Remove the pairing with {0}? You will need a new QR code to connect again.", camName), t("Remove")))
              await station.unpair(v.pair.channel);
          },
        },
      );
    }
    entries.push("-", { label: t("Start page"), icon: icons.home, action: () => ctx.navigate("/") });
    popupMenu(moreBtn, entries);
  };

  // ---- media ----
  function feedFor(view: CameraView): Feed {
    let f = feeds.get(view.pair.channel);
    if (f) return f;
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    const gain = audioCtx.createGain();
    gain.gain.value = 0;
    gain.connect(audioCtx.destination);
    f = { video: h("video", { autoplay: true, playsinline: true, muted: true }), stream: null, tracks: 0, analyser, gain, source: null, relayAudio: null, relayCanvas: null };
    feeds.set(view.pair.channel, f);
    return f;
  }

  function updateFeed(f: Feed, view: CameraView) {
    const tracks = view.stream?.getTracks().length ?? 0;
    if (view.stream !== f.stream || tracks !== f.tracks) {
      f.stream = view.stream;
      f.tracks = tracks;
      f.video.srcObject = view.stream;
      f.video.muted = muted;
      if (view.stream) {
        f.video.play().catch(() => {
          // The browser blocks the sound before a tap. Play the video without sound.
          f.video.muted = true;
          muted = true;
          void f.video.play().catch(() => {});
          render();
        });
      }
      // The WebRTC sound goes to the meter. The video element plays it.
      f.source?.disconnect();
      f.source = null;
      const track = view.stream?.getAudioTracks()[0];
      if (track) {
        f.source = audioCtx.createMediaStreamSource(new MediaStream([track]));
        f.source.connect(f.analyser);
      }
    }
    if (view.relayCanvas !== f.relayCanvas) {
      f.relayCanvas?.remove();
      f.relayCanvas = view.relayCanvas;
    }
    if (view.relayAudio !== f.relayAudio) {
      f.relayAudio?.disconnect();
      f.relayAudio = view.relayAudio;
      f.relayAudio?.connect(f.analyser);
      f.relayAudio?.connect(f.gain);
    }
    // No sound from the camera while the parent talks: else the parent hears an echo.
    f.gain.gain.value = muted || view.talking ? 0 : 1;
    f.video.muted = muted || view.talking;
  }

  function render() {
    const views = station.cameras();
    const present = new Set(views.map((v) => v.pair.channel));
    for (const [channel, f] of feeds) {
      if (!present.has(channel)) {
        f.gain.disconnect();
        f.source?.disconnect();
        f.video.srcObject = null;
        feeds.delete(channel);
      }
    }
    views.forEach((v) => updateFeed(feedFor(v), v));

    const view = current();
    empty.hidden = !!view;
    stage.classList.toggle("no-camera", !view);
    if (!view) {
      media.replaceChildren();
      stage.dataset.status = "none";
      return;
    }
    const f = feedFor(view);
    // The relay canvas replaces the video element when the media goes through the server.
    const el = view.path === "server" && f.relayCanvas ? f.relayCanvas : f.video;
    if (media.firstChild !== el || media.childNodes.length !== 1) media.replaceChildren(el);
    if (el === f.video && f.video.paused && f.stream) void f.video.play().catch(() => {});
    media.dataset.rotation = String(view.pair.rotation ?? 0);

    // Show the controls when the camera is not live: the user must see the name and "More".
    if (view.status !== "live" && stage.dataset.status !== view.status) showControls();
    stage.dataset.status = view.status;
    name.textContent = view.pair.peerName || t("Camera");
    path.textContent = view.status === "live" ? (view.path === "server" ? t("Encrypted, through the server") : t("Encrypted, direct")) : t("Encrypted");
    const audioOnly = view.pair.quality === "audio";
    stage.classList.toggle("audio-only", audioOnly);
    statusText.textContent =
      view.status === "offline" ? t("The camera is offline") : view.status === "connecting" ? t("Connecting…") : audioOnly ? t("Sound only") : "";
    retryBtn.hidden = view.status !== "offline";
    status.dataset.kind = view.status === "live" ? (audioOnly ? "audio" : "") : view.status;
    status.hidden = view.status === "live" && !audioOnly;

    const b = view.status === "live" ? view.state.battery : undefined;
    battery.hidden = !b;
    if (b) {
      const pct = Math.round(b.level * 100);
      battery.replaceChildren(svg(batteryIcon(b.level, b.charging)), `${pct} %`);
      battery.dataset.level = b.charging ? "charging" : pct <= 15 ? "critical" : pct <= 30 ? "low" : "ok";
      battery.title = b.charging ? t("Battery of the camera: {0} %, charging", pct) : t("Battery of the camera: {0} %", pct);
    }
    // A camera with an almost empty battery stops soon: tell the parent also when the controls hide.
    lowBattery.hidden = !(b && !b.charging && b.level <= 0.15);

    soundBtn.replaceChildren(svg(muted ? icons.muted : icons.speaker));
    soundBtn.classList.toggle("off", muted);
    unmute.hidden = (!muted && audioCtx.state === "running") || view.status !== "live";
    talkBtn.disabled = view.status !== "live";
    talkBtn.classList.toggle("active", view.talking);
    talkPill.hidden = !view.talking;
    qualityBtn.replaceChildren(svg(QUALITY_ICON[view.pair.quality ?? DEFAULT_QUALITY]));
    screenBtn.classList.toggle("active", screen.enabled());
    notice.hidden = !(view.state.audioBlocked && view.status === "live");
    notice.textContent = t("The camera phone must be tapped once before it can play your voice.");
  }

  // The sound meter of the camera that the monitor shows. It works also when the sound is off.
  const data = new Uint8Array(512);
  let frame = 0;
  const loop = () => {
    const view = current();
    const f = view && feeds.get(view.pair.channel);
    if (f) {
      f.analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
      const level = Math.min(1, Math.sqrt(peak / 128) * 1.2);
      meter.style.width = `${Math.round(level * 100)}%`;
      // The equalizer of "Sound only" moves with the real sound level.
      status.style.setProperty("--level", level.toFixed(2));
      meter.dataset.loud = level > 0.6 ? "1" : "";
    }
    frame = requestAnimationFrame(loop);
  };
  frame = requestAnimationFrame(loop);
  ctx.cleanup(() => cancelAnimationFrame(frame));

  render();
  await station.start();
  // A tap on the start page allows the sound. Try it, and show the button if it fails.
  if (navigator.userActivation?.hasBeenActive) setMuted(false);
  render();
}
