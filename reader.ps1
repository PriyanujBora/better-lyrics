# Prints one JSON line every 400 ms describing every media session Windows knows about,
# plus a line with the cover art when a song changes.
# Reads commands from stdin, one JSON object per line: { command, app, title, ms }.
param([int]$ParentPid = 0)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Wait-Op($op, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(3000)) { throw 'Windows media call timed out' }
    $task.Result
}

$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$propType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$streamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$inputType = [Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
# PowerShell can't pick this overload for a Windows stream by itself.
$asStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@($inputType))
$mgr = Wait-Op ($mgrType::RequestAsync()) $mgrType

function Read-Cover($thumbnail) {
    if (-not $thumbnail) { return '' }
    $source = Wait-Op ($thumbnail.OpenReadAsync()) $streamType
    $stream = $asStream.Invoke($null, @($source))
    $memory = New-Object System.IO.MemoryStream
    try { $stream.CopyTo($memory); [Convert]::ToBase64String($memory.ToArray()) }
    finally { $stream.Dispose(); $memory.Dispose() }
}

function Send-MediaCommand($request) {
    foreach ($s in @($mgr.GetSessions())) {
        if ([string]$s.SourceAppUserModelId -ne $request.app) { continue }
        if ([string](Wait-Op ($s.TryGetMediaPropertiesAsync()) $propType).Title -ne $request.title) { continue }
        switch ($request.command) {
            'toggle'   { Wait-Op ($s.TryTogglePlayPauseAsync()) ([bool]) | Out-Null }
            'next'     { Wait-Op ($s.TrySkipNextAsync()) ([bool]) | Out-Null }
            # Windows counts in ticks: 10,000 to a millisecond.
            'seek'     { Wait-Op ($s.TryChangePlaybackPositionAsync([int64]$request.ms * 10000)) ([bool]) | Out-Null }
            'previous' { Wait-Op ($s.TrySkipPreviousAsync()) ([bool]) | Out-Null }
        }
        return
    }
}

# Apps change the title first and the picture later, sometimes much later when several tabs take
# turns. So look often at first, then keep checking for as long as the song is there.
$coverDelays = 300, 1000, 1800, 3000, 6000
$covers = @{}    # What we know about each song that's there now.
$lastCover = @{} # The last picture each app gave us.

function Watch-Cover($session, $p, $now) {
    $app = [string]$session.SourceAppUserModelId
    $key = "$app`n$($p.Title)`n$($p.Artist)"
    if (-not $covers[$key]) { $covers[$key] = @{ since = $now; looks = 0; next = $now.AddMilliseconds($coverDelays[0]); sent = '' } }
    $c = $covers[$key]
    $c.seen = $true
    if ($now -lt $c.next) { return }
    $c.looks++
    $c.next = if ($c.looks -lt $coverDelays.Count) { $c.since.AddMilliseconds($coverDelays[$c.looks]) } else { $now.AddSeconds(5) }

    $data = Read-Cover $p.Thumbnail
    if (-not $data -or $data -eq $c.sent) { return }
    # Still the last song's picture? It may be about to change, or the two may share an album.
    if ($data -eq $lastCover[$app] -and ($now - $c.since).TotalMilliseconds -lt 1800) { return }
    # If the song changed while we were reading, we can't tell whose picture this is.
    $after = Wait-Op ($session.TryGetMediaPropertiesAsync()) $propType
    if ($after.Title -ne $p.Title -or $after.Artist -ne $p.Artist) { return }
    $c.sent = $data
    $lastCover[$app] = $data
    [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @{
        cover = @{ app = $app; title = [string]$p.Title; artist = [string]$p.Artist; data = $data }
    }))
}

$stdin = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), (New-Object System.Text.UTF8Encoding $false)
$pending = $stdin.ReadLineAsync()

while ($true) {
    # Quit with the server instead of lingering as an orphan.
    if ($ParentPid -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { exit }

    $list = @()
    foreach ($s in @($mgr.GetSessions())) {
        try {
            $p = Wait-Op ($s.TryGetMediaPropertiesAsync()) $propType
            $t = $s.GetTimelineProperties()
            $info = $s.GetPlaybackInfo()
            $rate = 1.0
            if ($info.PlaybackRate) { $rate = [double]$info.PlaybackRate }
            $list += @{
                app        = [string]$s.SourceAppUserModelId
                playing    = ([string]$info.PlaybackStatus -eq 'Playing')
                title      = [string]$p.Title
                artist     = [string]$p.Artist
                album      = [string]$p.AlbumTitle
                positionMs = $t.Position.TotalMilliseconds
                durationMs = ($t.EndTime - $t.StartTime).TotalMilliseconds
                updatedMs  = $t.LastUpdatedTime.ToUnixTimeMilliseconds()
                rate       = $rate
            }

            Watch-Cover $s $p ([DateTime]::UtcNow)
        } catch { } # A session can close between listing it and reading it.
    }
    foreach ($key in @($covers.Keys)) {
        if ($covers[$key].seen) { $covers[$key].seen = $false } else { $covers.Remove($key) }
    }
    $line = ConvertTo-Json -Compress -Depth 4 -InputObject @{
        now      = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        sessions = $list
    }
    [Console]::Out.WriteLine($line)

    # Wait for the next reading, or less if a button is pressed.
    if ($pending.Wait(400)) {
        if ($null -eq $pending.Result) { exit } # The server closed the pipe.
        try { Send-MediaCommand ($pending.Result | ConvertFrom-Json) } catch { }
        $pending = $stdin.ReadLineAsync()
        Start-Sleep -Milliseconds 120
    }
}
