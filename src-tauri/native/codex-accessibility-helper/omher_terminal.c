/*
 * `omher-new-terminal --app <omher.app> --folder <absolute path> --agent claude|codex|omh`
 *
 * Makes one new omher terminal for a folder and agent by pressing omher's own New terminal launcher through
 * Accessibility — AXPress only. It never posts a key or pointer event: an earlier probe's ⌘V/Return landed in the
 * terminal input omher had focused, and that is the hazard this command exists to avoid. Every step re-reads the
 * tree and presses only the single element omher_match.c picks; anything unexpected refuses before the agent row is
 * pressed. The caller (src/omherNewTerminal.ts) confirms the result through `omher ls --json`, never from this output.
 *
 * Prints exactly one JSON line:
 *   {"result":"pressed"}                         the agent row was pressed and the launcher closed (exit 0)
 *   {"refused":"<reason>","panelLeftOpen":b}     nothing was created (exit 2)
 *   {"uncertain":"<reason>"}                     the agent row was pressed but its effect is unknown (exit 6)
 */
#include "omher_terminal.h"
#include "omher_match.h"

#include <ApplicationServices/ApplicationServices.h>
#include <CoreFoundation/CoreFoundation.h>
#include <libproc.h>
#include <limits.h>
#include <math.h>
#include <pwd.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define OMHER_BUNDLE_ID "dev.ohmyhermes.omher"
#define OMHER_MAX_NODES 12000
#define OMHER_MAX_DEPTH 96
#define OMHER_STEP_MS 3000
#define OMHER_POLL_MS 150
/* Same rule as Hands (ComputerUseEngine.humanIdleSeconds 1.5 s), rounded up: a person who touched the keyboard or
 * mouse within the last 2 s is still using the Mac. */
#define OMHER_IDLE_SECONDS 2.0
#define OMHER_IDLE_WAIT_MS 6000
#define OMHER_FRONT_WAIT_MS 5000
/* The host kills the helper at 25 s. Stop before the agent row once 18 s are gone, so a kill lands on a run that
 * pressed nothing that makes a terminal. */
#define OMHER_RUN_BUDGET_MS 18000

typedef struct {
  OmherNode *nodes;
  AXUIElementRef *elements;
  size_t count;
  size_t capacity;
  bool limit_exceeded;
  bool modal;
} OmherTree;

typedef struct {
  pid_t pid;
  AXUIElementRef app;
  char target[PATH_MAX];
  char home[PATH_MAX];
  OmherAgentKind agent;
  bool opened;
  long long started_ms;
} OmherRun;

static void emit_line(const char *kind, const char *reason, int panel_left_open) {
  if (panel_left_open < 0) printf("{\"%s\":\"%s\"}\n", kind, reason);
  else printf("{\"%s\":\"%s\",\"panelLeftOpen\":%s}\n", kind, reason, panel_left_open ? "true" : "false");
  fflush(stdout);
}

static void sleep_ms(int milliseconds) { usleep((useconds_t)milliseconds * 1000); }

/* Walking a busy tree can take longer than the pause between walks, so every limit is wall time. */
static long long now_ms(void) {
  struct timespec value;
  clock_gettime(CLOCK_MONOTONIC, &value);
  return (long long)value.tv_sec * 1000 + value.tv_nsec / 1000000;
}

/* NFC UTF-8 copy of a CFString; "" for anything else. omher keeps a Korean folder name in either spelling. */
static char *nfc_copy(CFTypeRef value) {
  if (value == NULL || CFGetTypeID(value) != CFStringGetTypeID()) return strdup("");
  CFMutableStringRef mutable = CFStringCreateMutableCopy(kCFAllocatorDefault, 0, (CFStringRef)value);
  if (mutable == NULL) return strdup("");
  CFStringNormalize(mutable, kCFStringNormalizationFormC);
  const CFIndex size = CFStringGetMaximumSizeForEncoding(CFStringGetLength(mutable), kCFStringEncodingUTF8) + 1;
  char *buffer = size > 0 && size < 64 * 1024 ? malloc((size_t)size) : NULL;
  if (buffer == NULL || !CFStringGetCString(mutable, buffer, size, kCFStringEncodingUTF8)) {
    free(buffer);
    CFRelease(mutable);
    return strdup("");
  }
  CFRelease(mutable);
  return buffer;
}

