#include "omher_match.h"

#include <string.h>

static const char *const NEW_TERMINAL_LABELS[] = {
  "New terminal",      /* en */
  "새 터미널",          /* ko */
  "新しいターミナル",    /* ja */
  "新建终端",           /* zh */
};

static bool role_is(const OmherNode *node, const char *role) {
  return strcmp(node->role, role) == 0;
}

bool omher_parse_agent(const char *value, OmherAgentKind *agent) {
  if (value == NULL) return false;
  if (strcmp(value, "claude") == 0) { *agent = OMHER_AGENT_CLAUDE; return true; }
  if (strcmp(value, "codex") == 0) { *agent = OMHER_AGENT_CODEX; return true; }
  if (strcmp(value, "omh") == 0) { *agent = OMHER_AGENT_OMH; return true; }
  return false;
}

const char *omher_agent_label(OmherAgentKind agent) {
  if (agent == OMHER_AGENT_OMH) return "oh-my-hermes";
  return agent == OMHER_AGENT_CLAUDE ? "Claude Code" : "Codex";
}

const char *omher_agent_program(OmherAgentKind agent) {
  if (agent == OMHER_AGENT_OMH) return "omh";
  return agent == OMHER_AGENT_CLAUDE ? "claude" : "codex";
}

bool omher_is_new_terminal_label(const char *value) {
  if (value == NULL) return false;
  for (size_t index = 0; index < sizeof(NEW_TERMINAL_LABELS) / sizeof(NEW_TERMINAL_LABELS[0]); index += 1) {
    if (strcmp(value, NEW_TERMINAL_LABELS[index]) == 0) return true;
  }
  return false;
}

bool omher_is_absolute_path(const char *value) {
  if (value == NULL || value[0] != '/' || value[1] == '\0') return false;
  for (const unsigned char *cursor = (const unsigned char *)value; *cursor != '\0'; cursor += 1) {
    if (*cursor < 0x20 || *cursor == 0x7f) return false;
  }
  return strlen(value) < 1024;
}

static size_t trimmed_length(const char *value) {
  size_t length = strlen(value);
  if (length > 1 && value[length - 1] == '/') length -= 1;
  return length;
}

bool omher_path_equal(const char *left, const char *right) {
  if (!omher_is_absolute_path(left) || !omher_is_absolute_path(right)) return false;
  const size_t length = trimmed_length(left);
  return length == trimmed_length(right) && strncmp(left, right, length) == 0;
}

bool omher_is_descendant(const OmherNode *nodes, size_t count, size_t index, size_t ancestor) {
  size_t hops = 0;
  int cursor = index < count ? nodes[index].parent : -1;
  while (cursor >= 0 && (size_t)cursor < count && hops < count) {
    if ((size_t)cursor == ancestor) return true;
    cursor = nodes[cursor].parent;
    hops += 1;
  }
  return false;
}

static int single(int found, size_t matches) {
  return matches == 0 ? OMHER_MATCH_NONE : matches == 1 ? found : OMHER_MATCH_AMBIGUOUS;
}

int omher_find_trigger(const OmherNode *nodes, size_t count) {
  int by_desc = OMHER_MATCH_NONE, by_title = OMHER_MATCH_NONE;
  size_t desc_matches = 0, title_matches = 0;
  for (size_t index = 0; index < count; index += 1) {
    if (!role_is(&nodes[index], "AXPopUpButton") || !nodes[index].enabled) continue;
    if (omher_is_new_terminal_label(nodes[index].desc)) { by_desc = (int)index; desc_matches += 1; }
    else if (omher_is_new_terminal_label(nodes[index].title)) { by_title = (int)index; title_matches += 1; }
  }
  // The sidebar + carries aria-label (description). The empty section's 「New terminal」 row says it in its text
  // (title) only; it counts when no labelled + exists.
  return desc_matches > 0 ? single(by_desc, desc_matches) : single(by_title, title_matches);
}

