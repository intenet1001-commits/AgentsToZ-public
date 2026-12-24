/**
 * Tests give the sidecar and helpers a scratch HOME but spread `...process.env` around it. A run started from an agent's
 * own shell inherits that agent's home variables (Codex sets CODEX_HOME), so the scratch run used to write the person's
 * real `~/.codex/config.toml` — an MCP launcher path inside a deleted temp HOME (seen 2026-12-13 and 2026-12-14: a
 * `bun run verify` from a Codex shell pointed `agentstoz_use` at a temp `agentstoz-remote-security-env-…` folder).
 * These variables name where each CLI keeps its settings; a test that needs one sets it itself.
 */
export const AGENT_HOME_VARIABLES = ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'HERMES_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'] as const;
for (const name of AGENT_HOME_VARIABLES) delete process.env[name];
