import { describe, expect, it } from "vitest";
import { rmsDb, SoundDetector, THRESHOLD_DB } from "./sound-alert";

describe("sound alert", () => {
  it("calculates the RMS level", () => {
    expect(rmsDb(new Uint8Array(512).fill(128))).toBe(-60);
    // A full scale square wave is 0 dBFS.
    const square = new Uint8Array(512).map((_, i) => (i % 2 ? 0 : 255));
    expect(rmsDb(square)).toBeGreaterThan(-0.2);
  });

  it("alerts after a loud sound of 1 s, not after a short sound", () => {
    const d = new SoundDetector();
    const loud = THRESHOLD_DB.normal + 5;
    let t = 0;
    // A short sound (0.5 s) does not alert.
    for (let i = 0; i < 5; i++) expect(d.push(loud, "normal", false, (t += 100))).toBe(false);
    for (let i = 0; i < 20; i++) expect(d.push(-60, "normal", false, (t += 100))).toBe(false);
    // A long sound alerts once.
    const results = Array.from({ length: 15 }, () => d.push(loud, "normal", false, (t += 100)));
    expect(results.filter(Boolean)).toHaveLength(1);
    // Cooldown: no second alert at once.
    for (let i = 0; i < 30; i++) expect(d.push(loud, "normal", false, (t += 100))).toBe(false);
    // After the cooldown, an alert again.
    t += 30_000;
    expect(Array.from({ length: 15 }, () => d.push(loud, "normal", false, (t += 100))).some(Boolean)).toBe(true);
  });

  it("ignores the sound while the parent talks, and when the alert is off", () => {
    const d = new SoundDetector();
    let t = 0;
    for (let i = 0; i < 40; i++) expect(d.push(0, "normal", true, (t += 100))).toBe(false);
    for (let i = 0; i < 40; i++) expect(d.push(0, "off", false, (t += 100))).toBe(false);
  });

  it("uses the selected level", () => {
    const d = new SoundDetector();
    let t = 0;
    const quiet = THRESHOLD_DB.sensitive + 2;
    expect(Array.from({ length: 20 }, () => d.push(quiet, "loud", false, (t += 100))).some(Boolean)).toBe(false);
    expect(Array.from({ length: 20 }, () => d.push(quiet, "sensitive", false, (t += 100))).some(Boolean)).toBe(true);
  });
});