static bool nfc_path(const char *raw, char *out, size_t capacity) {
  CFStringRef value = CFStringCreateWithCString(kCFAllocatorDefault, raw, kCFStringEncodingUTF8);
  if (value == NULL) return false;
  char *normalized = nfc_copy(value);
  CFRelease(value);
  const bool ok = normalized != NULL && strlen(normalized) < capacity && omher_is_absolute_path(normalized);
  if (ok) strcpy(out, normalized);
  free(normalized);
  return ok;
}

static void tree_free(OmherTree *tree) {
  for (size_t index = 0; index < tree->count; index += 1) {
    free((void *)tree->nodes[index].role);
    free((void *)tree->nodes[index].desc);
    free((void *)tree->nodes[index].title);
    if (tree->elements[index] != NULL) CFRelease(tree->elements[index]);
  }
  free(tree->nodes);
  free(tree->elements);
  memset(tree, 0, sizeof(*tree));
}

static bool tree_push(OmherTree *tree, AXUIElementRef element, int parent, CFTypeRef role, CFTypeRef desc,
                      CFTypeRef title, bool enabled) {
  if (tree->count == tree->capacity) {
    const size_t next = tree->capacity == 0 ? 512 : tree->capacity * 2;
    OmherNode *nodes = realloc(tree->nodes, next * sizeof(OmherNode));
    if (nodes == NULL) return false;
    tree->nodes = nodes;
    AXUIElementRef *elements = realloc(tree->elements, next * sizeof(AXUIElementRef));
    if (elements == NULL) return false;
    tree->elements = elements;
    tree->capacity = next;
  }
  tree->nodes[tree->count] = (OmherNode){ .parent = parent, .role = nfc_copy(role), .desc = nfc_copy(desc),
                                          .title = nfc_copy(title), .enabled = enabled };
  tree->elements[tree->count] = (AXUIElementRef)CFRetain(element);
  tree->count += 1;
  return true;
}

static CFTypeRef attribute_or_null(CFArrayRef values, CFIndex index) {
  if (values == NULL || index >= CFArrayGetCount(values)) return NULL;
  CFTypeRef value = CFArrayGetValueAtIndex(values, index);
  // A missing attribute comes back as an AXValue carrying the AX error.
  if (value == NULL || (CFGetTypeID(value) == AXValueGetTypeID() && AXValueGetType((AXValueRef)value) == kAXValueAXErrorType)) {
    return NULL;
  }
  return value;
}

static void walk(OmherTree *tree, AXUIElementRef element, int parent, size_t depth) {
  if (tree->limit_exceeded) return;
  if (tree->count >= OMHER_MAX_NODES || depth > OMHER_MAX_DEPTH) { tree->limit_exceeded = true; return; }
  static CFArrayRef attributes = NULL;
  if (attributes == NULL) {
    const void *names[] = { kAXRoleAttribute, kAXDescriptionAttribute, kAXTitleAttribute, kAXEnabledAttribute,
                            kAXChildrenAttribute, kAXHelpAttribute };
    attributes = CFArrayCreate(kCFAllocatorDefault, names, 6, &kCFTypeArrayCallBacks);
    if (attributes == NULL) { tree->limit_exceeded = true; return; }
  }
  CFArrayRef values = NULL;
  if (AXUIElementCopyMultipleAttributeValues(element, attributes, 0, &values) != kAXErrorSuccess || values == NULL) return;
  CFTypeRef enabled = attribute_or_null(values, 3);
  const bool is_enabled = enabled == NULL || CFGetTypeID(enabled) != CFBooleanGetTypeID() || CFBooleanGetValue(enabled);
  // WebKit exposes an HTML title= as AXHelp, not AXDescription, when the element also has visible text: omher 1.3.6's
  // folder chip, recent-folder rows and agent rows carry their absolute path there (real Mac, 4935, 2026-12-22 —
  // reading AXDescription alone found no chip and refused every run). An empty description falls back to help.
  CFTypeRef description = attribute_or_null(values, 1);
  if (description == NULL || CFGetTypeID(description) != CFStringGetTypeID() || CFStringGetLength(description) == 0) {
    description = attribute_or_null(values, 5);
  }
  if (!tree_push(tree, element, parent, attribute_or_null(values, 0), description,
                 attribute_or_null(values, 2), is_enabled)) {
    tree->limit_exceeded = true;
    CFRelease(values);
    return;
  }
  const int self = (int)tree->count - 1;
  CFTypeRef role = attribute_or_null(values, 0);
  if (role != NULL && CFGetTypeID(role) == CFStringGetTypeID() && CFEqual(role, kAXSheetRole)) tree->modal = true;
  CFTypeRef children = attribute_or_null(values, 4);
  if (children != NULL && CFGetTypeID(children) == CFArrayGetTypeID()) {
    const CFIndex count = CFArrayGetCount(children);
    for (CFIndex index = 0; index < count && !tree->limit_exceeded; index += 1) {
      AXUIElementRef child = (AXUIElementRef)CFArrayGetValueAtIndex(children, index);
      if (child != NULL && CFGetTypeID(child) == AXUIElementGetTypeID()) walk(tree, child, self, depth + 1);
    }
  }
  CFRelease(values);
}

