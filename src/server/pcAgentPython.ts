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
import glob
import shutil
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path


def _ensure_linux_x11_env():
    if os.name == "nt":
        return
    if not os.environ.get("DISPLAY"):
        x_socks = sorted(glob.glob("/tmp/.X11-unix/X*"))
        if x_socks:
            disp_num = os.path.basename(x_socks[0]).lstrip("X")
            if disp_num.isdigit():
                os.environ["DISPLAY"] = f":{disp_num}"
        if not os.environ.get("DISPLAY"):
            os.environ["DISPLAY"] = ":0"

    cur_xauth = os.environ.get("XAUTHORITY", "")
    if cur_xauth and os.path.isfile(cur_xauth):
        return

    candidates = []
    sudo_user = os.environ.get("SUDO_USER", "").strip()
    if sudo_user:
        candidates.append(f"/home/{sudo_user}/.Xauthority")
    candidates.append(str(Path.home() / ".Xauthority"))

    # Inspect /proc for active Xorg/Xwayland -auth argument
    try:
        for cmdline_path in glob.glob("/proc/[0-9]*/cmdline"):
            try:
                raw = Path(cmdline_path).read_bytes()
                parts = [p.decode("utf-8", errors="ignore") for p in raw.split(b"\\x00") if p]
                if not parts:
                    continue
                exe_name = os.path.basename(parts[0])
                if exe_name in ("Xorg", "X", "Xwayland", "Xvfb") and "-auth" in parts:
                    idx = parts.index("-auth")
                    if idx + 1 < len(parts):
                        candidates.append(parts[idx + 1])
            except Exception:
                continue
    except Exception:
        pass

    candidates.extend(sorted(glob.glob("/home/*/.Xauthority")))
    candidates.extend(sorted(glob.glob("/run/user/*/gdm/Xauthority")))
    candidates.extend(sorted(glob.glob("/run/user/*/.Xauthority")))
    candidates.extend(sorted(glob.glob("/run/lightdm/*/*")))
    candidates.extend(sorted(glob.glob("/var/run/lightdm/*/*")))
    candidates.append("/root/.Xauthority")

    for cand in candidates:
        if cand and os.path.isfile(cand):
            os.environ["XAUTHORITY"] = cand
            return

    # Fallback: ensure file exists so python-xlib Xauthority() does not raise FileNotFoundError
    fallback_xauth = str(Path.home() / ".Xauthority")
    try:
        Path(fallback_xauth).touch(exist_ok=True)
        os.environ["XAUTHORITY"] = fallback_xauth
    except Exception:
        pass


_ensure_linux_x11_env()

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
    img.save(buf, format="JPEG", quality=90, subsampling=0)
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
        if out_w > 3840:
            out_h = int(out_h * 3840 / out_w)
            out_w = 3840
            img = img.resize((out_w, out_h), Image.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=90, subsampling=0)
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


_FORCE_FRAME = False


def _is_terminal_title(title: str) -> bool:
    low = (title or "").lower()
    return any(tok in low for tok in ("powershell", "command prompt", "cmd.exe", "terminal", "bash", "ubuntu", "wsl"))


def _clipboard_get() -> str:
    if os.name == "nt":
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command", "Get-Clipboard -Raw"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        return proc.stdout or ""
    proc = subprocess.run("xclip -o -selection clipboard 2>/dev/null || xsel -ob 2>/dev/null || true", shell=True, capture_output=True, text=True, timeout=5)
    return proc.stdout or ""


def _clipboard_set(text: str):
    if os.name == "nt":
        encoded = base64.b64encode(text.encode("utf-8")).decode("ascii")
        cmd = f"[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('{encoded}')) | Set-Clipboard"
        subprocess.run(["powershell.exe", "-NoProfile", "-Command", cmd], capture_output=True, timeout=5)
        return
    b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")
    subprocess.run(f"printf '%s' '{b64}' | base64 -d | xclip -i -selection clipboard 2>/dev/null || printf '%s' '{b64}' | base64 -d | xsel -ib 2>/dev/null || true", shell=True, timeout=5)


