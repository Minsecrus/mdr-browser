# Runs a command on a desktop of its own, so that real browser windows and tray
# icons never reach the user's screen. A stand-in for the taskbar records them:
# each line of -TrayLog is the current list of icons as JSON. See desktop.mjs.
param(
  # In the environment, because PowerShell drops the quotes of an argument.
  [string]$Command = $env:MDR_TEST_COMMAND,
  [Parameter(Mandatory)][string]$TrayLog,
  [int]$TimeoutSeconds = 90
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class TestDesktop {
  delegate IntPtr WndProc(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct WndClass { public uint style; public WndProc proc; public int clsExtra, wndExtra; public IntPtr instance, icon, cursor, background; public string menu, name; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo { public int cb; public string reserved, desktop, title; public int x, y, width, height, charsX, charsY, fill, flags; public short show, reserved2; public IntPtr reserved3, input, output, error; }
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct CopyData { public IntPtr id; public int size; public IntPtr data; }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenDesktop(string name, int flags, bool inherit, uint access);
  [DllImport("user32.dll", SetLastError = true)] static extern bool GetUserObjectSecurity(IntPtr handle, ref int info, byte[] descriptor, int length, out int needed);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetUserObjectSecurity(IntPtr handle, ref int info, byte[] descriptor);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClass(ref WndClass c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string title, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr hwnd, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(byte[] message, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(byte[] message);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string app, StringBuilder command, IntPtr pa, IntPtr ta, bool inherit, int flags, IntPtr env, string cwd, ref StartupInfo si, out ProcessInfo pi);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, int ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);

  static readonly SortedDictionary<string, string> icons = new SortedDictionary<string, string>();
  static readonly WndProc proc = Receive;
  static string log;

  // Shell_NotifyIcon sends { signature, NIM_*, NOTIFYICONDATA with 32-bit handles }.
  static IntPtr Receive(IntPtr hwnd, uint message, IntPtr w, IntPtr l) {
    if (message != 0x4A) return DefWindowProc(hwnd, message, w, l);
    var copy = (CopyData)Marshal.PtrToStructure(l, typeof(CopyData));
    if (copy.id != (IntPtr)1) return IntPtr.Zero;
    var bytes = new byte[copy.size];
    Marshal.Copy(copy.data, bytes, 0, copy.size);
    int action = BitConverter.ToInt32(bytes, 4), flags = BitConverter.ToInt32(bytes, 20);
    uint owner = BitConverter.ToUInt32(bytes, 12), id = BitConverter.ToUInt32(bytes, 16);
    uint pid;
    GetWindowThreadProcessId((IntPtr)owner, out pid);
    string key = "\"pid\":" + pid + ",\"hwnd\":" + owner + ",\"id\":" + id, tip;
    if (action == 0 && icons.ContainsKey(key) || action != 0 && !icons.ContainsKey(key)) return IntPtr.Zero;
    if (action == 0) icons[key] = "";
    if (action == 2) icons.Remove(key);
    else if ((flags & 4) != 0) {
      tip = Encoding.Unicode.GetString(bytes, 32, 256);
      icons[key] = tip.Substring(0, tip.IndexOf('\0')).Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", "\\n");
    }
    var list = new List<string>();
    foreach (var icon in icons) list.Add("{" + icon.Key + ",\"tip\":\"" + icon.Value + "\"}");
    File.AppendAllText(log, "[" + string.Join(",", list) + "]\n");
    return (IntPtr)1;
  }

  public static int Run(string command, string trayLog, int timeout) {
    log = trayLog;
    string name = "mdr-test-" + System.Diagnostics.Process.GetCurrentProcess().Id;
    IntPtr desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
    // On a new desktop, Windows lets app containers read but not write objects.
    // Chromium runs its network process in one. It then fails to load user32.dll,
    // and crashes over and over. Use the permissions of the normal desktop.
    IntPtr normal = OpenDesktop("Default", 0, false, 0x20000);
    var permissions = new byte[16384];
    int dacl = 4, needed;
    if (normal == IntPtr.Zero || !GetUserObjectSecurity(normal, ref dacl, permissions, permissions.Length, out needed) ||
        !SetUserObjectSecurity(desktop, ref dacl, permissions)) throw new System.ComponentModel.Win32Exception();
    CloseDesktop(normal);
    var ready = new ManualResetEvent(false);
    IntPtr tray = IntPtr.Zero;
    var thread = new Thread(() => {
      if (SetThreadDesktop(desktop)) {
        var c = new WndClass { proc = proc, name = "Shell_TrayWnd" };
        RegisterClass(ref c);
        tray = CreateWindowEx(0, "Shell_TrayWnd", "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      }
      ready.Set();
      var message = new byte[64];
      while (tray != IntPtr.Zero && GetMessage(message, IntPtr.Zero, 0, 0) > 0) DispatchMessage(message);
    });
    thread.IsBackground = true;
    thread.Start();
    ready.WaitOne();
    if (tray == IntPtr.Zero) throw new Exception("No test tray");
    var si = new StartupInfo { desktop = name };
    si.cb = Marshal.SizeOf(typeof(StartupInfo));
    ProcessInfo pi;
    if (!CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero, null, ref si, out pi)) throw new System.ComponentModel.Win32Exception();
    if (WaitForSingleObject(pi.process, timeout * 1000) != 0) {
      System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("taskkill", "/T /F /PID " + pi.processId) { UseShellExecute = false }).WaitForExit();
      return 124;
    }
    int code;
    GetExitCodeProcess(pi.process, out code);
    return code;
  }
}
'@
exit [TestDesktop]::Run($Command, $TrayLog, $TimeoutSeconds)