static bool boolean_attribute(AXUIElementRef element, CFStringRef name) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess || value == NULL) return false;
  const bool result = CFGetTypeID(value) == CFBooleanGetTypeID() && CFBooleanGetValue(value);
  CFRelease(value);
  return result;
}

static bool tree_collect(OmherRun *run, OmherTree *tree) {
  memset(tree, 0, sizeof(*tree));
  CFTypeRef windows = NULL;
  if (AXUIElementCopyAttributeValue(run->app, kAXWindowsAttribute, &windows) != kAXErrorSuccess || windows == NULL) {
    return false;
  }
  bool ok = CFGetTypeID(windows) == CFArrayGetTypeID() && CFArrayGetCount(windows) > 0;
  if (ok) {
    const CFIndex count = CFArrayGetCount(windows);
    for (CFIndex index = 0; index < count && !tree->limit_exceeded; index += 1) {
      AXUIElementRef window = (AXUIElementRef)CFArrayGetValueAtIndex(windows, index);
      if (window == NULL || CFGetTypeID(window) != AXUIElementGetTypeID()) continue;
      if (boolean_attribute(window, kAXModalAttribute)) tree->modal = true;
      walk(tree, window, -1, 0);
    }
  }
  CFRelease(windows);
  return ok && !tree->limit_exceeded;
}

static bool person_idle(void) {
  const double idle = CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
  if (!isfinite(idle) || idle < OMHER_IDLE_SECONDS) return false;
  if (CGEventSourceButtonState(kCGEventSourceStateHIDSystemState, kCGMouseButtonLeft)
    || CGEventSourceButtonState(kCGEventSourceStateHIDSystemState, kCGMouseButtonRight)
    || CGEventSourceButtonState(kCGEventSourceStateHIDSystemState, kCGMouseButtonCenter)) return false;
  const CGEventFlags held = CGEventSourceFlagsState(kCGEventSourceStateHIDSystemState)
    & (kCGEventFlagMaskShift | kCGEventFlagMaskControl | kCGEventFlagMaskAlternate | kCGEventFlagMaskCommand);
  return held == 0;
}

static bool screen_in_use(void) {
  CFDictionaryRef session = CGSessionCopyCurrentDictionary();
  if (session == NULL) return false;
  CFTypeRef on_console = CFDictionaryGetValue(session, kCGSessionOnConsoleKey);
  CFTypeRef locked = CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked"));
  const bool usable = on_console != NULL && CFGetTypeID(on_console) == CFBooleanGetTypeID()
    && CFBooleanGetValue(on_console)
    && !(locked != NULL && CFGetTypeID(locked) == CFBooleanGetTypeID() && CFBooleanGetValue(locked));
  CFRelease(session);
  return usable;
}

static bool omher_bundle_verified(const char *app_path, char *executable, size_t capacity) {
  char real[PATH_MAX];
  if (realpath(app_path, real) == NULL) return false;
  const size_t length = strlen(real);
  if (length < 10 || strcmp(real + length - 10, "/omher.app") != 0) return false;
  CFURLRef url = CFURLCreateFromFileSystemRepresentation(kCFAllocatorDefault, (const UInt8 *)real,
                                                         (CFIndex)length, true);
  if (url == NULL) return false;
  CFBundleRef bundle = CFBundleCreate(kCFAllocatorDefault, url);
  CFRelease(url);
  if (bundle == NULL) return false;
  CFStringRef identifier = CFBundleGetIdentifier(bundle);
  const bool matches = identifier != NULL && CFEqual(identifier, CFSTR(OMHER_BUNDLE_ID));
  CFRelease(bundle);
  if (!matches) return false;
  char candidate[PATH_MAX];
  if (snprintf(candidate, sizeof(candidate), "%s/Contents/MacOS/omher", real) >= (int)sizeof(candidate)) return false;
  if (realpath(candidate, executable) == NULL || strlen(executable) >= capacity) return false;
  return true;
}

