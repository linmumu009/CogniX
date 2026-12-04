[CmdletBinding(DefaultParameterSetName = 'Send')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Send')][Int64]$MainHandle,
    [Parameter(Mandatory, ParameterSetName = 'Probe')][switch]$Probe
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
trap {
    $reason = $_.Exception.GetBaseException().Message
    [Console]::Error.WriteLine($reason)
    if ($reason.Contains('HOTKEY_ENVIRONMENT_UNAVAILABLE:')) { exit 2 }
    exit 1
}
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
public static class CogniXHotkeyTest {
    public static Task<string> ReadCommand() { return Task.Run(() => Console.ReadLine()); }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int max);
    [DllImport("wtsapi32.dll", CharSet=CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server, int session, int kind, out IntPtr value, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr memory);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr window, int id, uint mods, uint vk);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder value, int bytes, out int needed);
    [DllImport("user32.dll", SetLastError=true)]
    static extern bool SystemParametersInfo(uint action, uint param, out int value, uint flags);
    [StructLayout(LayoutKind.Sequential)]
    struct Keyboard { public ushort key, scan; public uint flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Mouse { public int x, y; public uint data, flags, time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct Payload { [FieldOffset(0)] public Keyboard keyboard; [FieldOffset(0)] public Mouse mouse; }
    [StructLayout(LayoutKind.Sequential)]
    struct Input { public uint type; public Payload data; }
    [DllImport("user32.dll", SetLastError=true)]
    static extern uint SendInput(uint count, Input[] inputs, int size);

    static string DesktopName(IntPtr desktop) {
        var name = new StringBuilder(256);
        int needed;
        if (!GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return name.ToString();
    }
    public static string DesktopProblem() {
        if (!Environment.UserInteractive) return "the process has no interactive window station";
        IntPtr state; int bytes;
        if (WTSQuerySessionInformation(IntPtr.Zero, -1, 8, out state, out bytes)) {
            try { if (bytes >= 4 && Marshal.ReadInt32(state) == 4) return "the Windows session is disconnected"; }
            finally { WTSFreeMemory(state); }
        }
        int saver;
        if (SystemParametersInfo(0x72, 0, out saver, 0) && saver != 0)
            return "Windows reports an active screensaver";
        var input = OpenInputDesktop(0, false, 0x0001);
        if (input == IntPtr.Zero)
            return "the Windows input desktop is inaccessible (Win32 " + Marshal.GetLastWin32Error() + ")";
        try {
            var mine = DesktopName(GetThreadDesktop(GetCurrentThreadId()));
            var active = DesktopName(input);
            return String.Equals(mine, active, StringComparison.OrdinalIgnoreCase) ? null :
                "the worker desktop differs from the Windows input desktop";
        } finally { CloseDesktop(input); }
    }
    public static string ForegroundKind() {
        var window = GetForegroundWindow();
        if (window == IntPtr.Zero) return "no foreground HWND";
        uint pid; GetWindowThreadProcessId(window, out pid);
        var name = new StringBuilder(128); GetClassName(window, name, name.Capacity);
        if (name.ToString().Equals("WindowsScreenSaverClass", StringComparison.OrdinalIgnoreCase)) return "a screensaver";
        try {
            using (var owner = Process.GetProcessById((int)pid)) {
                if (owner.ProcessName.Equals("ScreenSaverPlayer", StringComparison.OrdinalIgnoreCase)) return "a screensaver";
            }
        } catch (ArgumentException) {} catch (Win32Exception) {}
        return pid == Process.GetCurrentProcess().Id ? "the test process" : "another process";
    }
    public static void SendTestChord(IntPtr form, IntPtr main, int fn, bool defaultKey) {
        if (fn < 21 || fn > 24) throw new ArgumentOutOfRangeException("fn");
        ushort key = (ushort)(defaultKey ? 0x20 : 0x70 + fn - 1);
        ushort[] chord = defaultKey ? new ushort[] { 0x11, 0x12, key, key, 0x12, 0x11 } :
            new ushort[] { 0x11, 0x12, 0x10, key, key, 0x10, 0x12, 0x11 };
        var events = new Input[chord.Length];
        for (int i = 0; i < events.Length; i++) {
            events[i].type = 1;
            events[i].data.keyboard.key = chord[i];
            events[i].data.keyboard.flags = (uint)(i < chord.Length / 2 ? 0 : 2);
        }
        var reason = DesktopProblem();
        if (reason != null) throw new InvalidOperationException("HOTKEY_ENVIRONMENT_UNAVAILABLE: " + reason + ". No keys sent.");
        foreach (int vk in new int[] { 0x10, 0x11, 0x12, 0x5b, 0x5c, key })
            if (GetAsyncKeyState(vk) < 0) throw new InvalidOperationException("A test key or modifier is already held. No keys sent.");
        if (!IsWindow(main) || IsWindowVisible(main)) throw new InvalidOperationException("Main HWND is not hidden. No keys sent.");
        if (form == IntPtr.Zero || GetForegroundWindow() != form)
            throw new InvalidOperationException("HOTKEY_ENVIRONMENT_UNAVAILABLE: the isolated test form lost foreground. No keys sent.");
        uint sent = SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input)));
        if (sent != events.Length) throw new InvalidOperationException("Windows accepted " + sent + "/" + events.Length + " key events (Win32 " + Marshal.GetLastWin32Error() + ").");
    }
}
'@
function Write-Step([string]$message) {
    [Console]::WriteLine($message)
    [Console]::Out.Flush()
}
function Read-Command {
    # A synchronously blocked WinForms thread can delay native activation of
    # the new Quick Chat window while Electron is waiting to observe it.
    $line = [CogniXHotkeyTest]::ReadCommand()
    while (!$line.IsCompleted) {
        [Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 20
    }
    return $line.GetAwaiter().GetResult()
}
function Require-InputDesktop {
    $problem = [CogniXHotkeyTest]::DesktopProblem()
    if ($problem) { throw "HOTKEY_ENVIRONMENT_UNAVAILABLE: $problem. No keys sent." }
}
function Require-ForegroundAvailable {
    Require-InputDesktop
    # Third-party screensaver players can own the foreground without setting
    # SPI_GETSCREENSAVERRUNNING. Report the observed owner without dismissing it.
    if ([CogniXHotkeyTest]::ForegroundKind() -eq 'a screensaver') {
        throw 'HOTKEY_ENVIRONMENT_UNAVAILABLE: a screensaver owns the foreground. No keys sent.'
    }
}
Require-InputDesktop
if ($Probe) {
    Require-ForegroundAvailable
    Write-Step ('Input desktop matches the worker; foreground owner: ' + [CogniXHotkeyTest]::ForegroundKind() + '. Global keyboard delivery requires a live test.')
    return
}

Add-Type -AssemblyName System.Windows.Forms
$form = New-Object Windows.Forms.Form
$form.Text = 'CogniX global shortcut check'
$form.Width = 340
$form.Height = 120
$reserved = $false
try {
    foreach ($fn in 21..24) {
        $reserved = [CogniXHotkeyTest]::RegisterHotKey($form.Handle, 1, 7, 0x70 + $fn - 1)
        if ($reserved) { break }
    }
    if (!$reserved) { throw 'Windows could not reserve any of the four test shortcuts.' }
    Write-Step "RESERVED $fn"
    if ((Read-Command) -ne 'release') { throw 'Conflict check cancelled. No keys sent.' }
    if (![CogniXHotkeyTest]::UnregisterHotKey($form.Handle, 1)) { throw 'Windows could not release the test shortcut.' }
    $reserved = $false
    Write-Step 'RELEASED'
    $command = Read-Command
    if ($command -notin 'focus', 'focus-default') { throw 'Registration check cancelled. No keys sent.' }
    Require-ForegroundAvailable
    $form.Show()
    if (![CogniXHotkeyTest]::IsWindowVisible($form.Handle)) { [void][CogniXHotkeyTest]::ShowWindow($form.Handle, 5) }
    $form.Activate()
    if ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle) { [void][CogniXHotkeyTest]::SetForegroundWindow($form.Handle) }
    $deadline = [DateTime]::UtcNow.AddSeconds(4)
    while ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle -and [DateTime]::UtcNow -lt $deadline) {
        [Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 50
    }
    if ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle) {
        Require-InputDesktop
        throw ('HOTKEY_ENVIRONMENT_UNAVAILABLE: Windows did not grant the external test window foreground; owner: ' +
            [CogniXHotkeyTest]::ForegroundKind() + ', test form visible=' + [CogniXHotkeyTest]::IsWindowVisible($form.Handle) + '. No keys sent.')
    }
    Write-Step 'FOREGROUND'
    if ((Read-Command) -ne 'send') { throw 'Main window check cancelled. No keys sent.' }
    [CogniXHotkeyTest]::SendTestChord($form.Handle, [IntPtr]::new($MainHandle), $fn, ($command -eq 'focus-default'))
    Write-Step 'SENT'
    $check = Read-Command
    if ($check -notmatch '^check ([1-9][0-9]*)$') { throw 'Quick Chat HWND check cancelled after sending the shortcut.' }
    $quick = [IntPtr]::new([Int64]$Matches[1])
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while ([CogniXHotkeyTest]::GetForegroundWindow() -ne $quick -and [DateTime]::UtcNow -lt $deadline) {
        [Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 50
    }
    if ($quick.ToInt64() -eq $MainHandle -or ![CogniXHotkeyTest]::IsWindowVisible($quick) -or
        [CogniXHotkeyTest]::IsWindowVisible([IntPtr]::new($MainHandle)) -or [CogniXHotkeyTest]::GetForegroundWindow() -ne $quick) {
        throw 'Windows accepted the chord, but the expected Quick Chat HWND did not become the visible foreground window above the hidden main window.'
    }
    Write-Step 'CONFIRMED'
} finally {
    if ($reserved) { [void][CogniXHotkeyTest]::UnregisterHotKey($form.Handle, 1) }
    $form.Dispose()
}
