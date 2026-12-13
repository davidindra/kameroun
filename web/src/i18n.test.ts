import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import cs from "./locales/cs.json";

/** Finds all texts in t("...") and plural(n, "...", "...") calls in the source files. */
function usedTexts() {
  const dir = join(__dirname);
  const strings = new Set<string>();
  const plurals = new Set<string>();
  const str = String.raw`"((?:[^"\\]|\\.)*)"`;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const src = readFileSync(join(dir, file), "utf8");
    for (const m of src.matchAll(new RegExp(String.raw`\bt\(\s*${str}`, "g"))) strings.add(JSON.parse(`"${m[1]}"`));
    for (const m of src.matchAll(new RegExp(String.raw`\bplural\([^,]+,\s*${str},\s*${str}`, "g"))) plurals.add(JSON.parse(`"${m[2]}"`));
  }
  return { strings, plurals };
}

const placeholders = (s: string) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort();

describe("Czech translation", () => {
  const used = usedTexts();

  it("has a translation for each text", () => {
    expect([...used.strings].filter((s) => !(s in cs.strings))).toEqual([]);
    expect([...used.plurals].filter((s) => !(s in cs.plurals))).toEqual([]);
  });

  it("has no unused translations", () => {
    expect(Object.keys(cs.strings).filter((s) => !used.strings.has(s))).toEqual([]);
    expect(Object.keys(cs.plurals).filter((s) => !used.plurals.has(s))).toEqual([]);
  });

  it("keeps the placeholders", () => {
    for (const [en, tr] of Object.entries(cs.strings)) expect(placeholders(tr), en).toEqual(placeholders(en));
    for (const [en, forms] of Object.entries(cs.plurals)) {
      expect(forms).toHaveLength(3);
      for (const f of forms) expect(placeholders(f), en).toEqual(placeholders(en));
    }
  });
});