/* The one running process of exactly that executable, owned by this user. */
static int find_omher_pid(const char *executable, pid_t *pid) {
  const int capacity = proc_listallpids(NULL, 0);
  if (capacity <= 0) return -1;
  pid_t *pids = calloc((size_t)capacity + 64, sizeof(pid_t));
  if (pids == NULL) return -1;
  const int count = proc_listallpids(pids, (int)(((size_t)capacity + 64) * sizeof(pid_t)));
  int matches = 0;
  for (int index = 0; index < count; index += 1) {
    char path[PROC_PIDPATHINFO_MAXSIZE] = {0};
    if (pids[index] <= 1 || proc_pidpath(pids[index], path, sizeof(path)) <= 0) continue;
    if (strcmp(path, executable) != 0 || kill(pids[index], 0) != 0) continue;
    *pid = pids[index];
    matches += 1;
  }
  free(pids);
  return matches;
}

static bool wait_until(OmherRun *run, bool (*ready)(OmherRun *), int limit_ms) {
  const long long deadline = now_ms() + limit_ms;
  for (;;) {
    if (ready(run)) return true;
    if (now_ms() >= deadline) return false;
    sleep_ms(OMHER_POLL_MS);
  }
}

static bool frontmost(OmherRun *run) { return boolean_attribute(run->app, kAXFrontmostAttribute); }
static bool idle_ready(OmherRun *run) { (void)run; return person_idle(); }

static bool press(AXUIElementRef element) {
  return AXUIElementPerformAction(element, kAXPressAction) == kAXErrorSuccess;
}

/* The launcher's state in one snapshot. */
typedef struct {
  OmherTree tree;
  bool readable;
  int panel;
  int menu;
  int chip;
} OmherSnapshot;

static void snapshot_free(OmherSnapshot *snapshot) { tree_free(&snapshot->tree); }

static void snapshot_take(OmherRun *run, OmherSnapshot *snapshot) {
  snapshot->readable = tree_collect(run, &snapshot->tree);
  snapshot->menu = OMHER_MATCH_NONE;
  snapshot->panel = snapshot->readable
    ? omher_find_panel(snapshot->tree.nodes, snapshot->tree.count, &snapshot->menu) : OMHER_MATCH_NONE;
  snapshot->chip = snapshot->panel >= 0
    ? omher_find_folder_chip(snapshot->tree.nodes, snapshot->tree.count, (size_t)snapshot->panel, (size_t)snapshot->menu)
    : OMHER_MATCH_NONE;
}

static bool chip_is_target(OmherRun *run, const OmherSnapshot *snapshot) {
  return snapshot->chip >= 0 && omher_path_equal(snapshot->tree.nodes[snapshot->chip].desc, run->target);
}

/* Poll fresh snapshots until `accept` says the launcher reached the expected state; the last one stays in `out`. */
static bool wait_snapshot(OmherRun *run, OmherSnapshot *out, bool (*accept)(OmherRun *, const OmherSnapshot *),
                          int limit_ms) {
  const long long deadline = now_ms() + limit_ms;
  for (;;) {
    snapshot_take(run, out);
    if (out->readable && !out->tree.modal && accept(run, out)) return true;
    if (now_ms() >= deadline) return false;
    snapshot_free(out);
    sleep_ms(OMHER_POLL_MS);
  }
}

static bool panel_with_chip(OmherRun *run, const OmherSnapshot *snapshot) {
  (void)run;
  return snapshot->panel >= 0 && snapshot->chip >= 0;
}
static bool panel_gone(OmherRun *run, const OmherSnapshot *snapshot) {
  (void)run;
  return snapshot->panel == OMHER_MATCH_NONE;
}
static bool folder_list_shown(OmherRun *run, const OmherSnapshot *snapshot) {
  if (snapshot->panel < 0) return false;
  const int item = omher_find_folder_item(snapshot->tree.nodes, snapshot->tree.count, (size_t)snapshot->panel,
                                          (size_t)snapshot->menu, run->target, run->home);
  return item != OMHER_MATCH_NOT_LOCAL;
}
static bool chip_on_target(OmherRun *run, const OmherSnapshot *snapshot) {
  return snapshot->panel >= 0 && chip_is_target(run, snapshot)
    && omher_find_folder_item(snapshot->tree.nodes, snapshot->tree.count, (size_t)snapshot->panel,
                              (size_t)snapshot->menu, run->target, run->home) == OMHER_MATCH_NOT_LOCAL;
}

