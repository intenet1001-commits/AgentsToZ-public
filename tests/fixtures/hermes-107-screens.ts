/**
 * Real screens of the installed Hermes 1.0.7 classic CLI (`hermes chat -m claude-opus-5-5 --provider anthropic --cli
 * --reasoning high --yolo`, the form every Workroom start with an effort level uses), read in a real 120×36 PTY through
 * this repository's own AiTerminalScreen on 2026-12-21 (~/.hermes/cache/scratch/hermes107/probe107.ts). Hermes 1.0.x's
 * default 「modern」 layout draws its status line BELOW the composer — a top rule (bare; with the session title at its right
 * end once a turn ran; with the live turn status at its left while one runs), `❯ ` (`☤ ❯ ` while a turn runs), a rule, then
 * any completion rows and ` ☤ <model> · ctx -- · …` / ` ☤ <model> · 46.3K/1M · …` — where 0.20.5 drew ` ⚕ <model> │ ctx …`
 * two rows ABOVE it. Only the rows around the composer are kept; session IDs and local paths are replaced by placeholders.
 * The italic flag is the screen's own reading of Hermes's placeholder (SGR 3). STASH_ONE and STASH_MANY are drawn as the
 * screen shows them: its Unicode 6 widths count 「📌」 in the footer as one cell where Hermes counts two, so the cursor and
 * the first draft after a Ctrl+S land one column left of where Hermes put them.
 */
import type {EffortFrame} from '../../src/workroomEffortRuntime';

