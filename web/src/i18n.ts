/**
 * Translation of the user interface. The code contains the English text. The Czech text is
 * only in locales/cs.json (see CLAUDE.md).
 */
import cs from "./locales/cs.json";

type Dict = { strings: Record<string, string>; plurals: Record<string, string[]> };
const dictionaries: Record<string, Dict> = { cs };

export const languages = ["cs", "en"] as const;
export type Language = (typeof languages)[number];

const STORAGE_KEY = "kameroun-lang";

function detect(): Language {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === "cs" || saved === "en") return saved;
  for (const l of navigator.languages ?? [navigator.language]) {
    const code = l.toLowerCase().slice(0, 2);
    // Slovak speakers understand Czech better than English, in most cases.
    if (code === "cs" || code === "sk") return "cs";
    if (code === "en") return "en";
  }
  return "en";
}

export let lang: Language = detect();

export function setLanguage(l: Language) {
  lang = l;
  localStorage.setItem(STORAGE_KEY, l);
  document.documentElement.lang = l;
}
document.documentElement.lang = lang;

function format(text: string, args: unknown[]): string {
  return text.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));
}

/** Translates an English text. "{0}", "{1}" are replaced by the arguments. */
export function t(text: string, ...args: unknown[]): string {
  const d = dictionaries[lang];
  return format(d?.strings[text] ?? text, args);
}

/**
 * Translates a count. The key is the English "other" form. Czech has three forms:
 * 1, 2 to 4, and 0 or 5 and more.
 */
export function plural(n: number, one: string, other: string): string {
  const forms = dictionaries[lang]?.plurals[other];
  if (forms) {
    const form = n === 1 ? forms[0] : n >= 2 && n <= 4 ? forms[1] : forms[2];
    return format(form, [n]);
  }
  return format(n === 1 ? one : other, [n]);
}
