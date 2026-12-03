$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$engine = New-Object System.Speech.Synthesis.SpeechSynthesizer
$stream = $null
try {
    if ($request.mode -eq 'voices') {
        $items = @(foreach ($voice in $engine.GetInstalledVoices()) {
            if ($voice.Enabled) {
                @{ name = $voice.VoiceInfo.Name; lang = $voice.VoiceInfo.Culture.Name }
            }
        })
        $bytes = $utf8.GetBytes((ConvertTo-Json -InputObject $items -Compress))
    } else {
        if ($request.voice) { $engine.SelectVoice($request.voice) }
        $stream = New-Object IO.MemoryStream
        $engine.SetOutputToWaveStream($stream)
        $engine.Speak([string]$request.text)
        $engine.SetOutputToNull()
        $bytes = $stream.ToArray()
    }
    $stdout = [Console]::OpenStandardOutput()
    $stdout.Write($bytes, 0, $bytes.Length)
} finally {
    $engine.Dispose()
    if ($null -ne $stream) { $stream.Dispose() }
}