def _win32_unicode_type(text: str, is_locked: bool = False):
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
    is_terminal = _is_terminal_title(_get_foreground_title())
    for ch in text:
        if ch == "\\r":
            continue
        if ch == "\\n":
            if not is_locked and not is_terminal:
                pyautogui.hotkey("shift", "enter")
            else:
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
        try:
            proc = subprocess.run(
                ["xdotool", "getactivewindow", "getwindowname"],
                capture_output=True,
                text=True,
                timeout=2,
            )
            if proc.returncode == 0:
                return (proc.stdout or "").strip()
        except Exception:
            pass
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


def _list_windows_linux() -> list:
    if os.name == "nt":
        return []
    try:
        proc = subprocess.run(
            ["wmctrl", "-lGpx"],
            capture_output=True,
            text=True,
            timeout=3,
        )
        if proc.returncode != 0:
            return []
        active_title = _get_foreground_title()
        results = []
        for line in (proc.stdout or "").splitlines():
            parts = line.split(None, 8)
            if len(parts) < 9:
                continue
            wid, _desk, pid_str, x_str, y_str, w_str, h_str, _cls, title = parts
            title = title.strip()
            if not title:
                continue
            try:
                results.append({
                    "windowId": wid,
                    "title": title,
                    "pid": int(pid_str),
                    "x": int(x_str),
                    "y": int(y_str),
                    "width": int(w_str),
                    "height": int(h_str),
                    "active": bool(active_title and title == active_title),
                })
            except ValueError:
                continue
        return results
    except Exception:
        return []


def _list_windows_nt() -> list:
    if os.name != "nt":
        return _list_windows_linux()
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


def _focus_matching_window(keywords: list[str]) -> str:
    if not keywords:
        return ""
    wins = _list_windows_nt()
    if os.name != "nt":
        for w in wins:
            title = w.get("title", "")
            tlow = title.lower()
            if any(k.lower() in tlow for k in keywords if k):
                subprocess.run(["wmctrl", "-ia", str(w["windowId"])], capture_output=True, timeout=2)
                return title
        return ""
    user32 = ctypes.windll.user32
    for w in wins:
        title = w.get("title", "")
        if "JarvisPcAgent" in title:
            continue
        tlow = title.lower()
        if any(k.lower() in tlow for k in keywords if k):
            hwnd = int(w["windowId"])
            user32.ShowWindow(hwnd, 9)
            user32.BringWindowToTop(hwnd)
            user32.SetForegroundWindow(hwnd)
            return title
    return ""


def _wait_and_focus_window(keywords: list[str], timeout_s: float = 1.8) -> str:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        found = _focus_matching_window(keywords)
        if found:
            return found
        time.sleep(0.22)
    return ""


