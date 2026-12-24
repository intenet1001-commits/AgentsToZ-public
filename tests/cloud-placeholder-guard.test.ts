import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CloudPlaceholderError, isCloudPlaceholder, readFileSync, SF_DATALESS } from "../src/cloudPlaceholderGuard";

// 2026-12-14: an evicted `.agents/hooks.json` under ~/Documents froze the sidecar inside
// detectProjectMemory's readFileSync (st_flags 0x40008060 = dataless|hidden|compressed, 0 blocks).
const placeholder = () => ({ isFile: () => true, size: 1043, blocks: 0 });

test("a dataless file with no blocks is a placeholder", () => {
  expect(isCloudPlaceholder("/x", () => 0x40008060, "darwin", placeholder)).toBe(true);
});

test("a zero-block compressed file without the dataless flag is read normally", () => {
  expect(isCloudPlaceholder("/x", () => 0x8020, "darwin", placeholder)).toBe(false);
});

test("a file with blocks never pays for the flag check", () => {
  let asked = 0;
  const flags = () => { asked++; return SF_DATALESS; };
  expect(isCloudPlaceholder("/x", flags, "darwin", () => ({ isFile: () => true, size: 10, blocks: 8 }))).toBe(false);
  expect(isCloudPlaceholder("/x", flags, "darwin", () => ({ isFile: () => true, size: 0, blocks: 0 }))).toBe(false);
  expect(asked).toBe(0);
});

test("unknown flags, a missing file and other platforms are not refused", () => {
  expect(isCloudPlaceholder("/x", () => null, "darwin", placeholder)).toBe(false);
  expect(isCloudPlaceholder("/x", () => SF_DATALESS, "win32", placeholder)).toBe(false);
  expect(isCloudPlaceholder("/x", () => SF_DATALESS, "darwin", () => { throw new Error("ENOENT"); })).toBe(false);
});

test("the refusal is EDATALESS, never ENOENT, so no caller treats the file as absent", () => {
  const error = new CloudPlaceholderError("/x");
  expect(error.code).toBe("EDATALESS");
  expect(error.message).toContain("/x");
});

test("an ordinary local file reads through the guard unchanged", () => {
  const dir = mkdtempSync(join(tmpdir(), "cloud-guard-"));
  try {
    const file = join(dir, "hooks.json");
    writeFileSync(file, '{"hooks":{}}');
    expect(readFileSync(file, "utf8")).toBe('{"hooks":{}}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("project memory detection reads project files through the guard", async () => {
  const source = await Bun.file(join(import.meta.dir, "..", "project-memory-server.ts")).text();
  expect(source).toContain('import { openSync, readFileSync } from "./src/cloudPlaceholderGuard";');
  const fsImport = source.match(/import \{([^}]*)\} from "node:fs";/)?.[1] ?? "";
  expect(fsImport).not.toMatch(/\breadFileSync\b/);
  expect(fsImport).not.toMatch(/\bopenSync\b/);
});

import { IOPOL_MATERIALIZE_DATALESS_FILES_OFF, IOPOL_SCOPE_THREAD, IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, refuseDatalessReadsOnThisThread } from "../src/datalessReadPolicy";

test("the sidecar thread refuses placeholder reads with thread scope, never process scope", async () => {
  const calls: number[][] = [];
  const result = await refuseDatalessReadsOnThisThread("darwin", async () => (a, b, c) => { calls.push([a, b, c]); return 0; });
  expect(result).toEqual({ applied: true });
  // Process scope (0) would be inherited by Workroom terminals, git and AI CLIs.
  expect(calls).toEqual([[IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, IOPOL_MATERIALIZE_DATALESS_FILES_OFF]]);
  expect([IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, IOPOL_MATERIALIZE_DATALESS_FILES_OFF]).toEqual([3, 1, 1]);
});

test("the policy never throws and says why it was not applied", async () => {
  expect(await refuseDatalessReadsOnThisThread("win32", async () => { throw new Error("not called"); })).toEqual({ applied: false, reason: "not-macos" });
  expect(await refuseDatalessReadsOnThisThread("darwin", async () => null)).toEqual({ applied: false, reason: "unavailable" });
  expect(await refuseDatalessReadsOnThisThread("darwin", async () => () => -1)).toEqual({ applied: false, reason: "errno--1" });
  expect(await refuseDatalessReadsOnThisThread("darwin", async () => () => { throw new Error("ffi"); })).toEqual({ applied: false, reason: "unavailable" });
});

test("the sidecar entry applies the policy before api-server is imported", async () => {
  const entry = await Bun.file(join(import.meta.dir, "..", "api-sidecar-entry.ts")).text();
  const policy = entry.indexOf("refuseDatalessReadsOnThisThread()");
  expect(policy).toBeGreaterThan(-1);
  expect(policy).toBeLessThan(entry.indexOf("await import('./api-server')"));
});

test("on this Mac the real call succeeds", async () => {
  if (process.platform !== "darwin") return;
  expect(await refuseDatalessReadsOnThisThread()).toEqual({ applied: true });
});
