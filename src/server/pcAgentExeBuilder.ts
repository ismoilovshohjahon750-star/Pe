export function buildCSharpPcAgentSource(wsUrl: string, token?: string | null): string {
  const finalWsUrl = token ? `${wsUrl}?token=${encodeURIComponent(token)}` : wsUrl;
  const escapedWsUrl = JSON.stringify(finalWsUrl);

  return `// ClaudeWin 10 Pro / J.A.R.V.I.S. — Native Windows Background PC Agent (.NET 4.5+)
// Compiled automatically to JarvisPcAgent.exe via built-in Windows csc.exe (C# 5 compatible)
// Supports LocalSystem Windows Service (--service) -> Console Session SYSTEM Agent (--session-agent)
// so Win+L (Winlogon) Lock Screen streams live and accepts PIN/password unlock without dropping connection.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace JarvisPcAgent
{
    internal static class NativeWin32
    {
        public const uint ES_CONTINUOUS = 0x80000000;
        public const uint ES_SYSTEM_REQUIRED = 0x00000001;

        public const int SM_CXSCREEN = 0;
        public const int SM_CYSCREEN = 1;

        public const int SRCCOPY = 0x00CC0020;
        public const int CAPTUREBLT = 0x40000000;

        public const int UOI_NAME = 2;
        public const uint DESKTOP_READOBJECTS = 0x0001;
        public const uint DESKTOP_CREATEWINDOW = 0x0002;
        public const uint DESKTOP_CREATEMENU = 0x0004;
        public const uint DESKTOP_HOOKCONTROL = 0x0008;
        public const uint DESKTOP_JOURNALRECORD = 0x0010;
        public const uint DESKTOP_JOURNALPLAYBACK = 0x0020;
        public const uint DESKTOP_ENUMERATE = 0x0040;
        public const uint DESKTOP_WRITEOBJECTS = 0x0080;
        public const uint DESKTOP_SWITCHDESKTOP = 0x0100;
        public const uint DESKTOP_ALL_ACCESS =
            DESKTOP_READOBJECTS | DESKTOP_CREATEWINDOW | DESKTOP_CREATEMENU |
            DESKTOP_HOOKCONTROL | DESKTOP_JOURNALRECORD | DESKTOP_JOURNALPLAYBACK |
            DESKTOP_ENUMERATE | DESKTOP_WRITEOBJECTS | DESKTOP_SWITCHDESKTOP;

        public const uint INPUT_MOUSE = 0;
        public const uint INPUT_KEYBOARD = 1;

        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
        public const uint KEYEVENTF_KEYUP = 0x0002;
        public const uint KEYEVENTF_UNICODE = 0x0004;
        public const uint KEYEVENTF_SCANCODE = 0x0008;

        public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        public const uint MOUSEEVENTF_LEFTUP = 0x0004;
        public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        public const uint MOUSEEVENTF_WHEEL = 0x0800;
        public const uint MOUSEEVENTF_HWHEEL = 0x1000;

        public const uint TOKEN_ALL_ACCESS = 0x000F01FF;
        public const uint MAXIMUM_ALLOWED = 0x02000000;
        public const int SecurityImpersonation = 2;
        public const int TokenPrimary = 1;
        public const int TokenSessionId = 12;
        public const uint CREATE_NO_WINDOW = 0x08000000;
        public const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        public const int STARTF_USESHOWWINDOW = 0x00000001;
        public const int SW_HIDE = 0;
        public const int SW_SHOWNORMAL = 1;
        public const int SW_MAXIMIZE = 3;
        public const int SW_MINIMIZE = 6;
        public const int SW_RESTORE = 9;
        public const uint WM_CLOSE = 0x0010;

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT
        {
            public uint type;
            public InputUnion U;
        }

        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();

        [DllImport("kernel32.dll")]
        public static extern uint SetThreadExecutionState(uint esFlags);

        [DllImport("kernel32.dll")]
        public static extern uint GetCurrentThreadId();

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetThreadDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool CloseDesktop(IntPtr hDesktop);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, byte[] pvInfo, int nLength, out int lpnLengthNeeded);

        [DllImport("user32.dll")]
        public static extern int GetSystemMetrics(int nIndex);

        [DllImport("user32.dll")]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);

        [DllImport("gdi32.dll")]
        public static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteObject(IntPtr hObject);

        [DllImport("gdi32.dll")]
        public static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, int dwRop);

        [DllImport("user32.dll")]
        public static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        public static extern bool SetCursorPos(int X, int Y);

        [DllImport("user32.dll")]
        public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        public static extern short VkKeyScan(char ch);

        [DllImport("user32.dll")]
        public static extern uint MapVirtualKey(uint uCode, uint uMapType);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool LockWorkStation();

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowTextLength(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);

        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll")]
        public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

        [DllImport("user32.dll")]
        public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll")]
        public static extern uint WTSGetActiveConsoleSessionId();

        [DllImport("wtsapi32.dll", SetLastError = true)]
        public static extern bool WTSQueryUserToken(uint SessionId, out IntPtr phToken);

        [DllImport("userenv.dll", SetLastError = true)]
        public static extern bool CreateEnvironmentBlock(out IntPtr lpEnvironment, IntPtr hToken, bool bInherit);

        [DllImport("userenv.dll", SetLastError = true)]
        public static extern bool DestroyEnvironmentBlock(IntPtr lpEnvironment);

        [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool GetUserProfileDirectory(IntPtr hToken, StringBuilder lpProfileDir, ref int lpcchSize);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool ImpersonateLoggedOnUser(IntPtr hToken);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool RevertToSelf();

        [DllImport("kernel32.dll")]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool CloseHandle(IntPtr hObject);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool DuplicateTokenEx(IntPtr hExistingToken, uint dwDesiredAccess, IntPtr lpTokenAttributes, int ImpersonationLevel, int TokenType, out IntPtr phNewToken);

        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, ref uint TokenInformation, int TokenInformationLength);

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool CreateProcessAsUser(
            IntPtr hToken,
            string lpApplicationName,
            string lpCommandLine,
            IntPtr lpProcessAttributes,
            IntPtr lpThreadAttributes,
            bool bInheritHandles,
            uint dwCreationFlags,
            IntPtr lpEnvironment,
            string lpCurrentDirectory,
            ref STARTUPINFO lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation);
    }

    internal static class DesktopHelper
    {
        public static bool SwitchThreadToInputDesktop(out string desktopName)
        {
            desktopName = "Default";
            IntPtr hDesk = NativeWin32.OpenInputDesktop(0, false, NativeWin32.DESKTOP_ALL_ACCESS);
            if (hDesk == IntPtr.Zero)
            {
                hDesk = NativeWin32.OpenInputDesktop(0, false, NativeWin32.DESKTOP_READOBJECTS | NativeWin32.DESKTOP_WRITEOBJECTS);
            }
            if (hDesk == IntPtr.Zero)
            {
                hDesk = NativeWin32.OpenInputDesktop(0, false, NativeWin32.DESKTOP_READOBJECTS);
            }
            if (hDesk == IntPtr.Zero)
            {
                desktopName = "Winlogon";
                return false;
            }

            try
            {
                byte[] buf = new byte[256];
                int needed = 0;
                if (NativeWin32.GetUserObjectInformation(hDesk, NativeWin32.UOI_NAME, buf, buf.Length, out needed) && needed > 2)
                {
                    string parsed = Encoding.Unicode.GetString(buf, 0, needed).TrimEnd('\\0');
                    if (!string.IsNullOrEmpty(parsed))
                    {
                        desktopName = parsed;
                    }
                }
                return NativeWin32.SetThreadDesktop(hDesk);
            }
            finally
            {
                NativeWin32.CloseDesktop(hDesk);
            }
        }

        public static bool IsLockDesktopName(string desktopName)
        {
            if (string.IsNullOrEmpty(desktopName)) return false;
            return desktopName.Equals("Winlogon", StringComparison.OrdinalIgnoreCase)
                || desktopName.Equals("Screen-saver", StringComparison.OrdinalIgnoreCase);
        }

        public static string LockWorkStationAsActiveUser()
        {
            uint sid = NativeWin32.WTSGetActiveConsoleSessionId();
            IntPtr userToken = IntPtr.Zero;
            if (sid != 0xFFFFFFFF && NativeWin32.WTSQueryUserToken(sid, out userToken))
            {
                try
                {
                    if (NativeWin32.ImpersonateLoggedOnUser(userToken))
                    {
                        try
                        {
                            if (NativeWin32.LockWorkStation())
                            {
                                return "Locked workstation (Win+L)";
                            }
                        }
                        finally
                        {
                            NativeWin32.RevertToSelf();
                        }
                    }

                    NativeWin32.STARTUPINFO si = new NativeWin32.STARTUPINFO();
                    si.cb = Marshal.SizeOf(typeof(NativeWin32.STARTUPINFO));
                    si.lpDesktop = "winsta0\\\\default";
                    si.dwFlags = NativeWin32.STARTF_USESHOWWINDOW;
                    si.wShowWindow = NativeWin32.SW_HIDE;
                    NativeWin32.PROCESS_INFORMATION pi;
                    string cmd = "rundll32.exe user32.dll,LockWorkStation";
                    if (NativeWin32.CreateProcessAsUser(
                        userToken,
                        null,
                        cmd,
                        IntPtr.Zero,
                        IntPtr.Zero,
                        false,
                        NativeWin32.CREATE_NO_WINDOW,
                        IntPtr.Zero,
                        null,
                        ref si,
                        out pi))
                    {
                        if (pi.hThread != IntPtr.Zero) NativeWin32.CloseHandle(pi.hThread);
                        if (pi.hProcess != IntPtr.Zero) NativeWin32.CloseHandle(pi.hProcess);
                        return "Locked workstation via user session (Win+L)";
                    }
                }
                finally
                {
                    NativeWin32.CloseHandle(userToken);
                }
            }

            if (NativeWin32.LockWorkStation())
            {
                return "Locked workstation (Win+L)";
            }
            return "LockWorkStation requested";
        }

        public static string GetActiveUserProfileDir()
        {
            uint sid = NativeWin32.WTSGetActiveConsoleSessionId();
            IntPtr userToken = IntPtr.Zero;
            if (sid != 0xFFFFFFFF && NativeWin32.WTSQueryUserToken(sid, out userToken))
            {
                try
                {
                    int len = 512;
                    StringBuilder sb = new StringBuilder(len);
                    if (NativeWin32.GetUserProfileDirectory(userToken, sb, ref len))
                    {
                        string dir = sb.ToString();
                        if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir)) return dir;
                    }
                }
                catch
                {
                }
                finally
                {
                    NativeWin32.CloseHandle(userToken);
                }
            }
            return Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        }

        public static string GetActiveUserDesktopDir()
        {
            string profile = GetActiveUserProfileDir();
            if (!string.IsNullOrEmpty(profile))
            {
                string desktop = Path.Combine(profile, "Desktop");
                if (Directory.Exists(desktop)) return desktop;
                return profile;
            }
            return Environment.GetFolderPath(Environment.SpecialFolder.Desktop);
        }

        public static string GetActiveUserDisplayName()
        {
            uint sid = NativeWin32.WTSGetActiveConsoleSessionId();
            IntPtr userToken = IntPtr.Zero;
            if (sid != 0xFFFFFFFF && NativeWin32.WTSQueryUserToken(sid, out userToken))
            {
                try
                {
                    using (System.Security.Principal.WindowsIdentity id = new System.Security.Principal.WindowsIdentity(userToken))
                    {
                        if (!string.IsNullOrEmpty(id.Name)) return id.Name;
                    }
                }
                catch
                {
                }
                finally
                {
                    NativeWin32.CloseHandle(userToken);
                }
            }
            return Environment.UserName;
        }

        public static bool LaunchInActiveUserSession(string commandLine, string workDir, bool hideWindow)
        {
            uint sid = NativeWin32.WTSGetActiveConsoleSessionId();
            IntPtr userToken = IntPtr.Zero;
            IntPtr dupToken = IntPtr.Zero;
            IntPtr envBlock = IntPtr.Zero;
            if (sid != 0xFFFFFFFF && NativeWin32.WTSQueryUserToken(sid, out userToken))
            {
                try
                {
                    if (!NativeWin32.DuplicateTokenEx(
                        userToken,
                        NativeWin32.MAXIMUM_ALLOWED,
                        IntPtr.Zero,
                        NativeWin32.SecurityImpersonation,
                        NativeWin32.TokenPrimary,
                        out dupToken))
                    {
                        dupToken = userToken;
                    }
                    NativeWin32.CreateEnvironmentBlock(out envBlock, dupToken, false);
                    NativeWin32.STARTUPINFO si = new NativeWin32.STARTUPINFO();
                    si.cb = Marshal.SizeOf(typeof(NativeWin32.STARTUPINFO));
                    si.lpDesktop = "winsta0\\\\default";
                    si.dwFlags = NativeWin32.STARTF_USESHOWWINDOW;
                    si.wShowWindow = hideWindow ? (short)NativeWin32.SW_HIDE : (short)NativeWin32.SW_SHOWNORMAL;
                    uint flags = NativeWin32.CREATE_UNICODE_ENVIRONMENT | (hideWindow ? NativeWin32.CREATE_NO_WINDOW : 0);
                    NativeWin32.PROCESS_INFORMATION pi;
                    string cwd = (!string.IsNullOrEmpty(workDir) && Directory.Exists(workDir)) ? workDir : GetActiveUserProfileDir();
                    if (NativeWin32.CreateProcessAsUser(
                        dupToken,
                        null,
                        commandLine,
                        IntPtr.Zero,
                        IntPtr.Zero,
                        false,
                        flags,
                        envBlock,
                        cwd,
                        ref si,
                        out pi))
                    {
                        if (pi.hThread != IntPtr.Zero) NativeWin32.CloseHandle(pi.hThread);
                        if (pi.hProcess != IntPtr.Zero) NativeWin32.CloseHandle(pi.hProcess);
                        return true;
                    }
                }
                catch
                {
                }
                finally
                {
                    if (envBlock != IntPtr.Zero) NativeWin32.DestroyEnvironmentBlock(envBlock);
                    if (dupToken != IntPtr.Zero && dupToken != userToken) NativeWin32.CloseHandle(dupToken);
                    NativeWin32.CloseHandle(userToken);
                }
            }
            return false;
        }
    }

    internal sealed class InputWorker
    {
        private sealed class WorkItem
        {
            public Func<object> Action;
            public object Result;
            public Exception Error;
            public ManualResetEvent Done = new ManualResetEvent(false);
        }

        private readonly Queue<WorkItem> _queue = new Queue<WorkItem>();
        private readonly object _sync = new object();
        private readonly Thread _thread;

        public InputWorker()
        {
            _thread = new Thread(RunLoop);
            _thread.IsBackground = true;
            _thread.Start();
        }

        public object Execute(Func<object> action)
        {
            WorkItem item = new WorkItem();
            item.Action = action;
            lock (_sync)
            {
                _queue.Enqueue(item);
                Monitor.Pulse(_sync);
            }
            item.Done.WaitOne();
            item.Done.Close();
            if (item.Error != null)
            {
                throw item.Error;
            }
            return item.Result;
        }

        private void RunLoop()
        {
            while (true)
            {
                WorkItem item;
                lock (_sync)
                {
                    while (_queue.Count == 0)
                    {
                        Monitor.Wait(_sync);
                    }
                    item = _queue.Dequeue();
                }

                try
                {
                    string deskName;
                    DesktopHelper.SwitchThreadToInputDesktop(out deskName);
                    item.Result = item.Action();
                }
                catch (Exception ex)
                {
                    item.Error = ex;
                }
                finally
                {
                    item.Done.Set();
                }
            }
        }

        private static NativeWin32.INPUT MakeKeyInput(ushort vk, ushort scan, uint flags)
        {
            NativeWin32.INPUT input = new NativeWin32.INPUT();
            input.type = NativeWin32.INPUT_KEYBOARD;
            input.U.ki = new NativeWin32.KEYBDINPUT();
            input.U.ki.wVk = vk;
            input.U.ki.wScan = scan;
            input.U.ki.dwFlags = flags;
            input.U.ki.time = 0;
            input.U.ki.dwExtraInfo = IntPtr.Zero;
            return input;
        }

        private static void SendSingleVk(ushort vk, bool extended)
        {
            ushort scan = (ushort)NativeWin32.MapVirtualKey(vk, 0);
            uint downFlags = extended ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0;
            uint upFlags = NativeWin32.KEYEVENTF_KEYUP | (extended ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0);
            NativeWin32.INPUT[] inputs = new NativeWin32.INPUT[2];
            inputs[0] = MakeKeyInput(vk, scan, downFlags);
            inputs[1] = MakeKeyInput(vk, scan, upFlags);
            NativeWin32.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(NativeWin32.INPUT)));
        }

        private static void SendKeyCombo(ushort modVk, ushort keyVk)
        {
            ushort modScan = (ushort)NativeWin32.MapVirtualKey(modVk, 0);
            ushort keyScan = (ushort)NativeWin32.MapVirtualKey(keyVk, 0);
            NativeWin32.INPUT[] inputs = new NativeWin32.INPUT[4];
            inputs[0] = MakeKeyInput(modVk, modScan, 0);
            inputs[1] = MakeKeyInput(keyVk, keyScan, 0);
            inputs[2] = MakeKeyInput(keyVk, keyScan, NativeWin32.KEYEVENTF_KEYUP);
            inputs[3] = MakeKeyInput(modVk, modScan, NativeWin32.KEYEVENTF_KEYUP);
            NativeWin32.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(NativeWin32.INPUT)));
        }

        public static string GetForegroundTitleFast()
        {
            try
            {
                IntPtr fg = NativeWin32.GetForegroundWindow();
                if (fg == IntPtr.Zero) return "";
                int len = NativeWin32.GetWindowTextLength(fg);
                if (len <= 0) return "";
                StringBuilder sb = new StringBuilder(len + 1);
                NativeWin32.GetWindowText(fg, sb, sb.Capacity);
                return sb.ToString();
            }
            catch
            {
                return "";
            }
        }

        private static bool IsTerminalTitle(string title)
        {
            if (string.IsNullOrEmpty(title)) return false;
            string low = title.ToLowerInvariant();
            return low.IndexOf("powershell") >= 0
                || low.IndexOf("command prompt") >= 0
                || low.IndexOf("cmd.exe") >= 0
                || low.IndexOf("windows terminal") >= 0
                || low.IndexOf("terminal") >= 0
                || low.IndexOf("bash") >= 0
                || low.IndexOf("ubuntu") >= 0
                || low.IndexOf("wsl") >= 0;
        }

        public static string ClipboardGetSafe()
        {
            string result = "";
            Exception err = null;
            Thread t = new Thread(delegate()
            {
                try
                {
                    string d;
                    DesktopHelper.SwitchThreadToInputDesktop(out d);
                    if (System.Windows.Forms.Clipboard.ContainsText())
                    {
                        result = System.Windows.Forms.Clipboard.GetText();
                    }
                }
                catch (Exception ex)
                {
                    err = ex;
                }
            });
            t.SetApartmentState(ApartmentState.STA);
            t.IsBackground = true;
            t.Start();
            t.Join(2500);
            if (err != null) throw err;
            return result ?? "";
        }

        public static void ClipboardSetSafe(string text)
        {
            string safe = text == null ? "" : text;
            Exception err = null;
            Thread t = new Thread(delegate()
            {
                try
                {
                    string d;
                    DesktopHelper.SwitchThreadToInputDesktop(out d);
                    if (safe.Length == 0)
                    {
                        System.Windows.Forms.Clipboard.Clear();
                    }
                    else
                    {
                        System.Windows.Forms.Clipboard.SetText(safe);
                    }
                }
                catch (Exception ex)
                {
                    err = ex;
                }
            });
            t.SetApartmentState(ApartmentState.STA);
            t.IsBackground = true;
            t.Start();
            t.Join(2500);
            if (err != null) throw err;
        }

        public static void PasteText(string text, bool enter)
        {
            string deskName = "Default";
            DesktopHelper.SwitchThreadToInputDesktop(out deskName);
            if (!string.IsNullOrEmpty(text))
            {
                ClipboardSetSafe(text);
                Thread.Sleep(55);
                DesktopHelper.SwitchThreadToInputDesktop(out deskName);
                SendKeyCombo(0x11, (ushort)'V');
                Thread.Sleep(70);
            }
            if (enter)
            {
                Thread.Sleep(25);
                SendSingleVk(0x0D, false);
            }
        }

        public static void TypeText(string text, bool enter)
        {
            string deskName = "Default";
            DesktopHelper.SwitchThreadToInputDesktop(out deskName);
            bool onLockScreen = DesktopHelper.IsLockDesktopName(deskName);
            bool isTerminal = IsTerminalTitle(GetForegroundTitleFast());

            if (!string.IsNullOrEmpty(text))
            {
                int delayMs = text.Length > 36 ? 2 : 7;
                for (int i = 0; i < text.Length; i++)
                {
                    char ch = text[i];
                    if (ch == '\\r') continue;
                    if (ch == '\\n')
                    {
                        if (!onLockScreen && !isTerminal)
                        {
                            SendKeyCombo(0x10, 0x0D);
                        }
                        else
                        {
                            SendSingleVk(0x0D, false);
                        }
                        Thread.Sleep(delayMs);
                        continue;
                    }
                    if (ch == '\\t')
                    {
                        SendSingleVk(0x09, false);
                        Thread.Sleep(delayMs);
                        continue;
                    }

                    bool sentWithVk = false;
                    if (onLockScreen && ch >= ' ' && ch <= '~')
                    {
                        short vkScan = NativeWin32.VkKeyScan(ch);
                        int shiftState = (vkScan >> 8) & 0xFF;
                        if (vkScan != -1 && (shiftState == 0 || shiftState == 1))
                        {
                            ushort vk = (ushort)(vkScan & 0xFF);
                            ushort scan = (ushort)NativeWin32.MapVirtualKey(vk, 0);
                            if (shiftState == 1)
                            {
                                ushort shiftScan = (ushort)NativeWin32.MapVirtualKey(0x10, 0);
                                NativeWin32.INPUT[] inputs = new NativeWin32.INPUT[4];
                                inputs[0] = MakeKeyInput(0x10, shiftScan, 0);
                                inputs[1] = MakeKeyInput(vk, scan, 0);
                                inputs[2] = MakeKeyInput(vk, scan, NativeWin32.KEYEVENTF_KEYUP);
                                inputs[3] = MakeKeyInput(0x10, shiftScan, NativeWin32.KEYEVENTF_KEYUP);
                                NativeWin32.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(NativeWin32.INPUT)));
                            }
                            else
                            {
                                NativeWin32.INPUT[] inputs = new NativeWin32.INPUT[2];
                                inputs[0] = MakeKeyInput(vk, scan, 0);
                                inputs[1] = MakeKeyInput(vk, scan, NativeWin32.KEYEVENTF_KEYUP);
                                NativeWin32.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(NativeWin32.INPUT)));
                            }
                            sentWithVk = true;
                        }
                    }

                    if (!sentWithVk)
                    {
                        NativeWin32.INPUT[] inputs = new NativeWin32.INPUT[2];
                        inputs[0] = MakeKeyInput(0, (ushort)ch, NativeWin32.KEYEVENTF_UNICODE);
                        inputs[1] = MakeKeyInput(0, (ushort)ch, NativeWin32.KEYEVENTF_UNICODE | NativeWin32.KEYEVENTF_KEYUP);
                        NativeWin32.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(NativeWin32.INPUT)));
                    }

                    Thread.Sleep(delayMs);
                }
            }

            if (enter)
            {
                Thread.Sleep(15);
                SendSingleVk(0x0D, false);
            }
        }

        private static bool TryResolveKey(string token, out ushort vk, out bool extended)
        {
            vk = 0;
            extended = false;
            string t = (token == null) ? "" : token.Trim().ToLowerInvariant();
            if (t.Length == 0) return false;

            if (t == "ctrl" || t == "control" || t == "lctrl") { vk = 0x11; return true; }
            if (t == "shift" || t == "lshift") { vk = 0x10; return true; }
            if (t == "alt" || t == "lalt" || t == "menu") { vk = 0x12; return true; }
            if (t == "win" || t == "lwin" || t == "super" || t == "super_l" || t == "meta" || t == "windows") { vk = 0x5B; extended = true; return true; }
            if (t == "enter" || t == "return") { vk = 0x0D; return true; }
            if (t == "space" || t == " ") { vk = 0x20; return true; }
            if (t == "tab") { vk = 0x09; return true; }
            if (t == "escape" || t == "esc") { vk = 0x1B; return true; }
            if (t == "backspace" || t == "back") { vk = 0x08; return true; }
            if (t == "delete" || t == "del") { vk = 0x2E; extended = true; return true; }
            if (t == "insert" || t == "ins") { vk = 0x2D; extended = true; return true; }
            if (t == "home") { vk = 0x24; extended = true; return true; }
            if (t == "end") { vk = 0x23; extended = true; return true; }
            if (t == "pageup" || t == "prior" || t == "pgup") { vk = 0x21; extended = true; return true; }
            if (t == "pagedown" || t == "next" || t == "pgdn") { vk = 0x22; extended = true; return true; }
            if (t == "arrowleft" || t == "left") { vk = 0x25; extended = true; return true; }
            if (t == "arrowup" || t == "up") { vk = 0x26; extended = true; return true; }
            if (t == "arrowright" || t == "right") { vk = 0x27; extended = true; return true; }
            if (t == "arrowdown" || t == "down") { vk = 0x28; extended = true; return true; }
            if (t == "equal" || t == "plus") { vk = 0xBB; return true; }
            if (t == "minus") { vk = 0xBD; return true; }
            if (t == "capslock") { vk = 0x14; return true; }
            if (t == "printscreen") { vk = 0x2C; extended = true; return true; }
            if (t == "pause") { vk = 0x13; return true; }
            if (t == "apps" || t == "contextmenu") { vk = 0x5D; extended = true; return true; }

            if (t.StartsWith("f") && t.Length <= 3)
            {
                int fn;
                if (int.TryParse(t.Substring(1), out fn) && fn >= 1 && fn <= 12)
                {
                    vk = (ushort)(0x6F + fn);
                    return true;
                }
            }

            if (t.Length == 1)
            {
                char ch = t[0];
                if (ch >= 'a' && ch <= 'z') { vk = (ushort)('A' + (ch - 'a')); return true; }
                if (ch >= '0' && ch <= '9') { vk = (ushort)ch; return true; }
                short scan = NativeWin32.VkKeyScan(ch);
                if (scan != -1) { vk = (ushort)(scan & 0xFF); return true; }
            }
            return false;
        }

        public static string SendKeyName(string key)
        {
            string k = string.IsNullOrEmpty(key) ? "Enter" : key.Trim();
            if (k.Equals("Win+L", StringComparison.OrdinalIgnoreCase))
            {
                return DesktopHelper.LockWorkStationAsActiveUser();
            }

            string[] parts = k.Split(new char[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length > 1)
            {
                List<ushort> modVks = new List<ushort>();
                List<bool> modExt = new List<bool>();
                for (int i = 0; i < parts.Length - 1; i++)
                {
                    ushort mVk;
                    bool mEx;
                    if (TryResolveKey(parts[i], out mVk, out mEx))
                    {
                        modVks.Add(mVk);
                        modExt.Add(mEx);
                    }
                }
                ushort mainVk;
                bool mainExt;
                if (TryResolveKey(parts[parts.Length - 1], out mainVk, out mainExt) && modVks.Count > 0)
                {
                    List<NativeWin32.INPUT> seq = new List<NativeWin32.INPUT>();
                    for (int i = 0; i < modVks.Count; i++)
                    {
                        ushort ms = (ushort)NativeWin32.MapVirtualKey(modVks[i], 0);
                        seq.Add(MakeKeyInput(modVks[i], ms, modExt[i] ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0));
                    }
                    ushort mainScan = (ushort)NativeWin32.MapVirtualKey(mainVk, 0);
                    seq.Add(MakeKeyInput(mainVk, mainScan, mainExt ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0));
                    seq.Add(MakeKeyInput(mainVk, mainScan, NativeWin32.KEYEVENTF_KEYUP | (mainExt ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0)));
                    for (int i = modVks.Count - 1; i >= 0; i--)
                    {
                        ushort ms = (ushort)NativeWin32.MapVirtualKey(modVks[i], 0);
                        seq.Add(MakeKeyInput(modVks[i], ms, NativeWin32.KEYEVENTF_KEYUP | (modExt[i] ? NativeWin32.KEYEVENTF_EXTENDEDKEY : 0)));
                    }
                    NativeWin32.INPUT[] arr = seq.ToArray();
                    NativeWin32.SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(NativeWin32.INPUT)));
                    return "Sent key combo " + k;
                }
            }

            ushort singleVk;
            bool singleExt;
            if (TryResolveKey(k, out singleVk, out singleExt))
            {
                SendSingleVk(singleVk, singleExt);
                return "Sent key " + k;
            }

            if (k.Length == 1)
            {
                TypeText(k, false);
                return "Sent key " + k;
            }
            return "Unrecognized key " + k;
        }
    }

    internal sealed class AgentWindowsService : ServiceBase
    {
        private Thread _supervisorThread;
        private volatile bool _stopping;
        private Process _childProcess;
        private uint _childSessionId = 0xFFFFFFFF;
        private EventWaitHandle _shutdownEvent;

        public AgentWindowsService()
        {
            ServiceName = "JarvisPcAgentService";
        }

        protected override void OnStart(string[] args)
        {
            _stopping = false;
            try
            {
                _shutdownEvent = new EventWaitHandle(false, EventResetMode.ManualReset, "Global\\\\JarvisPcAgentShutdownEvent");
                _shutdownEvent.Reset();
            }
            catch
            {
                _shutdownEvent = null;
            }
            _supervisorThread = new Thread(SupervisorLoop);
            _supervisorThread.IsBackground = true;
            _supervisorThread.Start();
        }

        protected override void OnStop()
        {
            _stopping = true;
            KillChildProcess();
            if (_shutdownEvent != null)
            {
                try { _shutdownEvent.Close(); } catch { }
                _shutdownEvent = null;
            }
        }

        private void KillChildProcess()
        {
            try
            {
                if (_childProcess != null && !_childProcess.HasExited)
                {
                    _childProcess.Kill();
                }
            }
            catch
            {
            }
            _childProcess = null;
            _childSessionId = 0xFFFFFFFF;
        }

        private void SupervisorLoop()
        {
            string exePath = Process.GetCurrentProcess().MainModule.FileName;
            string workDir = Path.GetDirectoryName(exePath);

            while (!_stopping)
            {
                if (_shutdownEvent != null)
                {
                    try
                    {
                        if (_shutdownEvent.WaitOne(0))
                        {
                            _stopping = true;
                            KillChildProcess();
                            try { Stop(); } catch { }
                            break;
                        }
                    }
                    catch
                    {
                    }
                }
                try
                {
                    uint activeSid = NativeWin32.WTSGetActiveConsoleSessionId();
                    bool needsRestart = false;

                    if (_childProcess == null)
                    {
                        needsRestart = true;
                    }
                    else
                    {
                        try
                        {
                            if (_childProcess.HasExited || _childSessionId != activeSid)
                            {
                                needsRestart = true;
                            }
                        }
                        catch
                        {
                            needsRestart = true;
                        }
                    }

                    if (needsRestart && activeSid != 0xFFFFFFFF)
                    {
                        KillChildProcess();
                        SpawnSessionAgent(exePath, workDir, activeSid);
                    }
                }
                catch
                {
                }

                Thread.Sleep(1000);
            }
        }

        private void SpawnSessionAgent(string exePath, string workDir, uint sessionId)
        {
            IntPtr hToken = IntPtr.Zero;
            IntPtr hDupToken = IntPtr.Zero;
            try
            {
                if (!NativeWin32.OpenProcessToken(NativeWin32.GetCurrentProcess(), NativeWin32.TOKEN_ALL_ACCESS, out hToken))
                {
                    return;
                }
                if (!NativeWin32.DuplicateTokenEx(
                    hToken,
                    NativeWin32.MAXIMUM_ALLOWED,
                    IntPtr.Zero,
                    NativeWin32.SecurityImpersonation,
                    NativeWin32.TokenPrimary,
                    out hDupToken))
                {
                    return;
                }
                uint sid = sessionId;
                if (!NativeWin32.SetTokenInformation(hDupToken, NativeWin32.TokenSessionId, ref sid, sizeof(uint)))
                {
                    return;
                }

                NativeWin32.STARTUPINFO si = new NativeWin32.STARTUPINFO();
                si.cb = Marshal.SizeOf(typeof(NativeWin32.STARTUPINFO));
                si.lpDesktop = "winsta0\\\\default";
                si.dwFlags = NativeWin32.STARTF_USESHOWWINDOW;
                si.wShowWindow = NativeWin32.SW_HIDE;

                NativeWin32.PROCESS_INFORMATION pi;
                string cmdLine = "\\"" + exePath + "\\" --session-agent";
                if (NativeWin32.CreateProcessAsUser(
                    hDupToken,
                    exePath,
                    cmdLine,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    false,
                    NativeWin32.CREATE_NO_WINDOW | NativeWin32.CREATE_UNICODE_ENVIRONMENT,
                    IntPtr.Zero,
                    workDir,
                    ref si,
                    out pi))
                {
                    if (pi.hThread != IntPtr.Zero) NativeWin32.CloseHandle(pi.hThread);
                    if (pi.hProcess != IntPtr.Zero) NativeWin32.CloseHandle(pi.hProcess);
                    _childSessionId = sessionId;
                    try
                    {
                        _childProcess = Process.GetProcessById(pi.dwProcessId);
                    }
                    catch
                    {
                        _childProcess = null;
                    }
                }
            }
            finally
            {
                if (hDupToken != IntPtr.Zero) NativeWin32.CloseHandle(hDupToken);
                if (hToken != IntPtr.Zero) NativeWin32.CloseHandle(hToken);
            }
        }
    }

    internal static class WasapiAudioBridge
    {
        private static readonly Guid IID_IMMDeviceEnumerator = new Guid("A95664D2-9614-4F35-A746-DE8DB63617E6");
        private static readonly Guid CLSID_MMDeviceEnumerator = new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E");
        private static readonly Guid CLSID_PolicyConfig = new Guid("870AF99C-171D-4F9E-AF0D-E63DF40C2BC9");
        private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
        private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
        private static readonly Guid IID_IAudioEndpointVolume = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00AA00389B71");

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
            int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice endpoint);
        }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceCollection
        {
            int GetCount(out uint count);
            int Item(uint index, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            int Activate(ref Guid iid, int ctx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object obj);
            int OpenPropertyStore(int access, out IPropertyStore props);
            int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        }

        [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            int GetCount(out uint count);
            int GetAt(uint idx, IntPtr key);
            int GetValue(IntPtr key, IntPtr propVar);
        }

        [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioClient
        {
            int Initialize(int mode, int flags, long bufDur, long periodicity, IntPtr format, IntPtr sessionGuid);
            void _S1();
            void _S2();
            void _S3();
            void _S4();
            int GetMixFormat(out IntPtr format);
            void _S6();
            int Start();
            int Stop();
            void _S9();
            void _S10();
            int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
        }

        [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioCaptureClient
        {
            int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devPos, out ulong qpcPos);
            int ReleaseBuffer(uint frames);
            int GetNextPacketSize(out uint frames);
        }

        [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioEndpointVolume
        {
            void _V0(); void _V1(); void _V2(); void _V3(); void _V4(); void _V5();
            void _V6(); void _V7(); void _V8(); void _V9(); void _V10();
            int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
            int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        }

        [ComImport, Guid("F8679F50-850A-41CF-9C72-430F290290C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPolicyConfig
        {
            void _P0(); void _P1(); void _P2(); void _P3(); void _P4();
            void _P5(); void _P6(); void _P7(); void _P8(); void _P9();
            int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string devId, int role);
        }

        [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IActivateAudioInterfaceAsyncOperation
        {
            [PreserveSig]
            int GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        }

        [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IActivateAudioInterfaceCompletionHandler
        {
            void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op);
        }

        [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAgileObject
        {
        }

        [ComVisible(true)]
        private sealed class ActivationHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
        {
            public ManualResetEventSlim Done = new ManualResetEventSlim(false);
            public IAudioClient Client;
            public int HResult = unchecked((int)0x80004005);

            public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
            {
                try
                {
                    int hr;
                    object obj;
                    int opHr = op.GetActivateResult(out hr, out obj);
                    HResult = (opHr == 0) ? hr : opHr;
                    Client = obj as IAudioClient;
                }
                catch (Exception ex)
                {
                    HResult = Marshal.GetHRForException(ex);
                }
                finally
                {
                    Done.Set();
                }
            }
        }

        [DllImport("mmdevapi.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        private static extern int ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
            IntPtr activationParams,
            IActivateAudioInterfaceCompletionHandler completionHandler,
            out IActivateAudioInterfaceAsyncOperation activationOperation);

        [DllImport("ole32.dll")]
        private static extern int CoInitializeEx(IntPtr reserved, int coInit);

        [DllImport("ole32.dll")]
        private static extern void CoUninitialize();

        private static readonly object StateLock = new object();
        private static volatile bool _running = false;
        private static volatile bool _muteRequested = true;
        private static volatile bool _effectiveMuted = false;
        private static Thread _thread;
        private static bool _savedMuteValid = false;
        private static bool _savedMuteValue = false;
        private static string _originalEndpointId = null;
        private static bool _switchedToVirtual = false;
        private static string _deviceLabel = "Windows Audio";
        private static string _lastError = null;
        private static Action<byte[], int, int> _chunkCallback;
        private static Action<Dictionary<string, object>> _statusCallback;

        public static Dictionary<string, object> Configure(bool enabled, bool mutePcSpeaker, Action<byte[], int, int> onChunk, Action<Dictionary<string, object>> onStatus)
        {
            lock (StateLock)
            {
                _chunkCallback = onChunk;
                _statusCallback = onStatus;
                bool muteChanged = (_muteRequested != mutePcSpeaker);
                _muteRequested = mutePcSpeaker;
                if (!enabled)
                {
                    StopInternal();
                    return BuildStatusDict();
                }
                if (_running && !muteChanged)
                {
                    return BuildStatusDict();
                }
                if (_running && muteChanged)
                {
                    StopInternal();
                }
                _lastError = null;
                _effectiveMuted = false;
                _running = true;
                _thread = new Thread(CaptureLoop);
                _thread.IsBackground = true;
                _thread.SetApartmentState(ApartmentState.MTA);
                _thread.Start();
            }
            Thread.Sleep(240);
            lock (StateLock)
            {
                return BuildStatusDict();
            }
        }

        public static void Stop()
        {
            lock (StateLock)
            {
                StopInternal();
            }
        }

        private static void StopInternal()
        {
            _running = false;
            Thread t = _thread;
            _thread = null;
            if (t != null && t != Thread.CurrentThread)
            {
                try { t.Join(1200); } catch { }
            }
            _effectiveMuted = false;
            RestoreAudioOutput();
        }

        private static Dictionary<string, object> BuildStatusDict()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["audioReady"] = true;
            d["audioStreaming"] = _running;
            d["speakerMuted"] = _running && _effectiveMuted;
            d["audioDevice"] = _deviceLabel;
            d["audioError"] = _lastError;
            return d;
        }

        private static void NotifyStatus()
        {
            Action<Dictionary<string, object>> cb = _statusCallback;
            if (cb != null)
            {
                try { cb(BuildStatusDict()); } catch { }
            }
        }

        private static IMMDeviceEnumerator CreateEnumerator()
        {
            Type t = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator);
            return (IMMDeviceEnumerator)Activator.CreateInstance(t);
        }

        private static string ReadFriendlyName(IMMDevice dev)
        {
            try
            {
                IPropertyStore props;
                if (dev.OpenPropertyStore(0, out props) != 0 || props == null) return "Speakers";
                IntPtr pKey = Marshal.AllocHGlobal(20);
                IntPtr pVar = Marshal.AllocHGlobal(24);
                try
                {
                    byte[] g = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0").ToByteArray();
                    Marshal.Copy(g, 0, pKey, 16);
                    Marshal.WriteInt32(pKey, 16, 14);
                    for (int i = 0; i < 24; i++) Marshal.WriteByte(pVar, i, 0);
                    if (props.GetValue(pKey, pVar) == 0)
                    {
                        short vt = Marshal.ReadInt16(pVar, 0);
                        if (vt == 31)
                        {
                            IntPtr strPtr = Marshal.ReadIntPtr(pVar, 8);
                            if (strPtr != IntPtr.Zero) return Marshal.PtrToStringUni(strPtr) ?? "Speakers";
                        }
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(pKey);
                    Marshal.FreeHGlobal(pVar);
                }
            }
            catch { }
            return "Speakers";
        }

        private static void SetDefaultPlayback(string deviceId)
        {
            if (string.IsNullOrEmpty(deviceId)) return;
            try
            {
                Type t = Type.GetTypeFromCLSID(CLSID_PolicyConfig);
                IPolicyConfig cfg = (IPolicyConfig)Activator.CreateInstance(t);
                cfg.SetDefaultEndpoint(deviceId, 0);
                cfg.SetDefaultEndpoint(deviceId, 1);
                cfg.SetDefaultEndpoint(deviceId, 2);
            }
            catch { }
        }

        private static string FindVirtualPlaybackDeviceId(IMMDeviceEnumerator en)
        {
            try
            {
                IMMDeviceCollection col;
                if (en.EnumAudioEndpoints(0, 1, out col) != 0 || col == null) return null;
                uint count;
                if (col.GetCount(out count) != 0) return null;
                string[] keys = new string[] { "cable input", "vb-audio", "steam streaming", "voicemeeter", "virtual audio", "blackhole" };
                for (uint i = 0; i < count; i++)
                {
                    IMMDevice d;
                    if (col.Item(i, out d) != 0 || d == null) continue;
                    string name = ReadFriendlyName(d).ToLowerInvariant();
                    for (int k = 0; k < keys.Length; k++)
                    {
                        if (name.Contains(keys[k]))
                        {
                            string id;
                            if (d.GetId(out id) == 0 && !string.IsNullOrEmpty(id)) return id;
                        }
                    }
                }
            }
            catch { }
            return null;
        }

        private static void SetPhysicalMute(bool mute)
        {
            try
            {
                IMMDeviceEnumerator en = CreateEnumerator();
                IMMDevice ep;
                if (en.GetDefaultAudioEndpoint(0, 1, out ep) != 0 || ep == null) return;
                Guid iid = IID_IAudioEndpointVolume;
                object obj;
                if (ep.Activate(ref iid, 23, IntPtr.Zero, out obj) == 0 && obj != null)
                {
                    IAudioEndpointVolume vol = (IAudioEndpointVolume)obj;
                    if (!_savedMuteValid)
                    {
                        bool prev;
                        if (vol.GetMute(out prev) == 0)
                        {
                            _savedMuteValue = prev;
                            _savedMuteValid = true;
                        }
                    }
                    Guid ctx = Guid.Empty;
                    vol.SetMute(mute, ref ctx);
                }
            }
            catch { }
        }

        private static void ApplySpeakerIsolation(bool mute)
        {
            try
            {
                IMMDeviceEnumerator en = CreateEnumerator();
                if (_originalEndpointId == null)
                {
                    IMMDevice defEp;
                    if (en.GetDefaultAudioEndpoint(0, 1, out defEp) == 0 && defEp != null)
                    {
                        string id;
                        if (defEp.GetId(out id) == 0) _originalEndpointId = id;
                        _deviceLabel = ReadFriendlyName(defEp);
                    }
                }
                string virtId = FindVirtualPlaybackDeviceId(en);
                if (mute && !string.IsNullOrEmpty(virtId) && virtId != _originalEndpointId)
                {
                    SetDefaultPlayback(virtId);
                    _switchedToVirtual = true;
                    _deviceLabel = "Virtual Sink (Karnay o'chiq)";
                    return;
                }
                if (!mute && _switchedToVirtual && !string.IsNullOrEmpty(_originalEndpointId))
                {
                    SetDefaultPlayback(_originalEndpointId);
                    _switchedToVirtual = false;
                }
                SetPhysicalMute(mute);
            }
            catch { }
        }

        private static void RestoreAudioOutput()
        {
            try
            {
                if (_switchedToVirtual && !string.IsNullOrEmpty(_originalEndpointId))
                {
                    SetDefaultPlayback(_originalEndpointId);
                    _switchedToVirtual = false;
                }
                if (_savedMuteValid)
                {
                    IMMDeviceEnumerator en = CreateEnumerator();
                    IMMDevice ep;
                    if (en.GetDefaultAudioEndpoint(0, 1, out ep) == 0 && ep != null)
                    {
                        Guid iid = IID_IAudioEndpointVolume;
                        object obj;
                        if (ep.Activate(ref iid, 23, IntPtr.Zero, out obj) == 0 && obj != null)
                        {
                            Guid ctx = Guid.Empty;
                            ((IAudioEndpointVolume)obj).SetMute(_savedMuteValue, ref ctx);
                        }
                    }
                    _savedMuteValid = false;
                }
                _originalEndpointId = null;
            }
            catch { }
        }

        private static bool TrySwitchToVirtualSink()
        {
            try
            {
                IMMDeviceEnumerator en = CreateEnumerator();
                if (_originalEndpointId == null)
                {
                    IMMDevice defEp;
                    if (en.GetDefaultAudioEndpoint(0, 1, out defEp) == 0 && defEp != null)
                    {
                        string id;
                        if (defEp.GetId(out id) == 0) _originalEndpointId = id;
                        _deviceLabel = ReadFriendlyName(defEp);
                    }
                }
                string virtId = FindVirtualPlaybackDeviceId(en);
                if (!string.IsNullOrEmpty(virtId) && virtId != _originalEndpointId)
                {
                    SetDefaultPlayback(virtId);
                    _switchedToVirtual = true;
                    _effectiveMuted = true;
                    _deviceLabel = "Virtual Sink (Karnay o'chiq)";
                    return true;
                }
            }
            catch { }
            return false;
        }

        private static IAudioClient TryCreateProcessLoopbackClient(out int srcRate, out int srcChannels, out int srcBits, out bool isPcm24kMono)
        {
            srcRate = 24000;
            srcChannels = 1;
            srcBits = 16;
            isPcm24kMono = false;
            IntPtr pParams = IntPtr.Zero;
            IntPtr pProp = IntPtr.Zero;
            IntPtr pWfx = IntPtr.Zero;
            try
            {
                pParams = Marshal.AllocHGlobal(12);
                Marshal.WriteInt32(pParams, 0, 1); // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
                Marshal.WriteInt32(pParams, 4, Process.GetCurrentProcess().Id);
                Marshal.WriteInt32(pParams, 8, 1); // PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE

                pProp = Marshal.AllocHGlobal(24);
                for (int i = 0; i < 24; i++) Marshal.WriteByte(pProp, i, 0);
                Marshal.WriteInt16(pProp, 0, 65); // VT_BLOB
                Marshal.WriteInt32(pProp, 8, 12);
                Marshal.WriteIntPtr(pProp, IntPtr.Size == 8 ? 16 : 12, pParams);

                pWfx = Marshal.AllocHGlobal(18);
                int[] candRates = new int[] { 24000, 48000, 44100, 48000 };
                int[] candChans = new int[] { 1, 2, 2, 2 };
                int[] candFlags = new int[]
                {
                    unchecked((int)0x88020000), // LOOPBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY
                    unchecked((int)0x88020000),
                    unchecked((int)0x88020000),
                    0x00020000                  // LOOPBACK only fallback
                };

                for (int idx = 0; idx < candRates.Length; idx++)
                {
                    ActivationHandler handler = new ActivationHandler();
                    IActivateAudioInterfaceAsyncOperation op;
                    int hr = ActivateAudioInterfaceAsync("VAD\\\\Process_Loopback", IID_IAudioClient, pProp, handler, out op);
                    if (hr != 0 || !handler.Done.Wait(2500) || handler.HResult != 0 || handler.Client == null)
                    {
                        return null;
                    }
                    int r = candRates[idx];
                    int c = candChans[idx];
                    short ba = (short)(c * 2);
                    Marshal.WriteInt16(pWfx, 0, 1);         // WAVE_FORMAT_PCM
                    Marshal.WriteInt16(pWfx, 2, (short)c);  // nChannels
                    Marshal.WriteInt32(pWfx, 4, r);         // nSamplesPerSec
                    Marshal.WriteInt32(pWfx, 8, r * ba);    // nAvgBytesPerSec
                    Marshal.WriteInt16(pWfx, 12, ba);       // nBlockAlign
                    Marshal.WriteInt16(pWfx, 14, 16);       // wBitsPerSample
                    Marshal.WriteInt16(pWfx, 16, 0);        // cbSize

                    int initHr = handler.Client.Initialize(0, candFlags[idx], 2000000, 0, pWfx, IntPtr.Zero);
                    if (initHr == 0)
                    {
                        srcRate = r;
                        srcChannels = c;
                        srcBits = 16;
                        isPcm24kMono = (r == 24000 && c == 1);
                        return handler.Client;
                    }
                }
                return null;
            }
            catch
            {
                return null;
            }
            finally
            {
                if (pParams != IntPtr.Zero) Marshal.FreeHGlobal(pParams);
                if (pProp != IntPtr.Zero) Marshal.FreeHGlobal(pProp);
                if (pWfx != IntPtr.Zero) Marshal.FreeHGlobal(pWfx);
            }
        }

        private static void CaptureLoop()
        {
            CoInitializeEx(IntPtr.Zero, 0);
            IAudioClient client = null;
            IntPtr mixFormatPtr = IntPtr.Zero;
            try
            {
                int srcRate = 24000;
                int srcChannels = 1;
                int srcBits = 16;
                bool srcFloat = false;
                bool isPcm24kMono = false;

                if (_muteRequested)
                {
                    TrySwitchToVirtualSink();
                }

                if (!_switchedToVirtual)
                {
                    client = TryCreateProcessLoopbackClient(out srcRate, out srcChannels, out srcBits, out isPcm24kMono);
                    if (client != null)
                    {
                        if (_muteRequested)
                        {
                            SetPhysicalMute(true);
                            _effectiveMuted = true;
                            _deviceLabel = "Windows Process Loopback (Karnay o'chiq)";
                        }
                        else
                        {
                            _effectiveMuted = false;
                            _deviceLabel = "Windows Process Loopback";
                        }
                    }
                }

                if (client == null)
                {
                    IMMDeviceEnumerator en = CreateEnumerator();
                    IMMDevice ep;
                    if (en.GetDefaultAudioEndpoint(0, 1, out ep) != 0 || ep == null)
                    {
                        _lastError = "Audio chiqish qurilmasi topilmadi";
                        _running = false;
                        NotifyStatus();
                        return;
                    }
                    string epName = ReadFriendlyName(ep);
                    if (!_switchedToVirtual)
                    {
                        // Endpoint Loopback outputs pure zeros if endpoint itself is muted via SetMute(true).
                        // Keep endpoint unmuted in fallback mode so audio still reaches the phone.
                        SetPhysicalMute(false);
                        _effectiveMuted = false;
                        _deviceLabel = epName;
                        if (_muteRequested)
                        {
                            _lastError = "PC karnayini o'chirish uchun Win10/11 Process Loopback yoki VB-Cable kerak; ovoz karnay bilan yuborilmoqda";
                        }
                    }
                    Guid iidClient = IID_IAudioClient;
                    object objClient;
                    if (ep.Activate(ref iidClient, 23, IntPtr.Zero, out objClient) != 0 || objClient == null)
                    {
                        _lastError = "WASAPI AudioClient ochilmadi";
                        _running = false;
                        NotifyStatus();
                        return;
                    }
                    client = (IAudioClient)objClient;
                    if (client.GetMixFormat(out mixFormatPtr) != 0 || mixFormatPtr == IntPtr.Zero)
                    {
                        _lastError = "Audio format olinmadi";
                        _running = false;
                        NotifyStatus();
                        return;
                    }
                    short tag = Marshal.ReadInt16(mixFormatPtr, 0);
                    srcChannels = Math.Max(1, (int)Marshal.ReadInt16(mixFormatPtr, 2));
                    srcRate = Math.Max(8000, Marshal.ReadInt32(mixFormatPtr, 4));
                    srcBits = Math.Max(8, (int)Marshal.ReadInt16(mixFormatPtr, 14));
                    if (tag == 3)
                    {
                        srcFloat = true;
                    }
                    else if (tag == unchecked((short)0xFFFE))
                    {
                        byte[] subBytes = new byte[16];
                        Marshal.Copy(IntPtr.Add(mixFormatPtr, 24), subBytes, 0, 16);
                        srcFloat = new Guid(subBytes).Equals(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT);
                    }
                    if (client.Initialize(0, 0x00020000, 1000000, 0, mixFormatPtr, IntPtr.Zero) != 0)
                    {
                        _lastError = "WASAPI Loopback ishga tushmadi";
                        _running = false;
                        NotifyStatus();
                        return;
                    }
                }

                Guid iidCap = IID_IAudioCaptureClient;
                object objCap;
                if (client.GetService(ref iidCap, out objCap) != 0 || objCap == null)
                {
                    _lastError = "WASAPI CaptureClient xatosi";
                    _running = false;
                    NotifyStatus();
                    return;
                }
                IAudioCaptureClient cap = (IAudioCaptureClient)objCap;
                if (client.Start() != 0)
                {
                    _lastError = "Audio capture Start() xatosi";
                    _running = false;
                    NotifyStatus();
                    return;
                }
                NotifyStatus();

                List<short> outSamples = new List<short>(1920);
                double resampleAcc = 0.0;
                double step = (double)srcRate / 24000.0;

                while (_running)
                {
                    uint packetFrames = 0;
                    if (cap.GetNextPacketSize(out packetFrames) != 0) break;
                    if (packetFrames == 0)
                    {
                        Thread.Sleep(12);
                        continue;
                    }
                    while (_running && packetFrames > 0)
                    {
                        IntPtr dataPtr;
                        uint numFrames;
                        uint flags;
                        ulong devPos;
                        ulong qpcPos;
                        if (cap.GetBuffer(out dataPtr, out numFrames, out flags, out devPos, out qpcPos) != 0) break;
                        try
                        {
                            bool silentFlag = (flags & 0x2) != 0;
                            if (!silentFlag && numFrames > 0 && dataPtr != IntPtr.Zero)
                            {
                                if (isPcm24kMono)
                                {
                                    byte[] raw = new byte[numFrames * 2];
                                    Marshal.Copy(dataPtr, raw, 0, raw.Length);
                                    for (int i = 0; i < (int)numFrames; i++)
                                    {
                                        outSamples.Add(BitConverter.ToInt16(raw, i * 2));
                                    }
                                }
                                else
                                {
                                    int blockAlign = (srcBits / 8) * srcChannels;
                                    byte[] raw = new byte[numFrames * blockAlign];
                                    Marshal.Copy(dataPtr, raw, 0, raw.Length);
                                    float[] mono = new float[numFrames];
                                    for (int f = 0; f < (int)numFrames; f++)
                                    {
                                        float sum = 0f;
                                        int baseOff = f * blockAlign;
                                        for (int c = 0; c < srcChannels; c++)
                                        {
                                            int off = baseOff + c * (srcBits / 8);
                                            if (srcFloat && srcBits == 32)
                                                sum += BitConverter.ToSingle(raw, off);
                                            else if (srcBits == 16)
                                                sum += BitConverter.ToInt16(raw, off) / 32768f;
                                            else if (srcBits == 32)
                                                sum += BitConverter.ToInt32(raw, off) / 2147483648f;
                                        }
                                        mono[f] = sum / srcChannels;
                                    }
                                    while (resampleAcc < numFrames)
                                    {
                                        int idx = (int)resampleAcc;
                                        float s = mono[idx];
                                        if (s > 1f) s = 1f;
                                        if (s < -1f) s = -1f;
                                        outSamples.Add((short)(s < 0f ? s * 32768f : s * 32767f));
                                        resampleAcc += step;
                                    }
                                    resampleAcc -= numFrames;
                                }
                            }
                        }
                        finally
                        {
                            cap.ReleaseBuffer(numFrames);
                        }
                        if (outSamples.Count >= 960)
                        {
                            EmitChunkIfAudible(outSamples);
                        }
                        if (cap.GetNextPacketSize(out packetFrames) != 0) break;
                    }
                }
                try { client.Stop(); } catch { }
            }
            catch (Exception ex)
            {
                _lastError = ex.Message;
            }
            finally
            {
                if (mixFormatPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(mixFormatPtr);
                _running = false;
                RestoreAudioOutput();
                CoUninitialize();
            }
        }

        private static void EmitChunkIfAudible(List<short> samples)
        {
            while (samples.Count >= 960)
            {
                bool audible = false;
                byte[] bytes = new byte[1920];
                for (int i = 0; i < 960; i++)
                {
                    short v = samples[i];
                    if (v >= 2 || v <= -2) audible = true;
                    bytes[i * 2] = (byte)(v & 0xFF);
                    bytes[i * 2 + 1] = (byte)((v >> 8) & 0xFF);
                }
                samples.RemoveRange(0, 960);
                if (audible && _chunkCallback != null)
                {
                    _chunkCallback(bytes, 24000, 1);
                }
            }
        }
    }

    internal static class Program
    {
        private static readonly string WsUri = ${escapedWsUrl};
        private static readonly SemaphoreSlim SendLock = new SemaphoreSlim(1, 1);
        private static readonly InputWorker Input = new InputWorker();
        private static Mutex _singleInstanceMutex;
        private static volatile bool _shutdownRequested = false;
        private static volatile bool _forceFramePush = false;

        private static void RequestPermanentShutdown()
        {
            _shutdownRequested = true;
            WasapiAudioBridge.Stop();
            try
            {
                EventWaitHandle ev = EventWaitHandle.OpenExisting("Global\\\\JarvisPcAgentShutdownEvent");
                ev.Set();
                ev.Close();
            }
            catch
            {
            }
            try
            {
                ServiceController sc = new ServiceController("JarvisPcAgentService");
                if (sc.Status == ServiceControllerStatus.Running || sc.Status == ServiceControllerStatus.StartPending)
                {
                    sc.Stop();
                }
                sc.Close();
            }
            catch
            {
            }
        }

        private static void Main(string[] args)
        {
            bool isService = false;
            bool isSessionAgent = false;
            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    if (string.Equals(args[i], "--service", StringComparison.OrdinalIgnoreCase)) isService = true;
                    if (string.Equals(args[i], "--session-agent", StringComparison.OrdinalIgnoreCase)) isSessionAgent = true;
                }
            }

            if (isService)
            {
                bool svcNew;
                _singleInstanceMutex = new Mutex(true, "Global\\\\JarvisPcAgentServiceMutex", out svcNew);
                if (!svcNew) return;
                ServiceBase.Run(new AgentWindowsService());
                return;
            }

            bool createdNew;
            string mutexName = isSessionAgent ? "Global\\\\JarvisPcAgentSessionMutex" : "Local\\\\JarvisPcAgentSingleInstance";
            _singleInstanceMutex = new Mutex(true, mutexName, out createdNew);
            if (!createdNew)
            {
                try
                {
                    if (!_singleInstanceMutex.WaitOne(2500))
                    {
                        return;
                    }
                }
                catch
                {
                    return;
                }
            }

            try
            {
                NativeWin32.SetProcessDPIAware();
            }
            catch
            {
            }

            try
            {
                NativeWin32.SetThreadExecutionState(NativeWin32.ES_CONTINUOUS | NativeWin32.ES_SYSTEM_REQUIRED);
            }
            catch
            {
            }

            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;

            int backoffMs = 500;
            while (true)
            {
                if (_shutdownRequested) break;
                try
                {
                    NativeWin32.SetThreadExecutionState(NativeWin32.ES_CONTINUOUS | NativeWin32.ES_SYSTEM_REQUIRED);
                    bool connected = RunSessionLoop();
                    if (_shutdownRequested) break;
                    if (connected)
                    {
                        backoffMs = 500;
                    }
                }
                catch
                {
                }
                if (_shutdownRequested) break;
                Thread.Sleep(backoffMs);
                backoffMs = Math.Min(3000, backoffMs * 2);
            }
        }

        private static bool RunSessionLoop()
        {
            bool established = false;
            using (ClientWebSocket ws = new ClientWebSocket())
            {
                ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(8);
                CancellationTokenSource cts = new CancellationTokenSource();
                ws.ConnectAsync(new Uri(WsUri), cts.Token).GetAwaiter().GetResult();

                JavaScriptSerializer json = new JavaScriptSerializer();
                json.MaxJsonLength = 32 * 1024 * 1024;

                Size screenSize = GetScreenSizeSafe();
                Dictionary<string, object> hello = new Dictionary<string, object>();
                hello["type"] = "agent:hello";
                hello["hostname"] = Environment.MachineName;
                hello["osVersion"] = Environment.OSVersion.VersionString;
                hello["username"] = DesktopHelper.GetActiveUserDisplayName();
                hello["screenWidth"] = screenSize.Width;
                hello["screenHeight"] = screenSize.Height;
                hello["audioReady"] = true;
                SendText(ws, json.Serialize(hello), cts.Token);
                established = true;
                _activeWs = ws;
                _activeJson = json;
                _activeToken = cts.Token;

                Thread frameThread = new Thread(delegate()
                {
                    byte[] prevJpeg = null;
                    bool prevLocked = false;
                    long lastSentMs = 0;
                    while (!cts.IsCancellationRequested && ws.State == WebSocketState.Open)
                    {
                        try
                        {
                            NativeWin32.SetThreadExecutionState(NativeWin32.ES_CONTINUOUS | NativeWin32.ES_SYSTEM_REQUIRED);
                            int fw;
                            int fh;
                            int sw;
                            int sh;
                            bool isLocked;
                            string desktopName;
                            byte[] jpegBytes = CaptureDesktopJpeg(out fw, out fh, out sw, out sh, out isLocked, out desktopName);
                            long nowMs = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
                            bool forced = _forceFramePush;
                            if (forced) _forceFramePush = false;
                            bool changed = forced || prevJpeg == null || isLocked != prevLocked || (nowMs - lastSentMs) >= 1800 || !BytesEqual(prevJpeg, jpegBytes);
                            if (changed)
                            {
                                string payload = BuildFrameJsonFromBytes(json, jpegBytes, fw, fh, sw, sh, isLocked, desktopName, nowMs);
                                SendText(ws, payload, cts.Token);
                                prevJpeg = jpegBytes;
                                prevLocked = isLocked;
                                lastSentMs = nowMs;
                            }
                        }
                        catch
                        {
                            try { cts.Cancel(); } catch { }
                            break;
                        }
                        Thread.Sleep(65);
                    }
                });
                frameThread.IsBackground = true;
                frameThread.Start();

                byte[] buffer = new byte[65536];
                while (!cts.IsCancellationRequested && ws.State == WebSocketState.Open)
                {
                    using (MemoryStream ms = new MemoryStream())
                    {
                        WebSocketReceiveResult res;
                        do
                        {
                            ArraySegment<byte> seg = new ArraySegment<byte>(buffer);
                            res = ws.ReceiveAsync(seg, cts.Token).GetAwaiter().GetResult();
                            if (res.MessageType == WebSocketMessageType.Close)
                            {
                                cts.Cancel();
                                return established;
                            }
                            if (res.Count > 0)
                            {
                                ms.Write(buffer, 0, res.Count);
                            }
                        }
                        while (!res.EndOfMessage);

                        string rawMsg = Encoding.UTF8.GetString(ms.ToArray());
                        HandleIncomingMessage(ws, json, rawMsg, cts);
                    }
                }

                cts.Cancel();
                WasapiAudioBridge.Stop();
                _activeWs = null;
            }
            return established;
        }

        private static volatile ClientWebSocket _activeWs = null;
        private static JavaScriptSerializer _activeJson = null;
        private static CancellationToken _activeToken = CancellationToken.None;

        private static void OnAudioChunkCaptured(byte[] pcmBytes, int sampleRate, int channels)
        {
            ClientWebSocket ws = _activeWs;
            JavaScriptSerializer json = _activeJson;
            if (ws == null || json == null || ws.State != WebSocketState.Open) return;
            try
            {
                Dictionary<string, object> pkt = new Dictionary<string, object>();
                pkt["type"] = "agent:audio";
                pkt["data"] = Convert.ToBase64String(pcmBytes);
                pkt["sampleRate"] = sampleRate;
                pkt["channels"] = channels;
                pkt["timestamp"] = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
                SendText(ws, json.Serialize(pkt), _activeToken);
            }
            catch { }
        }

        private static void OnAudioStatusChanged(Dictionary<string, object> status)
        {
            ClientWebSocket ws = _activeWs;
            JavaScriptSerializer json = _activeJson;
            if (ws == null || json == null || ws.State != WebSocketState.Open || status == null) return;
            try
            {
                Dictionary<string, object> pkt = new Dictionary<string, object>(status);
                pkt["type"] = "agent:audio_status";
                SendText(ws, json.Serialize(pkt), _activeToken);
            }
            catch { }
        }

        private static void HandleIncomingMessage(ClientWebSocket ws, JavaScriptSerializer json, string rawMsg, CancellationTokenSource cts)
        {
            Dictionary<string, object> msg = json.Deserialize<Dictionary<string, object>>(rawMsg);
            if (msg == null) return;
            object typeObj;
            if (!msg.TryGetValue("type", out typeObj)) return;
            string msgType = Convert.ToString(typeObj);
            if (msgType == "agent:shutdown")
            {
                RequestPermanentShutdown();
                try { cts.Cancel(); } catch { }
                return;
            }
            if (msgType != "cmd:exec") return;

            string reqId = msg.ContainsKey("requestId") ? Convert.ToString(msg["requestId"]) : "";
            string tool = msg.ContainsKey("tool") ? Convert.ToString(msg["tool"]) : "";
            Dictionary<string, object> args = new Dictionary<string, object>();
            if (msg.ContainsKey("args") && msg["args"] is Dictionary<string, object>)
            {
                args = (Dictionary<string, object>)msg["args"];
            }

            if (tool == "agent_disconnect")
            {
                Dictionary<string, object> bye = new Dictionary<string, object>();
                bye["type"] = "agent:result";
                bye["requestId"] = reqId;
                bye["ok"] = true;
                bye["data"] = "Disconnected PC agent";
                try
                {
                    SendText(ws, json.Serialize(bye), cts.Token);
                }
                catch
                {
                }
                RequestPermanentShutdown();
                try { cts.Cancel(); } catch { }
                try { ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "Disconnected by user", CancellationToken.None).GetAwaiter().GetResult(); } catch { }
                Environment.Exit(0);
                return;
            }

            CancellationToken token = cts.Token;
            ThreadPool.QueueUserWorkItem(delegate
            {
                Dictionary<string, object> reply = new Dictionary<string, object>();
                reply["type"] = "agent:result";
                reply["requestId"] = reqId;
                try
                {
                    object result = ExecuteTool(tool, args, json);
                    reply["ok"] = true;
                    reply["data"] = result;
                }
                catch (Exception ex)
                {
                    reply["ok"] = false;
                    reply["error"] = ex.Message;
                }

                try
                {
                    SendText(ws, json.Serialize(reply), token);
                }
                catch
                {
                }
            });
        }

        private static void SendText(ClientWebSocket ws, string text, CancellationToken token)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            ArraySegment<byte> seg = new ArraySegment<byte>(bytes);
            SendLock.Wait(token);
            try
            {
                if (ws.State == WebSocketState.Open)
                {
                    ws.SendAsync(seg, WebSocketMessageType.Text, true, token).GetAwaiter().GetResult();
                }
            }
            finally
            {
                SendLock.Release();
            }
        }

        private static Size GetScreenSizeSafe()
        {
            int w = NativeWin32.GetSystemMetrics(NativeWin32.SM_CXSCREEN);
            int h = NativeWin32.GetSystemMetrics(NativeWin32.SM_CYSCREEN);
            if (w <= 0) w = 1280;
            if (h <= 0) h = 720;
            return new Size(w, h);
        }

        private static ImageCodecInfo GetJpegEncoder()
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            for (int i = 0; i < codecs.Length; i++)
            {
                if (codecs[i].MimeType == "image/jpeg") return codecs[i];
            }
            return null;
        }

        private static bool BytesEqual(byte[] a, byte[] b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++)
            {
                if (a[i] != b[i]) return false;
            }
            return true;
        }

        private static byte[] CaptureDesktopJpeg(out int w, out int h, out int screenW, out int screenH, out bool isLocked, out string desktopName)
        {
            bool switched = DesktopHelper.SwitchThreadToInputDesktop(out desktopName);
            isLocked = DesktopHelper.IsLockDesktopName(desktopName);
            Size sz = GetScreenSizeSafe();
            screenW = sz.Width;
            screenH = sz.Height;
            w = sz.Width;
            h = sz.Height;

            if (switched)
            {
                IntPtr hdcScreen = IntPtr.Zero;
                IntPtr hdcMem = IntPtr.Zero;
                IntPtr hBmp = IntPtr.Zero;
                IntPtr hOld = IntPtr.Zero;
                try
                {
                    hdcScreen = NativeWin32.GetDC(IntPtr.Zero);
                    if (hdcScreen != IntPtr.Zero)
                    {
                        hdcMem = NativeWin32.CreateCompatibleDC(hdcScreen);
                        hBmp = NativeWin32.CreateCompatibleBitmap(hdcScreen, w, h);
                        if (hdcMem != IntPtr.Zero && hBmp != IntPtr.Zero)
                        {
                            hOld = NativeWin32.SelectObject(hdcMem, hBmp);
                            bool bltOk = NativeWin32.BitBlt(hdcMem, 0, 0, w, h, hdcScreen, 0, 0, NativeWin32.SRCCOPY | NativeWin32.CAPTUREBLT);
                            NativeWin32.SelectObject(hdcMem, hOld);
                            hOld = IntPtr.Zero;
                            if (bltOk)
                            {
                                using (Bitmap bmp = Image.FromHbitmap(hBmp))
                                {
                                    if (w > 3840)
                                    {
                                        int targetW = 3840;
                                        int targetH = (int)((long)h * 3840 / w);
                                        using (Bitmap scaled = new Bitmap(targetW, targetH))
                                        using (Graphics g = Graphics.FromImage(scaled))
                                        {
                                            g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                                            g.DrawImage(bmp, 0, 0, targetW, targetH);
                                            w = targetW;
                                            h = targetH;
                                            return EncodeJpeg(scaled, 90L);
                                        }
                                    }
                                    return EncodeJpeg(bmp, 90L);
                                }
                            }
                        }
                    }
                }
                catch
                {
                }
                finally
                {
                    if (hOld != IntPtr.Zero && hdcMem != IntPtr.Zero) NativeWin32.SelectObject(hdcMem, hOld);
                    if (hBmp != IntPtr.Zero) NativeWin32.DeleteObject(hBmp);
                    if (hdcMem != IntPtr.Zero) NativeWin32.DeleteDC(hdcMem);
                    if (hdcScreen != IntPtr.Zero) NativeWin32.ReleaseDC(IntPtr.Zero, hdcScreen);
                }
            }

            isLocked = true;
            w = 960;
            h = 540;
            using (Bitmap lockedBmp = new Bitmap(w, h))
            using (Graphics g = Graphics.FromImage(lockedBmp))
            using (SolidBrush bg = new SolidBrush(Color.FromArgb(7, 11, 20)))
            using (SolidBrush fg = new SolidBrush(Color.FromArgb(203, 213, 225)))
            using (SolidBrush accent = new SolidBrush(Color.FromArgb(56, 189, 248)))
            using (Font titleFont = new Font("Segoe UI", 20, FontStyle.Bold))
            using (Font subFont = new Font("Segoe UI", 12, FontStyle.Regular))
            {
                g.FillRectangle(bg, 0, 0, w, h);
                g.DrawString("PC QULFLANGAN (Win+L)", titleFont, accent, 60, 190);
                g.DrawString("Aloqa faol. Jonli Winlogon ekrani va PIN/parol kiritish uchun", subFont, fg, 60, 242);
                g.DrawString("JarvisPcAgent-Setup.bat ni Administrator (Servis) sifatida o'rnating.", subFont, fg, 60, 274);
                return EncodeJpeg(lockedBmp, 90L);
            }
        }

        private static string BuildFrameJsonFromBytes(
            JavaScriptSerializer json,
            byte[] jpegBytes,
            int w,
            int h,
            int screenW,
            int screenH,
            bool isLocked,
            string desktopName,
            long ts)
        {
            NativeWin32.POINT cursor = new NativeWin32.POINT();
            try
            {
                NativeWin32.GetCursorPos(out cursor);
            }
            catch
            {
            }

            Dictionary<string, object> frame = new Dictionary<string, object>();
            frame["type"] = "agent:frame";
            frame["mimeType"] = "image/jpeg";
            frame["width"] = w;
            frame["height"] = h;
            frame["screenWidth"] = screenW;
            frame["screenHeight"] = screenH;
            frame["data"] = Convert.ToBase64String(jpegBytes);
            frame["cursorX"] = cursor.X;
            frame["cursorY"] = cursor.Y;
            frame["timestamp"] = ts;
            frame["locked"] = isLocked;
            frame["desktopName"] = desktopName;
            return json.Serialize(frame);
        }

        private static byte[] EncodeJpeg(Bitmap bmp, long quality)
        {
            using (MemoryStream ms = new MemoryStream())
            {
                ImageCodecInfo codec = GetJpegEncoder();
                if (codec != null)
                {
                    using (EncoderParameters encParams = new EncoderParameters(1))
                    {
                        encParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                        bmp.Save(ms, codec, encParams);
                    }
                }
                else
                {
                    bmp.Save(ms, ImageFormat.Jpeg);
                }
                return ms.ToArray();
            }
        }

        private static int GetInt(Dictionary<string, object> args, string key, int fallback)
        {
            object val;
            if (args != null && args.TryGetValue(key, out val) && val != null)
            {
                int parsed;
                if (int.TryParse(Convert.ToString(val), out parsed)) return parsed;
            }
            return fallback;
        }

        private static string GetStr(Dictionary<string, object> args, string key, string fallback)
        {
            object val;
            if (args != null && args.TryGetValue(key, out val) && val != null)
            {
                return Convert.ToString(val);
            }
            return fallback;
        }

        private static bool GetBool(Dictionary<string, object> args, string key)
        {
            object val;
            if (args != null && args.TryGetValue(key, out val) && val != null)
            {
                bool parsed;
                if (bool.TryParse(Convert.ToString(val), out parsed)) return parsed;
            }
            return false;
        }

        private static string RunProcess(string exe, string arguments, string cwd, int timeoutMs, bool background)
        {
            string resolvedCwd = (!string.IsNullOrEmpty(cwd) && Directory.Exists(cwd)) ? cwd : DesktopHelper.GetActiveUserProfileDir();
            if (background)
            {
                string fullCmd = "\\"" + exe + "\\" " + arguments;
                if (DesktopHelper.LaunchInActiveUserSession(fullCmd, resolvedCwd, true))
                {
                    return "Started background process in active user session";
                }
            }

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = exe;
            psi.Arguments = arguments;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WorkingDirectory = resolvedCwd;
            if (background)
            {
                Process bg = Process.Start(psi);
                return "Started background process (pid " + (bg != null ? bg.Id.ToString() : "unknown") + ")";
            }

            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            StringBuilder outBuf = new StringBuilder();
            StringBuilder errBuf = new StringBuilder();
            using (Process proc = new Process())
            {
                proc.StartInfo = psi;
                proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null && outBuf.Length < 65536) outBuf.AppendLine(e.Data);
                };
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null && errBuf.Length < 32768) errBuf.AppendLine(e.Data);
                };
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                int waitLimit = Math.Max(3000, Math.Min(115000, timeoutMs > 0 ? timeoutMs : 60000));
                if (!proc.WaitForExit(waitLimit))
                {
                    try { proc.Kill(); } catch { }
                    return outBuf.ToString() + errBuf.ToString() + "\\n[Command timed out after " + waitLimit + "ms]";
                }
                proc.WaitForExit();
                return outBuf.ToString() + errBuf.ToString();
            }
        }

        private static string GetForegroundWindowTitleSafe()
        {
            try
            {
                IntPtr fg = NativeWin32.GetForegroundWindow();
                if (fg == IntPtr.Zero) return "";
                int len = NativeWin32.GetWindowTextLength(fg);
                if (len <= 0) return "";
                StringBuilder sb = new StringBuilder(len + 1);
                NativeWin32.GetWindowText(fg, sb, sb.Capacity);
                return sb.ToString();
            }
            catch
            {
                return "";
            }
        }

        private static List<Dictionary<string, object>> ListVisibleWindows()
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            IntPtr fg = NativeWin32.GetForegroundWindow();
            NativeWin32.EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
            {
                if (!NativeWin32.IsWindowVisible(hWnd)) return true;
                int len = NativeWin32.GetWindowTextLength(hWnd);
                if (len <= 0) return true;
                StringBuilder sb = new StringBuilder(len + 1);
                NativeWin32.GetWindowText(hWnd, sb, sb.Capacity);
                string title = sb.ToString().Trim();
                if (string.IsNullOrEmpty(title)) return true;
                NativeWin32.RECT rc;
                if (!NativeWin32.GetWindowRect(hWnd, out rc)) return true;
                int w = rc.Right - rc.Left;
                int h = rc.Bottom - rc.Top;
                if (w <= 0 || h <= 0) return true;
                uint pid = 0;
                NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
                Dictionary<string, object> row = new Dictionary<string, object>();
                row["windowId"] = hWnd.ToInt64().ToString();
                row["title"] = title;
                row["pid"] = (int)pid;
                row["x"] = rc.Left;
                row["y"] = rc.Top;
                row["width"] = w;
                row["height"] = h;
                row["active"] = (hWnd == fg);
                list.Add(row);
                return true;
            }, IntPtr.Zero);
            return list;
        }

        private static string ControlWindowSafe(string query, string action, int x, int y, int width, int height)
        {
            List<Dictionary<string, object>> wins = ListVisibleWindows();
            Dictionary<string, object> target = null;
            string q = (query == null) ? "" : query.Trim();
            for (int i = 0; i < wins.Count; i++)
            {
                if (Convert.ToString(wins[i]["windowId"]) == q) { target = wins[i]; break; }
            }
            if (target == null)
            {
                for (int i = 0; i < wins.Count; i++)
                {
                    if (Convert.ToString(wins[i]["title"]).IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        target = wins[i];
                        break;
                    }
                }
            }
            if (target == null && q.Equals("active", StringComparison.OrdinalIgnoreCase))
            {
                for (int i = 0; i < wins.Count; i++)
                {
                    if (Convert.ToBoolean(wins[i]["active"])) { target = wins[i]; break; }
                }
            }
            if (target == null) throw new InvalidOperationException("No matching window found for: " + q);

            IntPtr hwnd = new IntPtr(Convert.ToInt64(target["windowId"]));
            string title = Convert.ToString(target["title"]);
            string act = (action == null) ? "focus" : action.ToLowerInvariant();
            if (act == "minimize")
            {
                NativeWin32.ShowWindow(hwnd, NativeWin32.SW_MINIMIZE);
                return "Minimized " + title;
            }
            if (act == "maximize")
            {
                NativeWin32.ShowWindow(hwnd, NativeWin32.SW_MAXIMIZE);
                NativeWin32.SetForegroundWindow(hwnd);
                return "Maximized " + title;
            }
            if (act == "close")
            {
                NativeWin32.PostMessage(hwnd, NativeWin32.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
                return "Closed " + title;
            }
            if (act == "move" || act == "resize")
            {
                int nx = (x >= 0) ? x : Convert.ToInt32(target["x"]);
                int ny = (y >= 0) ? y : Convert.ToInt32(target["y"]);
                int nw = (width > 0) ? width : Convert.ToInt32(target["width"]);
                int nh = (height > 0) ? height : Convert.ToInt32(target["height"]);
                NativeWin32.MoveWindow(hwnd, nx, ny, nw, nh, true);
                return "Updated geometry of " + title;
            }
            NativeWin32.ShowWindow(hwnd, NativeWin32.SW_RESTORE);
            uint fgPid;
            IntPtr fgWnd = NativeWin32.GetForegroundWindow();
            uint fgTid = fgWnd != IntPtr.Zero ? NativeWin32.GetWindowThreadProcessId(fgWnd, out fgPid) : 0;
            uint curTid = NativeWin32.GetCurrentThreadId();
            if (fgTid != 0 && fgTid != curTid) NativeWin32.AttachThreadInput(fgTid, curTid, true);
            NativeWin32.BringWindowToTop(hwnd);
            NativeWin32.SetForegroundWindow(hwnd);
            if (fgTid != 0 && fgTid != curTid) NativeWin32.AttachThreadInput(fgTid, curTid, false);
            return "Focused " + title;
        }

        private static List<string> GetTopWindowTitlesSafe(int limit)
        {
            List<string> titles = new List<string>();
            List<Dictionary<string, object>> wins = ListVisibleWindows();
            for (int i = 0; i < wins.Count && titles.Count < limit; i++)
            {
                string t = Convert.ToString(wins[i]["title"]);
                if (string.IsNullOrEmpty(t)) continue;
                if (t.IndexOf("Program Manager", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                titles.Add(t);
            }
            return titles;
        }

        private static Dictionary<string, object> FindMatchingWindow(string[] keywords)
        {
            if (keywords == null || keywords.Length == 0) return null;
            List<Dictionary<string, object>> wins = ListVisibleWindows();
            for (int i = 0; i < wins.Count; i++)
            {
                string title = Convert.ToString(wins[i]["title"]);
                if (string.IsNullOrEmpty(title)) continue;
                if (title.IndexOf("JarvisPcAgent", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                for (int k = 0; k < keywords.Length; k++)
                {
                    string kw = keywords[k];
                    if (!string.IsNullOrEmpty(kw) && title.IndexOf(kw, StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        return wins[i];
                    }
                }
            }
            return null;
        }

        private static string FocusWindowDict(Dictionary<string, object> win)
        {
            if (win == null) return "";
            string wid = Convert.ToString(win["windowId"]);
            return ControlWindowSafe(wid, "focus", -1, -1, -1, -1);
        }

        private static string WaitAndFocusWindow(string[] keywords, int timeoutMs)
        {
            if (keywords == null || keywords.Length == 0) return "";
            int elapsed = 0;
            while (elapsed < timeoutMs)
            {
                Dictionary<string, object> match = null;
                Input.Execute(delegate
                {
                    match = FindMatchingWindow(keywords);
                    if (match != null)
                    {
                        FocusWindowDict(match);
                    }
                    return null;
                });
                if (match != null)
                {
                    return Convert.ToString(match["title"]);
                }
                Thread.Sleep(220);
                elapsed += 220;
            }
            return "";
        }

        private static string FindStartMenuShortcut(string appName)
        {
            if (string.IsNullOrEmpty(appName)) return null;
            string[] roots = new string[]
            {
                Path.Combine(DesktopHelper.GetActiveUserProfileDir(), "AppData\\\\Roaming\\\\Microsoft\\\\Windows\\\\Start Menu\\\\Programs"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Microsoft\\\\Windows\\\\Start Menu\\\\Programs")
            };
            for (int r = 0; r < roots.Length; r++)
            {
                string root = roots[r];
                if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) continue;
                try
                {
                    string[] files = Directory.GetFiles(root, "*" + appName + "*.lnk", SearchOption.AllDirectories);
                    if (files != null && files.Length > 0) return files[0];
                }
                catch
                {
                }
            }
            return null;
        }

        private static void ResolveWindowsApp(string app, out string launchCmd, out string[] windowKeywords)
        {
            string a = (app == null) ? "" : app.Trim().ToLowerInvariant();
            if (a == "edge" || a == "msedge")
            {
                launchCmd = "msedge.exe";
                windowKeywords = new string[] { "Microsoft Edge", "Edge" };
                return;
            }
            if (a == "chrome")
            {
                launchCmd = "chrome.exe";
                windowKeywords = new string[] { "Google Chrome", "Chrome" };
                return;
            }
            if (a == "chromium" || a == "browser")
            {
                launchCmd = "cmd.exe /c start \\"\\" https://www.google.com";
                windowKeywords = new string[] { "Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera" };
                return;
            }
            if (a == "notepad" || a == "mousepad" || a == "editor")
            {
                launchCmd = "notepad.exe";
                windowKeywords = new string[] { "Notepad", "Bloknot" };
                return;
            }
            if (a == "explorer" || a == "files")
            {
                launchCmd = "explorer.exe";
                windowKeywords = new string[] { "File Explorer", "Explorer", "Desktop", "Documents", "This PC" };
                return;
            }
            if (a == "calculator" || a == "calc" || a == "galculator")
            {
                launchCmd = "calc.exe";
                windowKeywords = new string[] { "Calculator", "Kalkulyator" };
                return;
            }
            if (a == "paint" || a == "mspaint")
            {
                launchCmd = "mspaint.exe";
                windowKeywords = new string[] { "Paint" };
                return;
            }
            if (a == "taskmgr" || a == "task manager" || a == "taskmanager")
            {
                launchCmd = "taskmgr.exe";
                windowKeywords = new string[] { "Task Manager" };
                return;
            }
            if (a == "settings" || a == "ms-settings")
            {
                launchCmd = "cmd.exe /c start \\"\\" ms-settings:";
                windowKeywords = new string[] { "Settings", "Parametr" };
                return;
            }
            if (a == "cmd" || a == "command")
            {
                launchCmd = "cmd.exe";
                windowKeywords = new string[] { "Command Prompt", "cmd.exe" };
                return;
            }
            if (a == "powershell" || a == "terminal" || a == "pwsh" || a == "bash")
            {
                launchCmd = "powershell.exe";
                windowKeywords = new string[] { "PowerShell", "Terminal" };
                return;
            }
            if (a == "code" || a == "vscode" || a == "vs code")
            {
                launchCmd = "cmd.exe /c start \\"\\" code";
                windowKeywords = new string[] { "Visual Studio Code" };
                return;
            }
            if (a == "word" || a == "winword")
            {
                launchCmd = "cmd.exe /c start \\"\\" winword";
                windowKeywords = new string[] { "Word" };
                return;
            }
            if (a == "excel")
            {
                launchCmd = "cmd.exe /c start \\"\\" excel";
                windowKeywords = new string[] { "Excel" };
                return;
            }
            if (a == "powerpoint" || a == "powerpnt")
            {
                launchCmd = "cmd.exe /c start \\"\\" powerpnt";
                windowKeywords = new string[] { "PowerPoint" };
                return;
            }
            if (!string.IsNullOrEmpty(a))
            {
                string lnk = FindStartMenuShortcut(a);
                if (!string.IsNullOrEmpty(lnk))
                {
                    launchCmd = "cmd.exe /c start \\"\\" \\"" + lnk.Replace("\\"", "") + "\\"";
                    windowKeywords = new string[] { app };
                    return;
                }
                launchCmd = "cmd.exe /c start \\"\\" \\"" + app.Replace("\\"", "") + "\\"";
                windowKeywords = new string[] { app };
                return;
            }
            launchCmd = "powershell.exe";
            windowKeywords = new string[] { "PowerShell", "Terminal" };
        }

        private static object ExecuteTool(string tool, Dictionary<string, object> args, JavaScriptSerializer json)
        {
            if (tool == "desktop_screenshot")
            {
                Size sz = GetScreenSizeSafe();
                string fgTitle = "";
                string deskName = "Default";
                List<string> openWins = new List<string>();
                Input.Execute(delegate
                {
                    DesktopHelper.SwitchThreadToInputDesktop(out deskName);
                    fgTitle = GetForegroundWindowTitleSafe();
                    openWins = GetTopWindowTitlesSafe(12);
                    return null;
                });
                _forceFramePush = true;
                Dictionary<string, object> res = new Dictionary<string, object>();
                res["width"] = sz.Width;
                res["height"] = sz.Height;
                res["foregroundWindow"] = fgTitle;
                res["desktopName"] = deskName;
                res["openWindows"] = openWins;
                res["note"] = "Captured live real Windows PC frame (.exe)";
                return res;
            }

            if (tool == "desktop_move")
            {
                int x = GetInt(args, "x", 0);
                int y = GetInt(args, "y", 0);
                return Input.Execute(delegate
                {
                    NativeWin32.SetCursorPos(x, y);
                    return "Moved cursor to (" + x + ", " + y + ")";
                });
            }

            if (tool == "desktop_click")
            {
                int x = GetInt(args, "x", 0);
                int y = GetInt(args, "y", 0);
                string btn = GetStr(args, "button", "left");
                object clickRes = Input.Execute(delegate
                {
                    NativeWin32.SetCursorPos(x, y);
                    Thread.Sleep(35);
                    if (btn == "right")
                    {
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, UIntPtr.Zero);
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_RIGHTUP, 0, 0, 0, UIntPtr.Zero);
                    }
                    else if (btn == "double")
                    {
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
                        Thread.Sleep(60);
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
                    }
                    else
                    {
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
                        NativeWin32.mouse_event(NativeWin32.MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
                    }
                    return "Clicked " + btn + " at (" + x + ", " + y + ") foreground=" + GetForegroundWindowTitleSafe();
                });
                _forceFramePush = true;
                return clickRes;
            }

            if (tool == "desktop_drag")
            {
                int sx = GetInt(args, "startX", 0);
                int sy = GetInt(args, "startY", 0);
                int ex = GetInt(args, "endX", 0);
                int ey = GetInt(args, "endY", 0);
                string btn = GetStr(args, "button", "left");
                uint downFlag = (btn == "right") ? NativeWin32.MOUSEEVENTF_RIGHTDOWN : NativeWin32.MOUSEEVENTF_LEFTDOWN;
                uint upFlag = (btn == "right") ? NativeWin32.MOUSEEVENTF_RIGHTUP : NativeWin32.MOUSEEVENTF_LEFTUP;
                object dragRes = Input.Execute(delegate
                {
                    NativeWin32.SetCursorPos(sx, sy);
                    Thread.Sleep(25);
                    NativeWin32.mouse_event(downFlag, 0, 0, 0, UIntPtr.Zero);
                    for (int s = 1; s <= 10; s++)
                    {
                        int ix = sx + ((ex - sx) * s) / 10;
                        int iy = sy + ((ey - sy) * s) / 10;
                        NativeWin32.SetCursorPos(ix, iy);
                        Thread.Sleep(10);
                    }
                    NativeWin32.mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
                    return "Dragged " + btn + " from (" + sx + ", " + sy + ") to (" + ex + ", " + ey + ")";
                });
                _forceFramePush = true;
                return dragRes;
            }

            if (tool == "desktop_scroll")
            {
                int x = GetInt(args, "x", 640);
                int y = GetInt(args, "y", 360);
                int clicks = GetInt(args, "clicks", 3);
                string dir = GetStr(args, "direction", "down").ToLowerInvariant();
                bool horiz = (dir == "left" || dir == "right");
                int delta = (dir == "up" || dir == "right") ? (120 * clicks) : (-120 * clicks);
                uint evt = horiz ? NativeWin32.MOUSEEVENTF_HWHEEL : NativeWin32.MOUSEEVENTF_WHEEL;
                object scrollRes = Input.Execute(delegate
                {
                    NativeWin32.SetCursorPos(x, y);
                    NativeWin32.mouse_event(evt, 0, 0, unchecked((uint)delta), UIntPtr.Zero);
                    return "Scrolled " + dir + " at (" + x + ", " + y + ")";
                });
                _forceFramePush = true;
                return scrollRes;
            }

            if (tool == "desktop_type")
            {
                string txt = GetStr(args, "text", "");
                bool enter = GetBool(args, "enter");
                bool paste = GetBool(args, "paste");
                object typeRes = Input.Execute(delegate
                {
                    if (paste) InputWorker.PasteText(txt, enter);
                    else InputWorker.TypeText(txt, enter);
                    return (paste ? "Pasted " : "Typed ") + txt.Length + " chars into " + GetForegroundWindowTitleSafe();
                });
                _forceFramePush = true;
                return typeRes;
            }

            if (tool == "desktop_key")
            {
                string k = GetStr(args, "key", "Enter");
                object keyRes = Input.Execute(delegate
                {
                    return InputWorker.SendKeyName(k);
                });
                _forceFramePush = true;
                return keyRes;
            }

            if (tool == "clipboard_get")
            {
                return InputWorker.ClipboardGetSafe();
            }

            if (tool == "clipboard_set")
            {
                string txt = GetStr(args, "text", "");
                InputWorker.ClipboardSetSafe(txt);
                return "Copied " + txt.Length + " chars to clipboard";
            }

            if (tool == "window_list")
            {
                return Input.Execute(delegate
                {
                    Dictionary<string, object> payload = new Dictionary<string, object>();
                    payload["windows"] = ListVisibleWindows();
                    return payload;
                });
            }

            if (tool == "window_control")
            {
                string wid = GetStr(args, "windowId", "active");
                string act = GetStr(args, "action", "focus");
                int wx = GetInt(args, "x", -1);
                int wy = GetInt(args, "y", -1);
                int ww = GetInt(args, "width", -1);
                int wh = GetInt(args, "height", -1);
                object winRes = Input.Execute(delegate
                {
                    return ControlWindowSafe(wid, act, wx, wy, ww, wh);
                });
                _forceFramePush = true;
                return winRes;
            }

            if (tool == "unlock_pc")
            {
                string pin = GetStr(args, "pin", "");
                bool wake = !args.ContainsKey("wake") || GetBool(args, "wake");
                object unlockRes = Input.Execute(delegate
                {
                    if (wake)
                    {
                        InputWorker.SendKeyName("Space");
                        Thread.Sleep(300);
                        InputWorker.SendKeyName("Escape");
                        Thread.Sleep(200);
                    }
                    if (!string.IsNullOrEmpty(pin))
                    {
                        InputWorker.TypeText(pin, true);
                        return "Unlocked PC with PIN/password (" + pin.Length + " chars)";
                    }
                    return "Woke up PC lock screen";
                });
                _forceFramePush = true;
                return unlockRes;
            }

            if (tool == "browser_navigate")
            {
                string url = GetStr(args, "url", "https://modelcontextprotocol.io");
                string safeUrl = url.Replace("\\"", "");
                if (!DesktopHelper.LaunchInActiveUserSession("cmd.exe /c start \\"\\" \\"" + safeUrl + "\\"", null, true))
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                string focused = WaitAndFocusWindow(new string[] { "Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera" }, 1800);
                _forceFramePush = true;
                return "Opened " + url + (string.IsNullOrEmpty(focused) ? " in user browser" : (" (focused: " + focused + ")"));
            }

            if (tool == "open_app")
            {
                string cmd = GetStr(args, "command", "");
                if (!string.IsNullOrEmpty(cmd))
                {
                    if (!DesktopHelper.LaunchInActiveUserSession("powershell.exe -NoExit -Command " + cmd, null, false))
                    {
                        Process.Start("powershell.exe", "-NoExit -Command " + cmd);
                    }
                    _forceFramePush = true;
                    return "Started " + cmd;
                }
                string app = GetStr(args, "app", "");
                string appLow = app.ToLowerInvariant();
                string filePath = GetStr(args, "filePath", "");
                string urlArg = GetStr(args, "url", "");
                bool allowDuplicate = GetBool(args, "allowDuplicate");

                if (appLow == "edge" || appLow == "chromium" || appLow == "chrome" || appLow == "browser")
                {
                    if (string.IsNullOrEmpty(urlArg) && !allowDuplicate)
                    {
                        string[] bKeys = appLow == "edge" ? new string[] { "Microsoft Edge", "Edge" }
                            : (appLow == "chrome" ? new string[] { "Google Chrome", "Chrome" }
                            : new string[] { "Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera" });
                        Dictionary<string, object> existingBrowser = null;
                        Input.Execute(delegate
                        {
                            existingBrowser = FindMatchingWindow(bKeys);
                            if (existingBrowser != null) FocusWindowDict(existingBrowser);
                            return null;
                        });
                        if (existingBrowser != null)
                        {
                            _forceFramePush = true;
                            return "Focused existing browser window: " + Convert.ToString(existingBrowser["title"]);
                        }
                    }
                    string targetUrl = (string.IsNullOrEmpty(urlArg) ? "https://modelcontextprotocol.io" : urlArg).Replace("\\"", "");
                    if (!DesktopHelper.LaunchInActiveUserSession("cmd.exe /c start \\"\\" \\"" + targetUrl + "\\"", null, true))
                    {
                        Process.Start(new ProcessStartInfo(targetUrl) { UseShellExecute = true });
                    }
                    string bTitle = WaitAndFocusWindow(new string[] { "Chrome", "Microsoft Edge", "Firefox", "Brave", "Opera" }, 1800);
                    _forceFramePush = true;
                    return "Opened browser (" + targetUrl + ")" + (string.IsNullOrEmpty(bTitle) ? "" : (" [" + bTitle + "]"));
                }

                string launchCmd;
                string[] keywords;
                ResolveWindowsApp(app, out launchCmd, out keywords);

                if (string.IsNullOrEmpty(filePath) && !allowDuplicate && keywords != null && keywords.Length > 0)
                {
                    Dictionary<string, object> existingWin = null;
                    Input.Execute(delegate
                    {
                        existingWin = FindMatchingWindow(keywords);
                        if (existingWin != null) FocusWindowDict(existingWin);
                        return null;
                    });
                    if (existingWin != null)
                    {
                        _forceFramePush = true;
                        return "Focused existing window: " + Convert.ToString(existingWin["title"]);
                    }
                }

                if ((appLow == "notepad" || appLow == "mousepad" || appLow == "editor") && !string.IsNullOrEmpty(filePath))
                {
                    launchCmd = "notepad.exe \\"" + filePath.Replace("\\"", "") + "\\"";
                }
                else if ((appLow == "explorer" || appLow == "files"))
                {
                    string targetDir = string.IsNullOrEmpty(filePath) ? DesktopHelper.GetActiveUserDesktopDir() : filePath;
                    launchCmd = "explorer.exe \\"" + targetDir.Replace("\\"", "") + "\\"";
                }

                bool hideCmdHost = launchCmd.StartsWith("cmd.exe /c start", StringComparison.OrdinalIgnoreCase);
                if (!DesktopHelper.LaunchInActiveUserSession(launchCmd, DesktopHelper.GetActiveUserProfileDir(), hideCmdHost))
                {
                    Process.Start(new ProcessStartInfo("cmd.exe", "/c " + launchCmd) { UseShellExecute = true });
                }
                string appeared = WaitAndFocusWindow(keywords, 1800);
                _forceFramePush = true;
                return "Opened " + (string.IsNullOrEmpty(app) ? "app" : app) + (string.IsNullOrEmpty(appeared) ? "" : (" (window: " + appeared + ")"));
            }

            if (tool == "run_bash")
            {
                string cmd = GetStr(args, "command", "");
                string cwd = GetStr(args, "cwd", DesktopHelper.GetActiveUserProfileDir());
                int timeoutMs = GetInt(args, "timeoutMs", 60000);
                bool bg = GetBool(args, "background");
                return RunProcess("cmd.exe", "/c " + cmd, cwd, timeoutMs, bg);
            }

            if (tool == "run_powershell")
            {
                string cmd = GetStr(args, "command", "");
                string cwd = GetStr(args, "cwd", DesktopHelper.GetActiveUserProfileDir());
                int timeoutMs = GetInt(args, "timeoutMs", 60000);
                bool bg = GetBool(args, "background");
                return RunProcess("powershell.exe", "-NoProfile -NonInteractive -Command " + cmd, cwd, timeoutMs, bg);
            }

            if (tool == "file_list")
            {
                string dirPath = GetStr(args, "path", DesktopHelper.GetActiveUserDesktopDir());
                List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
                DirectoryInfo di = new DirectoryInfo(dirPath);
                FileSystemInfo[] items = di.GetFileSystemInfos();
                for (int i = 0; i < items.Length; i++)
                {
                    FileSystemInfo item = items[i];
                    Dictionary<string, object> row = new Dictionary<string, object>();
                    row["Name"] = item.Name;
                    row["FullName"] = item.FullName;
                    row["PSIsContainer"] = (item.Attributes & FileAttributes.Directory) == FileAttributes.Directory;
                    if (item is FileInfo) row["Length"] = ((FileInfo)item).Length;
                    else row["Length"] = 0;
                    list.Add(row);
                }
                return json.Serialize(list);
            }

            if (tool == "file_read")
            {
                string path = GetStr(args, "path", "");
                return File.ReadAllText(path, Encoding.UTF8);
            }

            if (tool == "file_write")
            {
                string path = GetStr(args, "path", "");
                string content = GetStr(args, "content", "");
                string dir = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(path, content, Encoding.UTF8);
                return "Wrote " + path;
            }

            if (tool == "audio_stream")
            {
                bool enabled = GetBool(args, "enabled");
                bool muteSpk = !args.ContainsKey("mutePcSpeaker") || GetBool(args, "mutePcSpeaker");
                return WasapiAudioBridge.Configure(enabled, muteSpk, OnAudioChunkCaptured, OnAudioStatusChanged);
            }

            if (tool == "file_delete")
            {
                string path = GetStr(args, "path", "");
                if (Directory.Exists(path)) Directory.Delete(path, true);
                else if (File.Exists(path)) File.Delete(path);
                return "Deleted " + path;
            }

            throw new InvalidOperationException("Unsupported tool on JarvisPcAgent.exe: " + tool);
        }
    }
}
`;
}

