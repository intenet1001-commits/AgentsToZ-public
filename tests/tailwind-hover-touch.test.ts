import { expect, test } from "bun:test";
import postcss from "postcss";
import tailwind from "tailwindcss";
import config from "../tailwind.config.js";

// iOS keeps :hover on the last element a finger touched, so a plain `hover:` row stays lit after a
// scroll drag (TestFlight 3921 HT-09). Hover utilities must apply only to a pointer that can hover.
test("hover utilities are gated to hover-capable pointers", async () => {
  const result = await postcss([
    tailwind({
      ...config,
      content: [{ raw: '<div class="hover:bg-zinc-800/30 hover:text-zinc-100"></div>', extension: "html" }],
    }),
  ]).process("@tailwind utilities;", { from: undefined });
  const css = result.css;
  expect(css).toContain(".hover\\:bg-zinc-800\\/30:hover");
  expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\)\s*\{\s*\.hover\\:bg-zinc-800\\\/30:hover/);
  // No ungated copy remains for touch screens.
  const outsideMedia = css.replace(/@media \(hover: hover\) and \(pointer: fine\)\s*\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, "");
  expect(outsideMedia).not.toContain(":hover");
});