int omher_find_panel(const OmherNode *nodes, size_t count, int *menu) {
  int panel = OMHER_MATCH_NONE, panel_menu = OMHER_MATCH_NONE;
  size_t panels = 0;
  for (size_t index = 0; index < count; index += 1) {
    if (!role_is(&nodes[index], "AXGroup") || !omher_is_new_terminal_label(nodes[index].desc)) continue;
    int found_menu = OMHER_MATCH_NONE;
    size_t menus = 0;
    for (size_t child = index + 1; child < count; child += 1) {
      if (role_is(&nodes[child], "AXMenu") && omher_is_new_terminal_label(nodes[child].desc)
        && omher_is_descendant(nodes, count, child, index)) {
        found_menu = (int)child;
        menus += 1;
      }
    }
    if (menus != 1) continue;
    panel = (int)index;
    panel_menu = found_menu;
    panels += 1;
  }
  if (panels != 1) return single(panel, panels);
  if (menu != NULL) *menu = panel_menu;
  return panel;
}

static bool in_panel_outside_menu(const OmherNode *nodes, size_t count, size_t index, size_t panel, size_t menu) {
  return omher_is_descendant(nodes, count, index, panel) && index != menu
    && !omher_is_descendant(nodes, count, index, menu);
}

int omher_find_folder_chip(const OmherNode *nodes, size_t count, size_t panel, size_t menu) {
  int found = OMHER_MATCH_NONE;
  size_t matches = 0;
  for (size_t index = 0; index < count; index += 1) {
    if (!role_is(&nodes[index], "AXButton") || !omher_is_absolute_path(nodes[index].desc)
      || !in_panel_outside_menu(nodes, count, index, panel, menu)) continue;
    found = (int)index;
    matches += 1;
  }
  return single(found, matches);
}

int omher_find_folder_item(const OmherNode *nodes, size_t count, size_t panel, size_t menu,
                           const char *target, const char *home) {
  int found = OMHER_MATCH_NONE;
  size_t matches = 0, text_fields = 0;
  bool home_offered = false;
  for (size_t index = 0; index < count; index += 1) {
    if (!in_panel_outside_menu(nodes, count, index, panel, menu)) continue;
    if (role_is(&nodes[index], "AXTextField")) text_fields += 1;
    if (!role_is(&nodes[index], "AXMenuItem") || !omher_is_absolute_path(nodes[index].desc)) continue;
    if (omher_path_equal(nodes[index].desc, home)) home_offered = true;
    if (omher_path_equal(nodes[index].desc, target) && nodes[index].enabled) {
      found = (int)index;
      matches += 1;
    }
  }
  // This Mac's list always ends with the home folder and keeps only the agent filter as a text field. Another
  // device's list starts with "~" and adds its own folder field: pressing there would start a remote terminal.
  if (!home_offered || text_fields != 1) return OMHER_MATCH_NOT_LOCAL;
  return single(found, matches);
}

static bool agent_title(const char *title, const char *label) {
  const size_t length = strlen(label);
  if (strncmp(title, label, length) != 0) return false;
  const char *rest = title + length;
  return *rest == '\0' || *rest == ' ' || strncmp(rest, "as ", 3) == 0;
}

static bool agent_program(const char *path, const char *program) {
  if (!omher_is_absolute_path(path)) return false;
  const char *slash = strrchr(path, '/');
  return slash != NULL && strcmp(slash + 1, program) == 0;
}

int omher_find_agent_item(const OmherNode *nodes, size_t count, size_t menu, OmherAgentKind agent) {
  int found = OMHER_MATCH_NONE;
  size_t matches = 0;
  const char *label = omher_agent_label(agent), *program = omher_agent_program(agent);
  for (size_t index = 0; index < count; index += 1) {
    if (!role_is(&nodes[index], "AXMenuItem") || !omher_is_descendant(nodes, count, index, menu)
      || !agent_title(nodes[index].title, label)) continue;
    if (!nodes[index].enabled || !agent_program(nodes[index].desc, program)) continue;
    found = (int)index;
    matches += 1;
  }
  return single(found, matches);
}