export function buildExeBuilderBatchScript(baseHttpOrigin: string): string {
  const csUrl = `${baseHttpOrigin}/api/real-pc-agent.cs`;
  return `@echo off
setlocal
title JarvisPcAgent.exe - Builder and Win+L Service Installer

if "%~1"=="--install-svc" goto :INSTALL_SVC

set "TARGET_DIR=%USERPROFILE%\\JarvisAgent"
if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%"
set "CS_FILE=%TARGET_DIR%\\JarvisPcAgent.cs"
set "EXE_FILE=%TARGET_DIR%\\JarvisPcAgent.exe"

echo [1/3] Yuklab olinmoqda: ${csUrl}
curl.exe -fsSL "${csUrl}" -o "%CS_FILE%"
if errorlevel 1 (
  powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '${csUrl}' -OutFile '%CS_FILE%'"
)
if not exist "%CS_FILE%" (
  echo XATO: Manba fayl yuklab olinmadi.
  pause
  exit /b 1
)

set "CSC=%WINDIR%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"
if not exist "%CSC%" (
  echo XATO: Windows .NET Framework 4.x csc.exe topilmadi.
  pause
  exit /b 1
)

echo [2/3] Eski jarayon to'xtatilmoqda va JarvisPcAgent.exe tuzilmoqda...
taskkill /F /IM JarvisPcAgent.exe >nul 2>&1
"%CSC%" /nologo /target:winexe /optimize+ /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /r:System.ServiceProcess.dll /out:"%EXE_FILE%" "%CS_FILE%"
if errorlevel 1 (
  echo XATO: .exe kompilyatsiya qilinmadi.
  pause
  exit /b 1
)

echo [3/3] Win+L qulf ekrani uchun LocalSystem servisi o'rnatilmoqda...
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "try { Start-Process -FilePath '%~f0' -ArgumentList '--install-svc', ('\"' + $env:EXE_FILE + '\"') -Verb RunAs -Wait } catch { exit 1 }"
) else (
  call :DO_INSTALL_SVC "%EXE_FILE%"
)

sc query JarvisPcAgentService 2>nul | findstr /I "RUNNING" >nul
if not errorlevel 1 (
  echo.
  echo TAYYOR! JarvisPcAgentService ^(LocalSystem^) fonda ishlamoqda.
  echo Win+L bosilganda ham aloqa uzilmaydi, qulf ekrani ko'rinadi va PIN/parol bilan ochish ishlaydi.
  timeout /t 4 >nul
  exit /b 0
)

echo Servis o'rnatilmadi (UAC rad etildi). Oddiy foydalanuvchi rejimida ishga tushirilmoqda...
start "" "%EXE_FILE%"
echo TAYYOR! %EXE_FILE% fonda ishlamoqda.
timeout /t 4 >nul
exit /b 0

:INSTALL_SVC
call :DO_INSTALL_SVC "%~2"
exit /b 0

:DO_INSTALL_SVC
set "SRC_EXE=%~1"
set "SVC_DIR=%ProgramData%\\JarvisAgent"
if not exist "%SVC_DIR%" mkdir "%SVC_DIR%"
set "SVC_EXE=%SVC_DIR%\\JarvisPcAgent.exe"
sc stop JarvisPcAgentService >nul 2>&1
timeout /t 1 >nul
taskkill /F /IM JarvisPcAgent.exe >nul 2>&1
copy /Y "%SRC_EXE%" "%SVC_EXE%" >nul
sc delete JarvisPcAgentService >nul 2>&1
timeout /t 1 >nul
sc create JarvisPcAgentService binPath= "\\"%SVC_EXE%\\" --service" start= auto DisplayName= "Jarvis PC Live Agent" >nul
sc description JarvisPcAgentService "Jarvis Real PC Live Stream and Win+L Lock Screen Bridge" >nul
sc failure JarvisPcAgentService reset= 60 actions= restart/2000/restart/2000/restart/5000 >nul
sc start JarvisPcAgentService >nul
exit /b 0
`;
}