def _resolve_windows_app(app: str) -> tuple[str, list[str]]:
    a = (app or "").strip().lower()
    mapping = {
        "edge": ("msedge.exe", ["Microsoft Edge", "Edge"]),
        "msedge": ("msedge.exe", ["Microsoft Edge", "Edge"]),
        "chrome": ("chrome.exe", ["Google Chrome", "Chrome"]),
        "notepad": ("notepad.exe", ["Notepad", "Bloknot"]),
        "mousepad": ("notepad.exe", ["Notepad", "Bloknot"]),
        "editor": ("notepad.exe", ["Notepad", "Bloknot"]),
        "explorer": ("explorer.exe", ["File Explorer", "Explorer", "Desktop", "Documents", "This PC"]),
        "files": ("explorer.exe", ["File Explorer", "Explorer", "Desktop", "Documents", "This PC"]),
        "calculator": ("calc.exe", ["Calculator", "Kalkulyator"]),
        "calc": ("calc.exe", ["Calculator", "Kalkulyator"]),
        "galculator": ("calc.exe", ["Calculator", "Kalkulyator"]),
        "paint": ("mspaint.exe", ["Paint"]),
        "mspaint": ("mspaint.exe", ["Paint"]),
        "taskmgr": ("taskmgr.exe", ["Task Manager"]),
        "settings": ("cmd.exe /c start \"\" ms-settings:", ["Settings", "Parametr"]),
        "cmd": ("cmd.exe", ["Command Prompt", "cmd.exe"]),
        "powershell": ("powershell.exe", ["PowerShell", "Terminal"]),
        "terminal": ("powershell.exe", ["PowerShell", "Terminal"]),
        "code": ("cmd.exe /c start \"\" code", ["Visual Studio Code"]),
        "vscode": ("cmd.exe /c start \"\" code", ["Visual Studio Code"]),
        "word": ("cmd.exe /c start \"\" winword", ["Word"]),
        "winword": ("cmd.exe /c start \"\" winword", ["Word"]),
        "excel": ("cmd.exe /c start \"\" excel", ["Excel"]),
        "powerpoint": ("cmd.exe /c start \"\" powerpnt", ["PowerPoint"]),
    }
    if a in mapping:
        return mapping[a]
    if a:
        return (f'cmd.exe /c start "" "{a}"', [app])
    return ("powershell.exe", ["PowerShell", "Terminal"])


