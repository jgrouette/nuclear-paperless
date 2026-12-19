# Nuclear Paperless for Claude Desktop - installer (Windows).
# Paste this into PowerShell (no admin needed):
#   irm https://raw.githubusercontent.com/jgrouette/nuclear-paperless/main/claude-desktop/install.ps1 | iex
# What it does, all for your Windows account only:
#   1. Saves the local connector script to %USERPROFILE%\.nuclear-paperless
#   2. Asks for your private inbox address once and stores it encrypted with Windows DPAPI (never shown or logged)
#   3. Backs up claude_desktop_config.json, then adds "nuclear-paperless" without touching anything else in it
#   4. Tests the connection, optionally adds and removes a clearly marked test activity, and restarts Claude Desktop
# To remove it later:  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/jgrouette/nuclear-paperless/main/claude-desktop/install.ps1))) -Uninstall

param([switch]$Uninstall, [switch]$SkipLiveTest, [string]$Source = 'https://raw.githubusercontent.com/jgrouette/nuclear-paperless/main/claude-desktop')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$Utf8Bom = New-Object System.Text.UTF8Encoding($true)
$ServerName = 'nuclear-paperless'
$UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$DataDir = Join-Path $UserHome '.nuclear-paperless'
$ServerFile = Join-Path $DataDir 'nuclear-paperless-mcp.ps1'
$KeyFile = Join-Path $DataDir 'inbox.key'
$AppUrl = 'https://jgrouette.github.io/nuclear-paperless/'

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }
function Ok($m) { Write-Host "  OK  $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  !!  $m" -ForegroundColor Yellow }
function Fail($m) { Write-Host "  XX  $m" -ForegroundColor Red }
function Ask($q, $default = 'Y') { $a = Read-Host "$q [$(if ($default -eq 'Y') { 'Y/n' } else { 'y/N' })]"; if (-not $a) { $a = $default }; return $a -match '^[Yy]' }

function Get-ConfigFiles {
  $files = New-Object System.Collections.ArrayList
  # Newer Claude apps keep it in %LOCALAPPDATA%\Claude-Data\<package id>\ (Settings > Desktop app > Extensions > Edit config).
  if ($env:LOCALAPPDATA -and (Test-Path (Join-Path $env:LOCALAPPDATA 'Claude-Data'))) {
    Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Claude-Data') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
      $f = Join-Path $_.FullName 'claude_desktop_config.json'; if (Test-Path $f) { [void]$files.Add($f) }
    }
  }
  $classic = Join-Path $env:APPDATA 'Claude\claude_desktop_config.json'
  if ((Test-Path $classic) -or -not $files.Count) { [void]$files.Add($classic) }
  # Claude Desktop installed as an MSIX/Store package keeps its own copy of AppData.
  if ($env:LOCALAPPDATA -and (Test-Path (Join-Path $env:LOCALAPPDATA 'Packages'))) {
    Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Packages') -Directory -Filter 'Claude_*' -ErrorAction SilentlyContinue | ForEach-Object {
      $dir = Join-Path $_.FullName 'LocalCache\Roaming\Claude'
      if (Test-Path $dir) { [void]$files.Add((Join-Path $dir 'claude_desktop_config.json')) }
    }
  }
  return , $files
}

function Read-JsonFile($path) {
  $raw = [IO.File]::ReadAllText($path, $Utf8)
  if (-not $raw.Trim()) { return (New-Object PSObject) }
  $cmd = Get-Command ConvertFrom-Json
  if ($cmd.Parameters.ContainsKey('DateKind')) { return (ConvertFrom-Json -InputObject $raw -DateKind String) }  # PowerShell 7.5+: keep dates as text
  return (ConvertFrom-Json -InputObject $raw)
}

