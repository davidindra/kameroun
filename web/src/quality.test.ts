import { describe, expect, it } from "vitest";
import { LIMITS, RELAY_MIN_BITRATE, RelayRate, relayTarget } from "./quality";

describe("quality", () => {
  it("keeps 1080p and reduces the frame rate first", () => {
    expect(relayTarget("normal", LIMITS.normal.relayMax)).toMatchObject({ height: 1080, fps: 20 });
    expect(relayTarget("normal", LIMITS.normal.relayMax * 0.4)).toMatchObject({ height: 1080, fps: 10 });
    expect(relayTarget("normal", 320_000)).toMatchObject({ height: 1080, fps: 5 });
    expect(relayTarget("saver", 400_000)).toMatchObject({ height: 1080, fps: 8 });
  });

  it("keeps the maximum resolution of the monitor", () => {
    expect(relayTarget("normal", LIMITS.normal.relayMax, 720).height).toBe(720);
    expect(relayTarget("normal", 200_000, 480).height).toBe(480);
  });

  it("reduces the resolution only at a very low bit rate", () => {
    expect(relayTarget("normal", 200_000).height).toBe(720);
    expect(relayTarget("normal", 130_000).height).toBe(540);
  });

  it("decreases fast and increases slowly", () => {
    const r = new RelayRate("normal");
    const start = r.rate;
    expect(r.update(true, false, 10_000)).toBe(true);
    expect(r.rate).toBeCloseTo(start * 0.7);
    // A second decrease needs a pause, thus one event does not count two times.
    expect(r.update(true, false, 10_500)).toBe(false);
    expect(r.update(false, true, 11_000)).toBe(false);
    expect(r.update(false, true, 12_000)).toBe(false);
    expect(r.update(false, true, 13_000)).toBe(true);
    expect(r.rate).toBeCloseTo(start * 0.7 * 1.15);
  });

  it("stays between the limits", () => {
    const r = new RelayRate("high");
    for (let i = 0; i < 100; i++) r.update(true, false, i * 2000);
    expect(r.rate).toBe(RELAY_MIN_BITRATE);
    for (let i = 0; i < 300; i++) r.update(false, true, 1e6 + i * 1000);
    expect(r.rate).toBe(LIMITS.high.relayMax);
  });
});
