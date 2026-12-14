import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCSharpPcAgentSource,
  buildExeBuilderBatchScript,
} from './pcAgentExeBuilder.ts';
import { buildKaliLinuxSetupScript } from './kaliAgentScript.ts';
import { buildPhoneAgentPython } from './phoneAgentPython.ts';
import { buildPhoneSetupScript } from './phoneAgentScript.ts';
import { buildPythonPcAgent } from './pcAgentPython.ts';

test('buildCSharpPcAgentSource produces C# 5 compatible service+session agent with Winlogon capture and SendInput unlock', () => {
  const cs = buildCSharpPcAgentSource('wss://example.com/agent-ws', 'tok123');
  assert.ok(cs.includes('wss://example.com/agent-ws?token=tok123'));
  assert.ok(cs.includes('PC QULFLANGAN (Win+L)'));
  assert.ok(cs.includes('ClientWebSocket'));
  assert.ok(cs.includes('ServiceBase'));
  assert.ok(cs.includes('OpenInputDesktop'));
  assert.ok(cs.includes('SetThreadDesktop'));
  assert.ok(cs.includes('SendInput'));
  assert.ok(cs.includes('LockWorkStation'));
  assert.ok(cs.includes('SetThreadExecutionState'));
  assert.ok(cs.includes('WTSGetActiveConsoleSessionId'));
  assert.ok(cs.includes('JarvisPcAgentShutdownEvent'));
  assert.ok(cs.includes('agent_disconnect'));
  assert.ok(cs.includes('LaunchInActiveUserSession'));
  assert.ok(cs.includes('KEYEVENTF_UNICODE'));
  assert.ok(cs.includes('window_list'));
  assert.ok(cs.includes('window_control'));
  assert.ok(cs.includes('desktop_drag'));
  assert.ok(cs.includes('STARTF_USESHOWWINDOW'));
  assert.ok(cs.includes('MOUSEEVENTF_HWHEEL'));
  assert.ok(cs.includes('_forceFramePush'));
  assert.ok(cs.includes('openWindows'));
  assert.ok(cs.includes('ApartmentState.STA'));
  assert.ok(cs.includes('System.Windows.Forms.Clipboard'));
  assert.ok(cs.includes('PasteText'));
  assert.ok(cs.includes('clipboard_get'));
  assert.ok(cs.includes('clipboard_set'));
  assert.ok(cs.includes('FindMatchingWindow'));
  assert.ok(cs.includes('WaitAndFocusWindow'));
  assert.ok(cs.includes('Focused existing window'));
  assert.ok(cs.includes('3840'));
  assert.ok(cs.includes('90L'));
  assert.ok(cs.includes('WasapiAudioBridge'));
  assert.ok(cs.includes('audio_stream'));
  const wasapiStart = cs.indexOf('internal static class WasapiAudioBridge');
  const wasapiEnd = cs.indexOf('internal static class Program');
  const wasapiBody = cs.slice(wasapiStart, wasapiEnd);
  assert.equal(wasapiBody.includes('_shutdownRequested'), false);
  assert.ok(cs.includes('while (true)'));
  // Every NativeWin32.<member> reference must be declared inside NativeWin32
  const nativeStart = cs.indexOf('internal static class NativeWin32');
  const nativeEnd = cs.indexOf('internal static class DesktopHelper');
  const nativeBody = cs.slice(nativeStart, nativeEnd);
  const refs = Array.from(new Set([...cs.matchAll(/NativeWin32\.([A-Za-z0-9_]+)/g)].map((m) => m[1])));
  const missingRefs = refs.filter((r) => !new RegExp(`\\b${r}\\b`).test(nativeBody));
  assert.deepEqual(missingRefs, []);
  // Ensure no C# 6+ syntax that would fail on .NET 4.x csc.exe
  assert.equal(/\$\"/.test(cs), false);
  assert.equal(/\?\./.test(cs), false);
  assert.equal(/\bout\s+var\b/.test(cs), false);
});

test('buildExeBuilderBatchScript builds with System.ServiceProcess and installs LocalSystem service with fallback', () => {
  const bat = buildExeBuilderBatchScript('https://example.com');
  assert.ok(bat.includes('https://example.com/api/real-pc-agent.cs'));
  assert.ok(bat.includes('/target:winexe'));
  assert.ok(bat.includes('/r:System.ServiceProcess.dll'));
  assert.ok(bat.includes('JarvisPcAgentService'));
  assert.ok(bat.includes('JarvisPcAgent.exe'));
  assert.ok(bat.includes('%ProgramData%'));
  const titleLine = bat.split('\n').find((l) => l.startsWith('title ')) || '';
  assert.equal(titleLine.includes('&'), false);
  assert.equal(titleLine.includes('—'), false);
});

test('buildPythonPcAgent includes Win+L lock, keepalive, DPI awareness, Unicode typing, window tools, and fast 1s auto-reconnect loop', () => {
  const py = buildPythonPcAgent('wss://example.com/agent-ws', 'abc');
  assert.ok(py.includes('wss://example.com/agent-ws?token=abc'));
  assert.ok(py.includes('render_locked_frame'));
  assert.ok(py.includes('PC QULFLANGAN (Win+L)'));
  assert.ok(py.includes('SetThreadExecutionState'));
  assert.ok(py.includes('SetProcessDpiAwareness'));
  assert.ok(py.includes('_win32_unicode_type'));
  assert.ok(py.includes('_FORCE_FRAME'));
  assert.ok(py.includes('openWindows'));
  assert.ok(py.includes('clipboard_get'));
  assert.ok(py.includes('clipboard_set'));
  assert.ok(py.includes('_focus_matching_window'));
  assert.ok(py.includes('Focused existing window'));
  assert.ok(py.includes('window_list'));
  assert.ok(py.includes('window_control'));
  assert.ok(py.includes('desktop_drag'));
  assert.ok(py.includes('LockWorkStation'));
  assert.ok(py.includes('agent_disconnect'));
  assert.ok(py.includes('ShutdownRequested'));
  assert.ok(py.includes('"locked"'));
  assert.ok(py.includes('reconnecting in 1s'));
  assert.ok(py.includes('_list_windows_linux'));
  assert.ok(py.includes('qterminal'));
  assert.ok(py.includes('_ensure_linux_x11_env'));
  assert.ok(py.includes('XAUTHORITY'));
  assert.ok(py.includes('3840'));
  assert.ok(py.includes('quality=90, subsampling=0'));
  assert.ok(py.includes('AudioStreamer'));
  assert.ok(py.includes('audio_stream'));
  assert.ok(py.includes('"VAD\\\\Process_Loopback"'));
});

test('buildKaliLinuxSetupScript generates PEP 668 safe bash installer with X11 tools and service modes', () => {
  const sh = buildKaliLinuxSetupScript('https://example.com/');
  assert.ok(sh.startsWith('#!/usr/bin/env bash'));
  assert.ok(sh.includes('https://example.com/api/real-pc-agent.py'));
  assert.ok(sh.includes('python3 -m venv'));
  assert.ok(sh.includes('XAUTHORITY'));
  assert.ok(sh.includes('xdotool'));
  assert.ok(sh.includes('wmctrl'));
  assert.ok(sh.includes('jarvis-kali-agent.service'));
  assert.ok(sh.includes('--service'));
  assert.ok(sh.includes('--background'));
  assert.ok(sh.includes('--stop'));
});

test('buildPhoneAgentPython includes ADB streaming, ADB-less fallback (su/rish/no-adb), phone actions, and Instagram Reels auto-skip', () => {
  const py = buildPhoneAgentPython('wss://example.com/agent-ws', 'tok999');
  assert.ok(py.includes('wss://example.com/agent-ws?token=tok999'));
  assert.ok(py.includes('"deviceType": "phone"'));
  assert.ok(py.includes('instagram_watcher'));
  assert.ok(py.includes('instagram_auto_skip'));
  assert.ok(py.includes('phone_action'));
  assert.ok(py.includes('_parse_instagram_media_session'));
  assert.ok(py.includes('_estimate_bottom_seekbar_progress'));
  assert.ok(py.includes('com.instagram.android'));
  assert.ok(py.includes('agent:instagram_status'));
  assert.ok(py.includes('screencap'));
  assert.ok(py.includes('_detect_control_backend'));
  assert.ok(py.includes('JARVIS_NO_ADB'));
  assert.ok(py.includes('render_no_adb_phone_frame'));
  assert.ok(py.includes('"no-adb"'));
  assert.ok(py.includes('"rish"'));
  assert.ok(py.includes('"su"'));
  assert.ok(py.includes('3840'));
  assert.ok(py.includes('quality=90, subsampling=0'));
});

test('buildPhoneSetupScript supports Termux/Linux ADB and auto-switches to JARVIS_NO_ADB=1 when ADB fails or is empty', () => {
  const sh = buildPhoneSetupScript('https://example.com/');
  assert.ok(sh.startsWith('#!/usr/bin/env bash'));
  assert.ok(sh.includes('https://example.com/api/real-phone-agent.py'));
  assert.ok(sh.includes('/data/data/com.termux'));
  assert.ok(sh.includes('android-tools'));
  assert.ok(sh.includes('adb version'));
  assert.ok(sh.includes('libc++'));
  assert.ok(sh.includes('download_file'));
  assert.ok(sh.includes('urllib.request'));
  assert.ok(sh.includes('ADB_TARGET'));
  assert.ok(sh.includes('JARVIS_NO_ADB=1'));
  assert.ok(sh.includes('--no-adb'));
  assert.ok(sh.includes('--background'));
  assert.ok(sh.includes('--stop'));
  assert.equal(sh.includes('exit 1'), false);
});
