/*
 * Unit checks for omher_match.c, compiled and run by tests/omher-new-terminal-helper.test.ts:
 *   clang -std=c11 -Wall -Wextra -Werror omher_match.c tests/omher_match_test.c -o <tmp> && <tmp>
 * Trees mirror what omher 1.3.6 exposed on the real Mac (docs/plans/handoff-2026-12-21-to-codex-astra.md §6.0.2).
 */
#include "../omher_match.h"

#include <stdio.h>
#include <string.h>

static int failures = 0;
#define CHECK(condition) do { if (!(condition)) { failures += 1; fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #condition); } } while (0)

typedef struct { OmherNode nodes[64]; size_t count; } Tree;

static int add(Tree *tree, int parent, const char *role, const char *desc, const char *title) {
  tree->nodes[tree->count] = (OmherNode){ .parent = parent, .role = role, .desc = desc, .title = title, .enabled = true };
  return (int)tree->count++;
}

#define HOME "/Users/gwanli"
#define TARGET "/Users/gwanli/product_2026/AgentsToZ_byCS"
#define CLAUDE_PATH "/Users/gwanli/.local/bin/claude"
#define CODEX_PATH "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"

typedef struct { int window, trigger, panel, chip, filter, menu, claude, codex, omh, folders[4]; size_t folder_count; } Launcher;

static Launcher launcher(Tree *tree, const char *chip, bool open, bool folders_shown) {
  Launcher l = { .panel = -1, .chip = -1, .menu = -1, .claude = -1, .codex = -1, .omh = -1, .folder_count = 0 };
  memset(tree, 0, sizeof(*tree));
  l.window = add(tree, -1, "AXWindow", "", "omher");
  const int web = add(tree, l.window, "AXWebArea", "", "");
  const int sidebar = add(tree, web, "AXGroup", "", "");
  l.trigger = add(tree, sidebar, "AXPopUpButton", "New terminal", "");
  add(tree, sidebar, "AXButton", "/Users/gwanli/product_2026/other", "other ~/product_2026");  // a sidebar row, not the chip
  if (!open) return l;
  l.panel = add(tree, web, "AXGroup", "New terminal", "");
  add(tree, l.panel, "AXStaticText", "", "New terminal");
  const int bar = add(tree, l.panel, "AXGroup", "", "");
  l.chip = add(tree, bar, "AXButton", chip, "AgentsToZ_byCS ~/product_2026");
  l.filter = add(tree, bar, "AXTextField", "Filter agents or shell…", "");
  if (folders_shown) {
    const int list = add(tree, l.panel, "AXGroup", "", "");
    l.folders[l.folder_count++] = add(tree, list, "AXMenuItem", "/Users/gwanli/product_2026/atz-teams-scratch-4735", "atz-teams-scratch-4735");
    l.folders[l.folder_count++] = add(tree, list, "AXMenuItem", TARGET, "AgentsToZ_byCS ~/product_2026");
    l.folders[l.folder_count++] = add(tree, list, "AXMenuItem", HOME, "gwanli");
    l.folders[l.folder_count++] = add(tree, list, "AXMenuItem", "", "Choose folder…");
  }
  l.menu = add(tree, l.panel, "AXMenu", "New terminal", "");
  add(tree, l.menu, "AXMenuItem", "Open a shell", "Terminal");
  l.claude = add(tree, l.menu, "AXMenuItem", CLAUDE_PATH, "Claude Code");
  l.codex = add(tree, l.menu, "AXMenuItem", CODEX_PATH, "Codex");
  l.omh = add(tree, l.menu, "AXMenuItem", HOME "/.local/bin/omh", "oh-my-hermes");
  add(tree, l.menu, "AXMenuItem", "", "More agents 9");
  return l;
}

static void test_labels_and_paths(void) {
  OmherAgentKind agent;
  CHECK(omher_parse_agent("claude", &agent) && agent == OMHER_AGENT_CLAUDE);
  CHECK(omher_parse_agent("codex", &agent) && agent == OMHER_AGENT_CODEX);
  CHECK(!omher_parse_agent("Codex", &agent) && !omher_parse_agent("gemini", &agent) && !omher_parse_agent(NULL, &agent));
  CHECK(omher_is_new_terminal_label("New terminal") && omher_is_new_terminal_label("새 터미널"));
  CHECK(omher_is_new_terminal_label("新しいターミナル") && omher_is_new_terminal_label("新建终端"));
  CHECK(!omher_is_new_terminal_label("New terminal ") && !omher_is_new_terminal_label("New Terminal"));
  CHECK(omher_path_equal(TARGET, TARGET "/") && omher_path_equal(TARGET "/", TARGET));
  CHECK(!omher_path_equal(TARGET, TARGET "-2") && !omher_path_equal(TARGET, "/Users/gwanli/product_2026"));
  CHECK(!omher_path_equal("~/product_2026/AgentsToZ_byCS", "~/product_2026/AgentsToZ_byCS"));
  CHECK(!omher_is_absolute_path("/") && !omher_is_absolute_path("relative") && !omher_is_absolute_path("/a\nb"));
}

