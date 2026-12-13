import { describe, expect, it } from "vitest";
import { Direction, FrameOpener, FrameSealer, Kind, newMediaKey } from "./media-frames";

describe("media frames", () => {
  it("encrypts and decrypts frames in order", async () => {
    const { key } = await newMediaKey();
    const sealer = new FrameSealer(key, "chan", "sid", Direction.CameraToMonitor);
    const opener = new FrameOpener(key, "chan", "sid", Direction.CameraToMonitor);
    const a = await sealer.seal({ kind: Kind.VideoKey, timestamp: 123, data: new Uint8Array([1, 2, 3]) });
    const b = await sealer.seal({ kind: Kind.Audio, timestamp: 456, data: new Uint8Array([4]) });

    const fa = await opener.open(a);
    expect(fa).toMatchObject({ kind: Kind.VideoKey, timestamp: 123, gap: false });
    expect([...fa!.data]).toEqual([1, 2, 3]);
    expect(await opener.open(b)).toMatchObject({ kind: Kind.Audio, timestamp: 456, gap: false });
  });

  it("refuses a replay, the wrong direction and a different session", async () => {
    const { key } = await newMediaKey();
    const sealer = new FrameSealer(key, "chan", "sid", Direction.CameraToMonitor);
    const frame = await sealer.seal({ kind: Kind.Audio, timestamp: 1, data: new Uint8Array([9]) });

    const opener = new FrameOpener(key, "chan", "sid", Direction.CameraToMonitor);
    expect(await opener.open(frame)).not.toBeNull();
    expect(await opener.open(frame)).toBeNull();
    expect(await new FrameOpener(key, "chan", "sid", Direction.MonitorToCamera).open(frame)).toBeNull();
    expect(await new FrameOpener(key, "chan", "other", Direction.CameraToMonitor).open(frame)).toBeNull();
    const other = await newMediaKey();
    expect(await new FrameOpener(other.key, "chan", "sid", Direction.CameraToMonitor).open(frame)).toBeNull();
  });

  it("reports a gap", async () => {
    const { key } = await newMediaKey();
    const sealer = new FrameSealer(key, "c", "s", Direction.MonitorToCamera);
    const opener = new FrameOpener(key, "c", "s", Direction.MonitorToCamera);
    const f1 = await sealer.seal({ kind: Kind.Audio, timestamp: 1, data: new Uint8Array(1) });
    await sealer.seal({ kind: Kind.Audio, timestamp: 2, data: new Uint8Array(1) });
    const f3 = await sealer.seal({ kind: Kind.Audio, timestamp: 3, data: new Uint8Array(1) });
    expect((await opener.open(f1))!.gap).toBe(false);
    expect((await opener.open(f3))!.gap).toBe(true);
  });
});
