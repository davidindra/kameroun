// Renders public/icon.svg to the PNG icons that Android needs for the home screen.
// Usage: node e2e/icons.mjs
import { readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { chromePath } from "./chrome.mjs";

const svg = readFileSync(new URL("../public/icon.svg", import.meta.url), "utf8");
const browser = await puppeteer.launch({ executablePath: chromePath(), args: ["--no-sandbox"] });
const page = await browser.newPage();
for (const size of [192, 512]) {
  await page.setViewport({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}</style>${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}`);
  await page.screenshot({ path: new URL(`../public/icon-${size}.png`, import.meta.url).pathname, omitBackground: true });
}
await browser.close();
