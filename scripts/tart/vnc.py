#!/usr/bin/env python3
"""scripts/tart/vnc.py — drive a Tart VM through Virtualization.framework's VNC server and find UI text with on-device OCR.

The VZ VNC server injects hardware-level keyboard and mouse events, so the guest needs no Accessibility or Screen
Recording permission. Text is located with scripts/tart/ocr.swift (Apple Vision, ko-KR + en-US). No AI screen reading.

Runs in the scratch venv that has vncdotool:  $ATZ_SCRATCH/venv/bin/python scripts/tart/vnc.py --url-file F <command>

  capture OUT.png                       full-frame screenshot (framebuffer pixels)
  click X Y [--double] [--right]        move + click at framebuffer pixel X,Y
  move X Y
  drag X1 Y1 X2 Y2                      press, move, release (Finder drag, scrollbar drag)
  type-secret                           the VM's public default password + Enter, only into the VM's own dialogs
  type TEXT                             ASCII text, one key event per character
  key KEY [KEY ...]                     vncdotool key names, e.g. enter, esc, tab, super_l-q
  ocr IMAGE                             JSON of every recognised line
  screen-text OUT.png                   capture + OCR; JSON {"image","sha256","lines":[...]}
  wait-text TEXT [--timeout S] [--gone] poll capture+OCR until TEXT is (or is no longer) visible
  click-text TEXT [--timeout S] [--nth N] [--region X,Y,W,H] [--prefer-lowest] [--evidence DIR --name STEP]
                                        wait for TEXT, click its centre, save before/after screenshots
Exit codes: 0 ok · 1 not found / timeout · 2 usage · 3 VNC connection failure.
Every command prints one JSON object on stdout.
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import warnings

warnings.filterwarnings("ignore", message=".*TripleDES.*")  # vncdotool's VNC-auth DES via `cryptography`

SCRATCH = os.environ.get("ATZ_SCRATCH", os.path.expanduser("~/.hermes/cache/scratch/tart"))
OCR_BIN = os.environ.get("ATZ_OCR_BIN", os.path.join(SCRATCH, "bin", "atz-ocr"))


def emit(obj, code=0):
    print(json.dumps(obj, ensure_ascii=False))
    sys.exit(code)


def parse_url(url):
    m = re.match(r"^vnc://(?:([^:@]*):([^@]*)@)?([^:/]+):(\d+)/?$", url.strip())
    if not m:
        raise ValueError("unrecognised VNC URL")
    return m.group(3), int(m.group(4)), (m.group(2) or None)


class Screen:
    """Virtualization.framework's VNC server answers the first framebuffer request of a connection at once but holds
    later full-frame requests until the screen changes (measured: 15-48 s). So every capture uses a fresh connection
    (~0.1 s); clicks and keys go through one input connection per process."""

    def __init__(self, url_file, timeout=60):
        from vncdotool import api  # imported lazily: `ocr` needs no VNC stack
        self.api = api
        self.timeout = timeout
        with open(url_file) as fh:
            self.host, self.port, self.password = parse_url(fh.read())
        self._input = None
        try:
            self.capture(None)  # proves the server answers before any input is sent
        except Exception as exc:  # noqa: BLE001 — report connection problems as exit 3
            api.shutdown()
            emit({"ok": False, "error": f"vnc connect failed: {type(exc).__name__}: {exc}"}, 3)

    def _connect(self):
        return self.api.connect(f"{self.host}::{self.port}", password=self.password, timeout=self.timeout)

    @property
    def input(self):
        if self._input is None:
            self._input = self._connect()
        return self._input

    def close(self):
        try:
            if self._input is not None:
                self._input.disconnect()
        finally:
            self.api.shutdown()

    def capture(self, path):
        client = self._connect()
        try:
            client.refreshScreen()
            image = client.protocol.screen.copy()
        finally:
            client.disconnect()
        if path:
            image.save(path)
        return path

    def click(self, x, y, button=1, double=False):
        self.input.mouseMove(int(x), int(y))
        time.sleep(0.15)
        self.input.mousePress(button)
        if double:
            time.sleep(0.08)
            self.input.mousePress(button)
        time.sleep(0.1)

    def move(self, x, y):
        self.input.mouseMove(int(x), int(y))

    def drag(self, x1, y1, x2, y2, steps=25):
        """Press at (x1,y1), move in steps, release at (x2,y2): a Finder drag or a scrollbar drag."""
        c = self.input
        c.mouseMove(int(x1), int(y1)); time.sleep(0.3)
        c.mouseDown(1); time.sleep(0.4)
        for i in range(1, steps + 1):
            c.mouseMove(int(x1 + (x2 - x1) * i / steps), int(y1 + (y2 - y1) * i / steps)); time.sleep(0.04)
        time.sleep(0.25)  # short dwell: a longer hover springs the Applications folder open in a new window
        c.mouseUp(1); time.sleep(0.3)

    def type_text(self, text):
        for ch in text:
            key = {" ": "space", "\n": "enter", "\t": "tab", "-": "minus"}.get(ch, ch)
            self.input.keyPress(key)
            time.sleep(0.03)

    def keys(self, names):
        for name in names:
            self.input.keyPress(name)
            time.sleep(0.1)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ocr(path, needle=None):
    cmd = [OCR_BIN, path] + (["--find", needle] if needle else [])
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(f"atz-ocr failed: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout)


def ocr_zoom(path, needle, scale=3, cols=4, rows=3):
    """Vision skips short labels (e.g. a white 'OK' on a blue button) in a full frame but reads them in an enlarged crop.
    Tiles the frame with overlap, enlarges each tile, and maps the boxes back to frame pixels."""
    from PIL import Image  # vncdotool's dependency; available in the scratch venv
    image = Image.open(path).convert("RGB")
    width, height = image.size
    tile_w, tile_h = width // cols, height // rows
    pad_x, pad_y = tile_w // 4, tile_h // 4
    items = []
    tmp = path + f".zoom-{os.getpid()}.png"
    try:
        for r in range(rows):
            for c in range(cols):
                x0, y0 = max(0, c * tile_w - pad_x), max(0, r * tile_h - pad_y)
                x1, y1 = min(width, (c + 1) * tile_w + pad_x), min(height, (r + 1) * tile_h + pad_y)
                tile = image.crop((x0, y0, x1, y1))
                tile.resize((tile.width * scale, tile.height * scale), Image.LANCZOS).save(tmp)
                for item in ocr(tmp)["items"]:
                    items.append(dict(item, x=x0 + item["x"] / scale, y=y0 + item["y"] / scale,
                                      w=item["w"] / scale, h=item["h"] / scale, zoom=True))
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    return {"width": width, "height": height, "items": items}


def norm(text):
    text = unicodedata.normalize("NFKC", text).lower()
    text = text.replace("•", "·").replace("∙", "·").replace("・", "·")
    text = re.sub(r"[\"'“”‘’`]", "", text)
    return re.sub(r"\s+", "", text)


def find_matches(result, needle, region=None, exact=False):
    """Sub-string boxes from atz-ocr --find, else whole-line boxes whose normalised text contains the needle.
    exact=True keeps only lines whose normalised text equals the needle (buttons, tabs)."""
    want = norm(needle)
    if exact:
        matches = [dict(i, kind="exact-line") for i in result["items"] if norm(i["text"]) == want]
    else:
        matches = list(result.get("matches") or [])
        if not matches:
            matches = [dict(i, kind="normalised-line") for i in result["items"] if want and want in norm(i["text"])]
    if region:
        rx, ry, rw, rh = region
        matches = [m for m in matches
                   if rx <= float(m["x"]) + float(m["w"]) / 2 <= rx + rw and ry <= float(m["y"]) + float(m["h"]) / 2 <= ry + rh]
    # exact lines first, then short lines (a button label beats a sentence that mentions it), then top-to-bottom
    matches.sort(key=lambda m: (norm(m["text"]) != norm(needle), len(m["text"]), m["y"], m["x"]))
    return matches


def wait_for(screen, needle, timeout, workdir, region=None, gone=False, interval=1.0, exact=False, zoom=True):
    deadline = time.time() + timeout
    attempt = 0
    while True:
        attempt += 1
        shot = os.path.join(workdir, f".probe-{os.getpid()}.png")
        screen.capture(shot)
        result = ocr(shot, needle)
        matches = find_matches(result, needle, region, exact)
        if not matches and zoom:
            zoomed = ocr_zoom(shot, needle)
            matches = find_matches(zoomed, needle, region, exact)
            if matches:
                result = dict(result, zoomUsed=True)
        if (matches and not gone) or (gone and not matches):
            return shot, result, matches, attempt
        if time.time() >= deadline:
            return shot, result, matches, attempt
        time.sleep(interval)


def dmg_drag(screen, args):
    """Find the Finder window of a mounted DMG by its two icon labels on one row (the app, then the Applications
    alias to its right), and drag the app icon onto the Applications icon — the gesture a person makes. Icons sit
    ~30 px above their labels in Finder's icon view."""
    workdir = args.evidence or os.path.join(SCRATCH, "tmp")
    os.makedirs(workdir, exist_ok=True)
    deadline = time.time() + args.timeout
    while True:
        shot = os.path.join(workdir, f"{args.name}.before.png")
        screen.capture(shot)
        items = ocr(shot)["items"]
        apps = [i for i in items if norm(i["text"]) == norm(args.app_label)]
        targets = [i for i in items if norm(i["text"]) == "applications"]
        pairs = [(a, t) for a in apps for t in targets
                 if abs(float(a["y"]) - float(t["y"])) <= 8 and 40 < float(t["x"]) - float(a["x"]) < 600]
        if pairs or time.time() >= deadline:
            break
        time.sleep(1)
    if not pairs:
        return ({"ok": False, "error": "Finder window with the app and Applications icons not found",
                 "before": shot, "visible": [i["text"] for i in items][:60]}, 1)
    app, target = pairs[0]
    x1 = float(app["x"]) + float(app["w"]) / 2; y1 = float(app["y"]) - 30
    x2 = float(target["x"]) + float(target["w"]) / 2; y2 = float(target["y"]) - 30
    screen.drag(x1, y1, x2, y2)
    time.sleep(1.5)
    after = os.path.join(workdir, f"{args.name}.after.png")
    screen.capture(after)
    return ({"ok": True, "from": [round(x1), round(y1)], "to": [round(x2), round(y2)], "before": shot,
             "beforeSha256": sha256(shot), "after": after, "afterSha256": sha256(after)}, 0)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url-file", help="file holding the vnc:// URL printed by `tart run --vnc-experimental`")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("capture"); p.add_argument("out")
    p = sub.add_parser("click"); p.add_argument("x", type=int); p.add_argument("y", type=int)
    p.add_argument("--double", action="store_true"); p.add_argument("--right", action="store_true")
    p = sub.add_parser("move"); p.add_argument("x", type=int); p.add_argument("y", type=int)
    p = sub.add_parser("drag")
    for name in ("x1", "y1", "x2", "y2"):
        p.add_argument(name, type=int)
    p = sub.add_parser("dmg-drag", help="drag APP_LABEL onto the Applications icon in the mounted DMG's Finder window")
    p.add_argument("app_label"); p.add_argument("--timeout", type=float, default=60)
    p.add_argument("--evidence"); p.add_argument("--name", default="dmg-drag")
    p = sub.add_parser("type-secret", help="type $ATZ_VM_PASSWORD (default: the image's public default) + Enter")
    p = sub.add_parser("type"); p.add_argument("text")
    p = sub.add_parser("key"); p.add_argument("names", nargs="+")
    p = sub.add_parser("ocr"); p.add_argument("image"); p.add_argument("--find")
    p = sub.add_parser("screen-text"); p.add_argument("out")
    for name in ("wait-text", "click-text"):
        p = sub.add_parser(name)
        p.add_argument("text")
        p.add_argument("--timeout", type=float, default=30)
        p.add_argument("--region", help="X,Y,W,H in framebuffer pixels")
        p.add_argument("--evidence", help="directory for before/after screenshots")
        p.add_argument("--name", default="step")
        p.add_argument("--exact", action="store_true", help="whole recognised line must equal TEXT (after normalising)")
        p.add_argument("--no-zoom", action="store_true", help="skip the enlarged-tile OCR pass used when TEXT is not found")
        if name == "wait-text":
            p.add_argument("--gone", action="store_true")
        else:
            p.add_argument("--nth", type=int, default=0)
            p.add_argument("--prefer-lowest", action="store_true", help="pick the lowest match (dialog buttons)")
            p.add_argument("--settle", type=float, default=1.5, help="seconds to wait before the after-screenshot")
    args = ap.parse_args()

    if args.cmd == "ocr":
        emit(ocr(args.image, args.find))
    if not args.url_file:
        emit({"ok": False, "error": "--url-file is required"}, 2)

    screen = Screen(args.url_file)
    try:
        if args.cmd == "capture":
            screen.capture(args.out)
            emit({"ok": True, "image": args.out, "sha256": sha256(args.out)})
        if args.cmd == "click":
            screen.click(args.x, args.y, button=3 if args.right else 1, double=args.double)
            emit({"ok": True, "x": args.x, "y": args.y})
        if args.cmd == "move":
            screen.move(args.x, args.y)
            emit({"ok": True, "x": args.x, "y": args.y})
        if args.cmd == "drag":
            screen.drag(args.x1, args.y1, args.x2, args.y2)
            emit({"ok": True, "from": [args.x1, args.y1], "to": [args.x2, args.y2]})
        if args.cmd == "dmg-drag":
            emit(*dmg_drag(screen, args))
        if args.cmd == "type-secret":
            # Only for the VM's own macOS dialogs (owner-approved): the throwaway image's public default password.
            screen.type_text(os.environ.get("ATZ_VM_PASSWORD", "admin"))
            screen.keys(["enter"])
            emit({"ok": True, "typed": "vm-password (not logged)"})
        if args.cmd == "type":
            screen.type_text(args.text)
            emit({"ok": True, "chars": len(args.text)})
        if args.cmd == "key":
            screen.keys(args.names)
            emit({"ok": True, "keys": args.names})
        if args.cmd == "screen-text":
            screen.capture(args.out)
            result = ocr(args.out)
            emit({"ok": True, "image": args.out, "sha256": sha256(args.out), "width": result["width"],
                  "height": result["height"], "lines": [i["text"] for i in result["items"]]})

        region = tuple(int(v) for v in args.region.split(",")) if args.region else None
        workdir = args.evidence or os.path.join(SCRATCH, "tmp")
        os.makedirs(workdir, exist_ok=True)
        t0 = time.time()
        shot, result, matches, attempts = wait_for(screen, args.text, args.timeout, workdir, region,
                                                   gone=getattr(args, "gone", False), exact=args.exact,
                                                   zoom=not args.no_zoom and not getattr(args, "gone", False))
        elapsed_ms = int((time.time() - t0) * 1000)
        base = {"text": args.text, "attempts": attempts, "elapsedMs": elapsed_ms,
                "frame": {"width": result["width"], "height": result["height"]}}
        if args.cmd == "wait-text":
            ok = (not matches) if args.gone else bool(matches)
            if args.evidence:
                final = os.path.join(args.evidence, f"{args.name}.png"); os.replace(shot, final)
                base.update(image=final, sha256=sha256(final))
            emit(dict(base, ok=ok, matches=matches[:5]), 0 if ok else 1)

        # click-text
        if not matches:
            if args.evidence:
                final = os.path.join(args.evidence, f"{args.name}.notfound.png"); os.replace(shot, final)
                base.update(image=final, sha256=sha256(final), visible=[i["text"] for i in result["items"]][:80])
            emit(dict(base, ok=False, error="text not found"), 1)
        if args.prefer_lowest:
            matches.sort(key=lambda m: (-float(m["y"]), float(m["x"])))
        target = matches[min(args.nth, len(matches) - 1)]
        cx, cy = float(target["x"]) + float(target["w"]) / 2, float(target["y"]) + float(target["h"]) / 2
        before = None
        if args.evidence:
            before = os.path.join(args.evidence, f"{args.name}.before.png"); os.replace(shot, before)
        screen.click(cx, cy)
        time.sleep(args.settle)
        after = None
        if args.evidence:
            after = os.path.join(args.evidence, f"{args.name}.after.png"); screen.capture(after)
        emit(dict(base, ok=True, clicked={"x": round(cx), "y": round(cy)}, match=target, candidates=len(matches),
                  before=before, beforeSha256=sha256(before) if before else None,
                  after=after, afterSha256=sha256(after) if after else None))
    finally:
        screen.close()


if __name__ == "__main__":
    main()
