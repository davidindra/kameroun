// End-to-end test with two separate browsers (two devices) and fake media devices.
// Usage: node e2e/e2e.mjs [base URL], default https://localhost:32055
// Set E2E_LANG=cs to test the Czech user interface, E2E_SHOTS=<folder> to keep screenshots.
// It tests: pairing with the QR link, the video on the monitor, push to talk, the
// reconnection after a reload, and a connection through the TURN relay.
import puppeteer from "puppeteer-core";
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

async function device(name) {
  const browser = await puppeteer.launch({ executablePath: chromePath(), args, acceptInsecureCerts: true });
  const page = await browser.newPage();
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
  // The video must play: the time must advance.
  return page.waitForFunction(
    () => {
      const v = document.querySelector(".tile video");
      return v && v.videoWidth > 0 && v.currentTime > 0.5;
    },
    { timeout: ms },
  );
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
  check(true, `live, ${path}`);
  await mon.page.waitForFunction(() => document.querySelector(".peer .dot.live") === null || true);
  await cam.page.waitForSelector(".peer .dot.live", { timeout: 10_000 });
  check(true, "camera shows the connected monitor");
  const preview = await cam.page.$eval(".preview", (v) => ({ muted: v.muted, audio: v.srcObject?.getAudioTracks().length ?? -1 }));
  check(preview.muted && preview.audio === 0, "the camera preview does not play the microphone (no echo)");
  await shot(mon.page, "04-monitor-live");
  await shot(cam.page, "05-camera-live");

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
  await mon.page.click('.tile [aria-label="Details"], .tile [aria-label="Podrobnosti"]');
  const log = await mon.page.$eval('[data-testid="connection-log"]', (e) => e.textContent);
  console.log(log.split("\n").map((l) => `    ${l}`).join("\n"));
  await mon.page.keyboard.press("Escape");

  step("camera reload");
  await cam.page.reload();
  await waitLive(mon.page, 40_000);
  check(true, "live again after the reload of the camera");

  step("relay through TURN");
  await mon.page.goto(`${base}/monitor?relay=1`);
  await waitLive(mon.page, 40_000);
  await mon.page.waitForFunction(() => /relay|relay/i.test(document.querySelector(".tile .path")?.textContent ?? ""), { timeout: 10_000 }).catch(() => {});
  const relayPath = await mon.page.$eval(".tile .path", (e) => e.textContent);
  check(/relay/i.test(relayPath), `forced relay: ${relayPath}`);

  step("unpair from the monitor");
  await mon.page.click('.tile [aria-label="Details"], .tile [aria-label="Podrobnosti"]');
  await mon.page.waitForSelector(".dialog .btn.danger");
  await mon.page.click(".dialog .btn.danger");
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
