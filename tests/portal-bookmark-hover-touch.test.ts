import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule, type Rule } from "postcss";

// iOS keeps :hover on the last element a finger touched, so a bookmark row where a scroll drag began stayed lit
// (TestFlight 3921 HT-09, screenshot 33). The Tailwind gate covers only `hover:` utilities; the phone's bookmark list is plain
// CSS in src/index.css, so its :hover rules must sit under a hover-capable pointer query themselves.
const HOVER_QUERY = "(hover: hover) and (pointer: fine)";
const root = postcss.parse(readFileSync(join(import.meta.dir, "../src/index.css"), "utf8"));

const gated = (rule: Rule) => {
  for (let node = rule.parent; node; node = node.parent as typeof node) {
    if (node.type === "atrule" && (node as AtRule).name === "media" && (node as AtRule).params === HOVER_QUERY) return true;
  }
  return false;
};

test("no bookmark :hover rule applies to a touch screen", () => {
  const hoverSelectors: string[] = [];
  root.walkRules(rule => {
    for (const selector of rule.selectors) {
      if (!selector.includes(".portal-bm") || !selector.includes(":hover")) continue;
      hoverSelectors.push(selector);
      expect({ selector, gated: gated(rule) }).toEqual({ selector, gated: true });
    }
  });
  // The row's own highlight and its revealed actions are among them (not an empty pass).
  expect(hoverSelectors).toContain(".portal-bm-row:hover");
  expect(hoverSelectors).toContain(".portal-bm-row:hover .portal-bm-actions");
});

test("keyboard focus and a selected row still show the row's actions on every screen", () => {
  const shown: string[] = [];
  root.walkRules(rule => {
    if (gated(rule)) return;
    if (rule.nodes.some(node => node.type === "decl" && node.prop === "opacity" && node.value === "1")) shown.push(...rule.selectors);
  });
  expect(shown).toContain(".portal-bm-row:focus-within .portal-bm-actions");
  expect(shown).toContain(".portal-bm-row[data-selected] .portal-bm-actions");
});
