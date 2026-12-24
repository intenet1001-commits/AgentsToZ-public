import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WINDOWS_COMMUNITY_BUILD_NEEDS_SCREEN_PUSH, windowsScreenPushEndpoint } from "../scripts/windowsScreenPushBuild";

const URL = "https://example.supabase.co/functions/v1/screen-push";

test("a Windows community build takes the relay from the flag or the variable, never a default", () => {
  expect(windowsScreenPushEndpoint(["--community-config", "/c.json", "--screen-push-url", URL], true, {})).toBe(URL);
  expect(windowsScreenPushEndpoint(["--community-config", "/c.json"], true, { AGENTSTOZ_SCREEN_PUSH_URL: URL })).toBe(URL);
  expect(() => windowsScreenPushEndpoint(["--community-config", "/c.json"], true, {})).toThrow(WINDOWS_COMMUNITY_BUILD_NEEDS_SCREEN_PUSH);
  expect(windowsScreenPushEndpoint(["--community-config", "/c.json", "--no-screen-push"], true, {})).toBeNull();
});

test("a build without the community takes no relay, even from the shell", () => {
  expect(windowsScreenPushEndpoint([], false, { AGENTSTOZ_SCREEN_PUSH_URL: URL })).toBeNull();
  expect(() => windowsScreenPushEndpoint(["--screen-push-url", URL], false, {})).toThrow();
});

test("conflicting or malformed relays stop the build", () => {
  expect(() => windowsScreenPushEndpoint(["--screen-push-url", "http://x"], true, {})).toThrow();
  expect(() => windowsScreenPushEndpoint(["--screen-push-url", URL, "--no-screen-push"], true, {})).toThrow();
  expect(() => windowsScreenPushEndpoint(["--no-screen-push"], true, { AGENTSTOZ_SCREEN_PUSH_URL: URL })).toThrow();
  expect(() => windowsScreenPushEndpoint(["--screen-push-url", URL], true, { AGENTSTOZ_SCREEN_PUSH_URL: "https://other.example/x" })).toThrow();
  expect(() => windowsScreenPushEndpoint(["--screen-push-url"], true, {})).toThrow();
});

test("build-win.ts wires it next to --community-config and the app reads it at build time only", () => {
  const build = readFileSync(join(import.meta.dir, "..", "build-win.ts"), "utf8");
  expect(build).toContain('windowsScreenPushEndpoint(process.argv.slice(2), communityArgument >= 0, process.env)');
  const host = readFileSync(join(import.meta.dir, "..", "src-tauri", "src", "windows_screen_host.rs"), "utf8");
  expect(host).toContain('option_env!("AGENTSTOZ_SCREEN_PUSH_URL")');
  expect(host).not.toMatch(/env::var\("AGENTSTOZ_SCREEN_PUSH_URL"/);
});
