// Finds the Chrome that Puppeteer downloaded, or uses CHROME_PATH.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = join(homedir(), ".cache/puppeteer/chrome");
  const version = readdirSync(base).sort().at(-1);
  return join(base, version, "chrome-linux64/chrome");
}
