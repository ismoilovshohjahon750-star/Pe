export function buildPhoneAgentPython(wsUrl: string, token?: string | null): string {
  const finalWsUrl = token ? `${wsUrl}?token=${encodeURIComponent(token)}` : wsUrl;
  return `#!/usr/bin/env python3
"""
J.A.R.V.I.S. — Real Android Phone Live MCP Agent + Instagram Reels Auto-Skip
Works on:
  - Android directly via Termux (Wireless Debugging ADB to localhost)
  - PC / Kali Linux / macOS connected via USB or Wi-Fi ADB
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
import socket
import subprocess
import sys
import time
from PIL import Image, ImageDraw
import websockets

WS_URI = ${JSON.stringify(finalWsUrl)}

_ADB_SERIAL = os.environ.get("ANDROID_SERIAL", "").strip() or None
_FORCE_FRAME = False
_LATEST_IMAGE = None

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


def _adb_base() -> list[str]:
    adb = shutil.which("adb") or "adb"
    if _ADB_SERIAL:
        return [adb, "-s", _ADB_SERIAL]
    return [adb]


def _ensure_adb_device() -> str | None:
    global _ADB_SERIAL
    adb = shutil.which("adb") or "adb"
    target = os.environ.get("ADB_TARGET", "").strip()
    if target:
        try:
            subprocess.run([adb, "connect", target], capture_output=True, text=True, timeout=6)
        except Exception:
            pass
    try:
        proc = subprocess.run([adb, "devices"], capture_output=True, text=True, timeout=5)
        lines = (proc.stdout or "").splitlines()[1:]
        ready = []
        for line in lines:
            parts = line.strip().split()
            if len(parts) >= 2 and parts[1] == "device":
                ready.append(parts[0])
        if _ADB_SERIAL and _ADB_SERIAL in ready:
            return _ADB_SERIAL
        if ready:
            _ADB_SERIAL = ready[0]
            return _ADB_SERIAL
    except Exception:
        pass
    return None


def _adb_shell(cmd: str, timeout: float = 5.0) -> str:
    try:
        proc = subprocess.run(
            [*_adb_base(), "shell", cmd],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return (proc.stdout or "").strip()
    except Exception:
        return ""


def _adb_bytes(args: list[str], timeout: float = 5.0) -> bytes:
    proc = subprocess.run(
        [*_adb_base(), *args],
        capture_output=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        return b""
    return proc.stdout or b""


def get_phone_metadata() -> tuple[str, str, int, int]:
    _ensure_adb_device()
    model = _adb_shell("getprop ro.product.model") or "Android Phone"
    brand = _adb_shell("getprop ro.product.manufacturer") or ""
    android_ver = _adb_shell("getprop ro.build.version.release") or ""
    hostname = f"{brand} {model}".strip() if brand and brand.lower() not in model.lower() else model
    os_ver = f"Android {android_ver}".strip() if android_ver else "Android"
    size_out = _adb_shell("wm size")
    m = re.search(r"(\\d+)x(\\d+)", size_out)
    sw, sh = (int(m.group(1)), int(m.group(2))) if m else (1080, 2400)
    return hostname, os_ver, sw, sh


def render_disconnected_phone_frame() -> tuple[bytes, int, int, int, int]:
    w, h = 540, 960
    img = Image.new("RGB", (w, h), (7, 11, 20))
    draw = ImageDraw.Draw(img)
    draw.text((40, 360), "TELEFON ADB KUTILMOQDA", fill=(56, 189, 248))
    draw.text((40, 405), "USB Debugging yoki Wireless Debugging yoqing", fill=(203, 213, 225))
    draw.text((40, 440), "Terminalda: adb connect IP:PORT", fill=(148, 163, 184))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=55)
    return buf.getvalue(), w, h, 1080, 2400


def capture_phone_frame_raw(cached_size: tuple[int, int]) -> tuple[bytes, int, int, int, int]:
    global _LATEST_IMAGE
    try:
        png_data = _adb_bytes(["exec-out", "screencap", "-p"], timeout=4.5)
        if not png_data or not png_data.startswith(b"\\x89PNG"):
            raise RuntimeError("No valid screencap")
        img = Image.open(io.BytesIO(png_data)).convert("RGB")
        actual_w, actual_h = img.size
        _LATEST_IMAGE = img
        out_w, out_h = actual_w, actual_h
        if out_w > 720:
            out_h = int(out_h * 720 / out_w)
            out_w = 720
            resized = img.resize((out_w, out_h), Image.BILINEAR)
        else:
            resized = img
        buf = io.BytesIO()
        resized.save(buf, format="JPEG", quality=48)
        return buf.getvalue(), out_w, out_h, actual_w, actual_h
    except Exception:
        _ensure_adb_device()
        jpg, w, h, sw, sh = render_disconnected_phone_frame()
        return jpg, w, h, cached_size[0] or sw, cached_size[1] or sh


def _get_foreground_package() -> str | None:
    out = _adb_shell("dumpsys window windows | grep -E 'mCurrentFocus|mFocusedApp' || dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity'", timeout=2.5)
    for m in re.finditer(r"([a-zA-Z0-9_]+(?:\\.[a-zA-Z0-9_]+)+)/", out):
        pkg = m.group(1)
        if not pkg.startswith("com.android.systemui"):
            return pkg
    return None


def _parse_instagram_media_session() -> dict | None:
    out = _adb_shell("dumpsys media_session", timeout=2.5)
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
            # Check if left side starts bright (white/light gray seekbar)
            left_bright = 0
            for lx in range(0, min(w // 10, 40), max(1, step_x)):
                r, g, b = px[lx, y]
                if r > 205 and g > 205 and b > 205:
                    left_bright += 1
            if left_bright == 0:
                continue
            # Scan contiguous bright pixels from left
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
            # Ensure it's a thin bar, not a bright white full card
            if ratio >= 0.06 and y + 6 < h:
                r_below, g_below, b_below = px[max(0, furthest_x // 2), y + 6]
                is_thin = not (r_below > 215 and g_below > 215 and b_below > 215)
                if is_thin and ratio > best_ratio:
                    best_ratio = ratio
        return best_ratio
    except Exception:
        return -1.0


def swipe_reel(direction: str, screen_w: int, screen_h: int):
    global _FORCE_FRAME
    x1 = int(screen_w * random.uniform(0.47, 0.54))
    x2 = int(screen_w * random.uniform(0.46, 0.54))
    if direction == "next":
        y1 = int(screen_h * random.uniform(0.75, 0.80))
        y2 = int(screen_h * random.uniform(0.18, 0.24))
    else:
        y1 = int(screen_h * random.uniform(0.24, 0.30))
        y2 = int(screen_h * random.uniform(0.76, 0.82))
    dur = random.randint(190, 250)
    _adb_shell(f"input swipe {x1} {y1} {x2} {y2} {dur}", timeout=3.0)
    _FORCE_FRAME = True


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
    pkg = pkg_map.get(a, app_name if "." in app_name else "")
    if not pkg:
        return f"Unknown Android app: {app_name}"
    _adb_shell(f"monkey -p {shlex.quote(pkg)} -c android.intent.category.LAUNCHER 1", timeout=4.0)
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
            "foregroundWindow": fg or "Android",
            "deviceType": "phone",
            "instagramAutoSkip": IG_STATE,
            "note": "Captured live Android phone screen",
        }

    if tool == "desktop_move":
        return f"Phone cursor target ({args.get('x', 0)}, {args.get('y', 0)})"

    if tool == "desktop_click":
        x = max(0, min(sw - 1, int(args.get("x", 0))))
        y = max(0, min(sh - 1, int(args.get("y", 0))))
        btn = str(args.get("button", "left"))
        if btn == "double":
            _adb_shell(f"input tap {x} {y} && sleep 0.08 && input tap {x} {y}", timeout=3.0)
        else:
            _adb_shell(f"input tap {x} {y}", timeout=3.0)
        _FORCE_FRAME = True
        return f"Tapped ({x}, {y}) on phone"

    if tool == "desktop_drag":
        sx = int(args.get("startX", sw // 2))
        sy = int(args.get("startY", int(sh * 0.75)))
        ex = int(args.get("endX", sw // 2))
        ey = int(args.get("endY", int(sh * 0.25)))
        _adb_shell(f"input swipe {sx} {sy} {ex} {ey} 250", timeout=3.5)
        _FORCE_FRAME = True
        return f"Swiped from ({sx}, {sy}) to ({ex}, {ey})"

    if tool == "desktop_scroll":
        direction = str(args.get("direction", "down")).lower()
        if direction == "down":
            swipe_reel("next", sw, sh)
        elif direction == "up":
            swipe_reel("prev", sw, sh)
        elif direction == "left":
            _adb_shell(f"input swipe {int(sw*0.8)} {sh//2} {int(sw*0.2)} {sh//2} 220", timeout=3.0)
        else:
            _adb_shell(f"input swipe {int(sw*0.2)} {sh//2} {int(sw*0.8)} {sh//2} 220", timeout=3.0)
        _FORCE_FRAME = True
        return f"Scrolled {direction} on phone"

    if tool == "desktop_type":
        text = str(args.get("text", ""))
        if text:
            escaped = text.replace("\\\\", "\\\\\\\\").replace(" ", "%s").replace("'", "\\\\'")
            _adb_shell(f"input text {shlex.quote(escaped)}", timeout=5.0)
        if args.get("enter"):
            _adb_shell("input keyevent KEYCODE_ENTER", timeout=3.0)
        _FORCE_FRAME = True
        return f"Typed {len(text)} chars on phone"

    if tool == "desktop_key":
        key = str(args.get("key", "enter"))
        kc = _map_android_keycode(key)
        if kc:
            _adb_shell(f"input keyevent {kc}", timeout=3.0)
            _FORCE_FRAME = True
            return f"Sent phone key {kc}"
        return f"Ignored unsupported phone key {key}"

    if tool == "open_app":
        url = str(args.get("url") or "").strip()
        if url:
            _adb_shell(f"am start -a android.intent.action.VIEW -d {shlex.quote(url)}", timeout=4.0)
            _FORCE_FRAME = True
            return f"Opened URL {url} on phone"
        res = _launch_android_app(str(args.get("app") or "instagram"))
        _FORCE_FRAME = True
        return res

    if tool == "browser_navigate":
        url = str(args.get("url") or "https://www.instagram.com/reels/")
        _adb_shell(f"am start -a android.intent.action.VIEW -d {shlex.quote(url)}", timeout=4.0)
        _FORCE_FRAME = True
        return f"Opened {url} on phone"

    if tool == "phone_action":
        action = str(args.get("action") or "").strip().lower()
        if action == "next_reel":
            swipe_reel("next", sw, sh)
            IG_STATE["skippedCount"] += 1
            IG_STATE["lastSkipAt"] = int(time.time() * 1000)
            IG_STATE["lastEvent"] = "Qo'lda keyingi Reel ga o'tkazildi"
            _IG_STATUS_DIRTY = True
            return "Swiped to next Instagram Reel"
        if action == "prev_reel":
            swipe_reel("prev", sw, sh)
            IG_STATE["lastEvent"] = "Oldingi Reel ga qaytarildi"
            _IG_STATUS_DIRTY = True
            return "Swiped to previous Reel"
        if action == "like_double_tap":
            cx, cy = sw // 2, sh // 2
            _adb_shell(f"input tap {cx} {cy} && sleep 0.08 && input tap {cx} {cy}", timeout=3.0)
            _FORCE_FRAME = True
            return "Double-tapped center to like"
        if action == "open_instagram":
            return _launch_android_app("instagram")
        if action == "home":
            _adb_shell("input keyevent KEYCODE_HOME", timeout=3.0)
            _FORCE_FRAME = True
            return "Pressed Android Home"
        if action == "back":
            _adb_shell("input keyevent KEYCODE_BACK", timeout=3.0)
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
        IG_STATE["lastEvent"] = (
            f"Instagram Avto-o'tkazish YOQILDI ({IG_STATE['mode']})"
            if IG_STATE["enabled"]
            else "Instagram Avto-o'tkazish o'chirildi"
        )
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
    hostname, os_ver, sw, sh = await asyncio.to_thread(get_phone_metadata)
    screen_size = [sw, sh]
    print(f"Connecting Android Phone ({hostname}, {os_ver}, {sw}x{sh}) to {WS_URI} ...")

    async with websockets.connect(WS_URI, max_size=16 * 1024 * 1024, ping_interval=8, ping_timeout=10) as ws:
        hello = {
            "type": "agent:hello",
            "deviceType": "phone",
            "hostname": hostname,
            "osVersion": os_ver,
            "username": "Android ADB",
            "screenWidth": sw,
            "screenHeight": sh,
            "instagramAutoSkip": IG_STATE,
        }
        await ws.send(json.dumps(hello))
        print("Phone connected! Streaming screen & watching Instagram Reels...")

        async def send_frames():
            global _FORCE_FRAME
            prev_jpg = None
            last_sent = 0.0
            while True:
                t0 = time.monotonic()
                jpg, w, h, cur_sw, cur_sh = await asyncio.to_thread(capture_phone_frame_raw, (screen_size[0], screen_size[1]))
                screen_size[0], screen_size[1] = cur_sw, cur_sh
                now = time.monotonic()
                forced = _FORCE_FRAME
                if forced:
                    _FORCE_FRAME = False
                if forced or prev_jpg is None or (now - last_sent) >= 1.5 or jpg != prev_jpg:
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
                        "desktopName": IG_STATE["foregroundApp"] or "Android",
                    }
                    await ws.send(json.dumps(payload))
                    prev_jpg = jpg
                    last_sent = now
                elapsed = time.monotonic() - t0
                await asyncio.sleep(max(0.08, 0.25 - elapsed))

        async def instagram_watcher():
            global _IG_STATUS_DIRTY
            prev_pos = -1
            prev_state = -1
            play_started_at = 0.0
            last_skip_mono = 0.0
            visual_max_ratio = 0.0
            visual_near_end_since = 0.0
            last_reel_seen_at = time.monotonic()
            last_reported_sig = None

            while True:
                await asyncio.sleep(0.35)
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
                fg = await asyncio.to_thread(_get_foreground_package)
                is_ig = bool(fg and "instagram" in fg.lower())
                IG_STATE["foregroundApp"] = fg
                IG_STATE["isInstagramActive"] = is_ig

                should_skip_reason = None
                if is_ig and (now - last_skip_mono) >= 2.8:
                    mode = IG_STATE["mode"]
                    # 1) MediaSession playback end / loop detection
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

                    # 2) Visual seekbar completion / loop detection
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

                    # 3) Explicit timer fallback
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
