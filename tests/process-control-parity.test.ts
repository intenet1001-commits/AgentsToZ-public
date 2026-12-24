import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const api = readFileSync(new URL("../api-server.ts", import.meta.url), "utf8");
const rust = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const to = source.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe("process control parity", () => {
  test("normal execution and force restart both run dependency self-healing before spawn", () => {
    const apiExecute = between(api, 'if (url.pathname === "/api/execute-command"', 'if (url.pathname === "/api/stop-command"');
    const apiRestart = between(api, 'if (url.pathname === "/api/force-restart-command"', 'if (url.pathname === "/api/check-port-status"');
    expect(api).toContain("async function ensureDependenciesForLaunch(");
    expect(apiExecute).toContain("await ensureDependenciesForLaunch(isFilePath, folderPath)");
    expect(apiRestart).toContain("await ensureDependenciesForLaunch(isFilePath, folderPath)");

    const rustExecute = between(rust, "fn execute_command(", "fn stop_targets(");
    const rustRestart = between(rust, "fn force_restart_command(", "fn check_port_status(");
    expect(rust).toContain("async fn execute_command(");
    expect(rust).toContain("async fn force_restart_command(");
    const nativeHeal = "tauri::async_runtime::spawn_blocking(move || ensure_dependencies_sync(&target))\n                    .await";
    expect(rustExecute).toContain(nativeHeal);
    expect(rustRestart).toContain(nativeHeal);
    expect(rustExecute.indexOf(nativeHeal)).toBeLessThan(rustExecute.indexOf("let child = spawn_process(SpawnArgs"));
    // A restart repairs its dependencies before touching the tracked server.
    expect(rustRestart.indexOf(nativeHeal)).toBeLessThan(rustRestart.indexOf("mark_managed_process_terminating"));
  });

  test("web, frontend, and native restart share optional-port semantics", () => {
    const apiExecute = between(api, 'if (url.pathname === "/api/execute-command"', 'if (url.pathname === "/api/stop-command"');
    const apiRestart = between(api, 'if (url.pathname === "/api/force-restart-command"', 'if (url.pathname === "/api/check-port-status"');
    expect(api).toContain('from "./src/processPortEnvironment"');
    expect(apiExecute).toContain("...processPortEnvironment(launchPort)");
    expect(apiRestart).toContain("...processPortEnvironment(launchPort)");
    expect(apiRestart).not.toContain("!port || !commandPath");

    expect(app).toContain("forceRestartCommand(portId: string, port: number | undefined");
    expect(app).toContain("API.forceRestartCommand(item.id, item.port, runTarget, item.folderPath)");
    expect(app).not.toContain("API.forceRestartCommand(item.id, item.port ?? 0");

    expect(rust).toContain('include_str!("../../tests/fixtures/spawn-port-env-golden.json")');
    const rustRestart = between(rust, "fn force_restart_command(", "fn check_port_status(");
    expect(rustRestart).toContain("port: Option<u16>");
    expect(rustRestart).toContain("port: normalized_spawn_port(port)");
  });

  test("a raw command whose working folder is gone is refused before the running server is killed", () => {
    const apiExecute = between(api, 'if (url.pathname === "/api/execute-command"', 'if (url.pathname === "/api/stop-command"');
    const apiRestart = between(api, 'if (url.pathname === "/api/force-restart-command"', 'if (url.pathname === "/api/check-port-status"');

    // The check only applies where folderPath is the spawn cwd: POSIX raw commands.
    // A .command launcher with a missing folder still runs, and Windows passes no cwd.
    const helper = between(api, "function missingLaunchWorkingFolder(", "function openLogAppendFd(");
    expect(helper).toContain("if (IS_WIN || isFilePath || typeof folderPath !== 'string' || !folderPath) return null;");
    expect(helper).toContain("statSync(folderPath).isDirectory()");

    const refusal = "code: 'FOLDER_NOT_FOUND'";
    for (const [handler, kill] of [
      [apiExecute, "const existingProc = executableProcesses.get(portId);"],
      [apiRestart, "const proc = executableProcesses.get(portId);"],
    ] as const) {
      expect(handler).toContain("missingLaunchWorkingFolder(isFilePath, folderPath)");
      const refusedAt = handler.indexOf(refusal);
      expect(refusedAt).toBeGreaterThanOrEqual(0);
      expect(handler.slice(refusedAt, refusedAt + 200)).toContain("{ status: 400, headers }");
      const killedAt = handler.indexOf(kill);
      expect(killedAt).toBeGreaterThanOrEqual(0);
      expect(refusedAt).toBeLessThan(killedAt);
      expect(handler.indexOf("killProcessTree(")).toBeGreaterThan(refusedAt);
    }
    // A missing launcher file is also refused before execute-command kills anything.
    expect(apiExecute.indexOf("파일을 찾을 수 없습니다")).toBeLessThan(
      apiExecute.indexOf("const existingProc = executableProcesses.get(portId);"),
    );
    // The .html branch still sits after the kill block, as before.
    expect(apiExecute.indexOf("Opened HTML in browser")).toBeGreaterThan(apiExecute.indexOf("killProcessTree("));
  });

  test("the log fd is closed even when spawn throws", () => {
    const apiExecute = between(api, 'if (url.pathname === "/api/execute-command"', 'if (url.pathname === "/api/stop-command"');
    const apiRestart = between(api, 'if (url.pathname === "/api/force-restart-command"', 'if (url.pathname === "/api/check-port-status"');
    for (const [handler, fd, tracked] of [
      [apiExecute, "logFd", "executableProcesses.set(portId, proc);"],
      [apiRestart, "restartLogFd", "executableProcesses.set(portId, newProc);"],
    ] as const) {
      const launch = between(handler, `= openLogAppendFd(portId);`, tracked);
      // The spawn runs inside the helper, which closes the fd in a finally.
      expect(launch).toContain(`spawnClosingLogFd(${fd}, () => spawn({`);
      // No close left on the fall-through path that a throw would skip.
      expect(launch).not.toContain("closeSync(");
    }
    const helper = between(api, "function spawnClosingLogFd<T>(", "\n}\n");
    const tryAt = helper.indexOf("try {");
    const startAt = helper.indexOf("return start();");
    const finallyAt = helper.indexOf("} finally {");
    const closeAt = helper.indexOf("closeSync(logFd)");
    expect(tryAt).toBeGreaterThanOrEqual(0);
    expect(startAt).toBeGreaterThan(tryAt);
    expect(finallyAt).toBeGreaterThan(startAt);
    expect(closeAt).toBeGreaterThan(finallyAt);
  });

  test.skipIf(process.platform === "win32")("Bun.spawn throws synchronously on a missing cwd (why the guards exist)", () => {
    const missing = join(tmpdir(), `process-parity-missing-${process.pid}-${Date.now()}`);
    expect(existsSync(missing)).toBe(false);
    expect(() => Bun.spawn({ cmd: ["/bin/bash", "-c", "true"], cwd: missing, stdin: "ignore", stdout: "ignore", stderr: "ignore" })).toThrow();
  });

  test("native stop and force restart terminate descendant process trees", () => {
    const rustStop = between(rust, "fn stop_command(", "fn force_restart_command(");
    const rustRestart = between(rust, "fn force_restart_command(", "fn check_port_status(");
    expect(rust).toContain("fn collect_descendant_pids_with");
    expect(rust).toContain("if libc::setsid() == -1");
    expect(rustStop).toContain("terminate_managed_process_group(*pid)");
    expect(rustStop).toContain("terminate_process_tree(*pid)");
    expect(rustRestart).toContain("force_kill_managed_process_group(pid)");
    expect(rustRestart).toContain("force_kill_process_tree(pid)");
  });

  test("web Windows stop checks taskkill tree termination and propagates failures", () => {
    const helper = between(api, "async function killWindowsProcessTree(", "async function killPid(");
    expect(helper).toContain("['taskkill', '/F', '/T', '/PID', pid]");
    expect(helper).toContain("await proc.exited");
    expect(helper).toContain("if (proc.exitCode !== 0)");
    expect(helper).toContain("throw new Error");

    const apiStop = between(api, 'if (url.pathname === "/api/stop-command"', 'if (url.pathname === "/api/force-restart-command"');
    const apiRestart = between(api, 'if (url.pathname === "/api/force-restart-command"', 'if (url.pathname === "/api/check-port-status"');
    const apiExecute = between(api, 'if (url.pathname === "/api/execute-command"', 'if (url.pathname === "/api/stop-command"');
    expect(apiExecute).toContain("console.error(`[Execute] Error killing process:`, e);\n            throw e;");
    expect(apiStop).toContain("throw e;");
    expect(apiRestart).toContain("throw e;");
  });
});
