// End-to-end test with two separate browsers (two devices) and fake media devices.
// Usage: node e2e/e2e.mjs [base URL], default https://localhost:32055
// Set E2E_LANG=cs to test the Czech user interface, E2E_SHOTS=<folder> to keep screenshots.
// It tests: pairing with the QR link, the video on the monitor, push to talk, the
// reconnection after a reload, and the media relay through the server.
import puppeteer from "puppeteer-core";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromePath } from "./chrome.mjs";

const base = process.argv[2] ?? "https://localhost:32055";
const shots = process.env.E2E_SHOTS; // optional folder for screenshots
const args = [
  "--no-sandbox",
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--ignore-certificate-errors",
  "--autoplay-policy=no-user-gesture-required",
  // Headless Chrome in a container cannot resolve mDNS candidates.
  "--disable-features=WebRtcHideLocalIpsWithMdns",
];

let failed = false;
const step = (name) => console.log(`- ${name}`);
const check = (ok, text) => {
  console.log(`  ${ok ? "ok" : "FAILED"}: ${text}`);
  if (!ok) failed = true;
};

// E2E_NO_DIRECT=1 blocks WebRTC on the monitor: the monitor must use the media relay.
const noDirect = process.env.E2E_NO_DIRECT === "1";

/**
 * The microphone of the camera: a constant tone at approximately -39 dBFS. It is between the
 * thresholds "sensitive" and "normal" of the sound alert, thus only "sensitive" alerts. The fake
 * device of Chrome only beeps for a short time, and the alert ignores short sounds.
 */
function toneFile() {
  const rate = 48000;
  const seconds = 2;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  const amplitude = Math.pow(10, -39 / 20) * Math.SQRT2 * 32767;
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  const path = join(tmpdir(), "kameroun-e2e-tone.wav");
  writeFileSync(path, buf);
  return path;
}

async function device(name) {
  const extra = name === "camera" ? [`--use-file-for-fake-audio-capture=${toneFile()}`] : [];
  const browser = await puppeteer.launch({ executablePath: chromePath(), args: [...args, ...extra], acceptInsecureCerts: true });
  const page = await browser.newPage();
  if (noDirect && name === "monitor") {
    // "relay only" without a TURN server: WebRTC gets no candidates and cannot connect.
    await page.evaluateOnNewDocument(() => {
      const Original = window.RTCPeerConnection;
      window.RTCPeerConnection = function (config) {
        return new Original({ ...config, iceTransportPolicy: "relay" });
      };
      window.RTCPeerConnection.prototype = Original.prototype;
    });
  }
  if (process.env.E2E_LANG) {
    await page.evaluateOnNewDocument((l) => localStorage.setItem("kameroun-lang", l), process.env.E2E_LANG);
  }
  await page.setViewport({ width: 420, height: 860, isMobile: true, hasTouch: false });
  page.on("console", (m) => (m.type() === "error" || m.type() === "warn") && console.log(`  [${name}] ${m.type()}: ${m.text()}`));
  page.on("pageerror", (e) => console.log(`  [${name}] page error: ${e.message}`));
  return { browser, page };
}

async function shot(page, name) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}

async function waitLive(page, ms = 30_000) {
  await page.waitForSelector('.tile[data-status="live"]', { timeout: ms });
  // The video must play: the time must advance, or the relay canvas must show frames.
  return page.waitForFunction(
    () => {
      const v = document.querySelector(".tile video");
      const c = document.querySelector(".tile .relay-canvas");
      return (v && v.videoWidth > 0 && v.currentTime > 0.5) || (c && c.width > 0);
    },
    { timeout: ms },
  );
}

/** Opens the quality menu on the monitor and selects a maximum resolution. */
async function setResolution(height) {
  await mon.page.click('[data-testid="quality"]');
  await mon.page.waitForSelector(`[data-testid="res-${height}"]`);
  await mon.page.click(`[data-testid="res-${height}"]`);
}

/** Opens the quality menu on the monitor and selects a preset. */
async function setQuality(preset) {
  await mon.page.click('[data-testid="quality"]');
  await mon.page.waitForSelector(`[data-testid="quality-${preset}"]`);
  await mon.page.click(`[data-testid="quality-${preset}"]`);
  check(true, `quality: ${preset}`);
}

/** Opens "More" > "Technical information" on the monitor, checks it, returns the log. */
async function techInfo(shotName) {
  await mon.page.click('[data-testid="more"]');
  await mon.page.waitForSelector('[data-testid="tech-info"]');
  await mon.page.click('[data-testid="tech-info"]');
  // Wait for the second update: then the bit rates have values.
  await mon.page.waitForFunction(() => /kbit\/s/.test(document.querySelector(".tech")?.textContent ?? ""), { timeout: 5000 });
  const text = await mon.page.$eval(".tech", (e) => e.innerText);
  const sections = await mon.page.$$eval(".tech section", (list) => list.length);
  check(sections >= 2, `technical information (${sections} sections, ${text.split("\n").length} lines)`);
  await shot(mon.page, shotName);
  const log = await mon.page.$eval('[data-testid="connection-log"]', (e) => e.textContent);
  await mon.page.keyboard.press("Escape");
  return log;
}

