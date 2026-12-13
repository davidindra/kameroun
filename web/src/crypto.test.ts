import { describe, expect, it } from "vitest";
import { derivePair, newEphemeral, newPairingSecret, open, pairingRoom, seal } from "./crypto";

describe("crypto", () => {
  it("gives the same pair keys on both devices", async () => {
    const secret = newPairingSecret();
    const a = await newEphemeral();
    const b = await newEphemeral();
    const pa = await derivePair(a, b.publicKey, secret);
    const pb = await derivePair(b, a.publicKey, secret);

    expect(pa.channel).toBe(pb.channel);
    expect(pa.channel).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(pa.safetyCode).toBe(pb.safetyCode);
    expect(pa.safetyCode.split(" ")).toHaveLength(4);

    const sealed = await seal(pa.key, pa.channel, { k: "hello", sid: "x" });
    expect(await open(pb.key, pb.channel, sealed)).toEqual({ k: "hello", sid: "x" });
  });

  it("gives different keys for a different QR secret", async () => {
    const a = await newEphemeral();
    const b = await newEphemeral();
    const p1 = await derivePair(a, b.publicKey, newPairingSecret());
    const p2 = await derivePair(a, b.publicKey, newPairingSecret());
    expect(p1.channel).not.toBe(p2.channel);
  });

  it("refuses a changed message, a different channel and a different key", async () => {
    const room = await pairingRoom(newPairingSecret());
    const other = await pairingRoom(newPairingSecret());
    const sealed = await seal(room.key, room.room, { k: "join" });

    const changed = sealed.slice(0, -2) + (sealed.endsWith("A") ? "BB" : "AA");
    expect(await open(room.key, room.room, changed)).toBeNull();
    expect(await open(room.key, "another-channel", sealed)).toBeNull();
    expect(await open(other.key, room.room, sealed)).toBeNull();
    expect(await open(room.key, room.room, "garbage")).toBeNull();
  });

  it("gives the same room for the same secret", async () => {
    const secret = newPairingSecret();
    expect((await pairingRoom(secret)).room).toBe((await pairingRoom(secret)).room);
  });
});
