$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CogniXHotkeyTest {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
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
    [void][CogniXHotkeyTest]::SetForegroundWindow($form.Handle)
    [Windows.Forms.Application]::DoEvents()
    if ([CogniXHotkeyTest]::GetForegroundWindow() -ne $form.Handle) {
        throw 'The isolated test window could not obtain foreground focus. No input was sent.'
    }
    [Windows.Forms.SendKeys]::SendWait('^%{F8}')
    Write-Output 'External foreground verified; Ctrl+Alt+F8 sent.'
} finally {
    $form.Close()
    $form.Dispose()
}
