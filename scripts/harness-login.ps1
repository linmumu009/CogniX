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
    try {
        $env:COGNIX_HARNESS_DIR = $PSScriptRoot
        if (!$oldUser) {
            $env:COGNIX_USER_HARNESS_DIR = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'CogniX\harnesses'
        }
        if ($Harness -eq 'qwen') { Write-Host 'Enter /auth in Qwen Code.' }
        # Keep the invoking working directory for CLI trust and project settings.
        & $bridge login --harness $Harness
        $result = $LASTEXITCODE
    } finally {
        $env:COGNIX_HARNESS_DIR = $oldBundled
        $env:COGNIX_USER_HARNESS_DIR = $oldUser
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
