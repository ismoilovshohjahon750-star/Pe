export function buildPythonPcAgent(wsUrl: string, token?: string | null): string {
  const finalWsUrl = token ? `${wsUrl}?token=${encodeURIComponent(token)}` : wsUrl;
  return `#!/usr/bin/env python3
"""
ClaudeWin 10 Pro — Real PC Live MCP Agent (Python)
Dependencies:
  pip install mss pillow pyautogui websockets
Run:
  python real-pc-agent.py
"""

import asyncio
import base64
import ctypes
import getpass
import io
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

import mss
import pyautogui
from PIL import Image, ImageDraw
import websockets

WS_URI = ${JSON.stringify(finalWsUrl)}
pyautogui.FAILSAFE = False

if os.name == "nt":
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def keep_windows_awake():
    if os.name == "nt":
        try:
            # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)
        except Exception:
            pass


def try_attach_input_desktop() -> tuple[bool, str]:
    if os.name != "nt":
        return False, "Default"
    try:
        user32 = ctypes.windll.user32
        h_desk = user32.OpenInputDesktop(0, False, 0x01FF)
        if not h_desk:
            h_desk = user32.OpenInputDesktop(0, False, 0x0001)
        if not h_desk:
            return True, "Winlogon"
        name_buf = ctypes.create_unicode_buffer(128)
        needed = ctypes.c_ulong(0)
        desk_name = "Default"
        if user32.GetUserObjectInformationW(h_desk, 2, name_buf, ctypes.sizeof(name_buf), ctypes.byref(needed)):
            desk_name = name_buf.value or "Default"
        user32.SetThreadDesktop(h_desk)
        user32.CloseDesktop(h_desk)
        is_locked = desk_name.lower() in ("winlogon", "screen-saver")
        return is_locked, desk_name
    except Exception:
        return False, "Default"


def render_locked_frame() -> tuple[int, int, bytes]:
    w, h = 960, 540
    img = Image.new("RGB", (w, h), (7, 11, 20))
    draw = ImageDraw.Draw(img)
    draw.text((60, 190), "PC QULFLANGAN (Win+L)", fill=(56, 189, 248))
    draw.text((60, 232), "Aloqa faol: fonda buyruqlar ishlayapti.", fill=(203, 213, 225))
    draw.text((60, 264), "Jonli Winlogon ekrani va PIN kiritish uchun JarvisPcAgent-Setup.bat (Servis) dan foydalaning.", fill=(148, 163, 184))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=55)
    return w, h, buf.getvalue()


_MSS_SCT = None


def _get_mss():
    global _MSS_SCT
    if _MSS_SCT is None:
        _MSS_SCT = mss.mss()
    return _MSS_SCT


def capture_frame_raw() -> tuple[bytes, int, int, int, int, int, int, bool, str]:
    keep_windows_awake()
    is_locked, desk_name = try_attach_input_desktop()
    try:
        sct = _get_mss()
        monitor = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
        raw = sct.grab(monitor)
        actual_w, actual_h = raw.width, raw.height
        img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
        out_w, out_h = actual_w, actual_h
        if out_w > 1280:
            out_h = int(out_h * 1280 / out_w)
            out_w = 1280
            img = img.resize((out_w, out_h), Image.BILINEAR)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=50)
        try:
            cx, cy = pyautogui.position()
        except Exception:
            cx, cy = 0, 0
        return buf.getvalue(), out_w, out_h, actual_w, actual_h, int(cx), int(cy), bool(is_locked), desk_name
    except Exception:
        global _MSS_SCT
        _MSS_SCT = None
        w, h, jpg = render_locked_frame()
        return jpg, w, h, w, h, 0, 0, True, "Winlogon"


def capture_frame_payload() -> dict:
    jpg, w, h, sw, sh, cx, cy, is_locked, desk_name = capture_frame_raw()
    return {
        "type": "agent:frame",
        "mimeType": "image/jpeg",
        "width": w,
        "height": h,
        "screenWidth": sw,
        "screenHeight": sh,
        "data": base64.b64encode(jpg).decode("ascii"),
        "cursorX": cx,
        "cursorY": cy,
        "timestamp": int(time.time() * 1000),
        "locked": is_locked,
        "desktopName": desk_name,
    }


def _win32_unicode_type(text: str):
    import ctypes.wintypes as wt

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wt.WORD),
            ("wScan", wt.WORD),
            ("dwFlags", wt.DWORD),
            ("time", wt.DWORD),
            ("dwExtraInfo", ctypes.POINTER(ctypes.c_ulong)),
        ]

    class INPUT_UNION(ctypes.Union):
        _fields_ = [("ki", KEYBDINPUT)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wt.DWORD), ("union", INPUT_UNION)]

    KEYEVENTF_UNICODE = 0x0004
    KEYEVENTF_KEYUP = 0x0002
    INPUT_KEYBOARD = 1
    extra = ctypes.c_ulong(0)
    delay = 0.002 if len(text) > 36 else 0.006
    for ch in text:
        if ch == "\\r":
            continue
        if ch == "\\n":
            pyautogui.press("enter")
            time.sleep(delay)
            continue
        if ch == "\\t":
            pyautogui.press("tab")
            time.sleep(delay)
            continue
        code = ord(ch)
        down = INPUT(INPUT_KEYBOARD, INPUT_UNION(ki=KEYBDINPUT(0, code, KEYEVENTF_UNICODE, 0, ctypes.pointer(extra))))
        up = INPUT(INPUT_KEYBOARD, INPUT_UNION(ki=KEYBDINPUT(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, ctypes.pointer(extra))))
        arr = (INPUT * 2)(down, up)
        ctypes.windll.user32.SendInput(2, arr, ctypes.sizeof(INPUT))
        time.sleep(delay)


def _get_foreground_title() -> str:
    if os.name != "nt":
        return ""
    try:
        hwnd = ctypes.windll.user32.GetForegroundWindow()
        if not hwnd:
            return ""
        n = ctypes.windll.user32.GetWindowTextLengthW(hwnd)
        if n <= 0:
            return ""
        buf = ctypes.create_unicode_buffer(n + 1)
        ctypes.windll.user32.GetWindowTextW(hwnd, buf, n + 1)
        return buf.value
    except Exception:
        return ""


def _list_windows_nt() -> list:
    if os.name != "nt":
        return []
    user32 = ctypes.windll.user32
    fg = user32.GetForegroundWindow()
    results = []

    class RECT(ctypes.Structure):
        _fields_ = [
            ("left", ctypes.c_long),
            ("top", ctypes.c_long),
            ("right", ctypes.c_long),
            ("bottom", ctypes.c_long),
        ]

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def enum_cb(hwnd, _lp):
        if not user32.IsWindowVisible(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if n <= 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        title = buf.value.strip()
        if not title:
            return True
        rc = RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rc)):
            return True
        w, h = rc.right - rc.left, rc.bottom - rc.top
        if w <= 0 or h <= 0:
            return True
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        results.append({
            "windowId": str(int(hwnd)),
            "title": title,
            "pid": int(pid.value),
            "x": int(rc.left),
            "y": int(rc.top),
            "width": int(w),
            "height": int(h),
            "active": hwnd == fg,
        })
        return True

    user32.EnumWindows(enum_cb, 0)
    return results


def run_tool(tool: str, args: dict):
    try_attach_input_desktop()
    if tool == "desktop_screenshot":
        try:
            w, h = pyautogui.size()
        except Exception:
            w, h = 960, 540
        return {"width": w, "height": h, "foregroundWindow": _get_foreground_title(), "note": "Captured live real PC frame"}

    if tool == "desktop_move":
        pyautogui.moveTo(int(args.get("x", 0)), int(args.get("y", 0)))
        return f"Moved cursor to ({args.get('x', 0)}, {args.get('y', 0)})"

    if tool == "desktop_click":
        x = int(args.get("x", 0))
        y = int(args.get("y", 0))
        btn = str(args.get("button", "left"))
        if btn == "right":
            pyautogui.click(x=x, y=y, button="right")
        elif btn == "double":
            pyautogui.doubleClick(x=x, y=y)
        else:
            pyautogui.click(x=x, y=y, button="left")
        return f"Clicked {btn} at ({x}, {y}) foreground={_get_foreground_title()}"

    if tool == "desktop_drag":
        sx = int(args.get("startX", 0))
        sy = int(args.get("startY", 0))
        ex = int(args.get("endX", 0))
        ey = int(args.get("endY", 0))
        btn = str(args.get("button", "left"))
        pyautogui.moveTo(sx, sy)
        pyautogui.dragTo(ex, ey, duration=0.25, button="right" if btn == "right" else "left")
        return f"Dragged {btn} from ({sx}, {sy}) to ({ex}, {ey})"

    if tool == "desktop_scroll":
        x = int(args.get("x", 640))
        y = int(args.get("y", 360))
        clicks = int(args.get("clicks", 3))
        direction = str(args.get("direction", "down"))
        amount = 120 * clicks if direction == "up" else -120 * clicks
        pyautogui.scroll(amount, x=x, y=y)
        return f"Scrolled {direction} at ({x}, {y})"

    if tool == "desktop_type":
        text = str(args.get("text", ""))
        if os.name == "nt":
            _win32_unicode_type(text)
        else:
            pyautogui.write(text, interval=0.005)
        if args.get("enter"):
            pyautogui.press("enter")
        return f"Typed {len(text)} chars into {_get_foreground_title()}"

    if tool == "desktop_key":
        key = str(args.get("key", "enter"))
        if key.lower() == "win+l" and os.name == "nt":
            ctypes.windll.user32.LockWorkStation()
            return "Locked workstation (Win+L)"
        key_map = {
            "enter": "enter",
            "return": "enter",
            "space": "space",
            " ": "space",
            "tab": "tab",
            "escape": "esc",
            "esc": "esc",
            "backspace": "backspace",
            "delete": "delete",
            "del": "delete",
            "insert": "insert",
            "home": "home",
            "end": "end",
            "pageup": "pageup",
            "prior": "pageup",
            "pagedown": "pagedown",
            "next": "pagedown",
            "arrowup": "up",
            "up": "up",
            "arrowdown": "down",
            "down": "down",
            "arrowleft": "left",
            "left": "left",
            "arrowright": "right",
            "right": "right",
            "win": "win",
            "super": "win",
            "super_l": "win",
            "meta": "win",
            "control": "ctrl",
        }
        if "+" in key:
            parts = [key_map.get(p.strip().lower(), p.strip().lower()) for p in key.split("+") if p.strip()]
            pyautogui.hotkey(*parts)
        else:
            pyautogui.press(key_map.get(key.strip().lower(), key.strip().lower()))
        return f"Sent key {key}"

    if tool == "window_list":
        return {"windows": _list_windows_nt()}

    if tool == "window_control":
        if os.name != "nt":
            return "window_control is only supported on Windows"
        wins = _list_windows_nt()
        q = str(args.get("windowId") or "active").strip()
        target = next((w for w in wins if w["windowId"] == q), None)
        if not target:
            target = next((w for w in wins if q.lower() in w["title"].lower()), None)
        if not target and q.lower() == "active":
            target = next((w for w in wins if w["active"]), None)
        if not target:
            raise ValueError(f"Window not found: {q}")
        hwnd = int(target["windowId"])
        act = str(args.get("action") or "focus").lower()
        user32 = ctypes.windll.user32
        if act == "minimize":
            user32.ShowWindow(hwnd, 6)
        elif act == "maximize":
            user32.ShowWindow(hwnd, 3)
            user32.SetForegroundWindow(hwnd)
        elif act == "close":
            user32.PostMessageW(hwnd, 0x0010, 0, 0)
        elif act in ("move", "resize"):
            nx = int(args.get("x", target["x"]))
            ny = int(args.get("y", target["y"]))
            nw = int(args.get("width", target["width"]))
            nh = int(args.get("height", target["height"]))
            user32.MoveWindow(hwnd, nx, ny, nw, nh, True)
        else:
            user32.ShowWindow(hwnd, 9)
            user32.SetForegroundWindow(hwnd)
        return f"{act} on {target['title']}"

    if tool == "unlock_pc":
        pin = str(args.get("pin") or "")
        wake = bool(args.get("wake", True))
        if wake:
            pyautogui.press("space")
            time.sleep(0.3)
            pyautogui.press("esc")
            time.sleep(0.2)
        if pin:
            pyautogui.write(pin, interval=0.01)
            pyautogui.press("enter")
            return f"Unlocked PC with PIN/password ({len(pin)} chars)"
        return "Woke up PC lock screen"

    if tool == "browser_navigate":
        url = str(args.get("url", "https://modelcontextprotocol.io"))
        webbrowser.open(url)
        return f"Opened {url}"

    if tool == "open_app":
        app = str(args.get("app", "")).lower()
        if args.get("command"):
            subprocess.Popen(str(args["command"]), shell=True)
            return f"Started {args['command']}"
        if app in ("edge", "chromium", "chrome", "browser"):
            url = str(args.get("url") or "https://modelcontextprotocol.io")
            webbrowser.open(url)
            return "Opened browser"
        if app in ("notepad", "mousepad", "editor"):
            target = str(args.get("filePath") or "")
            cmd = ["notepad.exe", target] if os.name == "nt" else ["xdg-open", target or "."]
            subprocess.Popen([c for c in cmd if c])
            return "Opened editor"
        if app in ("explorer", "files"):
            target = str(args.get("filePath") or str(Path.home() / "Desktop"))
            if os.name == "nt":
                os.startfile(target)
            else:
                subprocess.Popen(["xdg-open", target])
            return "Opened files"
        if app in ("calculator", "calc", "galculator"):
            subprocess.Popen("calc.exe" if os.name == "nt" else "galculator", shell=True)
            return "Opened calculator"
        subprocess.Popen("powershell.exe" if os.name == "nt" else "bash", shell=True)
        return "Opened terminal"

    if tool in ("run_bash", "run_powershell"):
        cmd = str(args.get("command", ""))
        cwd = str(args.get("cwd") or Path.home())
        timeout_sec = max(5, min(115, int(args.get("timeoutMs", 60000)) // 1000))
        if args.get("background"):
            if os.name == "nt" and tool == "run_powershell":
                p = subprocess.Popen(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd], cwd=cwd)
            else:
                p = subprocess.Popen(cmd, cwd=cwd, shell=True)
            return f"Started background process (pid {p.pid})"
        if os.name == "nt" and tool == "run_powershell":
            proc = subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd],
                cwd=cwd,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        else:
            proc = subprocess.run(
                cmd,
                cwd=cwd,
                shell=True,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        return (proc.stdout or "") + (proc.stderr or "")

    if tool == "file_list":
        target = Path(str(args.get("path") or (Path.home() / "Desktop")))
        entries = []
        for entry in target.iterdir():
            st = entry.stat()
            entries.append({
                "Name": entry.name,
                "FullName": str(entry),
                "Length": st.st_size,
                "PSIsContainer": entry.is_dir(),
            })
        return json.dumps(entries)

    if tool == "file_read":
        return Path(str(args["path"])).read_text(encoding="utf-8", errors="replace")

    if tool == "file_write":
        p = Path(str(args["path"]))
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(str(args.get("content", "")), encoding="utf-8")
        return f"Wrote {p}"

    if tool == "file_delete":
        p = Path(str(args["path"]))
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        elif p.exists():
            p.unlink()
        return f"Deleted {p}"

    raise ValueError(f"Unsupported tool: {tool}")


class ShutdownRequested(Exception):
    pass


async def connect_once():
    keep_windows_awake()
    print(f"Connecting real PC to {WS_URI} ...")
    async with websockets.connect(WS_URI, max_size=16 * 1024 * 1024, ping_interval=8, ping_timeout=10) as ws:
        try:
            w, h = pyautogui.size()
        except Exception:
            w, h = 1280, 720
        hello = {
            "type": "agent:hello",
            "hostname": socket.gethostname(),
            "osVersion": f"{platform.system()} {platform.release()}",
            "username": getpass.getuser(),
            "screenWidth": int(w),
            "screenHeight": int(h),
        }
        await ws.send(json.dumps(hello))
        print("Connected! Streaming live screen & listening for MCP commands...")

        async def send_frames():
            prev_jpg = None
            prev_locked = None
            last_sent = 0.0
            while True:
                t0 = time.monotonic()
                jpg, w, h, sw, sh, cx, cy, is_locked, desk_name = await asyncio.to_thread(capture_frame_raw)
                now = time.monotonic()
                if prev_jpg is None or is_locked != prev_locked or (now - last_sent) >= 1.8 or jpg != prev_jpg:
                    payload = {
                        "type": "agent:frame",
                        "mimeType": "image/jpeg",
                        "width": w,
                        "height": h,
                        "screenWidth": sw,
                        "screenHeight": sh,
                        "data": base64.b64encode(jpg).decode("ascii"),
                        "cursorX": cx,
                        "cursorY": cy,
                        "timestamp": int(time.time() * 1000),
                        "locked": is_locked,
                        "desktopName": desk_name,
                    }
                    await ws.send(json.dumps(payload))
                    prev_jpg = jpg
                    prev_locked = is_locked
                    last_sent = now
                elapsed = time.monotonic() - t0
                await asyncio.sleep(max(0.02, 0.065 - elapsed))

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
                            "data": "Disconnected PC agent",
                        }))
                        await ws.close()
                        raise ShutdownRequested("Disconnected by user")
                    try:
                        out = await asyncio.to_thread(run_tool, tool_name, msg.get("args") or {})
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

        await asyncio.gather(send_frames(), recv_commands())


async def main():
    while True:
        try:
            await connect_once()
        except ShutdownRequested:
            print("Disconnected by user. Run the agent again to reconnect.")
            break
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            print(f"Connection interrupted ({exc}), reconnecting in 1s...")
            await asyncio.sleep(1)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("Stopped.")
        sys.exit(0)
`;
}
