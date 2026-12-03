param([Parameter(Mandatory=$true)][Int64]$MainHandle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CogniXHotkeyTest {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
}
'@
# Use one disposable external foreground window so the real Windows hotkey
# is exercised without typing into another program or the user's documents.
$form = New-Object Windows.Forms.Form
$form.Text = 'CogniX global shortcut check'
$form.Width = 340
$form.Height = 120
try {
    $form.Show()
    $form.Activate()
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    while ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle -and [DateTime]::UtcNow -lt $deadline) {
        [void][CogniXHotkeyTest]::SetForegroundWindow($form.Handle)
        [Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 60
    }
    if ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle) {
        throw 'The isolated test window could not obtain foreground focus. No input was sent.'
    }
    [Console]::WriteLine('External form owns foreground.')
    [Console]::Out.Flush()
    if ([Console]::ReadLine() -ne 'send' -or [CogniXHotkeyTest]::IsWindowVisible([IntPtr]::new($MainHandle))) {
        throw 'The Electron main window is still visible or the request was cancelled. No input was sent.'
    }
    if ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle) {
        throw 'The isolated form lost foreground focus while the app was hiding. No input was sent.'
    }
    [Windows.Forms.SendKeys]::SendWait('^%{F8}')
    Write-Output 'External foreground and hidden Electron main window verified; Ctrl+Alt+F8 sent.'
} finally {
    $form.Close()
    $form.Dispose()
}