/* Undo what this run opened, with the same press the person would use (the + toggles the launcher). Only while
 * nobody is using the Mac: a person already working in the launcher keeps it. */
static bool close_launcher(OmherRun *run) {
  if (!run->opened) return true;
  OmherSnapshot snapshot;
  snapshot_take(run, &snapshot);
  if (snapshot.readable && snapshot.panel == OMHER_MATCH_NONE) { snapshot_free(&snapshot); return true; }
  const int trigger = snapshot.readable ? omher_find_trigger(snapshot.tree.nodes, snapshot.tree.count) : OMHER_MATCH_NONE;
  const bool pressed = trigger >= 0 && !snapshot.tree.modal && person_idle() && press(snapshot.tree.elements[trigger]);
  snapshot_free(&snapshot);
  if (!pressed) return false;
  OmherSnapshot after;
  const bool closed = wait_snapshot(run, &after, panel_gone, 1500);
  snapshot_free(&after);
  return closed;
}

static int refuse(OmherRun *run, const char *reason) {
  const bool closed = close_launcher(run);
  emit_line("refused", reason, closed ? 0 : 1);
  return 2;
}

static bool trigger_or_panel(OmherRun *run, const OmherSnapshot *snapshot) {
  (void)run;
  return snapshot->panel != OMHER_MATCH_NONE || omher_find_trigger(snapshot->tree.nodes, snapshot->tree.count) >= 0;
}
static bool agent_ready(OmherRun *run, const OmherSnapshot *snapshot) {
  return snapshot->panel >= 0 && chip_is_target(run, snapshot)
    && omher_find_agent_item(snapshot->tree.nodes, snapshot->tree.count, (size_t)snapshot->menu, run->agent) >= 0;
}

static int run_steps(OmherRun *run) {
  OmherSnapshot snapshot;
  // An omher that was just started draws its window and sidebar a moment after it comes to the front.
  (void)wait_snapshot(run, &snapshot, trigger_or_panel, OMHER_STEP_MS);
  if (!snapshot.readable) { snapshot_free(&snapshot); return refuse(run, "ui-not-found"); }
  if (snapshot.tree.modal) { snapshot_free(&snapshot); return refuse(run, "modal-open"); }
  // A launcher the person already opened is theirs: do not take it over or close it.
  if (snapshot.panel != OMHER_MATCH_NONE) { snapshot_free(&snapshot); return refuse(run, "panel-already-open"); }
  const int trigger = omher_find_trigger(snapshot.tree.nodes, snapshot.tree.count);
  if (trigger < 0) { snapshot_free(&snapshot); return refuse(run, "ui-not-found"); }
  if (!person_idle()) { snapshot_free(&snapshot); return refuse(run, "person-active"); }
  run->opened = true;  // Even a failed press may have opened it; closing checks what is really there.
  const bool opened = press(snapshot.tree.elements[trigger]);
  snapshot_free(&snapshot);
  if (!opened) return refuse(run, "press-failed");

  // ① The launcher with its folder chip.
  if (!wait_snapshot(run, &snapshot, panel_with_chip, OMHER_STEP_MS)) {
    const bool modal = snapshot.readable && snapshot.tree.modal;
    snapshot_free(&snapshot);
    return refuse(run, modal ? "modal-open" : "panel-not-opened");
  }

  // ② ③ The folder: already the target, or picked from omher's own recent list.
  if (!chip_is_target(run, &snapshot)) {
    if (!person_idle()) { snapshot_free(&snapshot); return refuse(run, "person-active"); }
    const bool chip_pressed = press(snapshot.tree.elements[snapshot.chip]);
    snapshot_free(&snapshot);
    if (!chip_pressed) return refuse(run, "press-failed");
    if (!wait_snapshot(run, &snapshot, folder_list_shown, OMHER_STEP_MS)) {
      snapshot_free(&snapshot);
      return refuse(run, "folder-not-local");
    }
    const int item = omher_find_folder_item(snapshot.tree.nodes, snapshot.tree.count, (size_t)snapshot.panel,
                                            (size_t)snapshot.menu, run->target, run->home);
    if (item < 0) {
      snapshot_free(&snapshot);
      return refuse(run, item == OMHER_MATCH_NONE ? "folder-not-recent" : "folder-ambiguous");
    }
    if (!person_idle()) { snapshot_free(&snapshot); return refuse(run, "person-active"); }
    const bool item_pressed = press(snapshot.tree.elements[item]);
    snapshot_free(&snapshot);
    if (!item_pressed) return refuse(run, "press-failed");
    if (!wait_snapshot(run, &snapshot, chip_on_target, OMHER_STEP_MS)) {
      snapshot_free(&snapshot);
      return refuse(run, "folder-unconfirmed");
    }
  }

  // ④ The agent row, from the same snapshot that shows the chip on the target folder. omher lists its agents a moment
  // after the launcher opens, so wait for the row instead of reading the first frame.
  if (!agent_ready(run, &snapshot)) {
    snapshot_free(&snapshot);
    (void)wait_snapshot(run, &snapshot, agent_ready, OMHER_STEP_MS);
    if (snapshot.panel < 0) { snapshot_free(&snapshot); return refuse(run, "panel-not-opened"); }
  }
  const int agent = omher_find_agent_item(snapshot.tree.nodes, snapshot.tree.count, (size_t)snapshot.menu, run->agent);
  if (agent < 0) {
    snapshot_free(&snapshot);
    return refuse(run, agent == OMHER_MATCH_NONE ? "agent-missing" : "agent-ambiguous");
  }
  if (!chip_is_target(run, &snapshot) || snapshot.tree.modal) { snapshot_free(&snapshot); return refuse(run, "folder-unconfirmed"); }
  if (now_ms() - run->started_ms > OMHER_RUN_BUDGET_MS) { snapshot_free(&snapshot); return refuse(run, "too-slow"); }
  if (!person_idle()) { snapshot_free(&snapshot); return refuse(run, "person-active"); }
  if (!frontmost(run)) { snapshot_free(&snapshot); return refuse(run, "omher-not-front"); }
  const bool agent_pressed = press(snapshot.tree.elements[agent]);
  snapshot_free(&snapshot);
  // From here a terminal may exist: report, never undo or press again.
  if (!agent_pressed) { emit_line("uncertain", "agent-press-error", -1); return 6; }
  const bool closed = wait_snapshot(run, &snapshot, panel_gone, OMHER_STEP_MS);
  snapshot_free(&snapshot);
  if (!closed) { emit_line("uncertain", "agent-press-unconfirmed", -1); return 6; }
  emit_line("result", "pressed", -1);
  return 0;
}

