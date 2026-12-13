/**
 * Local storage of the device: the settings and the pairs. IndexedDB can keep CryptoKey
 * objects that are not extractable, thus the pair keys never exist as bytes in the page.
 */
import type { MaxHeight, QualityPreset } from "./quality";
import type { AlertLevel } from "./sound-alert";
import { randomId } from "./util";

export type Role = "camera" | "monitor";

export interface Pair {
  /** The channel on the signaling server. It is also the identifier of the pair. */
  channel: string;
  /** The role of this device in the pair. */
  role: Role;
  peerId: string;
  peerName: string;
  key: CryptoKey;
  safetyCode: string;
  created: number;
  /** Monitor only: the video quality that the monitor asks for (see quality.ts). */
  quality?: QualityPreset;
  /** Monitor only: the maximum resolution that the monitor asks for (1080, 720, 480). */
  maxHeight?: MaxHeight;
  /** Monitor only: the rotation of the video in degrees (0, 90, 180, 270). */
  rotation?: number;
}

export interface Settings {
  deviceId: string;
  cameraName?: string;
  monitorName?: string;
  lastMode?: Role;
  facing?: "user" | "environment";
  /** The deviceId of the selected video input, if the user selected one. */
  videoInput?: string;
  /** Monitor: keep the screen on. */
  keepScreenOn?: boolean;
  /** Monitor: the sensitivity of the sound alert. */
  alertLevel?: AlertLevel;
  /** Monitor: the channel of the camera that the monitor shows. */
  activeCamera?: string;
}

const DB_NAME = "kameroun";
let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore("kv");
      d.createObjectStore("pairs", { keyPath: "channel" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

let settingsCache: Settings | null = null;

export async function getSettings(): Promise<Settings> {
  if (settingsCache) return settingsCache;
  let s = await run<Settings | undefined>("kv", "readonly", (st) => st.get("settings"));
  if (!s) {
    s = { deviceId: randomId(12) };
    await run("kv", "readwrite", (st) => st.put(s, "settings"));
  }
  settingsCache = s;
  return s;
}

export async function updateSettings(change: Partial<Settings>): Promise<Settings> {
  const s = { ...(await getSettings()), ...change };
  await run("kv", "readwrite", (st) => st.put(s, "settings"));
  settingsCache = s;
  return s;
}

const listeners = new Set<() => void>();

/** Calls the function when the list of pairs changes (also in a different tab). */
export function onPairsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("kameroun-pairs") : null;
if (bc) bc.onmessage = () => listeners.forEach((fn) => fn());

function changed() {
  listeners.forEach((fn) => fn());
  bc?.postMessage("changed");
}

export async function listPairs(role?: Role): Promise<Pair[]> {
  const all = await run<Pair[]>("pairs", "readonly", (st) => st.getAll());
  return all.filter((p) => !role || p.role === role).sort((a, b) => a.created - b.created);
}

export async function getPair(channel: string): Promise<Pair | undefined> {
  return run<Pair | undefined>("pairs", "readonly", (st) => st.get(channel));
}

/** Saves a pair. An older pair with the same device in the same role is replaced. */
export async function savePair(pair: Pair): Promise<void> {
  const old = (await listPairs(pair.role)).filter((p) => p.peerId === pair.peerId && p.channel !== pair.channel);
  for (const p of old) await run("pairs", "readwrite", (st) => st.delete(p.channel));
  await run("pairs", "readwrite", (st) => st.put(pair));
  changed();
}

export async function updatePair(channel: string, change: Partial<Pick<Pair, "peerName" | "quality" | "rotation" | "maxHeight">>): Promise<void> {
  const p = await getPair(channel);
  if (!p) return;
  if (change.peerName !== undefined && change.peerName === p.peerName) return;
  await run("pairs", "readwrite", (st) => st.put({ ...p, ...change }));
  changed();
}

export async function deletePair(channel: string): Promise<void> {
  await run("pairs", "readwrite", (st) => st.delete(channel));
  changed();
}
