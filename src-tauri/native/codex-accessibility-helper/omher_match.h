#ifndef AGENTSTOZ_OMHER_MATCH_H
#define AGENTSTOZ_OMHER_MATCH_H

#include <stdbool.h>
#include <stddef.h>

/*
 * Pure matching for `omher-new-terminal` (omher_terminal.c). The AX walk flattens omher's window tree into
 * OmherNode records (parent index, role, AXDescription — or AXHelp when that is empty, where WebKit puts an HTML
 * title= next to visible text — and AXTitle, as NFC UTF-8) and these functions pick the one
 * element each step may press. Nothing here touches Accessibility, so tests feed synthetic trees
 * (omher_match_test.c, driven by tests/omher-new-terminal-helper.test.ts).
 *
 * omher 1.3.6/1.3.7 (WKWebView, apps/omher/src/sessions/SessionsSection.tsx) exposes:
 *   AXPopUpButton  desc "New terminal"                       sidebar + (aria-haspopup="dialog")
 *   AXGroup        desc "New terminal"                       the launcher (role="dialog")
 *     AXButton     desc <absolute folder path>              the folder chip (title={at})
 *     AXMenuItem   desc <absolute folder path>              recent folders + home, after the chip is pressed
 *     AXMenuItem   "Choose folder…"                         NSOpenPanel — never pressed (needs keys)
 *     AXTextField  "Filter agents or shell…"                local mode has exactly one text field
 *     AXMenu       desc "New terminal"
 *       AXMenuItem title "Codex" | "Codex as <account>"   desc <absolute path of the codex executable>
 * The label set covers omher's four languages (en/ko/ja/zh `term.new`).
 */

typedef struct {
  int parent;            /* index of the parent record, -1 for a window */
  const char *role;      /* AXRole, never NULL ("" when missing) */
  const char *desc;      /* AXDescription, else AXHelp; never NULL */
  const char *title;     /* AXTitle, never NULL */
  bool enabled;          /* AXEnabled (true when the attribute is missing) */
} OmherNode;

enum {
  OMHER_MATCH_NONE = -1,
  OMHER_MATCH_AMBIGUOUS = -2,
  OMHER_MATCH_NOT_LOCAL = -3,
};

typedef enum { OMHER_AGENT_CLAUDE = 0, OMHER_AGENT_CODEX = 1, OMHER_AGENT_OMH = 2 } OmherAgentKind;

bool omher_parse_agent(const char *value, OmherAgentKind *agent);
const char *omher_agent_label(OmherAgentKind agent);
const char *omher_agent_program(OmherAgentKind agent);

bool omher_is_new_terminal_label(const char *value);
/* An absolute, control-character-free path. "/" alone is not a folder omher would offer. */
bool omher_is_absolute_path(const char *value);
/* Exact path equality after dropping one trailing slash on either side. Inputs are already NFC. */
bool omher_path_equal(const char *left, const char *right);
bool omher_is_descendant(const OmherNode *nodes, size_t count, size_t index, size_t ancestor);

/* The single sidebar AXPopUpButton labelled "New terminal" (description or title). */
int omher_find_trigger(const OmherNode *nodes, size_t count);
/* The open launcher: an AXGroup labelled "New terminal" holding an AXMenu labelled "New terminal". */
int omher_find_panel(const OmherNode *nodes, size_t count, int *menu);
/* The folder chip: the one AXButton inside the panel (not the agent menu) whose description is an absolute path. */
int omher_find_folder_chip(const OmherNode *nodes, size_t count, size_t panel, size_t menu);
/* The recent-folder item for `target`. NOT_LOCAL when the list is not this Mac's (no home item, or the remote
 * folder field is shown); NONE when the target is not offered. */
int omher_find_folder_item(const OmherNode *nodes, size_t count, size_t panel, size_t menu,
                           const char *target, const char *home);
/* The agent row: title is the label (optionally " as <account>"), description is an absolute path ending in the
 * agent's program name, and it is enabled. A row omher shows as "not installed" has no path and never matches. */
int omher_find_agent_item(const OmherNode *nodes, size_t count, size_t menu, OmherAgentKind agent);

#endif