int omher_new_terminal_main(int argc, char **argv) {
  if (argc != 8 || strcmp(argv[1], "omher-new-terminal") != 0 || strcmp(argv[2], "--app") != 0
    || strcmp(argv[4], "--folder") != 0 || strcmp(argv[6], "--agent") != 0) {
    emit_line("refused", "usage", -1);
    return 64;
  }
  OmherRun run = { .pid = 0, .app = NULL, .opened = false, .started_ms = now_ms() };
  if (!omher_parse_agent(argv[7], &run.agent) || !nfc_path(argv[5], run.target, sizeof(run.target))) {
    emit_line("refused", "usage", -1);
    return 64;
  }
  const struct passwd *user = getpwuid(getuid());
  if (user == NULL || user->pw_dir == NULL || !nfc_path(user->pw_dir, run.home, sizeof(run.home))) {
    emit_line("refused", "usage", -1);
    return 64;
  }
  if (!AXIsProcessTrusted()) { emit_line("refused", "accessibility", -1); return 2; }
  char executable[PATH_MAX];
  if (!omher_bundle_verified(argv[3], executable, sizeof(executable))) { emit_line("refused", "omher-unverified", -1); return 2; }
  const int processes = find_omher_pid(executable, &run.pid);
  if (processes != 1) { emit_line("refused", processes > 1 ? "omher-ambiguous" : "omher-not-running", -1); return 2; }
  if (!screen_in_use()) { emit_line("refused", "screen-locked", -1); return 2; }

  run.app = AXUIElementCreateApplication(run.pid);
  if (run.app == NULL) { emit_line("refused", "omher-not-running", -1); return 2; }
  (void)AXUIElementSetMessagingTimeout(run.app, 3.0f);
  int code;
  if (!wait_until(&run, frontmost, OMHER_FRONT_WAIT_MS)) {
    emit_line("refused", "omher-not-front", -1);
    code = 2;
  } else if (!wait_until(&run, idle_ready, OMHER_IDLE_WAIT_MS)) {
    // The click that asked for this is itself input: wait it out, but not a person who keeps working.
    emit_line("refused", "person-active", -1);
    code = 2;
  } else {
    code = run_steps(&run);
  }
  CFRelease(run.app);
  return code;
}
