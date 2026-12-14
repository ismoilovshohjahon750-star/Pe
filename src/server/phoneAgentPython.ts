export function buildPhoneAgentPython(wsUrl: string, token?: string | null): string {
  const finalWsUrl = token ? `${wsUrl}?token=${encodeURIComponent(token)}` : wsUrl;
  return `#!/usr/bin/env python3
"""
J.A.R.V.I.S. — Real Android Phone Live MCP Agent + Instagram Reels Auto-Skip
Supports:
  1) ADB (Termux Wireless Debugging or PC USB/Wi-Fi ADB)
  2) Shizuku (rish) or Root (su) — full control WITHOUT ADB
  3) ADB-siz Termux mode (no-adb) — auto-activates when adb fails or no device is attached
Dependencies:
  pip install pillow websockets
"""

import asyncio
import base64
import io
import json
import os
import random
import re
import shlex
import shutil
import subprocess
import sys
import time
from PIL import Image, ImageDraw
import websockets

WS_URI = ${JSON.stringify(finalWsUrl)}

_ADB_SERIAL = os.environ.get("ANDROID_SERIAL", "").strip() or None
_FORCE_NO_ADB = os.environ.get("JARVIS_NO_ADB", "").strip().lower() in ("1", "true", "yes")
_FORCE_FRAME = False
_LATEST_IMAGE = None

# Control backend: "adb" | "su" | "rish" | "no-adb"
_BACKEND = "no-adb" if _FORCE_NO_ADB else "adb"
_ADB_BINARY_BROKEN = False
_LAST_BACKEND_PROBE = 0.0
_CACHED_BATTERY = ""
_LAST_BATTERY_PROBE = 0.0

IG_STATE = {
    "enabled": False,
    "mode": "auto",  # auto | media_session | visual | timer
    "skippedCount": 0,
    "foregroundApp": None,
    "isInstagramActive": False,
    "lastEvent": "Kutish rejimida",
    "lastSkipAt": None,
    "fallbackIntervalSec": 0,
}

_IG_STATUS_DIRTY = False


def _probe_adb_binary() -> bool:
    global _ADB_BINARY_BROKEN
    if _ADB_BINARY_BROKEN:
        return False
    adb = shutil.which("adb")
    if not adb:
        _ADB_BINARY_BROKEN = True
        return False
    try:
        proc = subprocess.run([adb, "version"], capture_output=True, text=True, timeout=3)
        if proc.returncode == 0:
            return True
    except Exception:
        pass
    _ADB_BINARY_BROKEN = True
    return False


def _adb_base() -> list[str]:
    adb = shutil.which("adb") or "adb"
    if _ADB_SERIAL:
        return [adb, "-s", _ADB_SERIAL]
    return [adb]


def _find_rish_binary() -> str | None:
    found = shutil.which("rish")
    if found:
        return found
    for candidate in (
        os.path.expanduser("~/rish"),
        os.path.expanduser("~/.local/bin/rish"),
        os.path.expanduser("~/shizuku/rish"),
        "/data/data/com.termux/files/usr/bin/rish",
    ):
        if os.path.isfile(candidate):
            return candidate
    return None


def _rish_env() -> dict[str, str]:
    env = dict(os.environ)
    if not env.get("RISH_APPLICATION_ID"):
        env["RISH_APPLICATION_ID"] = "com.termux"
    return env


def _ensure_adb_device() -> str | None:
    global _ADB_SERIAL
    if not _probe_adb_binary():
        return None
    adb = shutil.which("adb") or "adb"
    target = os.environ.get("ADB_TARGET", "").strip()
    if target:
        try:
            subprocess.run([adb, "connect", target], capture_output=True, text=True, timeout=5)
        except Exception:
            pass
    try:
        proc = subprocess.run([adb, "devices"], capture_output=True, text=True, timeout=4)
        if proc.returncode != 0:
            return None
        lines = (proc.stdout or "").splitlines()[1:]
        ready = []
        for line in lines:
            parts = line.strip().split()
            if len(parts) >= 2 and parts[1] == "device":
                ready.append(parts[0])
        if not ready and not target:
            try:
                subprocess.run([adb, "connect", "127.0.0.1:5555"], capture_output=True, text=True, timeout=2.5)
                proc2 = subprocess.run([adb, "devices"], capture_output=True, text=True, timeout=3)
                for line in (proc2.stdout or "").splitlines()[1:]:
                    parts = line.strip().split()
                    if len(parts) >= 2 and parts[1] == "device":
                        ready.append(parts[0])
            except Exception:
                pass
        if _ADB_SERIAL and _ADB_SERIAL in ready:
            return _ADB_SERIAL
        if ready:
            _ADB_SERIAL = ready[0]
            return _ADB_SERIAL
    except Exception:
        pass
    return None


def _can_run_privileged(bin_name: str) -> bool:
    path = _find_rish_binary() if bin_name == "rish" else shutil.which(bin_name)
    if not path:
        return False
    try:
        args = ["sh", path, "-c", "id"] if (bin_name == "rish" and not os.access(path, os.X_OK)) else [path, "-c", "id"]
        proc = subprocess.run(args, capture_output=True, text=True, timeout=2.5, env=_rish_env() if bin_name == "rish" else None)
        if proc.returncode == 0 and ("uid=0" in (proc.stdout or "") or bin_name == "rish"):
            return True
    except Exception:
        pass
    return False


def _detect_control_backend(force: bool = False) -> str:
    global _BACKEND, _LAST_BACKEND_PROBE
    now = time.monotonic()
    if not force and (now - _LAST_BACKEND_PROBE) < 9.0:
        return _BACKEND
    _LAST_BACKEND_PROBE = now

    if not _FORCE_NO_ADB and _probe_adb_binary():
        if _ensure_adb_device():
            _BACKEND = "adb"
            return _BACKEND

    # ADB unavailable or disconnected: auto-fallback to ADB-less modes
    if _can_run_privileged("su"):
        _BACKEND = "su"
        return _BACKEND
    if _can_run_privileged("rish"):
        _BACKEND = "rish"
        return _BACKEND

    # Quietly allow adb reconnect later if adb binary actually works (unless user passed --no-adb)
    if _FORCE_NO_ADB and _probe_adb_binary():
        if _ensure_adb_device():
            _BACKEND = "adb"
            return _BACKEND

    _BACKEND = "no-adb"
    return _BACKEND


def _shell_exec(cmd: str, timeout: float = 5.0) -> str:
    backend = _BACKEND
    try:
        if backend == "adb":
            proc = subprocess.run([*_adb_base(), "shell", cmd], capture_output=True, text=True, timeout=timeout)
        elif backend == "su":
            proc = subprocess.run(["su", "-c", cmd], capture_output=True, text=True, timeout=timeout)
        elif backend == "rish":
            rish_bin = _find_rish_binary() or "rish"
            args = ["sh", rish_bin, "-c", cmd] if not os.access(rish_bin, os.X_OK) else [rish_bin, "-c", cmd]
            proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout, env=_rish_env())
        else:
            proc = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        return (proc.stdout or "").strip()
    except Exception:
        return ""


def _screencap_png_bytes(timeout: float = 4.5) -> bytes:
    backend = _BACKEND
    try:
        if backend == "adb":
            proc = subprocess.run([*_adb_base(), "exec-out", "screencap", "-p"], capture_output=True, timeout=timeout)
        elif backend == "su":
            proc = subprocess.run(["su", "-c", "screencap -p"], capture_output=True, timeout=timeout)
        elif backend == "rish":
            rish_bin = _find_rish_binary() or "rish"
            args = ["sh", rish_bin, "-c", "screencap -p"] if not os.access(rish_bin, os.X_OK) else [rish_bin, "-c", "screencap -p"]
            proc = subprocess.run(args, capture_output=True, timeout=timeout, env=_rish_env())
        else:
            return b""
        if proc.returncode != 0:
            return b""
        raw = proc.stdout or b""
        idx = raw.find(b"\\x89PNG")
        return raw[idx:] if idx >= 0 else b""
    except Exception:
        return b""


def _termux_notify_cue(message: str):
    """Optional tactile/toast cue on Termux:API in ADB-less mode (never fails if absent)."""
    try:
        if shutil.which("termux-toast"):
            subprocess.Popen(["termux-toast", "-s", message], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if shutil.which("termux-vibrate"):
            subprocess.Popen(["termux-vibrate", "-d", "70"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass


def _get_battery_text() -> str:
    global _CACHED_BATTERY, _LAST_BATTERY_PROBE
    now = time.monotonic()
    if (now - _LAST_BATTERY_PROBE) < 15.0 and _CACHED_BATTERY:
        return _CACHED_BATTERY
    _LAST_BATTERY_PROBE = now
    if shutil.which("termux-battery-status"):
        try:
            proc = subprocess.run(["termux-battery-status"], capture_output=True, text=True, timeout=2.0)
            if proc.returncode == 0 and proc.stdout:
                data = json.loads(proc.stdout)
                pct = data.get("percentage")
                status = data.get("status", "")
                if pct is not None:
                    _CACHED_BATTERY = f"{pct}% ({status})".strip()
                    return _CACHED_BATTERY
        except Exception:
            pass
    return _CACHED_BATTERY


def _open_url_no_adb(url: str) -> bool:
    if shutil.which("termux-open-url"):
        try:
            proc = subprocess.run(["termux-open-url", url], capture_output=True, timeout=4.0)
            if proc.returncode == 0:
                return True
        except Exception:
            pass
    if shutil.which("am") or os.path.exists("/system/bin/am"):
        try:
            am_bin = shutil.which("am") or "/system/bin/am"
            proc = subprocess.run([am_bin, "start", "-a", "android.intent.action.VIEW", "-d", url], capture_output=True, timeout=4.0)
            if proc.returncode == 0:
                return True
        except Exception:
            pass
    return False


def get_phone_metadata() -> tuple[str, str, int, int, str]:
    backend = _detect_control_backend(force=True)
    model = _shell_exec("getprop ro.product.model") or "Android Phone"
    brand = _shell_exec("getprop ro.product.manufacturer") or ""
    android_ver = _shell_exec("getprop ro.build.version.release") or ""
    hostname = f"{brand} {model}".strip() if brand and brand.lower() not in model.lower() else model
    os_ver = f"Android {android_ver}".strip() if android_ver else "Android"
    size_out = _shell_exec("wm size") if backend != "no-adb" else ""
    m = re.search(r"(\\d+)x(\\d+)", size_out)
    sw, sh = (int(m.group(1)), int(m.group(2))) if m else (1080, 2400)
    label_map = {
        "adb": "Android ADB",
        "su": "Android Root (ADB-siz)",
        "rish": "Android Shizuku (ADB-siz)",
        "no-adb": "Termux (ADB-siz rejim)",
    }
    return hostname, os_ver, sw, sh, label_map.get(backend, "Android")


def render_no_adb_phone_frame(hostname: str, os_ver: str) -> tuple[bytes, int, int, int, int]:
    w, h = 540, 960
    img = Image.new("RGB", (w, h), (6, 10, 18))
    draw = ImageDraw.Draw(img)

    # Header badge
    draw.rectangle([24, 34, w - 24, 128], fill=(14, 24, 42), outline=(34, 211, 238), width=2)
    draw.text((42, 52), "JARVIS TELEFON — ADB-SIZ REJIM", fill=(52, 211, 153))
    draw.text((42, 84), f"{hostname[:34]} | {os_ver}", fill=(203, 213, 225))

    # Mode status
    bat = _get_battery_text()
    draw.rectangle([24, 152, w - 24, 310], fill=(12, 20, 34), outline=(59, 130, 246), width=1)
    draw.text((42, 172), "Holat: FAOL (Termux mahalliy rejim)", fill=(125, 211, 252))
    draw.text((42, 206), "ADB talab qilinmaydi — avto-ulanish yoqilgan", fill=(186, 230, 253))
    if bat:
        draw.text((42, 240), f"Batareya: {bat}", fill=(167, 243, 208))
    draw.text((42, 272), f"Vaqti: {time.strftime('%H:%M:%S')}", fill=(148, 163, 184))

    # Instagram Auto-Skip box
    ig_on = IG_STATE["enabled"]
    draw.rectangle([24, 336, w - 24, 540], fill=(24, 12, 30), outline=(236, 72, 153) if ig_on else (100, 116, 139), width=2)
    draw.text((42, 356), f"Instagram Avto-o'tkazish: {'YOQIQ' if ig_on else 'OCHIQ'}", fill=(244, 114, 182) if ig_on else (203, 213, 225))
    draw.text((42, 392), f"Rejim: {IG_STATE['mode']} (Taymer/Signal)", fill=(226, 232, 240))
    draw.text((42, 426), f"O'tkazilgan videolar: {IG_STATE['skippedCount']}", fill=(52, 211, 153))
    ev = str(IG_STATE.get("lastEvent") or "Tayyor")[:48]
    draw.text((42, 462), f"So'nggi hodisa: {ev}", fill=(248, 250, 252))
    draw.text((42, 496), "Eslatma: Avto-swipe uchun ADB, Shizuku yoki Root kerak", fill=(148, 163, 184))

    # Available capabilities
    draw.rectangle([24, 566, w - 24, 770], fill=(10, 18, 30), outline=(71, 85, 105), width=1)
    draw.text((42, 588), "ADB-siz ishlaydigan amallar:", fill=(255, 255, 255))
    draw.text((42, 622), "  + Instagram Reels / URL ochish", fill=(167, 243, 208))
    draw.text((42, 654), "  + Termux Bash buyruqlari & Taymer", fill=(167, 243, 208))
    draw.text((42, 686), "  + Termux:API bildirishnoma / clipboard", fill=(167, 243, 208))
    draw.text((42, 722), "Jonli ekran + swipe qo'shish: ADB / Shizuku / Root", fill=(251, 191, 36))

    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90, subsampling=0)
    return buf.getvalue(), w, h, 1080, 2400


def capture_phone_frame_raw(cached_size: tuple[int, int], hostname: str, os_ver: str) -> tuple[bytes, int, int, int, int]:
    global _LATEST_IMAGE
    backend = _detect_control_backend(force=False)
    if backend != "no-adb":
        try:
            png_data = _screencap_png_bytes(timeout=4.5)
            if png_data and png_data.startswith(b"\\x89PNG"):
                img = Image.open(io.BytesIO(png_data)).convert("RGB")
                actual_w, actual_h = img.size
                _LATEST_IMAGE = img
                out_w, out_h = actual_w, actual_h
                if out_w > 3840:
                    out_h = int(out_h * 3840 / out_w)
                    out_w = 3840
                    resized = img.resize((out_w, out_h), Image.LANCZOS)
                else:
                    resized = img
                buf = io.BytesIO()
                resized.save(buf, format="JPEG", quality=90, subsampling=0)
                return buf.getvalue(), out_w, out_h, actual_w, actual_h
        except Exception:
            pass
        _detect_control_backend(force=True)

    jpg, w, h, sw, sh = render_no_adb_phone_frame(hostname, os_ver)
    return jpg, w, h, cached_size[0] or sw, cached_size[1] or sh


def _get_foreground_package() -> str | None:
    if _BACKEND == "no-adb":
        return None
    out = _shell_exec("dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp' || dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity'", timeout=2.5)
    for m in re.finditer(r"([a-zA-Z0-9_]+(?:\\.[a-zA-Z0-9_]+)+)/", out):
        pkg = m.group(1)
        if not pkg.startswith("com.android.systemui"):
            return pkg
    return None


def _parse_instagram_media_session() -> dict | None:
    if _BACKEND == "no-adb":
        return None
    out = _shell_exec("dumpsys media_session", timeout=2.5)
    if not out:
        return None
    blocks = re.split(r"\\n\\s*(?=[a-zA-Z0-9_.]+/[a-zA-Z0-9_.-]+\\s+\\(userId=)", out)
    target_block = None
    for b in blocks:
        if "com.instagram.android" in b:
            target_block = b
            break
    if not target_block:
        return None
    st_m = re.search(r"state=PlaybackState\\s*\\{state=(\\d+)[^}]*?position=(-?\\d+)", target_block)
    if not st_m:
        st_m = re.search(r"state=(\\d+)\\([^)]*\\),\\s*position=(-?\\d+)", target_block)
    if not st_m:
        return None
    state = int(st_m.group(1))
    pos = int(st_m.group(2))
    dur_m = re.search(r"duration=(-?\\d+)", target_block)
    dur = int(dur_m.group(1)) if dur_m else -1
    return {"state": state, "position": pos, "duration": dur}


def _estimate_bottom_seekbar_progress(img: Image.Image | None) -> float:
    """
    Detects horizontal bright progress bar near bottom of Instagram Reel frame (y = 89%..98.5%).
    Returns ratio 0.0..1.0 or -1.0 if no seekbar detected.
    """
    if img is None:
        return -1.0
    try:
        w, h = img.size
        if w < 100 or h < 200:
            return -1.0
        y_start = int(h * 0.89)
        y_end = int(h * 0.985)
        best_ratio = -1.0
        px = img.load()
        step_x = max(2, w // 90)
        for y in range(y_start, y_end, 2):
            left_bright = 0
            for lx in range(0, min(w // 10, 40), max(1, step_x)):
                r, g, b = px[lx, y]
                if r > 205 and g > 205 and b > 205:
                    left_bright += 1
            if left_bright == 0:
                continue
            furthest_x = 0
            misses = 0
            for x in range(0, w, step_x):
                r, g, b = px[x, y]
                if r > 195 and g > 195 and b > 195:
                    furthest_x = x
                    misses = 0
                else:
                    misses += 1
                    if misses >= 3:
                        break
            ratio = furthest_x / max(1, w - 1)
            if ratio >= 0.06 and y + 6 < h:
                r_below, g_below, b_below = px[max(0, furthest_x // 2), y + 6]
                is_thin = not (r_below > 215 and g_below > 215 and b_below > 215)
                if is_thin and ratio > best_ratio:
                    best_ratio = ratio
        return best_ratio
    except Exception:
        return -1.0


def swipe_reel(direction: str, screen_w: int, screen_h: int) -> bool:
    global _FORCE_FRAME
    if _BACKEND == "no-adb":
        _termux_notify_cue("Keyingi Reel" if direction == "next" else "Oldingi Reel")
        _FORCE_FRAME = True
        return False
    x1 = int(screen_w * random.uniform(0.47, 0.54))
    x2 = int(screen_w * random.uniform(0.46, 0.54))
    if direction == "next":
        y1 = int(screen_h * random.uniform(0.75, 0.80))
        y2 = int(screen_h * random.uniform(0.18, 0.24))
    else:
        y1 = int(screen_h * random.uniform(0.24, 0.30))
        y2 = int(screen_h * random.uniform(0.76, 0.82))
    dur = random.randint(190, 250)
    _shell_exec(f"input swipe {x1} {y1} {x2} {y2} {dur}", timeout=3.0)
    _FORCE_FRAME = True
    return True


def _map_android_keycode(key: str) -> str | None:
    k = (key or "").strip().lower()
    mapping = {
        "home": "KEYCODE_HOME",
        "win": "KEYCODE_HOME",
        "super": "KEYCODE_HOME",
        "back": "KEYCODE_BACK",
        "esc": "KEYCODE_BACK",
        "escape": "KEYCODE_BACK",
        "enter": "KEYCODE_ENTER",
        "return": "KEYCODE_ENTER",
        "backspace": "KEYCODE_DEL",
        "delete": "KEYCODE_FORWARD_DEL",
        "tab": "KEYCODE_TAB",
        "space": "KEYCODE_SPACE",
        " ": "KEYCODE_SPACE",
        "up": "KEYCODE_DPAD_UP",
        "arrowup": "KEYCODE_DPAD_UP",
        "down": "KEYCODE_DPAD_DOWN",
        "arrowdown": "KEYCODE_DPAD_DOWN",
        "left": "KEYCODE_DPAD_LEFT",
        "arrowleft": "KEYCODE_DPAD_LEFT",
        "right": "KEYCODE_DPAD_RIGHT",
        "arrowright": "KEYCODE_DPAD_RIGHT",
        "volume_up": "KEYCODE_VOLUME_UP",
        "volume_down": "KEYCODE_VOLUME_DOWN",
        "power": "KEYCODE_POWER",
    }
    return mapping.get(k)


def _launch_android_app(app_name: str) -> str:
    a = (app_name or "").strip().lower()
    pkg_map = {
        "instagram": "com.instagram.android",
        "insta": "com.instagram.android",
        "youtube": "com.google.android.youtube",
        "tiktok": "com.zhiliaoapp.musically",
        "telegram": "org.telegram.messenger",
        "chrome": "com.android.chrome",
        "browser": "com.android.chrome",
        "whatsapp": "com.whatsapp",
        "settings": "com.android.settings",
        "camera": "com.android.camera",
    }
    url_map = {
        "instagram": "https://www.instagram.com/reels/",
        "insta": "https://www.instagram.com/reels/",
        "youtube": "https://m.youtube.com/",
        "tiktok": "https://www.tiktok.com/",
    }
    if _BACKEND == "no-adb":
        target_url = url_map.get(a)
        if target_url and _open_url_no_adb(target_url):
            return f"ADB-siz rejim: {target_url} ochildi"
        pkg = pkg_map.get(a, app_name if "." in app_name else "")
        if pkg:
            am_bin = shutil.which("am") or "/system/bin/am"
            if os.path.exists(am_bin):
                subprocess.run([am_bin, "start", "-a", "android.intent.action.MAIN", "-p", pkg], capture_output=True, timeout=4.0)
                return f"ADB-siz rejim: {pkg} ishga tushirildi"
        return f"ADB-siz rejim: {app_name} uchun termux-open-url/am topilmadi"

    pkg = pkg_map.get(a, app_name if "." in app_name else "")
    if not pkg:
        return f"Unknown Android app: {app_name}"
    _shell_exec(f"monkey -p {shlex.quote(pkg)} -c android.intent.category.LAUNCHER 1", timeout=4.0)
    return f"Launched Android app {pkg}"


def run_phone_tool(tool: str, args: dict, screen_size: tuple[int, int]):
    global _FORCE_FRAME, _IG_STATUS_DIRTY
    sw, sh = screen_size[0] or 1080, screen_size[1] or 2400

    if tool == "desktop_screenshot":
        _FORCE_FRAME = True
        fg = _get_foreground_package()
        return {
            "width": sw,
            "height": sh,
            "foregroundWindow": fg or ("Termux (ADB-siz)" if _BACKEND == "no-adb" else "Android"),
            "deviceType": "phone",
            "controlBackend": _BACKEND,
            "instagramAutoSkip": IG_STATE,
            "note": "Captured Android phone screen" if _BACKEND != "no-adb" else "ADB-siz Termux holat ekrani",
        }

    if tool == "desktop_move":
        return f"Phone cursor target ({args.get('x', 0)}, {args.get('y', 0)})"

    if tool == "desktop_click":
        if _BACKEND == "no-adb":
            _FORCE_FRAME = True
            return "ADB-siz rejimda ekran bosish ishlamaydi (ADB, Shizuku yoki Root kerak)"
        x = max(0, min(sw - 1, int(args.get("x", 0))))
        y = max(0, min(sh - 1, int(args.get("y", 0))))
        btn = str(args.get("button", "left"))
        if btn == "double":
            _shell_exec(f"input tap {x} {y} && sleep 0.08 && input tap {x} {y}", timeout=3.0)
        else:
            _shell_exec(f"input tap {x} {y}", timeout=3.0)
        _FORCE_FRAME = True
        return f"Tapped ({x}, {y}) on phone"

    if tool == "desktop_drag":
        if _BACKEND == "no-adb":
            _FORCE_FRAME = True
            return "ADB-siz rejimda swipe ishlamaydi (ADB, Shizuku yoki Root kerak)"
        sx = int(args.get("startX", sw // 2))
        sy = int(args.get("startY", int(sh * 0.75)))
        ex = int(args.get("endX", sw // 2))
        ey = int(args.get("endY", int(sh * 0.25)))
        _shell_exec(f"input swipe {sx} {sy} {ex} {ey} 250", timeout=3.5)
        _FORCE_FRAME = True
        return f"Swiped from ({sx}, {sy}) to ({ex}, {ey})"

    if tool == "desktop_scroll":
        direction = str(args.get("direction", "down")).lower()
        if _BACKEND == "no-adb":
            _FORCE_FRAME = True
            return "ADB-siz rejimda scroll ishlamaydi (ADB, Shizuku yoki Root kerak)"
        if direction == "down":
            swipe_reel("next", sw, sh)
        elif direction == "up":
            swipe_reel("prev", sw, sh)
        elif direction == "left":
            _shell_exec(f"input swipe {int(sw*0.8)} {sh//2} {int(sw*0.2)} {sh//2} 220", timeout=3.0)
        else:
            _shell_exec(f"input swipe {int(sw*0.2)} {sh//2} {int(sw*0.8)} {sh//2} 220", timeout=3.0)
        _FORCE_FRAME = True
        return f"Scrolled {direction} on phone"

    if tool == "desktop_type":
        text = str(args.get("text", ""))
        if _BACKEND == "no-adb":
            if text and shutil.which("termux-clipboard-set"):
                subprocess.run(["termux-clipboard-set", text], capture_output=True, timeout=3.0)
                return f"ADB-siz rejim: matn buferga nusxalandi ({len(text)} belgi)"
            return "ADB-siz rejimda bevosita yozish uchun ADB/Shizuku/Root kerak"
        if text:
            escaped = text.replace("\\\\", "\\\\\\\\").replace(" ", "%s").replace("'", "\\\\'")
            _shell_exec(f"input text {shlex.quote(escaped)}", timeout=5.0)
        if args.get("enter"):
            _shell_exec("input keyevent KEYCODE_ENTER", timeout=3.0)
        _FORCE_FRAME = True
        return f"Typed {len(text)} chars on phone"

    if tool == "desktop_key":
        if _BACKEND == "no-adb":
            return "ADB-siz rejimda tugma yuborish uchun ADB, Shizuku yoki Root kerak"
        key = str(args.get("key", "enter"))
        kc = _map_android_keycode(key)
        if kc:
            _shell_exec(f"input keyevent {kc}", timeout=3.0)
            _FORCE_FRAME = True
            return f"Sent phone key {kc}"
        return f"Ignored unsupported phone key {key}"

    if tool == "open_app":
        url = str(args.get("url") or "").strip()
        if url:
            if _BACKEND == "no-adb":
                _open_url_no_adb(url)
            else:
                _shell_exec(f"am start -a android.intent.action.VIEW -d {shlex.quote(url)}", timeout=4.0)
            _FORCE_FRAME = True
            return f"Opened URL {url} on phone"
        res = _launch_android_app(str(args.get("app") or "instagram"))
        _FORCE_FRAME = True
        return res

    if tool == "browser_navigate":
        url = str(args.get("url") or "https://www.instagram.com/reels/")
        if _BACKEND == "no-adb":
            _open_url_no_adb(url)
        else:
            _shell_exec(f"am start -a android.intent.action.VIEW -d {shlex.quote(url)}", timeout=4.0)
        _FORCE_FRAME = True
        return f"Opened {url} on phone"

    if tool == "phone_action":
        action = str(args.get("action") or "").strip().lower()
        if action == "next_reel":
            swiped = swipe_reel("next", sw, sh)
            IG_STATE["skippedCount"] += 1
            IG_STATE["lastSkipAt"] = int(time.time() * 1000)
            IG_STATE["lastEvent"] = (
                "Qo'lda keyingi Reel ga o'tkazildi"
                if swiped
                else "ADB-siz: Keyingi Reel signali (swipe uchun ADB/Shizuku kerak)"
            )
            _IG_STATUS_DIRTY = True
            return "Swiped to next Instagram Reel" if swiped else "ADB-less cue sent (install Shizuku or connect ADB for real swipe)"
        if action == "prev_reel":
            swiped = swipe_reel("prev", sw, sh)
            IG_STATE["lastEvent"] = (
                "Oldingi Reel ga qaytarildi"
                if swiped
                else "ADB-siz: Oldingi Reel signali (swipe uchun ADB/Shizuku kerak)"
            )
            _IG_STATUS_DIRTY = True
            return "Swiped to previous Reel" if swiped else "ADB-less cue sent"
        if action == "like_double_tap":
            if _BACKEND == "no-adb":
                return "ADB-siz rejimda layk bosish uchun ADB, Shizuku yoki Root kerak"
            cx, cy = sw // 2, sh // 2
            _shell_exec(f"input tap {cx} {cy} && sleep 0.08 && input tap {cx} {cy}", timeout=3.0)
            _FORCE_FRAME = True
            return "Double-tapped center to like"
        if action == "open_instagram":
            res = _launch_android_app("instagram")
            _FORCE_FRAME = True
            return res
        if action == "home":
            if _BACKEND == "no-adb":
                return "ADB-siz rejimda Home tugmasi uchun ADB/Shizuku/Root kerak"
            _shell_exec("input keyevent KEYCODE_HOME", timeout=3.0)
            _FORCE_FRAME = True
            return "Pressed Android Home"
        if action == "back":
            if _BACKEND == "no-adb":
                return "ADB-siz rejimda Back tugmasi uchun ADB/Shizuku/Root kerak"
            _shell_exec("input keyevent KEYCODE_BACK", timeout=3.0)
            _FORCE_FRAME = True
            return "Pressed Android Back"
        return f"Unknown phone_action: {action}"

    if tool == "instagram_auto_skip":
        if "enabled" in args:
            IG_STATE["enabled"] = bool(args["enabled"])
        if args.get("mode") in ("auto", "media_session", "visual", "timer"):
            IG_STATE["mode"] = str(args["mode"])
        if "fallbackIntervalSec" in args:
            IG_STATE["fallbackIntervalSec"] = max(0, min(180, int(args.get("fallbackIntervalSec") or 0)))
        if args.get("resetCounter"):
            IG_STATE["skippedCount"] = 0
        suffix = " [ADB-siz taymer]" if _BACKEND == "no-adb" else f" ({IG_STATE['mode']})"
        IG_STATE["lastEvent"] = (
            f"Instagram Avto-o'tkazish YOQILDI{suffix}"
            if IG_STATE["enabled"]
            else "Instagram Avto-o'tkazish o'chirildi"
        )
        _FORCE_FRAME = True
        _IG_STATUS_DIRTY = True
        return dict(IG_STATE)

    if tool == "run_bash":
        cmd = str(args.get("command") or "")
        proc = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=30)
        return (proc.stdout or "") + (proc.stderr or "")

    raise ValueError(f"Unsupported phone tool: {tool}")


class ShutdownRequested(Exception):
    pass


async def connect_once():
    global _FORCE_FRAME, _IG_STATUS_DIRTY
    hostname, os_ver, sw, sh, mode_label = await asyncio.to_thread(get_phone_metadata)
    screen_size = [sw, sh]
    print(f"Connecting Android Phone ({hostname}, {os_ver}, {sw}x{sh}, backend={_BACKEND}) to {WS_URI} ...")

    async with websockets.connect(WS_URI, max_size=32 * 1024 * 1024, ping_interval=8, ping_timeout=10) as ws:
        hello = {
            "type": "agent:hello",
            "deviceType": "phone",
            "hostname": hostname,
            "osVersion": os_ver,
            "username": mode_label,
            "screenWidth": sw,
            "screenHeight": sh,
            "instagramAutoSkip": IG_STATE,
        }
        await ws.send(json.dumps(hello))
        print(f"Phone connected ({mode_label})! Streaming & watching Instagram Reels...")

        async def send_frames():
            global _FORCE_FRAME
            prev_jpg = None
            last_sent = 0.0
            while True:
                t0 = time.monotonic()
                jpg, w, h, cur_sw, cur_sh = await asyncio.to_thread(
                    capture_phone_frame_raw, (screen_size[0], screen_size[1]), hostname, os_ver
                )
                screen_size[0], screen_size[1] = cur_sw, cur_sh
                now = time.monotonic()
                forced = _FORCE_FRAME
                if forced:
                    _FORCE_FRAME = False
                if forced or prev_jpg is None or (now - last_sent) >= 1.5 or jpg != prev_jpg:
                    desktop_name = IG_STATE["foregroundApp"] or ("Termux ADB-siz" if _BACKEND == "no-adb" else "Android")
                    payload = {
                        "type": "agent:frame",
                        "mimeType": "image/jpeg",
                        "width": w,
                        "height": h,
                        "screenWidth": cur_sw,
                        "screenHeight": cur_sh,
                        "data": base64.b64encode(jpg).decode("ascii"),
                        "cursorX": cur_sw // 2,
                        "cursorY": cur_sh // 2,
                        "timestamp": int(time.time() * 1000),
                        "locked": False,
                        "desktopName": desktop_name,
                    }
                    await ws.send(json.dumps(payload))
                    prev_jpg = jpg
                    last_sent = now
                elapsed = time.monotonic() - t0
                sleep_base = 0.8 if _BACKEND == "no-adb" else 0.25
                await asyncio.sleep(max(0.08, sleep_base - elapsed))

        async def instagram_watcher():
            global _IG_STATUS_DIRTY, _FORCE_FRAME
            prev_pos = -1
            prev_state = -1
            play_started_at = 0.0
            last_skip_mono = 0.0
            visual_max_ratio = 0.0
            visual_near_end_since = 0.0
            last_reel_seen_at = time.monotonic()
            last_reported_sig = None

            while True:
                await asyncio.sleep(0.4)
                if not IG_STATE["enabled"]:
                    prev_pos = -1
                    prev_state = -1
                    visual_max_ratio = 0.0
                    visual_near_end_since = 0.0
                    if _IG_STATUS_DIRTY:
                        _IG_STATUS_DIRTY = False
                        await ws.send(json.dumps({"type": "agent:instagram_status", "instagramAutoSkip": IG_STATE}))
                    continue

                now = time.monotonic()
                if _BACKEND == "no-adb":
                    IG_STATE["foregroundApp"] = "Termux (ADB-siz)"
                    IG_STATE["isInstagramActive"] = False
                    interval_sec = IG_STATE["fallbackIntervalSec"] or 12
                    if (now - last_reel_seen_at) >= interval_sec:
                        last_reel_seen_at = now
                        IG_STATE["skippedCount"] += 1
                        IG_STATE["lastSkipAt"] = int(time.time() * 1000)
                        IG_STATE["lastEvent"] = f"ADB-siz taymer ({interval_sec}s) — swipe uchun ADB/Shizuku kerak"
                        _termux_notify_cue("Keyingi Instagram video vaqti")
                        _IG_STATUS_DIRTY = True
                        _FORCE_FRAME = True
                else:
                    fg = await asyncio.to_thread(_get_foreground_package)
                    is_ig = bool(fg and "instagram" in fg.lower())
                    IG_STATE["foregroundApp"] = fg
                    IG_STATE["isInstagramActive"] = is_ig

                    should_skip_reason = None
                    if is_ig and (now - last_skip_mono) >= 2.8:
                        mode = IG_STATE["mode"]
                        if mode in ("auto", "media_session"):
                            ms = await asyncio.to_thread(_parse_instagram_media_session)
                            if ms:
                                cur_state = ms["state"]
                                cur_pos = ms["position"]
                                cur_dur = ms["duration"]
                                if cur_state == 3 and prev_state != 3:
                                    play_started_at = now
                                if cur_dur > 1500 and cur_pos >= (cur_dur - 450):
                                    should_skip_reason = f"MediaSession video tugadi ({cur_pos}/{cur_dur}ms)"
                                elif prev_pos >= 1800 and 0 <= cur_pos <= 1400 and (prev_pos - cur_pos) >= 1200:
                                    should_skip_reason = f"Video qayta boshlandi / loop ({prev_pos}ms -> {cur_pos}ms)"
                                elif prev_state == 3 and (now - play_started_at) >= 1.5 and cur_state in (0, 1, 2) and cur_pos <= 300:
                                    should_skip_reason = "Playback to'xtadi (video tugadi)"
                                prev_pos = cur_pos
                                prev_state = cur_state

                        if not should_skip_reason and mode in ("auto", "visual"):
                            ratio = _estimate_bottom_seekbar_progress(_LATEST_IMAGE)
                            if ratio >= 0:
                                if ratio > visual_max_ratio:
                                    visual_max_ratio = ratio
                                if ratio >= 0.94:
                                    if visual_near_end_since == 0.0:
                                        visual_near_end_since = now
                                    elif (now - visual_near_end_since) >= 0.45:
                                        should_skip_reason = f"Vizual progress chizig'i to'ldi ({int(ratio*100)}%)"
                                else:
                                    visual_near_end_since = 0.0
                                if not should_skip_reason and visual_max_ratio >= 0.86 and ratio <= 0.18:
                                    should_skip_reason = f"Vizual video loop aniqlandi ({int(visual_max_ratio*100)}% -> {int(ratio*100)}%)"

                        if not should_skip_reason:
                            interval_sec = IG_STATE["fallbackIntervalSec"]
                            if mode == "timer" and interval_sec <= 0:
                                interval_sec = 12
                            if interval_sec > 0 and (now - last_reel_seen_at) >= interval_sec:
                                should_skip_reason = f"Taymer ({interval_sec}s) yakunlandi"

                        if should_skip_reason:
                            await asyncio.to_thread(swipe_reel, "next", screen_size[0], screen_size[1])
                            last_skip_mono = time.monotonic()
                            last_reel_seen_at = last_skip_mono
                            prev_pos = -1
                            prev_state = -1
                            visual_max_ratio = 0.0
                            visual_near_end_since = 0.0
                            IG_STATE["skippedCount"] += 1
                            IG_STATE["lastSkipAt"] = int(time.time() * 1000)
                            IG_STATE["lastEvent"] = f"Keyingi video: {should_skip_reason}"
                            _IG_STATUS_DIRTY = True
                    elif not is_ig:
                        last_reel_seen_at = now
                        IG_STATE["lastEvent"] = "Instagram ochilishini kutmoqda..."

                sig = (
                    IG_STATE["enabled"],
                    IG_STATE["mode"],
                    IG_STATE["skippedCount"],
                    IG_STATE["isInstagramActive"],
                    IG_STATE["foregroundApp"],
                    IG_STATE["lastEvent"],
                )
                if _IG_STATUS_DIRTY or sig != last_reported_sig:
                    _IG_STATUS_DIRTY = False
                    last_reported_sig = sig
                    await ws.send(json.dumps({"type": "agent:instagram_status", "instagramAutoSkip": IG_STATE}))

        async def recv_commands():
            async for raw in ws:
                msg = json.loads(raw)
                if msg.get("type") == "agent:shutdown":
                    raise ShutdownRequested("Disconnected by user")
                if msg.get("type") == "cmd:exec":
                    req_id = msg.get("requestId")
                    tool_name = msg.get("tool", "")
                    if tool_name == "agent_disconnect":
                        await ws.send(json.dumps({
                            "type": "agent:result",
                            "requestId": req_id,
                            "ok": True,
                            "data": "Disconnected Phone agent",
                        }))
                        await ws.close()
                        raise ShutdownRequested("Disconnected by user")
                    try:
                        out = await asyncio.to_thread(run_phone_tool, tool_name, msg.get("args") or {}, (screen_size[0], screen_size[1]))
                        await ws.send(json.dumps({
                            "type": "agent:result",
                            "requestId": req_id,
                            "ok": True,
                            "data": out,
                        }))
                    except Exception as exc:
                        await ws.send(json.dumps({
                            "type": "agent:result",
                            "requestId": req_id,
                            "ok": False,
                            "error": str(exc),
                        }))

        await asyncio.gather(send_frames(), instagram_watcher(), recv_commands())


async def main():
    while True:
        try:
            await connect_once()
        except ShutdownRequested:
            print("Disconnected by user.")
            break
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            print(f"Phone connection interrupted ({exc}), reconnecting in 1s...")
            await asyncio.sleep(1)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("Stopped.")
        sys.exit(0)
`;
}
