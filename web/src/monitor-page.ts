/** The monitor page: shows the paired cameras. */
import { t } from "./i18n";
import { icons } from "./icons";
import { MonitorStation, type CameraView } from "./monitor-station";
import { updateSettings, type Pair } from "./store";
import { DEFAULT_QUALITY, QUALITY_PRESETS, type QualityPreset } from "./quality";
import { techDialog } from "./tech";
import { confirmDialog, defaultName, dialog, keepScreenOn, pairedDialog, popupMenu, qrPanel, safetyCodeBlock, scanDialog, topBar, type PageContext } from "./ui";
import { h, svg } from "./util";

interface Tile {
  el: HTMLElement;
  video: HTMLVideoElement;
  status: HTMLElement;
  name: HTMLElement;
  path: HTMLElement;
  meter: HTMLElement;
  soundBtn: HTMLButtonElement;
  unmuteOverlay: HTMLButtonElement;
  talkBtn: HTMLButtonElement;
  tools: HTMLElement;
  videoBox: HTMLElement;
  stream: MediaStream | null;
  tracks: number;
  analyser: AnalyserNode;
  /** The volume of the relay sound: 0 when the sound is off or the parent talks. */
  gain: GainNode;
  source: MediaStreamAudioSourceNode | null;
  relayAudio: AudioNode | null;
  relayCanvas: HTMLCanvasElement | null;
}

