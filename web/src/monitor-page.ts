/**
 * The monitor page: the video of one camera fills the page. The controls float on the video
 * and hide after a few seconds. The "More" menu has the list of the cameras and the rest.
 */
import { t } from "./i18n";
import { barsIcon, batteryIcon, icons } from "./icons";
import { MonitorStation, type CameraView } from "./monitor-station";
import { DEFAULT_HEIGHT, DEFAULT_QUALITY, MAX_HEIGHTS, QUALITY_PRESETS, type QualityPreset } from "./quality";
import { ALERT_LEVELS, DEFAULT_ALERT, meterPosition, rmsDb, SAMPLE_MS, SoundDetector, THRESHOLD_DB, type AlertLevel } from "./sound-alert";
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
  const meterBox = h("div", { class: "meter" }, meter);
  const battery = h("span", { class: "battery", "data-testid": "battery", hidden: true });
  const notice = h("div", { class: "hud-notice", hidden: true });
  const lowBattery = h("div", { class: "low-battery", hidden: true }, svg(batteryIcon(0.1, false)), t("The camera battery is almost empty. Connect a charger."));
  const alertText = h("span", {});
  const alertBox = h(
    "button",
    { class: "sound-alert", hidden: true, "data-testid": "sound-alert" },
    h("span", { class: "sound-alert-icon" }, svg(icons.speaker)),
    alertText,
    h("span", { class: "sound-alert-close" }, "✕"),
  );
  let alertChannel = "";
  let alertTimer: ReturnType<typeof setTimeout> | null = null;
  let alertLevel: AlertLevel = settings.alertLevel ?? DEFAULT_ALERT;
  let talkEnded = 0;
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
    h("div", { class: "hud-chip" }, h("div", { class: "hud-title" }, name, battery, serverDot(ctx)), h("div", { class: "hud-sub" }, svg(icons.lock), path), meterBox),
  );
  const bar = h("div", { class: "hud hud-bar" }, soundBtn, talkBtn, rotateBtn, qualityBtn, fullBtn, screenBtn, moreBtn);
  const stage = h("main", { class: "stage tile" }, media, status, notice, lowBattery, alertBox, talkPill, unmute, hudTop, bar, empty);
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

  /**
   * The sound of all cameras goes through the audio context into one <audio> element. A page
   * that plays an audio element is a media player for the browser: the sound continues when
   * the screen is off or another app is open, the lock screen shows controls, and the browser
   * does not slow down the timers of the page (the reconnection and the sound alert need them).
   */
  const mix = audioCtx.createMediaStreamDestination();
  const output = h("audio", { class: "sound-out" }) as HTMLAudioElement;
  output.srcObject = mix.stream;
  stage.append(output);
  ctx.cleanup(() => {
    output.pause();
    output.srcObject = null;
  });
  const mediaSession = "mediaSession" in navigator ? navigator.mediaSession : null;

  /** Turns the sound on or off for all cameras. The first tap also allows the audio context. */
  const setMuted = (m: boolean) => {
    muted = m;
    if (!m) {
      void audioCtx.resume().catch(() => {});
      output.play().then(render, () => {
        muted = true;
        render();
      });
    }
    render();
  };
  if (mediaSession) {
    mediaSession.setActionHandler("play", () => setMuted(false));
    mediaSession.setActionHandler("pause", () => setMuted(true));
    ctx.cleanup(() => {
      mediaSession.setActionHandler("play", null);
      mediaSession.setActionHandler("pause", null);
      mediaSession.metadata = null;
    });
  }
  alertBox.onclick = () => {
    dismissAlert();
    if (alertChannel && alertChannel !== current()?.pair.channel) void select(alertChannel);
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
    if (!on) talkEnded = Date.now();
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
    const height = v.pair.maxHeight ?? DEFAULT_HEIGHT;
    const text: Record<QualityPreset, [string, string]> = {
      high: [t("High"), t("up to {0} fps", 30)],
      normal: [t("Normal"), t("up to {0} fps", 20)],
      saver: [t("Saver"), t("up to {0} fps", 8)],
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
        action: () => void station.setQuality(v.pair.channel, { preset }),
      })),
      "-",
      { heading: t("Maximum resolution") },
      ...MAX_HEIGHTS.map((h) => ({
        label: `${h}p`,
        hint: h === 1080 ? t("Full HD, the sharpest") : h === 720 ? t("HD, for a slower network") : t("for a slow network"),
        checked: h === height,
        testid: `res-${h}`,
        action: () => void station.setQuality(v.pair.channel, { height: h }),
      })),
    ]);
  };

  function alertName(level: AlertLevel): string {
    return level === "sensitive" ? t("Sensitive") : level === "normal" ? t("Normal") : level === "loud" ? t("Only loud sounds") : t("Off");
  }

  function alertMenu() {
    popupMenu(moreBtn, [
      { heading: t("Sound alert") },
      ...ALERT_LEVELS.map((level) => ({
        label: alertName(level),
        checked: level === alertLevel,
        testid: `alert-${level}`,
        action: async () => {
          alertLevel = level;
          updateThresholdMark();
          await updateSettings({ alertLevel: level });
          // The notification permission: only after a tap of the user, else browsers refuse it.
          if (level !== "off" && "Notification" in window && Notification.permission === "default")
            await Notification.requestPermission().catch(() => {});
          render();
        },
      })),
    ]);
  }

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
    entries.push({ label: t("Sound alert"), hint: alertName(alertLevel), icon: icons.bell, testid: "alert", action: () => alertMenu() });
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
    gain.connect(mix);
    f = { video: h("video", { autoplay: true, playsinline: true, muted: true }), stream: null, tracks: 0, analyser, gain, source: null, relayAudio: null, relayCanvas: null };
    feeds.set(view.pair.channel, f);
    return f;
  }

  function updateFeed(f: Feed, view: CameraView) {
    const tracks = view.stream?.getTracks().length ?? 0;
    if (view.stream !== f.stream || tracks !== f.tracks) {
      f.stream = view.stream;
      f.tracks = tracks;
      // The video element is always muted: the sound goes through the audio context (see
      // "mix"). The element is still necessary: else Chrome gives no WebRTC sound to it.
      f.video.srcObject = view.stream;
      f.video.muted = true;
      if (view.stream) void f.video.play().catch(() => {});
      f.source?.disconnect();
      f.source = null;
      const track = view.stream?.getAudioTracks()[0];
      if (track) {
        f.source = audioCtx.createMediaStreamSource(new MediaStream([track]));
        f.source.connect(f.analyser);
        f.source.connect(f.gain);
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
    unmute.hidden = (!muted && audioCtx.state === "running" && !output.paused) || view.status !== "live";
    if (mediaSession) {
      const title = view.pair.peerName || t("Camera");
      if (mediaSession.metadata?.title !== title)
        mediaSession.metadata = new MediaMetadata({
          title,
          artist: "Kameroun",
          artwork: [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          ],
        });
      mediaSession.playbackState = muted ? "paused" : "playing";
    }
    talkBtn.disabled = view.status !== "live";
    talkBtn.classList.toggle("active", view.talking);
    talkPill.hidden = !view.talking;
    qualityBtn.replaceChildren(svg(QUALITY_ICON[view.pair.quality ?? DEFAULT_QUALITY]));
    screenBtn.classList.toggle("active", screen.enabled());
    notice.hidden = !(view.state.audioBlocked && view.status === "live");
    notice.textContent = t("The camera phone must be tapped once before it can play your voice.");
  }

  // ---- sound level and sound alert ----
  // A timer, not requestAnimationFrame: the alert must also work when the page is hidden.
  const detectors = new Map<string, SoundDetector>();
  /**
   * The automatic gain control of the camera starts with a high gain: the first seconds of a
   * connection are too loud. Ignore them, else each connection can cause an alert.
   */
  const liveSince = new Map<string, number>();
  const WARM_UP_MS = 5000;
  const data = new Uint8Array(512);
  const levelTimer = setInterval(() => {
    const shown = current();
    for (const view of station.cameras()) {
      const f = feeds.get(view.pair.channel);
      if (!f || view.status !== "live") {
        liveSince.delete(view.pair.channel);
        continue;
      }
      if (!liveSince.has(view.pair.channel)) liveSince.set(view.pair.channel, Date.now());
      const warmUp = Date.now() - liveSince.get(view.pair.channel)! < WARM_UP_MS;
      f.analyser.getByteTimeDomainData(data);
      const db = rmsDb(data);
      if (view === shown) {
        const pos = meterPosition(db);
        meter.style.width = `${Math.round(pos * 100)}%`;
        meter.dataset.loud = alertLevel !== "off" && db >= THRESHOLD_DB[alertLevel] ? "1" : "";
        // The equalizer of "Sound only" moves with the real sound level.
        status.style.setProperty("--level", pos.toFixed(2));
      }
      let d = detectors.get(view.pair.channel);
      if (!d) detectors.set(view.pair.channel, (d = new SoundDetector()));
      // An audio-only view still alerts. The voice of the parent does not.
      if (d.push(db, alertLevel, warmUp || view.talking || Date.now() - talkEnded < 2000)) void soundAlert(view);
    }
  }, SAMPLE_MS);
  ctx.cleanup(() => clearInterval(levelTimer));

  function updateThresholdMark() {
    meterBox.style.setProperty("--thr", alertLevel === "off" ? "-1" : meterPosition(THRESHOLD_DB[alertLevel]).toFixed(3));
    meterBox.classList.toggle("has-thr", alertLevel !== "off");
  }
  updateThresholdMark();

  async function soundAlert(view: CameraView) {
    const camName = view.pair.peerName || t("Camera");
    alertChannel = view.pair.channel;
    alertText.textContent = t("Loud sound: {0}", camName);
    alertBox.hidden = false;
    stage.classList.add("alerting");
    showControls();
    if (alertTimer) clearTimeout(alertTimer);
    alertTimer = setTimeout(dismissAlert, 60_000);
    navigator.vibrate?.([300, 150, 300, 150, 300]);
    chime();
    if (document.hidden && "Notification" in window && Notification.permission === "granted") {
      try {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(t("Loud sound: {0}", camName), {
          body: t("Kameroun heard a loud sound for some time."),
          icon: "/icon-192.png",
          tag: "kameroun-sound",
          renotify: true,
          requireInteraction: true,
        } as NotificationOptions);
      } catch (e) {
        console.warn("kameroun: notification", e);
      }
    }
  }

  function dismissAlert() {
    alertBox.hidden = true;
    stage.classList.remove("alerting");
    if (alertTimer) clearTimeout(alertTimer);
    alertTimer = null;
  }

  /** A short soft sound. It plays also when the sound of the cameras is off. */
  function chime() {
    if (audioCtx.state !== "running") return;
    const now = audioCtx.currentTime;
    for (const [i, freq] of [880, 660].entries()) {
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0, now + i * 0.25);
      g.gain.linearRampToValueAtTime(0.25, now + i * 0.25 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.25 + 0.6);
      osc.connect(g).connect(mix);
      osc.start(now + i * 0.25);
      osc.stop(now + i * 0.25 + 0.65);
    }
  }

  render();
  await station.start();
  // A tap on the start page allows the sound. Try it, and show the button if it fails.
  if (navigator.userActivation?.hasBeenActive) setMuted(false);
  render();
}
