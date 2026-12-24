import {type AiTerminalAgent} from './aiTerminalProtocol';
import {GENERIC_AGENT_CLI_PROMPT_REFUSED, GENERIC_AGENT_CLIS, isGenericAgentCliId} from './genericAgentCli';

/**
 * How each CLI takes an initial prompt on its command line.
 *
 * These are not interchangeable. Measured against the installed CLIs:
 *   codex  : `codex [OPTIONS] [PROMPT]`      positional
 *   claude : `claude [options] [prompt]`     positional
 *   hermes : `hermes chat -q PROMPT`         `--` is rejected: "'--' is not a `hermes` command".
 *                                            `-q` is Hermes's ONE-SHOT mode ("Single query (non-interactive mode)",
 *                                            hermes_cli/_parser.py:354): the classic CLI answers once and exits
 *                                            (cli.py:21404-21654); only its TUI stays open. The Workroom therefore never
 *                                            uses this form: it starts Hermes interactive and types the first request
 *                                            once its composer is ready (aiTerminalService `#typeFirstRequest`, K-1).
 *                                            External terminal launchers still pass it (DESIGN.md K, open gap).
 *   agy    : `agy -i PROMPT`                 `--prompt-interactive`; plain `--print` would
 *                                            answer once and exit instead of continuing.
 *
 * Passing the positional form to hermes/agy is why prompt-carrying launches used to be
 * refused for them: the process would have died on startup instead of opening a session.
 */
export function aiTerminalPromptArgs(agent: AiTerminalAgent, prompt: string): string[] {
  // A generic agent CLI (src/genericAgentCli.ts): only its proven interactive-with-prompt form, never a guessed one.
  if (isGenericAgentCliId(agent)) {
    const form = GENERIC_AGENT_CLIS[agent].promptArgs;
    if (!form) throw new Error(GENERIC_AGENT_CLI_PROMPT_REFUSED);
    return form(prompt);
  }
  switch (agent) {
    case 'hermes':
      // One-shot (`-q`): only external launchers use this; the Workroom types the first request instead (see above).
      return ['chat', '-q', prompt];
    case 'agy':
      return ['-i', prompt];
    case 'codex':
    case 'claude':
      // `--` keeps a prompt that begins with `-` from being read as a flag.
      return ['--', prompt];
  }
}

/** The native four always carry an initial prompt; a generic CLI only with a proven interactive form. */
export function aiTerminalSupportsPrompt(agent: AiTerminalAgent): boolean {
  if (isGenericAgentCliId(agent)) return !!GENERIC_AGENT_CLIS[agent].promptArgs;
  return agent === 'codex' || agent === 'claude' || agent === 'hermes' || agent === 'agy';
}