export async function monitorPage(root: HTMLElement, ctx: PageContext) {
  const settings = await updateSettings({ lastMode: "monitor" });
  const monitorName = settings.monitorName || defaultName("monitor");
  if (!settings.monitorName) await updateSettings({ monitorName });

  const grid = h("div", { class: "grid" });
  const empty = h("div", { class: "empty", hidden: true });
  const footer = h("div", { class: "monitor-foot" });
  const tiles = new Map<string, Tile>();
  let muted = true;
  let screenLock: { active(): boolean } | null = null;

  const station = new MonitorStation(() => render());
  ctx.cleanup(() => station.stop());
  const audioCtx = station.audioCtx;

  const onPaired = (pair: Pair) => pairedDialog(pair);
  const scanCamera = () => scanDialog("camera", monitorName, onPaired);
  const showQr = () => {
    const panel = qrPanel("monitor", () => monitorName, (pair) => {
      close();
      onPaired(pair);
    });
    const close = dialog(h("div", { class: "stack" }, h("h2", {}, t("Pair with a camera")), panel.el), () => panel.stop());
  };
  const addButtons = () => [
    h("button", { class: "btn primary", onclick: scanCamera, "data-testid": "scan-camera" }, svg(icons.scan), t("Scan the QR code of the camera")),
    h("button", { class: "btn", onclick: showQr, "data-testid": "show-qr" }, svg(icons.qr), t("Show a QR code for the camera")),
  ];

  empty.append(
    h("h2", {}, t("No camera yet")),
    h("p", {}, t("On the phone next to the baby, open Kameroun and select \"Make this device a Kameroun\". Then scan its QR code with this device.")),
    h("p", { class: "muted small" }, t("Does this device have no camera, for example a computer? Show a QR code here and scan it with the camera phone.")),
    h("div", { class: "stack" }, ...addButtons()),
  );

  const keepOn = h("input", { type: "checkbox" });
  keepOn.addEventListener("change", () => {
    // A keepScreenOn() object lives until the page closes; the checkbox only adds one.
    if (keepOn.checked && !screenLock) screenLock = keepScreenOn(ctx);
  });

  /** Turns the sound on or off for all cameras. The first tap also allows the audio context. */
  const setMuted = (m: boolean) => {
    muted = m;
    if (!m) void audioCtx.resume().catch(() => {});
    for (const tile of tiles.values()) {
      tile.video.muted = muted;
      if (!muted) void tile.video.play().catch(() => {});
    }
    render();
  };

  root.append(
    topBar(t("Monitor"), ctx),
    h("main", { class: "page monitor-page" }, empty, grid, footer),
  );

  function makeTile(view: CameraView): Tile {
    const channel = view.pair.channel;
    const video = h("video", { autoplay: true, playsinline: true, muted: true });
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    const gain = audioCtx.createGain();
    gain.gain.value = 0;
    gain.connect(audioCtx.destination);
    const tile: Tile = {
      el: h("article", { class: "tile" }),
      video,
      status: h("div", { class: "tile-status" }),
      name: h("div", { class: "tile-name" }),
      path: h("span", { class: "path" }),
      meter: h("div", { class: "meter-bar" }),
      soundBtn: h("button", { class: "icon-btn", "aria-label": t("Sound") }),
      unmuteOverlay: h("button", { class: "unmute", "data-testid": "unmute" }, svg(icons.speaker), t("Turn on the sound")),
      talkBtn: h("button", { class: "btn talk", "data-testid": "talk" }, svg(icons.mic), t("Hold to talk")),
      tools: h("div", { class: "tile-tools" }),
      videoBox: h("div", { class: "tile-video" }),
      stream: null,
      tracks: 0,
      analyser,
      gain,
      source: null,
      relayAudio: null,
      relayCanvas: null,
    };
    tile.soundBtn.onclick = () => setMuted(!muted);
    tile.unmuteOverlay.onclick = () => setMuted(false);

    // Push to talk: the microphone sends only while the button is pressed.
    const talk = (on: boolean) => (e: Event) => {
      e.preventDefault();
      void station.talk(channel, on).catch((err) => {
        if ((err as Error).name === "NotAllowedError") alert(t("Kameroun cannot use the microphone. Allow it in the browser settings."));
      });
    };
    tile.talkBtn.addEventListener("pointerdown", talk(true));
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) tile.talkBtn.addEventListener(ev, talk(false));
    tile.talkBtn.addEventListener("contextmenu", (e) => e.preventDefault());

    const fullBtn = h("button", { class: "icon-btn", "aria-label": t("Full screen"), onclick: () => void tile.el.requestFullscreen?.().catch(() => {}) }, svg(icons.fullscreen));
    const moreBtn: HTMLButtonElement = h("button", { class: "icon-btn", "aria-label": t("More"), "data-testid": "more", onclick: () => cameraMenu(moreBtn, view.pair.channel) }, svg(icons.more));

    tile.videoBox.append(video, tile.status, tile.unmuteOverlay);
    tile.el.append(
      tile.videoBox,
      h(
        "div",
        { class: "tile-bar" },
        h("div", { class: "tile-title" }, tile.name, h("span", { class: "muted small" }, svg(icons.lock), tile.path)),
        h("div", { class: "meter" }, tile.meter),
        tile.soundBtn,
        fullBtn,
        moreBtn,
      ),
      h("div", { class: "tile-actions" }, tile.talkBtn, tile.tools),
    );
    return tile;
  }

  /** Connects the WebRTC sound to the meter. The video element plays it. */
  function attachMeter(tile: Tile) {
    tile.source?.disconnect();
    tile.source = null;
    const track = tile.stream?.getAudioTracks()[0];
    if (!track || !tile.stream) return;
    tile.source = audioCtx.createMediaStreamSource(new MediaStream([track]));
    tile.source.connect(tile.analyser);
  }

  function render() {
    const views = station.cameras();
    empty.hidden = views.length > 0;
    const present = new Set(views.map((v) => v.pair.channel));
    for (const [channel, tile] of tiles) {
      if (!present.has(channel)) {
        tile.gain.disconnect();
        tile.el.remove();
        tiles.delete(channel);
      }
    }
    for (const view of views) {
      let tile = tiles.get(view.pair.channel);
      if (!tile) {
        tile = makeTile(view);
        tiles.set(view.pair.channel, tile);
        grid.append(tile.el);
      }
      updateTile(tile, view);
    }
    footer.replaceChildren(
      ...(views.length
        ? [
            h("button", { class: "btn small", onclick: scanCamera }, svg(icons.plus), t("Add a camera")),
            h("label", { class: "check" }, keepOn, t("Keep the screen on")),
          ]
        : []),
    );
  }

  function updateTile(tile: Tile, view: CameraView) {
    tile.el.dataset.status = view.status;
    tile.name.textContent = view.pair.peerName || t("Camera");
    tile.path.textContent = view.status === "live" ? (view.path === "server" ? t("Encrypted, through the server") : t("Encrypted, direct")) : t("Encrypted");
    tile.status.textContent = view.status === "offline" ? t("The camera is offline") : view.status === "connecting" ? t("Connecting…") : "";
    const audioOnly = view.pair.quality === "audio";
    if (view.status === "live" && audioOnly) tile.status.textContent = t("Sound only");
    tile.status.hidden = view.status === "live" && !audioOnly;
    tile.el.classList.toggle("audio-only", audioOnly);

    const tracks = view.stream?.getTracks().length ?? 0;
    if (view.stream !== tile.stream || tracks !== tile.tracks) {
      tile.stream = view.stream;
      tile.tracks = tracks;
      tile.video.srcObject = view.stream;
      tile.video.muted = muted;
      if (view.stream) {
        tile.video.play().catch(() => {
          // The browser blocks the sound before a tap. Play the video without sound.
          tile.video.muted = true;
          muted = true;
          void tile.video.play().catch(() => {});
          render();
        });
      }
      attachMeter(tile);
    }

    // The media relay: a canvas for the video, and the sound through the audio context.
    if (view.relayCanvas !== tile.relayCanvas) {
      tile.relayCanvas?.remove();
      tile.relayCanvas = view.relayCanvas;
      if (tile.relayCanvas) tile.videoBox.prepend(tile.relayCanvas);
    }
    if (view.relayAudio !== tile.relayAudio) {
      tile.relayAudio?.disconnect();
      tile.relayAudio = view.relayAudio;
      tile.relayAudio?.connect(tile.analyser);
      tile.relayAudio?.connect(tile.gain);
    }
    const server = view.path === "server";
    tile.video.hidden = server;
    // No sound from the camera while the parent talks: else the parent hears an echo.
    tile.gain.gain.value = muted || view.talking ? 0 : 1;

    tile.soundBtn.replaceChildren(svg(muted ? icons.muted : icons.speaker));
    tile.unmuteOverlay.hidden = (!muted && audioCtx.state === "running") || view.status !== "live";
    tile.talkBtn.disabled = view.status !== "live";
    tile.talkBtn.classList.toggle("active", view.talking);
    tile.talkBtn.lastChild!.textContent = view.talking ? t("Talking…") : t("Hold to talk");

    tile.tools.replaceChildren(
      ...(view.status === "live" && view.state.torchAvailable
        ? [h("button", { class: `icon-btn ${view.state.torch ? "active" : ""}`, "aria-label": t("Torch"), title: t("Torch"), onclick: () => station.setTorch(view.pair.channel, !view.state.torch) }, svg(icons.torch))]
        : []),
      ...(view.status === "live" && view.state.canSwitch
        ? [h("button", { class: "icon-btn", "aria-label": t("Switch camera"), title: t("Switch camera"), onclick: () => station.switchCamera(view.pair.channel) }, svg(icons.switch))]
        : []),
      ...(view.status !== "live" ? [h("button", { class: "btn small", onclick: () => station.retry(view.pair.channel) }, t("Try again"))] : []),
    );
    if (view.state.audioBlocked && view.status === "live") {
      tile.tools.append(h("span", { class: "muted small" }, t("The camera phone must be tapped once before it can play your voice.")));
    }
  }

  // The sound meter: it shows the sound level also when the sound is off.
  const data = new Uint8Array(512);
  let frame = 0;
  const loop = () => {
    for (const tile of tiles.values()) {
      tile.analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
      const level = Math.min(1, Math.sqrt(peak / 128) * 1.2);
      tile.meter.style.width = `${Math.round(level * 100)}%`;
      tile.meter.dataset.loud = level > 0.6 ? "1" : "";
    }
    frame = requestAnimationFrame(loop);
  };
  frame = requestAnimationFrame(loop);
  ctx.cleanup(() => cancelAnimationFrame(frame));

  function qualityDialog(channel: string) {
    const view = station.cameras().find((v) => v.pair.channel === channel);
    if (!view) return;
    const current = view.pair.quality ?? DEFAULT_QUALITY;
    const options: Record<QualityPreset, [string, string]> = {
      high: [t("High"), t("1080p, up to 30 frames each second. Uses the most data and battery.")],
      normal: [t("Normal"), t("1080p, up to 20 frames each second.")],
      saver: [t("Saver"), t("1080p, up to 8 frames each second. Uses less data and battery.")],
      audio: [t("Sound only"), t("No video. Good for the night.")],
    };
    const close = dialog(
      h(
        "div",
        { class: "stack" },
        h("h2", {}, t("Video quality")),
        h("p", { class: "muted small" }, t("If the connection is slow, Kameroun reduces the frame rate first and keeps the resolution.")),
        h(
          "div",
          { class: "choices" },
          ...QUALITY_PRESETS.map((preset) =>
            h(
              "button",
              {
                class: `choice ${preset === current ? "selected" : ""}`,
                "data-testid": `quality-${preset}`,
                onclick: async () => {
                  close();
                  await station.setQuality(channel, preset);
                },
              },
              h("strong", {}, options[preset][0]),
              h("span", { class: "muted small" }, options[preset][1]),
            ),
          ),
        ),
      ),
    );
  }

  function cameraMenu(anchor: HTMLElement, channel: string) {
    const view = station.cameras().find((v) => v.pair.channel === channel);
    if (!view) return;
    const name = view.pair.peerName || t("Camera");
    popupMenu(anchor, [
      {
        label: t("Technical information"),
        icon: icons.info,
        testid: "tech-info",
        action: () => techDialog(name, (rates) => station.techInfo(channel, rates), () => station.connectionLog(channel)),
      },
      { label: t("Video quality"), icon: icons.camera, testid: "quality", action: () => qualityDialog(channel) },
      { label: t("Safety code"), icon: icons.lock, action: () => dialog(h("div", { class: "stack" }, h("h2", {}, name), safetyCodeBlock(view.pair))) },
      {
        label: t("Remove the pairing"),
        icon: icons.trash,
        danger: true,
        testid: "unpair",
        action: async () => {
          if (await confirmDialog(t("Remove the pairing with {0}? You will need a new QR code to connect again.", name), t("Remove")))
            await station.unpair(channel);
        },
      },
    ]);
  }

  render();
  await station.start();
  // A tap on the start page allows the sound. Try it, and show the button if it fails.
  if (navigator.userActivation?.hasBeenActive) setMuted(false);
  render();
}