const cam = await device("camera");
const mon = await device("monitor");
try {
  step("landing page");
  await cam.page.goto(base);
  await cam.page.waitForSelector('[data-testid="make-camera"]');
  await shot(cam.page, "01-landing");
  await cam.page.click('[data-testid="make-camera"]');

  step("camera shows a QR code");
  await cam.page.waitForSelector(".qr[data-link] svg", { timeout: 15_000 });
  const link = await cam.page.$eval(".qr[data-link]", (e) => e.dataset.link);
  check(/\/pair#k=[A-Za-z0-9_-]{43}&r=c$/.test(link), `pairing link ${link.replace(/k=[^&]+/, "k=...")}`);
  await shot(cam.page, "02-camera-qr");

  step("monitor opens the link and pairs");
  await mon.page.goto(link.replace(/^https:\/\/[^/]+/, base));
  await mon.page.waitForSelector('[data-testid="paired"]', { timeout: 30_000 });
  check(!(await mon.page.url()).includes("#"), "the secret is removed from the address");
  await cam.page.waitForSelector('[data-testid="paired"]', { timeout: 10_000 });
  const codeMon = await mon.page.$eval('[data-testid="safety-code"]', (e) => e.textContent);
  const codeCam = await cam.page.$eval('[data-testid="safety-code"]', (e) => e.textContent);
  check(codeMon === codeCam && codeMon.split(" ").length === 4, `same safety code on both devices: ${codeMon}`);
  await shot(mon.page, "03-monitor-paired");
  await cam.page.keyboard.press("Escape");
  await mon.page.click('[data-testid="continue"]');

  step("monitor shows the video");
  await waitLive(mon.page);
  const path = await mon.page.$eval(".tile .path", (e) => e.textContent);
  check(noDirect ? /server/i.test(path) : !/server/i.test(path), `live, ${path}`);
  await cam.page.waitForSelector(".live-badge.on", { timeout: 10_000 });
  check(true, "camera shows the connected monitor");
  const preview = await cam.page.$eval(".preview", (v) => ({ muted: v.muted, audio: v.srcObject?.getAudioTracks().length ?? -1 }));
  check(preview.muted && preview.audio === 0, "the camera preview does not play the microphone (no echo)");
  const capture = await cam.page.$eval(".preview", (v) => `${v.videoWidth}x${v.videoHeight}`);
  check(capture === "1920x1080", `the camera captures 1080p (${capture})`);
  if (!noDirect) {
    // WebRTC starts with a low bit rate estimate. With "maintain-resolution" the size stays 1080p.
    await mon.page
      .waitForFunction(() => document.querySelector(".tile video")?.videoHeight === 1080, { timeout: 15_000 })
      .then(() => check(true, "the monitor shows 1080p (WebRTC)"))
      .catch(async () => check(false, `the monitor shows 1080p (WebRTC): ${await mon.page.$eval(".tile video", (v) => v.videoHeight)}`));
  }
  await mon.page
    .waitForSelector('[data-testid="battery"]:not([hidden])', { timeout: 5000 })
    .then(async () => check(true, `the monitor shows the camera battery (${await mon.page.$eval('[data-testid="battery"]', (e) => e.textContent + ", " + e.dataset.level)})`))
    .catch(() => check(false, "the monitor shows the camera battery"));
  await shot(mon.page, "04-monitor-live");
  await shot(cam.page, "05-camera-live");

  step("controls on the video");
  await mon.page.click('[data-testid="rotate"]');
  await mon.page
    .waitForFunction(() => document.querySelector(".media")?.dataset.rotation === "90", { timeout: 3000 })
    .then(() => check(true, "rotate the video"))
    .catch(() => check(false, "rotate the video"));
  await shot(mon.page, "04b-monitor-rotated");
  for (const r of ["180", "270", "0"]) {
    await mon.page.click('[data-testid="rotate"]');
    await mon.page.waitForFunction((x) => document.querySelector(".media")?.dataset.rotation === x, { timeout: 3000 }, r);
  }
  await mon.page.click('[data-testid="quality"]');
  await mon.page.waitForSelector('[data-testid="quality-normal"]');
  await shot(mon.page, "04c-monitor-quality-menu");
  await mon.page.keyboard.press("Escape");
  if (!noDirect) {
    await setResolution(720);
    await mon.page
      .waitForFunction(() => document.querySelector(".tile video")?.videoHeight === 720, { timeout: 15_000 })
      .then(() => check(true, "maximum resolution 720p (WebRTC)"))
      .catch(async () => check(false, `maximum resolution 720p (WebRTC): ${await mon.page.$eval(".tile video", (v) => v.videoHeight)}`));
    await setResolution(1080);
  }
  await mon.page.click('[data-testid="more"]');
  await mon.page.waitForSelector('[data-testid="tech-info"]');
  await shot(mon.page, "04d-monitor-more-menu");
  await mon.page.keyboard.press("Escape");
  await cam.page.click('[data-testid="camera-more"]');
  await cam.page.waitForSelector('[data-testid="add-monitor"]');
  await shot(cam.page, "05b-camera-more-menu");
  await cam.page.keyboard.press("Escape");
  // Without input, the controls hide after 5 s (not while the "Turn on the sound" button shows).
  await mon.page.click('[data-testid="unmute"]').catch(() => {});
  await new Promise((r) => setTimeout(r, 5800));
  check(await mon.page.$eval(".stage", (e) => e.classList.contains("idle")), `the controls hide without input (${await mon.page.$eval(".stage", (e) => [e.className, e.dataset.status, document.querySelector(".unmute").hidden, !!document.querySelector(".popup-menu")].join(" "))})`);
  await shot(mon.page, "04e-monitor-idle");
  await mon.page.mouse.move(10, 10);
  await mon.page.mouse.move(20, 20);

  step("push to talk");
  const talk = await mon.page.$('[data-testid="talk"]');
  const box = await talk.boundingBox();
  await mon.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await mon.page.mouse.down();
  await cam.page.waitForSelector(".talk-badge:not([hidden])", { timeout: 10_000 });
  check(true, "camera shows that a parent talks");
  await shot(cam.page, "06-camera-talk");
  await mon.page.mouse.up();
  await cam.page.waitForSelector(".talk-badge[hidden]", { timeout: 10_000 });
  check(true, "talk stops when the button is released");

  step("monitor reload: the pair is remembered");
  const t0 = Date.now();
  await mon.page.reload();
  await waitLive(mon.page);
  check(true, `live again after the reload of the monitor, ${((Date.now() - t0) / 1000).toFixed(1)} s from the reload`);
  const log = await techInfo("08-monitor-tech");
  console.log(log.split("\n").map((l) => `    ${l}`).join("\n"));

  step("camera reload");
  await cam.page.reload();
  await waitLive(mon.page, 40_000);
  check(true, "live again after the reload of the camera");

  step("media relay through the server (?server=1)");
  await mon.page.goto(`${base}/monitor?server=1`);
  await mon.page.waitForSelector('.tile[data-status="live"]', { timeout: 40_000 });
  const relayPath = await mon.page.$eval(".tile .path", (e) => e.textContent);
  check(/server/i.test(relayPath), `path: ${relayPath}`);
  // The canvas must show new frames: compare two images.
  const pixels = () =>
    mon.page.$eval(".relay-canvas", (c) => (c.width > 0 ? c.toDataURL("image/jpeg", 0.5).length + ":" + c.width + "x" + c.height : "empty"));
  const p1 = await pixels();
  await new Promise((r) => setTimeout(r, 1500));
  const p2 = await pixels();
  check(p1 !== "empty" && p1 !== p2, `the relay video plays (${p2.split(":")[1] ?? "?"})`);
  await mon.page.click('[data-testid="unmute"]').catch(() => {});
  await mon.page
    .waitForFunction(() => parseFloat(document.querySelector(".meter-bar")?.style.width ?? "0") > 0, { timeout: 15_000 })
    .then(() => check(true, "the relay sound arrives (sound meter)"))
    .catch(() => check(false, "the relay sound arrives (sound meter)"));
  await shot(mon.page, "07-monitor-server");
  const out = await mon.page.evaluate(() => ({
    playing: !document.querySelector(".sound-out")?.paused,
    title: navigator.mediaSession?.metadata?.title ?? "",
  }));
  check(out.playing && out.title.length > 0, `the sound plays through one audio element, media session "${out.title}"`);
  const talk2 = await mon.page.$('[data-testid="talk"]');
  const box2 = await talk2.boundingBox();
  await mon.page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
  await mon.page.mouse.down();
  await cam.page.waitForSelector(".talk-badge:not([hidden])", { timeout: 10_000 });
  check(true, "push to talk through the server");
  await mon.page.mouse.up();
  await cam.page.waitForFunction(() => /server/.test(document.querySelector('[data-testid="camera-live"]')?.dataset.paths ?? ""), { timeout: 5000 })
    .then(() => check(true, "the camera shows the server path"))
    .catch(() => check(false, "the camera shows the server path"));

  await techInfo("09-monitor-tech-server");

  step("video quality");
  await setQuality("audio");
  await mon.page.waitForFunction(() => !document.querySelector(".tile-status")?.hidden, { timeout: 5000 });
  await new Promise((r) => setTimeout(r, 1000));
  const a1 = await pixels();
  await new Promise((r) => setTimeout(r, 1500));
  check(a1 === (await pixels()), "sound only: no new video frames");
  check(await mon.page.$eval(".tile-status", (e) => e.dataset.kind === "audio"), "sound only: the equalizer shows");
  await shot(mon.page, "10-monitor-audio-only");
  await setQuality("saver");
  await new Promise((r) => setTimeout(r, 2500));
  const s1 = await pixels();
  await new Promise((r) => setTimeout(r, 1500));
  check(s1 !== (await pixels()), `saver: the video plays again (${s1.split(":")[1]})`);
  await setQuality("normal");
  await setResolution(480);
  await mon.page
    .waitForFunction(() => document.querySelector(".relay-canvas")?.height === 480, { timeout: 15_000 })
    .then(() => check(true, "maximum resolution 480p (relay)"))
    .catch(async () => check(false, `maximum resolution 480p (relay): ${await mon.page.$eval(".relay-canvas", (c) => c.height)}`));
  await setResolution(1080);

  step("sound alert");
  const level = await mon.page.$eval(".meter-bar", (e) => e.style.width);
  console.log(`    sound level on the meter: ${level} (-60 dB = 0 %, 0 dB = 100 %)`);
  await mon.page.click('[data-testid="more"]');
  await mon.page.waitForSelector('[data-testid="alert"]');
  await mon.page.click('[data-testid="alert"]');
  await mon.page.waitForSelector('[data-testid="alert-sensitive"]');
  await mon.page.click('[data-testid="alert-sensitive"]');
  await mon.page
    .waitForSelector('[data-testid="sound-alert"]:not([hidden])', { timeout: 20_000 })
    .then(async () => {
      check(true, "the sound of the camera causes an alert");
      await shot(mon.page, "10b-monitor-sound-alert");
      await mon.page.click('[data-testid="sound-alert"]');
    })
    .catch(() => check(false, "the sound of the camera causes an alert"));
  await mon.page.click('[data-testid="more"]');
  await mon.page.waitForSelector('[data-testid="alert"]');
  await mon.page.click('[data-testid="alert"]');
  await mon.page.waitForSelector('[data-testid="alert-off"]');
  await mon.page.click('[data-testid="alert-off"]');

  step("state animations: camera offline, then connecting");
  await cam.page.goto(base);
  await mon.page.waitForSelector('.tile-status[data-kind="offline"]', { timeout: 15_000 });
  check(true, "the monitor shows the offline animation");
  await shot(mon.page, "11-monitor-offline");
  await cam.page.goto(`${base}/camera?standby=3`);
  await mon.page
    .waitForSelector('.tile-status[data-kind="connecting"]', { timeout: 15_000 })
    .then(async () => {
      check(true, "the monitor shows the connecting animation");
      await shot(mon.page, "12-monitor-connecting");
    })
    .catch(() => console.log("  (the connecting state was too short for a screenshot)"));
  await waitLive(mon.page, 40_000);

  step("camera power saving");
  await mon.page.goto(base);
  await cam.page.waitForSelector('[data-testid="standby"]:not([hidden])', { timeout: 20_000 });
  const camOff = await cam.page.$eval(".preview", (v) => v.srcObject === null);
  check(camOff, "no monitor: the camera stops the capture");
  await shot(cam.page, "13-camera-standby");
  const t1 = Date.now();
  await mon.page.goto(`${base}/monitor`);
  await waitLive(mon.page, 40_000);
  check(true, `a monitor connects: the camera starts again, live in ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  check(await cam.page.$eval('[data-testid="standby"]', (e) => e.hidden), "the camera left the power saving mode");

  step("unpair from the monitor");
  await mon.page.click('[data-testid="more"]');
  await mon.page.waitForSelector('[data-testid="unpair"]');
  await mon.page.click('[data-testid="unpair"]');
  await mon.page.waitForSelector(".dialog .row .btn.danger");
  await mon.page.click(".dialog .row .btn.danger");
  await mon.page.waitForSelector(".empty:not([hidden])", { timeout: 10_000 });
  await cam.page.waitForSelector(".qr[data-link]", { timeout: 10_000 });
  check(true, "both devices removed the pair");
} catch (e) {
  failed = true;
  console.log(`FAILED: ${e.message}`);
  await shot(cam.page, "error-camera").catch(() => {});
  await shot(mon.page, "error-monitor").catch(() => {});
} finally {
  await cam.browser.close();
  await mon.browser.close();
}
console.log(failed ? "E2E FAILED" : "E2E OK");
process.exit(failed ? 1 : 0);
