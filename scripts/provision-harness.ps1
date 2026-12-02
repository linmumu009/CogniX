param(
    [Parameter(Mandatory)][ValidateSet('gemini','qwen','stepcode')][string] $Harness,
    [Parameter(Mandatory)][string] $Destination,
    [Parameter(Mandatory)][string] $BundledRoot
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$utf8 = [Text.UTF8Encoding]::new($false)
$headers = @{ 'User-Agent'='CogniX-Desktop'; Accept='application/vnd.github+json' }

function Get-ReleaseAsset($Repository, $Version, $Name) {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repository/releases/tags/v$Version" -Headers $headers -TimeoutSec 45
    $assets = @($release.assets | Where-Object name -eq $Name)
    $expected = "https://github.com/$Repository/releases/download/v$Version/$Name"
    if ($assets.Count -ne 1 -or $assets[0].browser_download_url -ne $expected -or $assets[0].digest -notmatch '^sha256:([a-fA-F0-9]{64})$') {
        throw "Missing verified $Name in the official v$Version release."
    }
    return @{ url=$expected; hash=$Matches[1].ToLowerInvariant(); version=$Version; name=$Name }
}

function Get-FileFromPublisher($Url, $OutFile) {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile -TimeoutSec 480 -UserAgent 'CogniX-Desktop'
}

function Write-Launcher($Directory, $Entry, $Node) {
    $base = [IO.Path]::GetFullPath($Directory).TrimEnd('\') + '\'
    foreach ($item in @($Entry, $Node)) {
        if ($item -and !([IO.Path]::GetFullPath($item).StartsWith($base,[StringComparison]::OrdinalIgnoreCase))) {
            throw 'Unexpected executable path outside downloaded asset.'
        }
    }
    $entryRelative = ConvertTo-Json -InputObject $Entry.Substring($base.Length) -Compress
    $runtime = 'process.execPath'
    if ($Node) {
        $nodeRelative = ConvertTo-Json -InputObject $Node.Substring($base.Length) -Compress
        $runtime = "join(__dirname, $nodeRelative)"
    }
    $launcher = @"
const {join} = require('node:path');
const {spawn} = require('node:child_process');
const program = spawn($runtime, [join(__dirname, $entryRelative), ...process.argv.slice(2)], {stdio:'inherit', windowsHide:true});
program.on('error', err => { console.error(err.message); process.exitCode = 1; });
program.on('exit', code => { process.exitCode = code ?? 1; });
"@
    [IO.File]::WriteAllText((Join-Path $Directory 'launch.cjs'), $launcher, $utf8)
}

function Expand-PublisherArchive($Zip, $Folder) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $file = [IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        [long]$total = 0
        foreach ($entry in $file.Entries) {
            $name = $entry.FullName
            if ($name -match '(^[/\\]|:|(^|[/\\])\.\.([/\\]|$))') { throw 'Invalid archive path.' }
            $total += $entry.Length
            if ($total -gt 3GB) { throw 'Extracted archive exceeds the supported size.' }
        }
    } finally { $file.Dispose() }
    [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $Folder)
}

function Ensure-Notice($Folder, $File, $Url) {
    if (!(Get-ChildItem -LiteralPath $Folder -File -Filter $File -Recurse | Select-Object -First 1)) {
        Get-FileFromPublisher $Url (Join-Path $Folder $File)
    }
}

try {
    if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
    if (![IO.Path]::IsPathRooted($Destination) -or ![IO.Path]::IsPathRooted($BundledRoot)) { throw 'Absolute runtime paths are required.' }
    $rootPath = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
    $null = [IO.Directory]::CreateDirectory($rootPath)
    $stageName = '.download-' + $Harness + '-' + [Guid]::NewGuid().ToString('N')
    $stage = Join-Path $rootPath $stageName
    $payload = Join-Path $stage 'app'
    $target = Join-Path $rootPath $Harness
    $backup = Join-Path $rootPath ('.previous-' + $Harness)
    $node = Join-Path ([IO.Path]::GetFullPath($BundledRoot)) 'node.exe'
    $lockFile = Join-Path $rootPath ('.install-' + $Harness + '.lock')
    $lock = [IO.File]::Open($lockFile,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    try {
        if ([IO.Directory]::Exists($backup) -and ![IO.Directory]::Exists($target)) { [IO.Directory]::Move($backup,$target) }
        if ([IO.Directory]::Exists($backup)) { [IO.Directory]::Delete($backup,$true) }
        $null = [IO.Directory]::CreateDirectory($payload)
        switch ($Harness) {
            'gemini' { $asset = Get-ReleaseAsset 'google-gemini/gemini-cli' '0.71.1' 'gemini-cli-bundle.zip' }
            'qwen' { $asset = Get-ReleaseAsset 'QwenLM/qwen-code' '0.28.6' 'qwen-code-win-x64.zip' }
            'stepcode' {
                $asset = @{version='0.1.8';name='step.zip';url='https://static-openapi.stepfun.com/stepcode/0.1.8/step-0.1.8-windows-x64.zip';hash='f739aad2bf69d183348c8a3696872437e3b4003ffdcbdc5bec34bb09798b512b'}
            }
        }
        $download = Join-Path $stage $asset.name
        Get-FileFromPublisher $asset.url $download
        if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -ne $asset.hash) { throw 'SHA-256 verification failed. Download discarded.' }
        Expand-PublisherArchive $download $payload
        if ($Harness -eq 'gemini') {
            $entry = Join-Path $payload 'gemini.js'
            if (!(Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Missing gemini.js in the Gemini CLI release bundle.' }
            Write-Launcher $payload $entry $null
            Ensure-Notice $payload 'LICENSE' 'https://raw.githubusercontent.com/google-gemini/gemini-cli/v0.71.1/LICENSE'
        } else {
            if ($Harness -eq 'qwen') {
                $entries = @(Get-ChildItem $payload -Filter 'cli-entry.js' -Recurse -File | Where-Object { $_.FullName -notmatch '\\node_modules\\' })
                if ($entries.Count -eq 0) { $entries = @(Get-ChildItem $payload -Filter 'cli-entry.js' -Recurse -File | Where-Object { $_.FullName -match '\\@qwen-code\\qwen-code\\' }) }
                $nodes = @(Get-ChildItem $payload -Filter 'node.exe' -Recurse -File | Where-Object { $_.FullName -notmatch '\\node_modules\\' })
                if ($entries.Count -ne 1 -or $nodes.Count -ne 1) { throw 'Unexpected Qwen standalone release layout.' }
                Write-Launcher $payload $entries[0].FullName $nodes[0].FullName
            } else {
                $entries = @(Get-ChildItem $payload -Filter 'step.exe' -Recurse -File)
                if ($entries.Count -ne 1) { throw 'Unexpected Step Code release layout.' }
                Copy-Item -LiteralPath $entries[0].FullName -Destination (Join-Path $payload 'stepcode.exe')
                foreach ($notice in @('LICENSE','NOTICE','THIRD_PARTY_NOTICES.md')) {
                    Ensure-Notice $payload $notice "https://raw.githubusercontent.com/stepfun-ai/Step-Code/main/$notice"
                }
            }
        }
        $program = if ($Harness -eq 'stepcode') { Join-Path $payload 'stepcode.exe' } else { $node }
        $baseArgs = @()
        if ($Harness -ne 'stepcode') { $baseArgs = @(Join-Path $payload 'launch.cjs') }
        $result = (& $program @baseArgs '--version' | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or !$result.Contains($asset.version)) { throw "Installed CLI failed v$($asset.version) validation." }
        if ($Harness -eq 'gemini') {
            $help = (& $program @baseArgs '--help' | Out-String)
            if ($LASTEXITCODE -ne 0 -or !$help.Contains('stream-json') -or !$help.Contains('--resume')) { throw 'Gemini CLI lacks required stream and resume options.' }
        }
        $metadata = @{id=$Harness;version=$asset.version;source=$asset.url;sha256=$asset.hash} | ConvertTo-Json
        [IO.File]::WriteAllText((Join-Path $payload 'distribution.json'), $metadata, $utf8)
        if ([IO.Directory]::Exists($target)) { [IO.Directory]::Move($target,$backup) }
        try { [IO.Directory]::Move($payload,$target) }
        catch { if ([IO.Directory]::Exists($backup)) { [IO.Directory]::Move($backup,$target) }; throw }
        if ([IO.Directory]::Exists($backup)) { [IO.Directory]::Delete($backup,$true) }
        Write-Output "Installed $Harness $($asset.version)"
    } finally {
        try { if ([IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage,$true) } }
        finally { $lock.Dispose() }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
