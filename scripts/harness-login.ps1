param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('codex', 'gemini', 'qwen', 'stepcode')]
    [string] $Harness
)

$ErrorActionPreference = 'Stop'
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
