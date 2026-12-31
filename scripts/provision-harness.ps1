param(
    [Parameter(Mandatory)][ValidateSet('codex','gemini','qwen','stepcode','antigravity','zcode')][string] $Harness,
    [Parameter(Mandatory)][string] $Destination,
    [Parameter(Mandatory)][string] $BundledRoot,
    [ValidateSet('install','update','rollback')][string] $Action = 'install',
    [string] $OfficialVersion,
    [string] $OfficialProductVersion,
    [string] $OfficialDigest,
    [ValidateSet('stable','preview')][string] $Channel,
    [switch] $ExternalFallback
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$utf8 = [Text.UTF8Encoding]::new($false)

function Get-FileFromPublisher($Url, $OutFile) {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $OutFile -TimeoutSec 480 -UserAgent 'CogniX-Desktop'
}

function Open-PublisherDownload($Url) {
    $request = [Net.HttpWebRequest][Net.WebRequest]::Create($Url)
    $request.UserAgent = 'CogniX-Desktop'
    $request.Timeout = 480000
    $request.ReadWriteTimeout = 120000
    $request.GetResponse()
}

function Save-ReleaseArchive($Url, $OutFile) {
    [Console]::WriteLine('COGNIX_PROGRESS download 0 0')
    $response = Open-PublisherDownload $Url
    try {
        [long]$total = [Math]::Max([long]0, $response.ContentLength)
        [long]$received = 0
        $inputStream = $response.GetResponseStream()
        try {
            $output = [IO.File]::Create($OutFile)
            try {
                $buffer = New-Object byte[] (128 * 1024)
                $timer = [Diagnostics.Stopwatch]::StartNew()
                $reportedPercent = 0
                [Console]::WriteLine("COGNIX_PROGRESS download 0 $total")
                while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    $output.Write($buffer, 0, $count)
                    $received += $count
                    $percent = if ($total -gt 0) { [Math]::Floor(100 * $received / $total) } else { 0 }
                    if ($percent -ne $reportedPercent -or $timer.ElapsedMilliseconds -ge 200) {
                        [Console]::WriteLine("COGNIX_PROGRESS download $received $total")
                        $reportedPercent = $percent
                        $timer.Restart()
                    }
                }
                if ($total -gt 0 -and $received -ne $total) { throw 'Official archive download was incomplete.' }
                if ($total -eq 0 -or $reportedPercent -ne 100) { [Console]::WriteLine("COGNIX_PROGRESS download $received $total") }
            } finally { $output.Dispose() }
        } finally { $inputStream.Dispose() }
    } finally { $response.Dispose() }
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


function Assert-ManagedPath($Candidate) {
    $full = [IO.Path]::GetFullPath($Candidate)
    if (!$full.StartsWith($rootPath + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Path outside the managed CLI directory.' }
    if ([IO.Directory]::Exists($full) -and ((Get-Item -LiteralPath $full -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Refusing to move or remove a linked runtime directory.'
    }
}

function Move-Runtime($From, $To) {
    Assert-ManagedPath $From
    Assert-ManagedPath $To
    # Windows can briefly deny an image-directory rename after the CLI exits.
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $delay = 150
    while ($true) {
        try { [IO.Directory]::Move($From,$To); return }
        catch {
            $code = $_.Exception.GetBaseException().HResult -band 0xffff
            $remaining = 12000 - $timer.ElapsedMilliseconds
            if ($code -notin @(5,32,33) -or $remaining -le 0) { throw }
            Start-Sleep -Milliseconds ([int][Math]::Min($remaining,[long]$delay))
            $delay = [Math]::Min(1200,$delay * 2)
        }
    }
}

function Test-Cli($Folder, $ExpectedVersion, [switch]$PriorVersion) {
    $baseArgs = @()
    $program = Join-Path $Folder ($Harness + '.exe')
    if ($Harness -eq 'zcode') {
        $program = $node
        $baseArgs = @(Join-Path $Folder 'resources/glm/zcode.cjs')
        $env:ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = Join-Path $Folder 'resources/config/provider/zcode-builtin.json'
        if (!(Test-Path -LiteralPath $baseArgs[0] -PathType Leaf) -or
            !(Test-Path -LiteralPath $env:ZCODE_BUILTIN_PROVIDER_CONFIG_FILE -PathType Leaf)) { throw 'Missing ZCode Agent CLI or its provider configuration.' }
    } elseif (!(Test-Path -LiteralPath $program -PathType Leaf)) {
        $vendorCodex = Join-Path $Folder 'package/vendor/x86_64-pc-windows-msvc/bin/codex.exe'
        if (!(Test-Path -LiteralPath $vendorCodex -PathType Leaf)) {
            $vendorCodex = Join-Path $Folder 'package/vendor/x86_64-pc-windows-msvc/codex/codex.exe'
        }
        if ($Harness -eq 'codex' -and (Test-Path -LiteralPath $vendorCodex -PathType Leaf)) { $program = $vendorCodex }
        else { $program = $node; $baseArgs = @(Join-Path $Folder 'launch.cjs') }
    }
    if (!(Test-Path -LiteralPath $program -PathType Leaf)) { throw "Missing $Harness executable in installed archive." }
    $result = (& $program @baseArgs '--version' | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or !$ExpectedVersion -or $result -notmatch ('(?m)(^|\s)v?' + [regex]::Escape($ExpectedVersion) + '(\s|$)')) {
        throw "$Harness failed the exact version check ($ExpectedVersion)."
    }
    # Channel releases only need to launch and report the exact published version.
    if ($Channel) { return }
    if ($PriorVersion -and (Test-Path -LiteralPath (Join-Path $Folder 'distribution.json'))) {
        if ((Get-Content -LiteralPath (Join-Path $Folder 'distribution.json') -Raw | ConvertFrom-Json).channel) { return }
    }
    # An older CLI might pre-date custom providers but still serve ordinary chats.
    if ($PriorVersion -and $Harness -ne 'gemini') { return }
    [string[]]$helpArgs = if ($Harness -eq 'codex') { 'exec','--help' } else { '--help' }
    # Antigravity writes the top-level help to stderr on Windows.
    $savedPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $help = (& $program @baseArgs @helpArgs 2>&1 | Out-String)
    } finally { $ErrorActionPreference = $savedPreference }
    if ($LASTEXITCODE -ne 0) { throw "$Harness help failed." }
    $flags = switch ($Harness) {
        'codex' { @('--json','--skip-git-repo-check','resume') }
        'gemini' { @('stream-json','--resume') }
        'qwen' {
            if ($ExpectedVersion.StartsWith('1.')) { @('--output-format','--resume','--config-dir','--print') }
            else { @('--output-format','--resume','--auth-type') }
        }
        'stepcode' { @('--mode','--session','--provider') }
        'antigravity' { @('acp','login') }
        'zcode' { @('app-server','login') }
    }
    foreach ($flag in $flags) { if (!$help.Contains($flag)) { throw "$Harness does not support $flag." } }
    if ($Harness -eq 'codex') {
        $help = (& $program 'app-server' '--help' | Out-String)
        if ($LASTEXITCODE -ne 0 -or !$help.Contains('--listen')) { throw 'Codex app-server stdio transport is unavailable.' }
    }
}

function Save-VerifiedRelease($Release, $Download) {
    Save-ReleaseArchive $Release.url $Download
    [Console]::WriteLine('COGNIX_PROGRESS verifying')
    $hash = if ($Release.algorithm -eq 'SHA512') { [Security.Cryptography.SHA512]::Create() } else { [Security.Cryptography.SHA256]::Create() }
    $stream = [IO.File]::OpenRead($Download)
    try { $digest = [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
    finally { $stream.Dispose(); $hash.Dispose() }
    if ($digest -ne $Release.digest) { throw 'Official archive checksum mismatch. Download discarded.' }
    $digest
}

function Expand-ZCodeAgent($Download, $Extractor) {
    $tar = Join-Path $env:SystemRoot 'System32/tar.exe'
    $helper = Join-Path $stage '7zip'
    $helperOutput = Join-Path $stage 'zcode-archive'
    $null = [IO.Directory]::CreateDirectory($helper)
    $null = [IO.Directory]::CreateDirectory($helperOutput)
    # Read the pinned setup files as archives. Neither setup program is run.
    & $tar '-xf' $Extractor '-C' $helper '7z.exe' '7z.dll'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot unpack the official archive reader.' }
    & (Join-Path $helper '7z.exe') 'e' '-y' '-bd' "-o$helperOutput" $Download 'app-64.7z' '-r' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot extract the official ZCode payload.' }
    $archive = Join-Path $helperOutput 'app-64.7z'
    & $tar '-xf' $archive '-C' $payload 'resources/glm/zcode.cjs' 'resources/config/provider/zcode-builtin.json' 'resources/THIRD-PARTY-NOTICES.md'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot extract the ZCode Agent files.' }
}

function Prepare-Payload {
    $download = Join-Path $stage $(if ($Harness -eq 'zcode') { 'zcode-setup.exe' } else { 'release.archive' })
    $digest = Save-VerifiedRelease $asset $download
    if ($Harness -eq 'zcode') {
        if (!(Test-Path -LiteralPath $node -PathType Leaf)) { throw 'ZCode requires the Node runtime supplied with CogniX.' }
        $extractor = Join-Path $stage 'archive-reader.exe'
        $null = Save-VerifiedRelease $asset.extractor $extractor
    }
    [Console]::WriteLine('COGNIX_PROGRESS installing')
    if ($Harness -eq 'codex') {
        $tar = Join-Path $env:SystemRoot 'System32/tar.exe'
        $names = & $tar '-tf' $download
        if ($LASTEXITCODE -ne 0 -or !$names -or @($names | Where-Object { $_ -notmatch '^package/' -or $_ -match '([:\\]|(^|/)\.\.(/|$))' }).Count) {
            throw 'Unexpected path in official Codex archive.'
        }
        & $tar '-xf' $download '-C' $payload
        if ($LASTEXITCODE -ne 0) { throw 'Cannot expand Codex package.' }
        foreach ($file in @('LICENSE','NOTICE')) { Ensure-Notice $payload $file "https://raw.githubusercontent.com/openai/codex/rust-v$($asset.version)/$file" }
    } elseif ($Harness -eq 'zcode') {
        Expand-ZCodeAgent $download $extractor
    } else {
        Expand-PublisherArchive $download $payload
        if ($Harness -eq 'gemini') {
            $entry = Join-Path $payload 'gemini.js'
            if (!(Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'Missing gemini.js.' }
            Write-Launcher $payload $entry $null
            Ensure-Notice $payload 'LICENSE' "https://raw.githubusercontent.com/google-gemini/gemini-cli/v$($asset.version)/LICENSE"
        } elseif ($Harness -eq 'qwen' -and $asset.version.StartsWith('1.')) {
            if (!(Test-Path -LiteralPath (Join-Path $payload 'qwen.exe') -PathType Leaf)) { throw 'Missing native Qwen executable.' }
            [IO.File]::WriteAllText((Join-Path $payload '.cognix-native-qwen'),'',$utf8)
        } elseif ($Harness -eq 'qwen') {
            $entries = @(Get-ChildItem $payload -Filter 'cli-entry.js' -Recurse -File | Where-Object { $_.FullName -notmatch '\\node_modules\\' })
            if (!$entries.Count) { $entries = @(Get-ChildItem $payload -Filter 'cli-entry.js' -Recurse -File | Where-Object { $_.FullName -match '\\@qwen-code\\qwen-code\\' }) }
            $nodes = @(Get-ChildItem $payload -Filter 'node.exe' -Recurse -File | Where-Object { $_.FullName -notmatch '\\node_modules\\' })
            if ($entries.Count -ne 1 -or $nodes.Count -ne 1) { throw 'Unexpected Qwen standalone release layout.' }
            Write-Launcher $payload $entries[0].FullName $nodes[0].FullName
        } elseif ($Harness -eq 'antigravity') {
            $entries = @(Get-ChildItem $payload -Filter 'antigravity.exe' -Recurse -File)
            if ($entries.Count -ne 1) { throw 'Unexpected Antigravity release layout.' }
            $entry = Join-Path $payload 'antigravity.exe'
            if ($entries[0].FullName -ne $entry) { Move-Item -LiteralPath $entries[0].FullName -Destination $entry }
        } else {
            $entries = @(Get-ChildItem $payload -Filter 'step.exe' -Recurse -File)
            if ($entries.Count -ne 1) { throw 'Unexpected Step Code release layout.' }
            Move-Item -LiteralPath $entries[0].FullName -Destination (Join-Path $payload 'stepcode.exe')
            foreach ($file in @('LICENSE','NOTICE','THIRD_PARTY_NOTICES.md')) {
                Ensure-Notice $payload $file "https://raw.githubusercontent.com/stepfun-ai/Step-Code/main/$file"
            }
        }
    }
    Test-Cli $payload $asset.version
    $meta = @{id=$Harness;version=$asset.version;source=$asset.url}
    if ($Harness -notin @('antigravity','zcode') -and $originalFallback) { $meta.externalFallback = $originalFallback }
    if ($Channel) { $meta.channel = $Channel; $meta.releaseVersion = $OfficialProductVersion }
    $meta[$asset.algorithm.ToLowerInvariant()] = $digest
    [IO.File]::WriteAllText((Join-Path $payload 'distribution.json'), ($meta | ConvertTo-Json), $utf8)
}

function Publish-Payload {
    $saved = Join-Path $stage 'older'
    $hadCurrent = [IO.Directory]::Exists($target)
    $preserveBackup = $sameVersion
    if ($hadCurrent -and !$preserveBackup -and [IO.Directory]::Exists($backup)) {
        # A broken or unrecognisable active copy must never displace the
        # existing rollback slot when the user repairs it with a new release.
        try { Test-Cli $target $activeMeta.version -PriorVersion }
        catch { $preserveBackup = $true }
    }
    $beforeSlot = if ($preserveBackup) { $repair } else { $backup }
    $promoted = $false
    $storedCurrent = $false
    try {
        [IO.File]::WriteAllText((Join-Path $payload '.cognix-pending'),'awaiting live verification',$utf8)
        if (!$preserveBackup -and [IO.Directory]::Exists($backup)) { Move-Runtime $backup $saved }
        if ($hadCurrent) { Move-Runtime $target $beforeSlot; $storedCurrent = $true }
        Move-Runtime $payload $target
        $promoted = $true
        [Console]::WriteLine('COGNIX_PROGRESS starting')
        Test-Cli $target $asset.version
        [IO.File]::Delete((Join-Path $target '.cognix-pending'))
    } catch {
        $problem = $_
        try {
            if ($promoted) { Move-Runtime $target $payload }
            if ($storedCurrent) { Move-Runtime $beforeSlot $target }
            if ([IO.Directory]::Exists($saved)) { Move-Runtime $saved $backup }
        } catch { $script:keepStage = $true; throw "Recovery did not finish. Previous runtime retained in $rootPath. $_" }
        throw $problem
    }
    if ($preserveBackup -and [IO.Directory]::Exists($repair)) {
        try { Move-Runtime $repair (Join-Path $stage 'completed-repair') }
        catch { Write-Warning "The verified runtime is active. A repair copy will be cleaned up during the next installation." }
    }
}

function Restore-Previous {
    if (![IO.Directory]::Exists($target)) { throw 'No managed active version to roll back.' }
    $hasPrevious = [IO.Directory]::Exists($backup)
    if (!$hasPrevious) {
        $recorded = $activeMeta.externalFallback
        if (!$verifiedFallback -or !$recorded.kind -or
            $recorded.kind -cne $verifiedFallback.kind -or $recorded.version -cne $verifiedFallback.version -or
            ![string]::Equals($recorded.location,$verifiedFallback.location,[StringComparison]::OrdinalIgnoreCase)) {
            throw 'Original external CLI source, path and version could not be verified. Current installation retained.'
        }
    }
    if ($hasPrevious) {
        $meta = Get-Content -Raw -LiteralPath (Join-Path $backup 'distribution.json') | ConvertFrom-Json
        if ($meta.id -ne $Harness) { throw 'Previous version metadata is invalid.' }
        Test-Cli $backup $meta.version -PriorVersion
    }
    $removed = Join-Path $stage 'replaced'
    Move-Runtime $target $removed
    try {
        if ($hasPrevious) {
            Move-Runtime $backup $target
            [Console]::WriteLine('COGNIX_PROGRESS starting')
            Test-Cli $target $meta.version -PriorVersion
        }
    } catch {
        $problem = $_
        try {
            if ([IO.Directory]::Exists($target)) { Move-Runtime $target $backup }
            Move-Runtime $removed $target
        } catch { $script:keepStage = $true; throw "Recovery did not finish. Previous runtime retained in $rootPath. $_" }
        throw $problem
    }
}

try {
    if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitOperatingSystem) { throw 'Windows x64 is required.' }
    if (![IO.Path]::IsPathRooted($Destination) -or ![IO.Path]::IsPathRooted($BundledRoot)) { throw 'Absolute runtime paths are required.' }
    $Catalog = @('../desktop/harness-releases.json','../app/desktop/harness-releases.json','../../desktop/harness-releases.json') |
        ForEach-Object { Join-Path $PSScriptRoot $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$Catalog) { throw 'Missing trusted CogniX release catalog.' }
    $asset = (Get-Content -LiteralPath $Catalog -Raw | ConvertFrom-Json).$Harness
    if (!$asset -or $asset.url -notmatch '^https://' -or $asset.algorithm -notin @('SHA256','SHA512')) { throw 'Unknown pinned release.' }
    if ($OfficialVersion -or $OfficialProductVersion -or $OfficialDigest) {
        # Construct the URL locally even when the version is outside the compatibility catalog.
        $stable = '^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$'
        $format = if ($Channel -eq 'preview') {
            '^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}(-(alpha|beta|preview|rc|canary)([.-][a-zA-Z0-9]+)*)?$'
        } else { $stable }
        $digestFormat = if ($asset.algorithm -eq 'SHA512') { '^[a-f0-9]{128}$' } else { '^[a-f0-9]{64}$' }
        if ($Action -ne 'update' -or $OfficialVersion.Length -gt 96 -or $OfficialProductVersion.Length -gt 96 -or
            $OfficialVersion -cnotmatch $format -or $OfficialProductVersion -cnotmatch $format -or
            $OfficialDigest -cnotmatch $digestFormat -or ($Harness -ne 'zcode' -and $OfficialVersion -cne $OfficialProductVersion)) {
            throw 'Invalid verified official release.'
        }
        $previousProduct = if ($Harness -eq 'zcode') { $asset.releaseVersion } else { $asset.version }
        if (!$previousProduct -or !$asset.url.Contains($previousProduct)) { throw 'Unsupported release URL format.' }
        $asset.url = $asset.url.Replace($previousProduct,$OfficialProductVersion)
        if ($Harness -eq 'qwen' -and $OfficialVersion.StartsWith('1.')) {
            $asset.url = "https://github.com/QwenLM/qwen-code/releases/download/v$OfficialVersion/qwen-windows-x64.zip"
        }
        $asset.version = $OfficialVersion
        $asset.digest = $OfficialDigest
    }
    $rootPath = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
    $null = [IO.Directory]::CreateDirectory($rootPath)
    $stage = Join-Path $rootPath ('.download-' + $Harness + '-' + [Guid]::NewGuid().ToString('N'))
    $payload = Join-Path $stage 'app'
    $target = Join-Path $rootPath $Harness
    $backup = Join-Path $rootPath ('.previous-' + $Harness)
    $repair = Join-Path $rootPath ('.repair-' + $Harness)
    $node = Join-Path ([IO.Path]::GetFullPath($BundledRoot)) 'node.exe'
    $lockFile = Join-Path $rootPath ('.install-' + $Harness + '.lock')
    try { $lock = [IO.File]::Open($lockFile,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None) }
    catch [IO.IOException] {
        if (($_.Exception.HResult -band 0xffff) -in @(32,33)) {
            throw 'This CLI is in use. Close its official sign-in window or wait for the other maintenance operation, then retry.'
        }
        throw
    }
    $keepStage = $false
    try {
        foreach ($candidate in @($stage,$payload,$target,$backup,$repair)) { Assert-ManagedPath $candidate }
        $null = [IO.Directory]::CreateDirectory($payload)
        $probe = Join-Path $stage 'probe'
        $null = [IO.Directory]::CreateDirectory($probe)
        $env:CODEX_HOME=$probe; $env:GEMINI_CLI_HOME=$probe; $env:QWEN_HOME=$probe
        $env:STEP_CODING_AGENT_DIR=Join-Path $probe 'agent'
        foreach ($variable in @('HOME','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME')) {
            [Environment]::SetEnvironmentVariable($variable,$probe,'Process')
        }
        if ($Harness -in @('antigravity','zcode')) {
            foreach ($variable in @(Get-ChildItem Env: | Where-Object Name -match '^(ZCODE_|AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_|NODE_OPTIONS$|NODE_PATH$|HOMEDRIVE$|HOMEPATH$)')) {
                [Environment]::SetEnvironmentVariable($variable.Name,$null,'Process')
            }
            $env:HOME=$probe; $env:USERPROFILE=$probe; $env:APPDATA=$probe; $env:LOCALAPPDATA=$probe
            $env:ZCODE_DATA_BASE_DIR=$probe
            $env:AGY_CLI_FORCE_FILE_TOKEN_STORAGE='1'; $env:AGY_CLI_DISABLE_AUTO_UPDATE='true'
        }
        $verifiedFallback = $null
        if ($ExternalFallback) {
            $verifiedFallback = $env:COGNIX_VERIFIED_FALLBACK | ConvertFrom-Json
            if ($verifiedFallback.kind -cnotin @('bundle','npm','path') -or
                $verifiedFallback.version -notmatch '^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$' -or
                ![IO.Path]::IsPathRooted($verifiedFallback.location)) {
                throw 'Invalid external CLI identity.'
            }
        }
        $recovered = $false
        if (Test-Path -LiteralPath (Join-Path $target '.cognix-pending') -PathType Leaf) {
            Move-Runtime $target (Join-Path $stage 'unverified')
            $recovered = $true
        }
        if ([IO.Directory]::Exists($repair)) {
            if ([IO.Directory]::Exists($target)) { Move-Runtime $repair (Join-Path $stage 'stale-repair') }
            else {
                Move-Runtime $repair $target
                # A repair restored the same version. Any requested rollback still needs to run.
                $recovered = $false
            }
        }
        if ([IO.Directory]::Exists($backup) -and ![IO.Directory]::Exists($target)) {
            Move-Runtime $backup $target
            $recovered = $true
        }
        $activeMeta = $null
        $metadataFile = Join-Path $target 'distribution.json'
        if ([IO.File]::Exists($metadataFile)) {
            try { $activeMeta = Get-Content -LiteralPath $metadataFile -Raw -Encoding UTF8 | ConvertFrom-Json }
            catch { Write-Warning 'Active runtime metadata is unreadable.' }
            if ($activeMeta.id -cne $Harness) { $activeMeta = $null }
        }
        $sameVersion = $activeMeta -and $activeMeta.version -ceq $asset.version
        if ($Channel) {
            $found = if ($activeMeta.version) { $activeMeta.version } else { 'missing' }
            if ($found -cne $env:COGNIX_EXPECTED_ACTIVE) { throw 'CLI changed. Check the channel again.' }
            $sameVersion = $sameVersion -and $activeMeta.channel -ceq $Channel -and $activeMeta.releaseVersion -ceq $OfficialProductVersion
        } elseif ($OfficialVersion -and $activeMeta.version -match $stable -and [version]$activeMeta.version -ge [version]$OfficialVersion) {
            throw 'The managed CLI version changed before installation. Check for updates again.'
        }
        $originalFallback = if ($activeMeta.externalFallback) { $activeMeta.externalFallback }
            elseif ($verifiedFallback) { $verifiedFallback }
            elseif ($env:COGNIX_UNCONFIRMED_FALLBACK -eq '1') { $true }
        if ($Action -eq 'rollback') { if (!$recovered) { Restore-Previous } }
        else { Prepare-Payload; Publish-Payload }
    } finally {
        try {
            if (!$keepStage -and [IO.Directory]::Exists($stage)) {
                Assert-ManagedPath $stage
                try { [IO.Directory]::Delete($stage,$true) }
                catch { Write-Warning "A temporary staging directory could not be cleaned up: $stage" }
            }
        } finally { $lock.Dispose() }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
