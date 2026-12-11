param(
  [Parameter(Mandatory)][ValidateSet('Inspect','Install','Relocate','Remove')][string]$Mode,
  [Parameter(Mandatory)][string]$RegistryRoot,
  [Parameter(Mandatory)][string]$Executable,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Owner,
  [Parameter(Mandatory)][string]$IconPath,
  [string]$ProfileDirectory = '',
  [string]$PreviousExecutable = '',
  [string]$PreviousIcon = ''
)
$ErrorActionPreference = 'Stop'
if ($RegistryRoot -ne 'Software\Classes' -and $RegistryRoot -notmatch '^Software\\CogniX\.EntryTest\.[0-9a-f-]{36}\\Classes$') {
  throw 'Invalid registration root.'
}
if (![IO.Path]::IsPathRooted($Executable) -or $Executable.Contains('"') -or $IconPath.Contains('"')) { throw 'Invalid executable path.' }
$hive = [Microsoft.Win32.Registry]::CurrentUser
$paths = @('cognix','Directory\shell\CogniX.Open','Directory\Background\shell\CogniX.Open')
$location = @('shell\open\command','command','command')

function Desired([int]$i,[string]$exe,[string]$icon,[string]$profileDir) {
  $top = @{'CogniXOwner'=$Owner;'CogniXTarget'=$exe;'CogniXIcon'=$icon;'CogniXProfile'=$profileDir}
  $prefix = '"' + $exe + '"'
  if ($profileDir) {
    if (![IO.Path]::IsPathRooted($profileDir) -or $profileDir.Contains('"')) { throw 'Invalid profile directory.' }
    $prefix += ' "--user-data-dir=' + [regex]::Replace($profileDir,'\\+$','$0$0') + '"'
  }
  if ($i -eq 0) {
    $top[''] = 'URL:CogniX'
    $top['URL Protocol'] = ''
    $cmd = $prefix + ' -- "%1"'
  } else {
    $top[''] = $env:COGNIX_DIR_LABEL
    $top['Icon'] = '"' + $icon + '",0'
    $placeholder = @('', '%1', '%V')[$i]
    $cmd = $prefix + ' --open-dir "' + $placeholder + '\."'
  }
  return @{top=$top;command=$cmd}
}

# Compare the entire small subtree before replacing/removing a registration.
# An entry with extra commands or modified values belongs to its current editor.
function Inspect([int]$i) {
  $root = $hive.OpenSubKey($RegistryRoot + '\' + $paths[$i])
  if ($null -eq $root) { return @{status='missing'} }
  $opened = @($root)
  try {
    $oldExe = $root.GetValue('CogniXTarget','')
    $oldIcon = $root.GetValue('CogniXIcon','')
    if ($root.GetValue('CogniXOwner','') -ne $Owner -or !$oldExe -or !$oldIcon) { return @{status='other'} }
    $oldProfile = $root.GetValue('CogniXProfile','')
    $d = Desired $i $oldExe $oldIcon $oldProfile
    $actualNames = @($root.GetValueNames())
    if ($actualNames.Count -ne $d.top.Count) { return @{status='other'} }
    foreach($name in $d.top.Keys) {
      if ($root.GetValue($name,$null) -cne $d.top[$name]) { return @{status='other'} }
    }
    $cursor = $root
    foreach($part in $location[$i].Split('\')) {
      $subs = @($cursor.GetSubKeyNames())
      if ($subs.Count -ne 1 -or $subs[0] -ne $part) { return @{status='other'} }
      if ($cursor -ne $root -and $cursor.ValueCount -ne 0) { return @{status='other'} }
      $cursor = $cursor.OpenSubKey($part)
      $opened += $cursor
    }
    if ($cursor.SubKeyCount -ne 0 -or $cursor.ValueCount -ne 1 -or $cursor.GetValue('',$null) -cne $d.command) {
      return @{status='other'}
    }
    return @{status='owned';exe=$oldExe;icon=$oldIcon;profileDir=$oldProfile}
  } finally { foreach ($key in $opened) { $key.Dispose() } }
}
function WriteEntry([int]$i,[string]$exe,[string]$icon,[string]$profileDir) {
  $d = Desired $i $exe $icon $profileDir
  $key = $hive.CreateSubKey($RegistryRoot + '\' + $paths[$i])
  try {
    foreach ($name in $d.top.Keys) { $key.SetValue($name,$d.top[$name],[Microsoft.Win32.RegistryValueKind]::String) }
    $sub = $key.CreateSubKey($location[$i])
    try { $sub.SetValue('',$d.command,[Microsoft.Win32.RegistryValueKind]::String) } finally { $sub.Dispose() }
  } finally { $key.Dispose() }
}
$previous = @(foreach ($i in 0..2) { Inspect $i })
$matchesOld = $PreviousExecutable -and $PreviousIcon -and @($previous | Where-Object {
  $_.status -eq 'owned' -and $_.exe -eq $PreviousExecutable -and $_.icon -eq $PreviousIcon -and $_.profileDir -eq $ProfileDirectory
}).Count -eq 3
if ($Mode -eq 'Inspect') {
  $matches = @($previous | Where-Object { $_.status -eq 'owned' -and $_.exe -eq $Executable -and $_.icon -eq $IconPath -and $_.profileDir -eq $ProfileDirectory })
  if ($matches.Count -eq 3) { 'ready' } elseif ($matchesOld) { 'previous' } else { 'absent' }
  exit 0
}
if ($Mode -eq 'Relocate') {
  if (!$matchesOld) { throw 'Existing registrations no longer match the old portable client.' }
  $Mode = 'Install'
}
if ($Mode -eq 'Install' -and @($previous | Where-Object { $_.status -eq 'other' }).Count) {
  throw 'Existing registration belongs to another application.'
}
$applied = @()
try {
  foreach ($i in 0..2) {
    if ($Mode -eq 'Remove' -and $previous[$i].status -ne 'owned') { continue }
    $applied += $i
    if ($Mode -eq 'Install') { WriteEntry $i $Executable $IconPath $ProfileDirectory }
    else { $hive.DeleteSubKeyTree($RegistryRoot + '\' + $paths[$i],$false) }
  }
} catch {
  foreach ($i in $applied) {
    if ($previous[$i].status -eq 'owned') { WriteEntry $i $previous[$i].exe $previous[$i].icon $previous[$i].profileDir }
    elseif ($previous[$i].status -eq 'missing') { $hive.DeleteSubKeyTree($RegistryRoot + '\' + $paths[$i],$false) }
  }
  throw
}
'ok'
