/**
 * Technical information about a connection: the path, WebRTC statistics and the counters of
 * the media relay. The dialog updates it each second.
 */
import { t } from "./i18n";
import type { QualityPreset } from "./quality";
import { signaling } from "./signaling";
import { dialog } from "./ui";
import { h } from "./util";

export type Row = [label: string, value: string];
export interface Section {
  title: string;
  rows: Row[];
}

/** Calculates data rates from byte counters between two updates. */
export class Rates {
  private last = new Map<string, { bytes: number; at: number }>();

  rate(key: string, bytes: number, at = performance.now()): string {
    const prev = this.last.get(key);
    this.last.set(key, { bytes, at });
    if (!prev || at <= prev.at) return "…";
    return kbps(((bytes - prev.bytes) * 8) / ((at - prev.at) / 1000));
  }
}

export const kbps = (bitsPerSecond: number) => `${Math.max(0, Math.round(bitsPerSecond / 1000))} kbit/s`;

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

export function age(time: number): string {
  if (!time) return "—";
  const s = (Date.now() - time) / 1000;
  return s < 60 ? t("{0} s ago", s.toFixed(1)) : t("{0} min ago", Math.floor(s / 60));
}

export function duration(since: number): string {
  if (!since) return "—";
  const s = Math.floor((Date.now() - since) / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`;
}

export const yesNo = (v: boolean) => (v ? t("yes") : t("no"));

export function signalingState(): string {
  return signaling.state === "open" ? t("connected") : signaling.state === "connecting" ? t("connecting") : t("disconnected");
}

type Stat = Record<string, unknown> & { id: string; type: string; timestamp: number };

function candidateText(c: Stat | undefined): string {
  if (!c) return "—";
  const address = (c.address || c.ip || "?") as string;
  return `${c.candidateType} ${c.protocol} ${address}:${c.port}${c.networkType ? ` (${c.networkType})` : ""}`;
}

/** Makes the sections for the statistics of a WebRTC connection. */
export async function webrtcSections(pc: RTCPeerConnection, rates: Rates): Promise<Section[]> {
  const report = await pc.getStats();
  const stats = new Map<string, Stat>();
  report.forEach((s: Stat) => stats.set(s.id, s));
  const all = [...stats.values()];

  let pair: Stat | undefined;
  const transport = all.find((s) => s.type === "transport");
  if (transport?.selectedCandidatePairId) pair = stats.get(transport.selectedCandidatePairId as string);
  pair ??= all.find((s) => s.type === "candidate-pair" && s.nominated && s.state === "succeeded");

  const connection: Section = {
    title: "WebRTC",
    rows: [
      [t("Connection state"), pc.connectionState],
      [t("ICE state"), pc.iceConnectionState],
      [t("Local candidate"), candidateText(pair && stats.get(pair.localCandidateId as string))],
      [t("Remote candidate"), candidateText(pair && stats.get(pair.remoteCandidateId as string))],
      [t("Round-trip time"), typeof pair?.currentRoundTripTime === "number" ? `${Math.round(pair.currentRoundTripTime * 1000)} ms` : "—"],
      [
        t("Available bit rate"),
        typeof pair?.availableOutgoingBitrate === "number" ? kbps(pair.availableOutgoingBitrate) : "—",
      ],
      [t("Received / sent"), pair ? `${bytes(Number(pair.bytesReceived ?? 0))} / ${bytes(Number(pair.bytesSent ?? 0))}` : "—"],
    ],
  };

  const media: Section[] = [];
  for (const s of all) {
    if (s.type !== "inbound-rtp" && s.type !== "outbound-rtp") continue;
    const inbound = s.type === "inbound-rtp";
    const counter = Number(inbound ? s.bytesReceived : s.bytesSent) || 0;
    // An unused direction (for example the talk audio before a talk) has no data.
    if (!counter && !inbound) continue;
    const codec = s.codecId ? stats.get(s.codecId as string) : undefined;
    const rows: Row[] = [
      [t("Codec"), codec ? `${String(codec.mimeType).split("/")[1] ?? codec.mimeType}${codec.clockRate ? ` ${codec.clockRate} Hz` : ""}` : "—"],
      [t("Bit rate"), rates.rate(s.id, counter, s.timestamp)],
    ];
    if (s.kind === "video") {
      if (s.frameWidth) rows.push([t("Resolution"), `${s.frameWidth}x${s.frameHeight}`]);
      if (typeof s.framesPerSecond === "number") rows.push([t("Frame rate"), `${s.framesPerSecond} fps`]);
      if (!inbound && s.qualityLimitationReason) rows.push([t("Quality limit"), String(s.qualityLimitationReason)]);
      if (inbound && typeof s.framesDropped === "number") rows.push([t("Dropped frames"), String(s.framesDropped)]);
    }
    if (inbound) {
      if (typeof s.packetsLost === "number") rows.push([t("Lost packets"), `${s.packetsLost} / ${Number(s.packetsReceived ?? 0) + s.packetsLost}`]);
      if (typeof s.jitter === "number") rows.push([t("Jitter"), `${Math.round(s.jitter * 1000)} ms`]);
    }
    const title =
      s.kind === "video" ? (inbound ? t("Video in") : t("Video out")) : inbound ? t("Sound in") : t("Sound out");
    media.push({ title, rows });
  }
  return [connection, ...media];
}

/** Shows the technical information in a dialog that updates each second. */
export function techDialog(title: string, load: (rates: Rates) => Promise<Section[]>, log?: () => string[]) {
  const body = h("div", { class: "tech" });
  const logBox = h("pre", { class: "tech-log", "data-testid": "connection-log" });
  const rates = new Rates();
  let timer: ReturnType<typeof setInterval> | null = null;
  const close = dialog(
    h(
      "div",
      { class: "stack" },
      h("h2", {}, title),
      body,
      log ? h("details", { class: "log", open: true }, h("summary", {}, t("Connection log")), logBox) : null,
    ),
    () => timer && clearInterval(timer),
  );
  const update = async () => {
    let sections: Section[];
    try {
      sections = await load(rates);
    } catch (e) {
      sections = [{ title: t("Error"), rows: [["", String(e)]] }];
    }
    body.replaceChildren(
      ...sections.map((s) =>
        h(
          "section",
          {},
          h("h3", {}, s.title),
          h("dl", {}, ...s.rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
        ),
      ),
    );
    if (log) logBox.textContent = log().join("\n") || "—";
  };
  void update();
  timer = setInterval(() => void update(), 1000);
  return close;
}

export function qualityName(preset: QualityPreset): string {
  return preset === "high" ? t("High") : preset === "normal" ? t("Normal") : preset === "saver" ? t("Saver") : t("Sound only");
}

export function batteryText(b: { level: number; charging: boolean } | undefined): string {
  if (!b) return t("not known");
  return `${Math.round(b.level * 100)} %${b.charging ? `, ${t("charging")}` : ""}`;
}