/** `idle-fresh` */
export const HERMES107_IDLE_FRESH: EffortFrame = {"rows": ["╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯", "◆ 4 project skill(s) found in /fixture/project but not loaded — run `hermes skills", "trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes -w creates an isolated git worktree — perfect for parallel agent workflows.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 1s · ⏲ 0s · ⚠ YOLO · …e-project (main)  / commands · @ files · ! shell"], "cursorRow": 8, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `typed` */
export const HERMES107_TYPED: EffortFrame = {"rows": ["╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯", "◆ 4 project skill(s) found in /fixture/project but not loaded — run `hermes skills", "trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes -w creates an isolated git worktree — perfect for parallel agent workflows.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ hello there", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 2s · ⏲ 0s · ⚠ YOLO · …e-project (main)  / commands · @ files · ! shell"], "cursorRow": 8, "cursorCol": 13, "alternate": false};
/** `cleared` */
export const HERMES107_CLEARED: EffortFrame = {"rows": ["╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯", "◆ 4 project skill(s) found in /fixture/project but not loaded — run `hermes skills", "trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes -w creates an isolated git worktree — perfect for parallel agent workflows.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 3s · ⏲ 0s · ⚠ YOLO · …e-project (main)  / commands · @ files · ! shell"], "cursorRow": 8, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `reasoning-typed` */
export const HERMES107_REASONING_TYPED: EffortFrame = {"rows": ["╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯", "◆ 4 project skill(s) found in /fixture/project but not loaded — run `hermes skills", "trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes -w creates an isolated git worktree — perfect for parallel agent workflows.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ /reasoning low", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 4s · ⏲ 0s · ⚠ YOLO · …e-project (main)  / commands · @ files · ! shell"], "cursorRow": 8, "cursorCol": 16, "alternate": false};
/** `reasoning-done` */
export const HERMES107_REASONING_DONE: EffortFrame = {"rows": ["◆ 4 project skill(s) found in /fixture/project but not loaded — run `hermes skills", "trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes -w creates an isolated git worktree — perfect for parallel agent workflows.", "", "", "⚙️  /reasoning low", "  ✓ Reasoning effort set to 'low' (this session — use --global to persist)", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 4s · ⏲ 0s · ⚠ YOLO · …e-project (main)  / commands · @ files · ! shell"], "cursorRow": 10, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `status` */
export const HERMES107_STATUS: EffortFrame = {"rows": ["", "", "⚙️  /reasoning low", "  ✓ Reasoning effort set to 'low' (this session — use --global to persist)", "", "⚙️  /status", "Hermes CLI Status", "", "Session ID: local-fixture-session", "Path: ~/.hermes", "Model: claude-opus-5-5 (anthropic)", "Reasoning: low (display: on)", "Approvals: off (YOLO bypass active)", "Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 0", "Agent Running: No", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 6s · ⏲ 0s · ⚠ YOLO · …e-project (main)  / commands · @ files · ! shell"], "cursorRow": 18, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `busy` */
export const HERMES107_BUSY: EffortFrame = {"rows": ["Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 0", "Agent Running: No", "", "", "────────────────────────────────────────", "❯ Count from 1 to 40, one number per line, nothing else.", "────────────────────────────────────────", "── ⠦ Working… ──────────────────────────────────────────────────────────────────────────────────────────────────────────", "☤ ❯ type to redirect this turn · Tab queues it for after", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 7s · ⏲ 0s · ⚠ YOLO            enter interrupt · tab queue · ctrl+c stop"], "cursorRow": 10, "cursorCol": 4, "alternate": false, "italicCursorTail": true};
/** `busy-typed` */
export const HERMES107_BUSY_TYPED: EffortFrame = {"rows": ["Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 0", "Agent Running: No", "", "", "────────────────────────────────────────", "❯ Count from 1 to 40, one number per line, nothing else.", "────────────────────────────────────────", "── ⠼ (≋) preparing handoffs... · 0s ────────────────────────────────────────────────────────────────────────────────────", "☤ ❯ later draft", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 8s · ⏱ 0s · ⚠ YOLO            enter interrupt · tab queue · ctrl+c stop"], "cursorRow": 10, "cursorCol": 15, "alternate": false};
/** `busy-stash` */
export const HERMES107_BUSY_STASH: EffortFrame = {"rows": ["Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 0", "Agent Running: No", "", "", "────────────────────────────────────────", "❯ Count from 1 to 40, one number per line, nothing else.", "────────────────────────────────────────", "──⠦⠇ (≋) preparing handoffs... · 1s ────────────────────────────────────────────────────────────────────────────────────", "☤ ❯ type to redirect this turn · Tab queues it for after", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 8s · ⏱ 0s · ⚠ YOLO · 📌 1      enter interrupt · tab queue · ctrl+c stop"], "cursorRow": 10, "cursorCol": 4, "alternate": false, "italicCursorTail": true};
/** `busy-restored` */
export const HERMES107_BUSY_RESTORED: EffortFrame = {"rows": ["Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 0", "Agent Running: No", "", "", "────────────────────────────────────────", "❯ Count from 1 to 40, one number per line, nothing else.", "────────────────────────────────────────", "──⠦⠴ (≋) preparing handoffs... · 2s ─────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "☤ ❯ later draft", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 9s · ⏱ 1s · ⚠ YOLO            enter interrupt · tab queue · ctrl+c stop"], "cursorRow": 10, "cursorCol": 15, "alternate": false};
/** `idle-after-turn` */
export const HERMES107_IDLE_AFTER_TURN: EffortFrame = {"rows": ["35", "36", "37", "38", "39", "40", "────────────────────────────────────────", "", "─ 7.4s · 5:56 AM", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ● live 3m · ◷ 5.2s · ↑ 49 t/s · ⛓ 2 · 1m · ⏲ 6s · ✓ 54s · ⚠ YOLO"], "cursorRow": 10, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `model-typed` */
export const HERMES107_MODEL_TYPED: EffortFrame = {"rows": ["37", "38", "39", "40", "────────────────────────────────────────", "", "─ 7.4s · 5:56 AM", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ /model claude-sonnet-5-5 --provider anthropic --session", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ● live 3m · ◷ 5.2s · ↑ 49 t/s · ⛓ 2 · 2m · ⏲ 6s · ✓ 1m · ⚠ YOLO"], "cursorRow": 8, "cursorCol": 57, "alternate": false};
/** `model-done` */
export const HERMES107_MODEL_DONE: EffortFrame = {"rows": ["39", "40", "────────────────────────────────────────", "", "─ 7.4s · 5:56 AM", "  ✓ Model switched: claude-sonnet-5-5", "    Provider: Anthropic", "    Context: 1,000,000 tokens", "    Max output: 128,000 tokens", "    Capabilities: reasoning, tools, vision, PDF, structured output", "    Prompt caching: enabled", "    (session only — add --global to persist)", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-sonnet-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ○ cold · ◷ 5.2s · ↑ 49 t/s · 2m · ⏲ 6s · ✓ 1m · ⚠ YOLO"], "cursorRow": 13, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `status-after-model` */
export const HERMES107_STATUS_AFTER_MODEL: EffortFrame = {"rows": ["", "⚙️  /status", "Hermes CLI Status", "", "Session ID: local-fixture-session", "Path: ~/.hermes", "Title: Count from 1 to 40", "Model: claude-sonnet-5-5 (anthropic)", "Reasoning: low (display: on)", "Approvals: off (YOLO bypass active)", "Context: 95% left · 46,265 / 1,000,000 tokens used", "Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 46,265", "Agent Running: No", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-sonnet-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ○ cold · ◷ 5.2s · ↑ 49 t/s · 2m · ⏲ 6s · ✓ 2m · ⚠ YOLO"], "cursorRow": 16, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `model-atomic-done` */
export const HERMES107_MODEL_ATOMIC_DONE: EffortFrame = {"rows": ["Created: 2026-12-21 05:56", "Last Activity: 2026-12-21 05:56", "Tokens: 46,265", "Agent Running: No", "  ✓ Model switched: claude-opus-5-5", "    Provider: Anthropic", "    Context: 1,000,000 tokens", "    Max output: 128,000 tokens", "    Capabilities: reasoning, tools, vision, PDF, structured output", "    Prompt caching: enabled", "    Reasoning effort: high", "    (session only — add --global to persist)", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ○ cold · ◷ 5.2s · ↑ 49 t/s · 2m · ⏲ 6s · ✓ 2m · ⚠ YOLO"], "cursorRow": 13, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `compress-typed` */
export const HERMES107_COMPRESS_TYPED: EffortFrame = {"rows": ["    Provider: Anthropic", "    Context: 1,000,000 tokens", "    Max output: 128,000 tokens", "    Capabilities: reasoning, tools, vision, PDF, structured output", "    Prompt caching: enabled", "    Reasoning effort: high", "    (session only — add --global to persist)", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ /compress", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " /compress  Compress conversation context (add 'here [N]' to keep recent N turns; --preview shows what would happen...", " ☤ claude-opus-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ○ cold · ◷ 5.2s · ↑ 49 t/s · 3m · ⏲ 6s · ✓ 2m · ⚠ YOLO"], "cursorRow": 8, "cursorCol": 11, "alternate": false};
/** `compress-done` */
export const HERMES107_COMPRESS_DONE: EffortFrame = {"rows": ["    Capabilities: reasoning, tools, vision, PDF, structured output", "    Prompt caching: enabled", "    Reasoning effort: high", "    (session only — add --global to persist)", "", "⚙️  /compress", "(._.) Not enough conversation to compress (need at least 4 messages).", "─────────────────────────────────────────────────────────────────────────────────────────────────── Count from 1 to 40 ─", "❯ Research this topic and write me a brief", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · ○ cold · ◷ 5.2s · ↑ 49 t/s · 3m · ⏲ 6s · ✓ 2m · ⚠ YOLO"], "cursorRow": 8, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `stash-one` */
export const HERMES107_STASH_ONE: EffortFrame = {"rows": ["trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes status --deep runs the full health sweep across every component; plain hermes status is the quick view.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Ctrl+S to restore: first draft", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 3s · ⏲ 0s · ⚠ YOLO · 📌 1              )  / commands · @ files · ! shell"], "cursorRow": 6, "cursorCol": 1, "alternate": false, "italicCursorTail": true};
/** `stash-many` */
export const HERMES107_STASH_MANY: EffortFrame = {"rows": ["trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes status --deep runs the full health sweep across every component; plain hermes status is the quick view.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯Ctrl+S to browse 2 stashed drafts", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 4s · ⏲ 0s · ⚠ YOLO · 📌 12             )  / commands · @ files · ! shell"], "cursorRow": 6, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `stash-browse` */
export const HERMES107_STASH_BROWSE: EffortFrame = {"rows": ["", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes status --deep runs the full health sweep across every component; plain hermes status is the quick view.", "", "╭─ 📌 Stash (2 items) ──────────────────────────────────────────────── Ctrl+S ─╮", "│ ► [1] just now   second draft                                                │", "│   [2] just now   first draft                                                 │", "╰──────────────────────────────────────────── ↑↓ Enter=restore  D=delete  Esc ─╯", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Ctrl+S to browse 2 stashed drafts", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 5s · ⏲ 0s · ⚠ YOLO · 📌 2 ▲              / commands · @ files · ! shell"], "cursorRow": 10, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `stash-browse-closed` */
export const HERMES107_STASH_BROWSE_CLOSED: EffortFrame = {"rows": ["trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes status --deep runs the full health sweep across every component; plain hermes status is the quick view.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ Ctrl+S to browse 2 stashed drafts", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 6s · ⏲ 0s · ⚠ YOLO · 📌 2                / commands · @ files · ! shell"], "cursorRow": 6, "cursorCol": 2, "alternate": false, "italicCursorTail": true};
/** `status-cmd-typed` */
export const HERMES107_STATUS_CMD_TYPED: EffortFrame = {"rows": ["trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes status --deep runs the full health sweep across every component; plain hermes status is the quick view.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ /status", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 7s · ⏲ 0s · ⚠ YOLO · 📌 2                / commands · @ files · ! shell"], "cursorRow": 6, "cursorCol": 10, "alternate": false};
/** `compress-cmd-typed` */
export const HERMES107_COMPRESS_CMD_TYPED: EffortFrame = {"rows": ["trust` to enable them.", "", "Welcome to OH-MY-HERMES! Type your message or /help for commands.", "✦ Tip: hermes status --deep runs the full health sweep across every component; plain hermes status is the quick view.", "", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", "❯ /compress", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 8s · ⏲ 0s · ⚠ YOLO · 📌 2                / commands · @ files · ! shell"], "cursorRow": 6, "cursorCol": 12, "alternate": false};
/** `approval` */
export const HERMES107_SUGGESTION: EffortFrame = {"rows": ["", "────────────────────────────────────────", "◆ OMH", "I ran echo probe107. It printed probe107 and exited with code 0.", "────────────────────────────────────────", "", "─ 7.9s · ran 1 command · 6:03 AM", "──────────────────────────────────────────────────────────────────────────────────────────── Run echo probe107 command ─", "❯ echo probe108  Tab", "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────", " ☤ claude-opus-5-5 · ~46.2K/1M · [░░░░░░░░░░] ~5% · ◎ 49.9% · ● live 4m · ◷ 2.8s · ↑ 20 t/s · ⛓ 2 · 13s · ⏲ 7s · ✓ 2s"], "cursorRow": 8, "cursorCol": 2, "alternate": false, "italicCursorTail": true};

/**
 * Not seen on this Mac (its approvals are off, so no approval or question was raised): Hermes 1.0.7 draws every modal state
 * as a glyph before the prompt — `⚠ ❯ ` for an approval or a confirm, `? ❯ ` for a question, `🔐 ❯ ` for a password, `🔑 ❯ `
 * for a secret, `⚙ ❯ ` while connecting (hermes_cli/cli_tui_mixin.py `_get_tui_prompt_fragments`) — and leaves the composer
 * blank for an approval (`_tui_placeholder_text`). Built from the real idle screen with only that row changed.
 */
export function hermes107Modal(glyph: '⚠' | '?' | '🔐' | '🔑' | '⚙'): EffortFrame {
  const base = HERMES107_IDLE_AFTER_TURN;
  const rows = [...base.rows];
  rows[base.cursorRow] = `${glyph} ❯`;
  return {rows, cursorRow: base.cursorRow, cursorCol: 4, alternate: false};
}

/**
 * Hermes 1.0.7 running `/compress` (real PTY 2026-12-21, realcheck9): the spinner stands before the prompt and on the top rule
 * — 「⠋ ❯ ⠋ Compressing context...」 under 「── ⠋ Compressing context... ──…── <title> ─」. Those two rows on the real idle screen.
 */
export function hermes107Compressing(): EffortFrame {
  const base = HERMES107_IDLE_AFTER_TURN;
  const rows = [...base.rows];
  const title = /\S.*\S(?= ─$)/.exec(rows[base.cursorRow - 1]!.trimEnd())?.[0] ?? 'title';
  const lead = '── ⠋ Compressing context... ';
  rows[base.cursorRow - 1] = lead + '─'.repeat(Math.max(3, 120 - lead.length - title.length - 3)) + ` ${title} ─`;
  rows[base.cursorRow] = '⠋ ❯ ⠋ Compressing context...';
  return {rows, cursorRow: base.cursorRow, cursorCol: 4, alternate: false, italicCursorTail: true};
}

/**
 * The bytes that draw `frame` on a fresh screen: its rows from the top, the composer's placeholder in italics (SGR 3) as Hermes
 * draws it when the frame says so, and the cursor where the frame has it. For in-process fakes (`terminal.data`) of a PTY at
 * least as wide (120) and as tall as the frame.
 */
export function paintHermes107(frame: EffortFrame): string {
  const rows = frame.rows.map((row, index) => index === frame.cursorRow && frame.italicCursorTail
    ? `${row.slice(0, frame.cursorCol)}\x1b[3m${row.slice(frame.cursorCol)}\x1b[0m` : row);
  return `\x1b[2J\x1b[H${rows.join('\r\n')}\x1b[${frame.cursorRow + 1};${frame.cursorCol + 1}H`;
}

/**
 * A fake Hermes 1.0.7 classic CLI drawn from the real idle screen: what is typed shows in its composer (no italics, cursor
 * after it); Enter on `/reasoning <level>` prints Hermes's own receipt rows above the composer and sets the level, on
 * `/compress` its own reply; anything else is a request, kept with the level it went at. The composer goes back to the hint.
 * `base` is the idle screen it starts from: after a turn (default) or right after launch (HERMES107_IDLE_FRESH), where 1.0.7
 * shows no effort anywhere.
 */
export function hermes107Fake(level = 'high', base: EffortFrame = HERMES107_IDLE_AFTER_TURN) {
  let draft = '', current = level;
  const history: string[] = [], sent: {text: string; level: string}[] = [], commands: string[] = [];
  const top = base.cursorRow - 1;
  const frame = (): EffortFrame => {
    const tail = base.rows.slice(top);
    tail[1] = draft ? `❯ ${draft}` : base.rows[base.cursorRow]!;
    const rows = [...base.rows.slice(0, top), ...history, ...tail].slice(-(base.rows.length + 6));
    const cursorRow = rows.length - tail.length + 1;
    return draft ? {rows, cursorRow, cursorCol: 2 + draft.length, alternate: false} : {rows, cursorRow, cursorCol: 2, alternate: false, italicCursorTail: true};
  };
  const write = (text: string): string => {
    if (text !== '\r') { draft += text; return paintHermes107(frame()); }
    const asked = /^\/reasoning (\w+)$/.exec(draft)?.[1];
    if (asked) {
      current = asked; commands.push(draft);
      history.push('', `⚙️  ${draft}`, `  ✓ Reasoning effort set to '${asked}' (this session — use --global to persist)`);
    } else if (draft.trim() === '/compress') {
      commands.push('/compress');
      history.push('', '⚙️  /compress', '(._.) Not enough conversation to compress (need at least 4 messages).');
    } else if (draft) sent.push({text: draft, level: current});
    draft = '';
    return paintHermes107(frame());
  };
  return {frame, write, sent, commands, get level() { return current; }, get draft() { return draft; }};
}
