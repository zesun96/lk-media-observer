param([string]$Cli="../others/lk_2.18.2_windows_amd64/lk.exe",[switch]$Browser)
$ErrorActionPreference="Stop"
$work=Join-Path $PWD (".tmp/integration-"+[guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work | Out-Null
$env:OBSERVER_FILE="$work/records.jsonl"
$env:OBSERVER_INGEST_KEY=[guid]::NewGuid().ToString("N")
$env:OBSERVER_URL="http://127.0.0.1:18790"
$env:LIVEKIT_URL="ws://127.0.0.1:17890"
$env:LIVEKIT_API_KEY="observer-test"
$env:LIVEKIT_API_SECRET=[guid]::NewGuid().ToString("N")
$env:LIVEKIT_CONFIG=@"
port: 17890
bind_addresses: ["127.0.0.1"]
rtc:
  node_ip: 127.0.0.1
  use_external_ip: false
  udp_port: 17892
  tcp_port: 17891
  enable_loopback_candidate: true
keys:
  observer-test: $env:LIVEKIT_API_SECRET
webhook:
  api_key: observer-test
  urls: ["http://127.0.0.1:18790/api/webhook"]
logging:
  level: info
  json: true
"@
$observer=$null
$sfu=$null
try {
 $observer=Start-Process bin/observer.exe -ArgumentList "-addr","127.0.0.1:18790" -WindowStyle Hidden -PassThru -RedirectStandardError "$work/observer.log"
 $sfu=Start-Process bin/livekit-observed.exe -WindowStyle Hidden -PassThru -RedirectStandardError "$work/server.log" -RedirectStandardOutput "$work/server-out.log"
 Start-Sleep -Seconds 2
 if ($observer.HasExited -or $sfu.HasExited) {throw "startup failed"}
 if ($Browser) {
  node tests/webrtc.cjs $Cli
  if ($LASTEXITCODE) {throw "WebRTC browser check failed"}
  return
 }
 $ErrorActionPreference="Continue"
 & $Cli perf load-test --room obs-test --video-publishers 1 --audio-publishers 1 --subscribers 3 --duration 17s *> "$work/perf.log"
 $ErrorActionPreference="Stop"
 if($LASTEXITCODE){throw "perf failed"}
 Start-Sleep -Seconds 3
 $room=(Invoke-RestMethod "$env:OBSERVER_URL/api/report").Rooms[0]
 $report=Invoke-RestMethod "$env:OBSERVER_URL/api/report?room=$($room.Room)"
 $room
 $report.Events | Group-Object origin | Select-Object Name,Count | Format-Table
 $report.Edges | Select-Object Peer,Publisher,Track,Dir,Source,Up,Down | Format-Table
 if(!($report.Events | Where-Object origin -eq "webhook") -or !($report.Events | Where-Object origin -eq "sfu") -or !($report.Edges | Where-Object { $_.Source -eq 'camera' -and $_.Down -gt 0 -and $_.Publisher }) -or $room.Up -le 0){throw "incomplete telemetry"}
} finally {
 foreach($p in @($sfu,$observer)){if($p -and !$p.HasExited){Stop-Process -Id $p.Id}}
 Write-Output "logs: $work"
}