# Merge our entry into one config file. Everything else in the file is kept as it is.
function Set-ClaudeConfig($path, [switch]$Remove) {
  $dir = Split-Path $path
  if (-not (Test-Path $dir)) { if ($Remove) { return }; New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $cfg = New-Object PSObject
  if (Test-Path $path) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = "$path.backup-$stamp"
    Copy-Item $path $backup -Force
    Ok "Backed up $path -> $(Split-Path $backup -Leaf)"
    try { $cfg = Read-JsonFile $path } catch { throw "Your Claude config at $path isn't valid JSON, so I left it unchanged. ($($_.Exception.Message))" }
    if ($null -eq $cfg) { $cfg = New-Object PSObject }
  } elseif ($Remove) { return }
  if (-not $cfg.PSObject.Properties['mcpServers'] -or $null -eq $cfg.mcpServers) {
    if ($Remove) { return }
    $cfg | Add-Member -NotePropertyName mcpServers -NotePropertyValue (New-Object PSObject) -Force
  }
  $before = @($cfg.mcpServers.PSObject.Properties | ForEach-Object { $_.Name })
  if ($Remove) { $cfg.mcpServers.PSObject.Properties.Remove($ServerName) }
  else {
    $entry = [ordered]@{ command = 'powershell.exe'; args = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $ServerFile) }
    $cfg.mcpServers | Add-Member -NotePropertyName $ServerName -NotePropertyValue ([pscustomobject]$entry) -Force
  }
  $json = ConvertTo-Json -InputObject $cfg -Depth 100
  # Safety check before writing: the result must parse and still hold every connector that was there before.
  $check = ConvertFrom-Json -InputObject $json
  foreach ($n in $before) { if ($n -ne $ServerName -and -not $check.mcpServers.PSObject.Properties[$n]) { throw "Merging would have lost the '$n' entry, so I left $path unchanged." } }
  [IO.File]::WriteAllText($path, $json, $Utf8)
  $others = @($before | Where-Object { $_ -ne $ServerName })
  Ok "$(if ($Remove) { 'Removed nuclear-paperless from' } else { 'Updated' }) $path$(if ($others.Count) { " (kept: $($others -join ', '))" })"
}