static void test_trigger(void) {
  Tree tree;
  Launcher l = launcher(&tree, TARGET, false, false);
  CHECK(omher_find_trigger(tree.nodes, tree.count) == l.trigger);
  // Two labelled + buttons: which one opens the local launcher is unknown, so refuse.
  add(&tree, l.window, "AXPopUpButton", "New terminal", "");
  CHECK(omher_find_trigger(tree.nodes, tree.count) == OMHER_MATCH_AMBIGUOUS);
  // The empty section's row names itself in its text when there is no labelled +.
  memset(&tree, 0, sizeof(tree));
  const int window = add(&tree, -1, "AXWindow", "", "omher");
  const int start = add(&tree, window, "AXPopUpButton", "Start a terminal with Claude Code, Codex", "새 터미널");
  add(&tree, window, "AXButton", "New terminal", "");  // a plain button (the terminal panel tab) never counts
  CHECK(omher_find_trigger(tree.nodes, tree.count) == start);
  tree.nodes[start].enabled = false;
  CHECK(omher_find_trigger(tree.nodes, tree.count) == OMHER_MATCH_NONE);
}

static void test_panel_and_chip(void) {
  Tree tree;
  Launcher l = launcher(&tree, TARGET, false, false);
  int menu = -1;
  CHECK(omher_find_panel(tree.nodes, tree.count, &menu) == OMHER_MATCH_NONE);
  l = launcher(&tree, TARGET, true, false);
  CHECK(omher_find_panel(tree.nodes, tree.count, &menu) == l.panel && menu == l.menu);
  // The chip is the panel's own path button, not a sidebar row and not an agent row.
  CHECK(omher_find_folder_chip(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu) == l.chip);
  // A chip that does not show an absolute path (still finding home) is not a folder to trust.
  l = launcher(&tree, "Finding your home folder…", true, false);
  CHECK(omher_find_folder_chip(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu) == OMHER_MATCH_NONE);
  l = launcher(&tree, TARGET, true, false);
  add(&tree, l.panel, "AXButton", "/Users/gwanli/elsewhere", "");
  CHECK(omher_find_folder_chip(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu) == OMHER_MATCH_AMBIGUOUS);
}

static void test_folder_item(void) {
  Tree tree;
  Launcher l = launcher(&tree, HOME, true, true);
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, TARGET, HOME) == l.folders[1]);
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, TARGET "/", HOME) == l.folders[1]);
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, HOME, HOME) == l.folders[2]);
  // Not in omher's recent list: never "Choose folder…" (that is a native panel needing keys).
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, "/Users/gwanli/product_2026/new", HOME) == OMHER_MATCH_NONE);
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, "/Users/gwanli/product_2026/AgentsToZ", HOME) == OMHER_MATCH_NONE);
  // The list closed (no home row): not this Mac's list yet.
  l = launcher(&tree, HOME, true, false);
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, TARGET, HOME) == OMHER_MATCH_NOT_LOCAL);
  // Another device's list adds its own folder field: refuse even when a path matches.
  l = launcher(&tree, HOME, true, true);
  add(&tree, l.panel, "AXTextField", "Remote folder", "");
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, TARGET, HOME) == OMHER_MATCH_NOT_LOCAL);
  // Another user's home is not this Mac's list.
  l = launcher(&tree, HOME, true, true);
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, TARGET, "/Users/someone") == OMHER_MATCH_NOT_LOCAL);
  // A disabled row is not pressed.
  l = launcher(&tree, HOME, true, true);
  tree.nodes[l.folders[1]].enabled = false;
  CHECK(omher_find_folder_item(tree.nodes, tree.count, (size_t)l.panel, (size_t)l.menu, TARGET, HOME) == OMHER_MATCH_NONE);
}

static void test_agent_item(void) {
  Tree tree;
  Launcher l = launcher(&tree, TARGET, true, false);
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CLAUDE) == l.claude);
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CODEX) == l.codex);
  OmherAgentKind omh_kind;
  CHECK(omher_parse_agent("omh", &omh_kind) && omh_kind == OMHER_AGENT_OMH);
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_OMH) == l.omh);
  tree.nodes[l.omh].desc = HOME "/.local/bin/hermes";
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_OMH) == OMHER_MATCH_NONE);
  // A signed-in account suffix keeps the row.
  tree.nodes[l.codex].title = "Codex as work@example.com";
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CODEX) == l.codex);
  // Another agent whose name only starts the same, or a path to another program, is not Codex.
  tree.nodes[l.codex].title = "CodexLike";
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CODEX) == OMHER_MATCH_NONE);
  tree.nodes[l.codex].title = "Codex";
  tree.nodes[l.codex].desc = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex-helper";
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CODEX) == OMHER_MATCH_NONE);
  // "Not installed": omher shows a note instead of a path and pressing would copy an install line.
  tree.nodes[l.codex].desc = "Not installed — copy the install command";
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CODEX) == OMHER_MATCH_NONE);
  tree.nodes[l.codex].desc = CODEX_PATH;
  tree.nodes[l.codex].enabled = false;
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CODEX) == OMHER_MATCH_NONE);
  // A Claude row outside the launcher's menu (e.g. the sidebar) is never the one pressed.
  l = launcher(&tree, TARGET, true, false);
  add(&tree, l.window, "AXMenuItem", CLAUDE_PATH, "Claude Code");
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CLAUDE) == l.claude);
  add(&tree, l.menu, "AXMenuItem", "/opt/homebrew/bin/claude", "Claude Code");
  CHECK(omher_find_agent_item(tree.nodes, tree.count, (size_t)l.menu, OMHER_AGENT_CLAUDE) == OMHER_MATCH_AMBIGUOUS);
}

int main(void) {
  test_labels_and_paths();
  test_trigger();
  test_panel_and_chip();
  test_folder_item();
  test_agent_item();
  if (failures != 0) { fprintf(stderr, "%d failure(s)\n", failures); return 1; }
  puts("omher_match: all checks passed");
  return 0;
}
