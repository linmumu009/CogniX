'use strict';

const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const execute = promisify(execFile);

function fontName(value) {
  return typeof value === 'string' && value.length <= 150 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';
}

async function installedFontFamilies() {
  if (process.platform === 'darwin') {
    const script = "ObjC.import('AppKit'); JSON.stringify(ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies))";
    const {stdout} = await execute('/usr/bin/osascript',['-l','JavaScript','-e',script],{timeout:15000,maxBuffer:1024*1024});
    return [...new Set(JSON.parse(stdout).map(fontName).filter(name=>name && !name.startsWith('.')))].sort((a,b)=>a.localeCompare(b));
  }
  if (process.platform !== 'win32') return [];
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  // Windows also permits fonts to be registered for the current user only.
  const command = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName PresentationCore',
    '$system = [System.Windows.Media.Fonts]::SystemFontFamilies | ForEach-Object { $_.Source }',
    '$registry = Get-Item -LiteralPath "HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts" -ErrorAction SilentlyContinue',
    '$user = if ($registry) { foreach ($key in $registry.GetValueNames()) {',
    '  $file = [Environment]::ExpandEnvironmentVariables([string]$registry.GetValue($key))',
    '  if (!$file) { continue }',
    '  if (![IO.Path]::IsPathRooted($file)) { $file = Join-Path $env:LOCALAPPDATA ("Microsoft\\Windows\\Fonts\\" + $file) }',
    '  try {',
    '    $uri = [Uri]::new($file)',
    '    if (!$uri.IsFile -or $uri.IsUnc -or ![IO.File]::Exists($file)) { continue }',
    '    [System.Windows.Media.Fonts]::GetFontFamilies($uri.AbsoluteUri) | ForEach-Object { ($_.Source -split "#", 2)[-1] }',
    '  } catch {}',
    '} }',
    'ConvertTo-Json -InputObject @($system; $user) -Compress',
  ].join('\n');
  const {stdout} = await execute(executable,['-NoProfile','-NonInteractive','-Command',command],
    {windowsHide:true,timeout:15000,maxBuffer:1024*1024});
  return [...new Set(JSON.parse(stdout).map(fontName).filter(Boolean))].sort((a,b) => a.localeCompare(b));
}

module.exports = {fontName,installedFontFamilies};