function Save-Secret([Security.SecureString]$ss) {
  New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
  [IO.File]::WriteAllText($KeyFile, (ConvertFrom-SecureString $ss), $Utf8)  # DPAPI: only your Windows account on this PC can read it
}
function Plain([Security.SecureString]$ss) {
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Http([string]$url, [string]$method = 'GET', [string]$body) {
  $wc = New-Object System.Net.WebClient; $wc.Encoding = $Utf8
  try { if ($wc.Proxy) { $wc.Proxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials } } catch {}
  try { if ($method -eq 'GET') { return $wc.DownloadString($url) } else { $wc.Headers['Content-Type'] = 'application/json'; return $wc.UploadString($url, $method, $body) } }
  finally { $wc.Dispose() }
}
function Http-Code([string]$url) { try { [void](Http $url); return 200 } catch { $e = $_.Exception; while ($e.InnerException -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }; try { return [int]$e.Response.StatusCode } catch { return 0 } } }

# Talk to the installed connector exactly the way Claude Desktop does (JSON-RPC over stdin/stdout).
function Invoke-Mcp($calls) {
  $exe = if ($PSVersionTable.PSEdition -eq 'Core' -and -not $IsWindows) { (Get-Process -Id $PID).Path } else { 'powershell.exe' }
  $psi = New-Object Diagnostics.ProcessStartInfo $exe
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$ServerFile`""
  $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = $Utf8; $psi.CreateNoWindow = $true
  $p = [Diagnostics.Process]::Start($psi)
  $errTask = $p.StandardError.ReadToEndAsync()
  $results = New-Object System.Collections.ArrayList
  $state = @{ id = 0 }
  $send = { param($method, $params) $state.id++; $p.StandardInput.WriteLine((ConvertTo-Json -InputObject @{ jsonrpc = '2.0'; id = $state.id; method = $method; params = $params } -Depth 10 -Compress)); $p.StandardInput.Flush()
    $t = $p.StandardOutput.ReadLineAsync(); if (-not $t.Wait(60000)) { throw "The connector didn't answer '$method' within 60 seconds." }
    if ($null -eq $t.Result) { throw "The connector stopped unexpectedly. $($errTask.Result)" }
    return (ConvertFrom-Json $t.Result) }
  try {
    $init = & $send 'initialize' @{ protocolVersion = '2025-06-18'; capabilities = @{}; clientInfo = @{ name = 'nuclear-paperless-installer'; version = '1' } }
    if (-not $init.result.serverInfo) { throw 'The connector did not complete the MCP handshake.' }
    $p.StandardInput.WriteLine('{"jsonrpc":"2.0","method":"notifications/initialized"}')
    foreach ($c in $calls) {
      if ($c[0] -eq 'tools/list') { $r = & $send 'tools/list' @{}; [void]$results.Add(@{ tools = @($r.result.tools | ForEach-Object { $_.name }) }); continue }
      $r = & $send 'tools/call' @{ name = $c[0]; arguments = $c[1] }
      [void]$results.Add(@{ text = "$($r.result.content[0].text)"; isError = [bool]$r.result.isError })
    }
  } finally { try { $p.StandardInput.Close(); if (-not $p.WaitForExit(5000)) { $p.Kill() } } catch {} }
  return , $results
}

# Claude Desktop's processes (not the Claude Code command line, which is also claude.exe).
function Get-ClaudeDesktop { @(Get-Process -Name 'claude' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -notmatch '\\\.local\\|\\npm\\|node_modules|claude-code|\\\.claude\\' }) }
$script:ClaudePath = $null
function Stop-ClaudeDesktop {
  $procs = Get-ClaudeDesktop
  if ($procs.Count) { $script:ClaudePath = ($procs | Select-Object -First 1).Path; $procs | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3 }
}
function Restart-Claude {
  Stop-ClaudeDesktop
  $path = $script:ClaudePath
  $pkg = $null; try { $pkg = Get-AppxPackage -Name '*Claude*' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(Anthropic|Claude)' } | Select-Object -First 1 } catch {}
  if ($path -and $path -notmatch 'WindowsApps') { Start-Process $path; return $true }
  if ($pkg) { $appId = 'Claude'; try { $appId = @((Get-AppxPackageManifest $pkg).Package.Applications.Application)[0].Id } catch {}
    Start-Process "shell:AppsFolder\$($pkg.PackageFamilyName)!$appId"; return $true }
  $exe = Join-Path $env:LOCALAPPDATA 'AnthropicClaude\claude.exe'
  if (Test-Path $exe) { Start-Process $exe; return $true }
  return $false
}

# ------------------------------------------------------------------ uninstall
if ($Uninstall) {
  Say "`nRemoving Nuclear Paperless from Claude Desktop" 'Cyan'
  foreach ($f in (Get-ConfigFiles)) { if (Test-Path $f) { Set-ClaudeConfig $f -Remove } }
  if (Test-Path $DataDir) { Remove-Item $DataDir -Recurse -Force; Ok "Deleted $DataDir (script and encrypted inbox address)" }
  Say 'Done. Restart Claude Desktop to finish.' 'Cyan'
  return
}

# ------------------------------------------------------------------ install
Say "`nNuclear Paperless for Claude Desktop" 'Cyan'
Say 'Everything stays on this PC and in your own Nuclear Paperless inbox.'
if ($env:OS -ne 'Windows_NT') { Warn 'This installer is meant for Windows.' }

# 1. Connector script
Say "`n1. Installing the connector"
New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
$code = Http "$Source/nuclear-paperless-mcp.ps1?t=$([DateTime]::UtcNow.Ticks)"
if ($code -notmatch 'Nuclear Paperless for Claude Desktop' -or $code.Length -lt 2000) { throw 'Downloaded connector looks wrong; nothing was changed. Try again in a minute.' }
$null = [ScriptBlock]::Create($code)  # refuses to continue if the script doesn't parse
[IO.File]::WriteAllText($ServerFile, $code, $Utf8Bom)
Ok "Saved $ServerFile"

# 2. Inbox address (secret)
Say "`n2. Your private inbox address"
$base = $null
if (Test-Path $KeyFile) {
  try { $base = Plain (ConvertTo-SecureString ([IO.File]::ReadAllText($KeyFile).Trim())) } catch { $base = $null }
  if ($base -and (Http-Code "$($base.TrimEnd('/'))/read") -eq 200) { Ok 'Using the inbox address saved earlier (encrypted on this PC).' } else { $base = $null }
}
while (-not $base) {
  Say '   In Nuclear Paperless open Settings > Set inbox address..., copy the address, and paste it here.'
  Say '   (It is hidden as you paste. It starts with https:// and contains your secret key.)'
  $ss = Read-Host '   Inbox address' -AsSecureString
  $u = (Plain $ss).Trim().TrimEnd('/')
  if ($u -notmatch '^https://[^/\s]+/[^/\s]+$') { Warn 'That does not look like the inbox address (https://.../your-key). Try again.'; continue }
  $c = Http-Code "$u/read"
  if ($c -eq 200) { Save-Secret (ConvertTo-SecureString $u -AsPlainText -Force); $base = $u; Ok 'Inbox address checked and saved, encrypted for your Windows account only.' }
  elseif ($c -eq 404) { Warn 'The inbox did not recognise that address (wrong key?). Try again.' }
  else { Warn "Could not reach the inbox (code $c). Check the internet connection and try again." }
}
$base = $base.TrimEnd('/')

# Is the inbox (worker) new enough?
$snapCode = Http-Code "$base/snapshot"
if ($snapCode -ne 200) { Warn 'Your Cloudflare worker still has the old code (reading full lists needs the update). Paste the latest inbox-worker/worker.js into Cloudflare, Deploy, then run this installer again.' }

# 3. Claude Desktop config
Say "`n3. Adding Nuclear Paperless to Claude Desktop"
# Claude rewrites its settings file when it quits, which would undo this change, so it has to be closed first.
$wasRunning = (Get-ClaudeDesktop).Count -gt 0
if ($wasRunning) {
  if (Ask '   Claude Desktop is open and has to close for this step (it reopens at the end). Close it now?' 'Y') { Stop-ClaudeDesktop; Ok 'Closed Claude Desktop.' }
  else { Warn 'Left Claude open. Quit it fully (tray icon > Quit) BEFORE reopening, or it may undo this change. Better: run the installer again and answer Y.' }
}
foreach ($f in (Get-ConfigFiles)) { Set-ClaudeConfig $f }

# 4. Tests
Say "`n4. Testing"
$pass = $true
try {
  $r = Invoke-Mcp @(@('tools/list'), @('list_lists', @{}))
  Ok "MCP connection works ($($r[0].tools.Count) tools: $($r[0].tools -join ', '))"
  if ($r[1].isError) { $pass = $false; Fail "Reading lists failed: $($r[1].text)" }
  else { Ok 'Read your lists:'; ($r[1].text -split "`n" | Where-Object { $_ -match '^- ' }) | ForEach-Object { Say "       $_" } }
} catch { $pass = $false; Fail "Connector test failed: $($_.Exception.Message)" }

if ($pass -and -not $SkipLiveTest -and $snapCode -eq 200 -and (Ask "`n   Run the full test? It adds '[TEST] Claude Desktop check - safe to delete' to today's Must Do, waits for it to appear in Nuclear Paperless, then removes it." 'Y')) {
  try {
    $before = @((ConvertFrom-Json (Http "$base/snapshot")).open | ForEach-Object { $_.id })
    $tag = 'TEST-' + (Get-Random -Minimum 1000 -Maximum 9999)
    $title = "[TEST] Claude Desktop check $tag - safe to delete"
    $r = Invoke-Mcp @(, @('add_task', @{ text = $title; list = 'Must Do'; date = 'today'; details = 'Temporary test from the Claude Desktop installer. It removes itself.' }))
    if ($r[0].isError -or $r[0].text -notmatch 'remove_id: ([\w-]+)') { throw "Adding the test activity failed: $($r[0].text)" }
    $rid = $Matches[1]; Ok "Added the test activity ($tag)"
    Say '   Open Nuclear Paperless on this PC or your phone and leave it on screen (opening it in your browser now)...'
    try { Start-Process $AppUrl } catch {}
    $seen = $false
    for ($i = 0; $i -lt 30 -and -not $seen; $i++) { Start-Sleep -Seconds 10; $r = Invoke-Mcp @(, @('search_tasks', @{ query = $tag })); $seen = $r[0].text -match '^1 open activity found' -and $r[0].text -notmatch 'waiting for Nuclear Paperless'; Write-Host '.' -NoNewline }
    Write-Host ''
    if (-not $seen) { $pass = $false; Fail 'The test activity did not appear in Nuclear Paperless within 5 minutes (is the app open and online?).' }
    else { Ok 'Nuclear Paperless picked it up (it is in today''s Must Do).' }
    $r = Invoke-Mcp @(, @('remove_task', @{ remove_id = $rid }))
    if ($r[0].isError) { throw "Removing the test activity failed: $($r[0].text)" }
    Ok "Asked to remove it: $($r[0].text)"
    $gone = $false
    for ($i = 0; $i -lt 30 -and -not $gone; $i++) { Start-Sleep -Seconds 10; $r = Invoke-Mcp @(, @('search_tasks', @{ query = $tag })); $gone = $r[0].text -match '^0 open activities found'; Write-Host '.' -NoNewline }
    Write-Host ''
    if ($gone) { Ok 'Test activity removed.' } else { $pass = $false; Warn 'Removal is queued; Nuclear Paperless deletes the test activity the next time it is open.' }
    $after = @((ConvertFrom-Json (Http "$base/snapshot")).open | ForEach-Object { $_.id })
    $missing = @($before | Where-Object { $after -notcontains $_ })
    if ($missing.Count) { Warn "$($missing.Count) activity(ies) that were open before the test are no longer open. That is normal if you ticked or moved something during the test." }
    else { Ok "All $($before.Count) activities that were open before the test are still there." }
  } catch { $pass = $false; Fail $_.Exception.Message }
}

# 5. Restart Claude Desktop
Say "`n5. Claude Desktop"
if (Ask '   Start Claude Desktop now so it loads Nuclear Paperless?' 'Y') {
  if (Restart-Claude) { Ok 'Claude Desktop restarted.' } else { Warn 'Could not find Claude Desktop to start it. Open it yourself.' }
} else { Say '   Quit Claude Desktop fully (right-click its tray icon > Quit) and open it again when convenient.' }

Say "`n$(if ($pass) { 'All done.' } else { 'Installed, but see the messages above.' }) In Claude Desktop, try: ""What's on my to-do list today?""" $(if ($pass) { 'Green' } else { 'Yellow' })
Say "Installed files: $DataDir   Config backups sit next to claude_desktop_config.json." 'DarkGray'