def run_tool(tool: str, args: dict):
    global _FORCE_FRAME
    is_locked, _ = try_attach_input_desktop()
    if tool == "desktop_screenshot":
        try:
            w, h = pyautogui.size()
        except Exception:
            w, h = 960, 540
        open_wins = [win["title"] for win in _list_windows_nt()[:12]]
        _FORCE_FRAME = True
        return {
            "width": w,
            "height": h,
            "foregroundWindow": _get_foreground_title(),
            "openWindows": open_wins,
            "note": "Captured live real PC frame",
        }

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
        _FORCE_FRAME = True
        return f"Clicked {btn} at ({x}, {y}) foreground={_get_foreground_title()}"

    if tool == "desktop_drag":
        sx = int(args.get("startX", 0))
        sy = int(args.get("startY", 0))
        ex = int(args.get("endX", 0))
        ey = int(args.get("endY", 0))
        btn = str(args.get("button", "left"))
        pyautogui.moveTo(sx, sy)
        pyautogui.dragTo(ex, ey, duration=0.25, button="right" if btn == "right" else "left")
        _FORCE_FRAME = True
        return f"Dragged {btn} from ({sx}, {sy}) to ({ex}, {ey})"

    if tool == "desktop_scroll":
        x = int(args.get("x", 640))
        y = int(args.get("y", 360))
        clicks = int(args.get("clicks", 3))
        direction = str(args.get("direction", "down")).lower()
        if direction in ("left", "right"):
            delta = (120 * clicks) if direction == "right" else (-120 * clicks)
            if os.name == "nt":
                ctypes.windll.user32.SetCursorPos(x, y)
                ctypes.windll.user32.mouse_event(0x1000, 0, 0, ctypes.c_uint32(delta).value, 0)
            else:
                pyautogui.hscroll(clicks if direction == "right" else -clicks, x=x, y=y)
        else:
            amount = 120 * clicks if direction == "up" else -120 * clicks
            pyautogui.scroll(amount, x=x, y=y)
        _FORCE_FRAME = True
        return f"Scrolled {direction} at ({x}, {y})"

    if tool == "desktop_type":
        text = str(args.get("text", ""))
        use_paste = bool(args.get("paste"))
        if use_paste:
            if text:
                _clipboard_set(text)
                time.sleep(0.05)
                pyautogui.hotkey("ctrl", "v")
                time.sleep(0.06)
        elif os.name == "nt":
            _win32_unicode_type(text, is_locked)
        else:
            if text and shutil.which("xdotool"):
                subprocess.run(
                    ["xdotool", "type", "--clearmodifiers", "--delay", "4", "--", text],
                    capture_output=True,
                    timeout=10,
                )
            else:
                pyautogui.write(text, interval=0.005)
        if args.get("enter"):
            pyautogui.press("enter")
        _FORCE_FRAME = True
        return f"{'Pasted' if use_paste else 'Typed'} {len(text)} chars into {_get_foreground_title()}"

    if tool == "desktop_key":
        key = str(args.get("key", "enter"))
        if key.lower() == "win+l" and os.name == "nt":
            ctypes.windll.user32.LockWorkStation()
            _FORCE_FRAME = True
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
            "pgup": "pageup",
            "pagedown": "pagedown",
            "next": "pagedown",
            "pgdn": "pagedown",
            "arrowup": "up",
            "up": "up",
            "arrowdown": "down",
            "down": "down",
            "arrowleft": "left",
            "left": "left",
            "arrowright": "right",
            "right": "right",
            "equal": "=",
            "minus": "-",
            "plus": "+",
            "capslock": "capslock",
            "printscreen": "printscreen",
            "pause": "pause",
            "apps": "apps",
            "contextmenu": "apps",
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
        _FORCE_FRAME = True
        return f"Sent key {key}"

    if tool == "clipboard_get":
        return _clipboard_get()

    if tool == "clipboard_set":
        txt = str(args.get("text", ""))
        _clipboard_set(txt)
        return f"Copied {len(txt)} chars to clipboard"

    if tool == "window_list":
        return {"windows": _list_windows_nt()}

    if tool == "window_control":
        wins = _list_windows_nt()
        q = str(args.get("windowId") or "active").strip()
        target = next((w for w in wins if w["windowId"] == q), None)
        if not target:
            target = next((w for w in wins if q.lower() in w["title"].lower()), None)
        if not target and q.lower() == "active":
            target = next((w for w in wins if w["active"]), None)
        if not target:
            raise ValueError(f"Window not found: {q}")
        act = str(args.get("action") or "focus").lower()
        if os.name != "nt":
            wid = str(target["windowId"])
            if act == "minimize" and shutil.which("xdotool"):
                subprocess.run(["xdotool", "windowminimize", wid], capture_output=True, timeout=3)
            elif act == "maximize" and shutil.which("wmctrl"):
                subprocess.run(["wmctrl", "-ir", wid, "-b", "add,maximized_vert,maximized_horz"], capture_output=True, timeout=3)
                subprocess.run(["wmctrl", "-ia", wid], capture_output=True, timeout=3)
            elif act == "close" and shutil.which("wmctrl"):
                subprocess.run(["wmctrl", "-ic", wid], capture_output=True, timeout=3)
            elif act in ("move", "resize") and shutil.which("wmctrl"):
                nx = int(args.get("x", target["x"]))
                ny = int(args.get("y", target["y"]))
                nw = int(args.get("width", target["width"]))
                nh = int(args.get("height", target["height"]))
                subprocess.run(["wmctrl", "-ir", wid, "-e", f"0,{nx},{ny},{nw},{nh}"], capture_output=True, timeout=3)
            elif shutil.which("wmctrl"):
                subprocess.run(["wmctrl", "-ia", wid], capture_output=True, timeout=3)
            _FORCE_FRAME = True
            return f"{act} on {target['title']}"
        hwnd = int(target["windowId"])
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
        _FORCE_FRAME = True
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
            _FORCE_FRAME = True
            return f"Unlocked PC with PIN/password ({len(pin)} chars)"
        _FORCE_FRAME = True
        return "Woke up PC lock screen"

    if tool == "browser_navigate":
        url = str(args.get("url", "https://modelcontextprotocol.io"))
        webbrowser.open(url)
        focused = _wait_and_focus_window(["Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera"], 1.8)
        _FORCE_FRAME = True
        return f"Opened {url}" + (f" (focused: {focused})" if focused else "")

    if tool == "open_app":
        app = str(args.get("app", "")).lower()
        allow_dup = bool(args.get("allowDuplicate"))
        file_path = str(args.get("filePath") or "")
        url_arg = str(args.get("url") or "")
        if args.get("command"):
            subprocess.Popen(str(args["command"]), shell=True)
            _FORCE_FRAME = True
            return f"Started {args['command']}"
        if app in ("edge", "chromium", "chrome", "browser"):
            if not url_arg and not allow_dup:
                b_keys = ["Microsoft Edge", "Edge"] if app == "edge" else (["Google Chrome", "Chrome"] if app == "chrome" else ["Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera"])
                existing = _focus_matching_window(b_keys)
                if existing:
                    _FORCE_FRAME = True
                    return f"Focused existing browser window: {existing}"
            url = url_arg or "https://modelcontextprotocol.io"
            webbrowser.open(url)
            focused = _wait_and_focus_window(["Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera"], 1.8)
            _FORCE_FRAME = True
            return f"Opened browser ({url})" + (f" [{focused}]" if focused else "")
        if os.name == "nt":
            launch_cmd, keywords = _resolve_windows_app(app)
            if not file_path and not allow_dup:
                existing = _focus_matching_window(keywords)
                if existing:
                    _FORCE_FRAME = True
                    return f"Focused existing window: {existing}"
            if app in ("notepad", "mousepad", "editor") and file_path:
                subprocess.Popen(["notepad.exe", file_path])
            elif app in ("explorer", "files"):
                os.startfile(file_path or str(Path.home() / "Desktop"))
            else:
                subprocess.Popen(launch_cmd, shell=True)
            appeared = _wait_and_focus_window(keywords, 1.8)
            _FORCE_FRAME = True
            return f"Opened {app or 'app'}" + (f" (window: {appeared})" if appeared else "")
        if app in ("notepad", "mousepad", "editor"):
            editor_bin = next((b for b in ("mousepad", "xed", "gedit", "kate", "xdg-open") if shutil.which(b)), "xdg-open")
            subprocess.Popen([editor_bin, file_path or "."])
            _FORCE_FRAME = True
            return f"Opened {editor_bin}"
        if app in ("explorer", "files"):
            subprocess.Popen(["xdg-open", file_path or str(Path.home() / "Desktop")])
            _FORCE_FRAME = True
            return "Opened files"
        if app in ("calculator", "calc", "galculator"):
            calc_bin = next((b for b in ("galculator", "gnome-calculator", "qalculate-gtk", "xcalc") if shutil.which(b)), "galculator")
            subprocess.Popen([calc_bin])
            _FORCE_FRAME = True
            return f"Opened {calc_bin}"
        if app in ("terminal", "powershell", "cmd", "bash"):
            term_bin = next(
                (b for b in ("qterminal", "xfce4-terminal", "gnome-terminal", "konsole", "mate-terminal", "lxterminal", "xterm") if shutil.which(b)),
                None,
            )
            if term_bin:
                subprocess.Popen([term_bin])
                _FORCE_FRAME = True
                return f"Opened {term_bin}"
        if app and shutil.which(app):
            subprocess.Popen([app])
            _FORCE_FRAME = True
            return f"Opened {app}"
        subprocess.Popen("x-terminal-emulator || bash", shell=True)
        _FORCE_FRAME = True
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
    async with websockets.connect(WS_URI, max_size=32 * 1024 * 1024, ping_interval=8, ping_timeout=10) as ws:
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
            global _FORCE_FRAME
            prev_jpg = None
            prev_locked = None
            last_sent = 0.0
            while True:
                t0 = time.monotonic()
                jpg, w, h, sw, sh, cx, cy, is_locked, desk_name = await asyncio.to_thread(capture_frame_raw)
                now = time.monotonic()
                forced = _FORCE_FRAME
                if forced:
                    _FORCE_FRAME = False
                if forced or prev_jpg is None or is_locked != prev_locked or (now - last_sent) >= 1.8 or jpg != prev_jpg:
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
