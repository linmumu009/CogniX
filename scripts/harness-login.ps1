param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('codex', 'gemini', 'qwen', 'stepcode', 'antigravity', 'zcode', 'claude')]
    [string] $Harness
)

$ErrorActionPreference = 'Stop'
$bridge = Join-Path (Split-Path -Parent $PSScriptRoot) 'bin\cognix-bridge.exe'
if (Test-Path -LiteralPath $bridge -PathType Leaf) {
    $oldBundled = $env:COGNIX_HARNESS_DIR
    $oldUser = $env:COGNIX_USER_HARNESS_DIR
    $oldProfiles = $env:COGNIX_HARNESS_PROFILE_DIR
    $oldManaged = $env:COGNIX_MANAGED_ONLY
    try {
        $env:COGNIX_HARNESS_DIR = $PSScriptRoot
        if (!$oldUser) {
            $data = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'CogniX'
            $env:COGNIX_USER_HARNESS_DIR = Join-Path $data 'harnesses'
            $env:COGNIX_HARNESS_PROFILE_DIR = Join-Path $data 'harnesses\.profiles'
            $location = Join-Path $data 'harness-location.json'
            if (Test-Path -LiteralPath $location -PathType Leaf) {
                $selection = Get-Content -LiteralPath $location -Encoding UTF8 -Raw | ConvertFrom-Json
                if ($null -ne $selection) {
                    $marker = Join-Path $selection.directory '.cognix-harness-location'
                    if ($selection.id -cnotmatch '^[a-f0-9-]{36}$' -or [IO.File]::ReadAllText($marker) -cne $selection.id) {
                        throw 'The CogniX agent folder is unavailable.'
                    }
                    $env:COGNIX_USER_HARNESS_DIR = $selection.directory
                    $env:COGNIX_MANAGED_ONLY = '1'
                }
            }
        }
        if ($Harness -eq 'qwen') { Write-Host 'Enter /auth in Qwen Code.' }
        # Keep the invoking working directory for CLI trust and project settings.
        & $bridge login --harness $Harness
        $result = $LASTEXITCODE
    } finally {
        $env:COGNIX_HARNESS_DIR = $oldBundled
        $env:COGNIX_USER_HARNESS_DIR = $oldUser
        $env:COGNIX_HARNESS_PROFILE_DIR = $oldProfiles
        $env:COGNIX_MANAGED_ONLY = $oldManaged
    }
    exit $result
}

# A separately exported harness-only bundle has no CogniX bridge or managed
# installation. Its shortcut launches only the immutable CLI next to it.
if ($Harness -in @('antigravity', 'zcode', 'claude')) { throw 'Use CogniX to sign in to this managed CLI.' }
$nativeCli = Join-Path (Join-Path $PSScriptRoot $Harness) ($Harness + '.exe')
$nodeCli = Join-Path (Join-Path $PSScriptRoot 'launchers') ($Harness + '.cjs')
$authArgs = @()
if ($Harness -in @('codex', 'stepcode')) {
    $authArgs = @('login')
} elseif ($Harness -eq 'qwen') {
    Write-Host 'Enter /auth in Qwen Code.'
}

if (Test-Path -LiteralPath $nativeCli -PathType Leaf) {
    & $nativeCli @authArgs
} elseif (Test-Path -LiteralPath $nodeCli -PathType Leaf) {
    & (Join-Path $PSScriptRoot 'node.exe') $nodeCli @authArgs
} else {
    throw "This edition does not include the $Harness runtime."
}
exit $LASTEXITCODE
