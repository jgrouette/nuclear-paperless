# Nuclear Paperless for Claude Desktop: a private, local MCP server (stdio).
# Claude Desktop starts this script itself whenever it opens, so nothing runs in the background otherwise.
# It talks only to your own Nuclear Paperless voice inbox (Cloudflare worker). The inbox address, which holds
# your secret key, is read from a file encrypted with Windows DPAPI for your Windows account only; it is never
# printed, logged or sent anywhere else. Needs only Windows PowerShell 5.1 (built into Windows 10 and 11).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Utf8 = New-Object System.Text.UTF8Encoding($false)
# Read and write UTF-8 on the raw pipes (works even when Claude Desktop starts us without a console window).
$StdIn = New-Object IO.StreamReader([Console]::OpenStandardInput(), $Utf8)
$StdOut = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $Utf8)
$StdOut.AutoFlush = $true
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Inv = [Globalization.CultureInfo]::InvariantCulture
$Dot = ' ' + [char]0x00B7 + ' '
$ServerVersion = '2.0.0'
$UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
$DataDir = Join-Path $UserHome '.nuclear-paperless'
$KeyFile = Join-Path $DataDir 'inbox.key'

function Log($m) { try { [Console]::Error.WriteLine("[nuclear-paperless] $m") } catch {} }

# ---------- Inbox address (secret) ----------
$script:Base = $null
function Get-Base {
  if ($script:Base) { return $script:Base }
  $u = "$env:NP_INBOX_URL".Trim()
  if ($u -notmatch '^https?://') { $u = $null }  # extension not configured: use the address saved by the installer
  if (-not $u) {
    if (-not (Test-Path $KeyFile)) { throw 'Nuclear Paperless is not set up on this computer yet. Run the installer again.' }
    $ss = ConvertTo-SecureString (Get-Content -Raw $KeyFile).Trim()
    $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
    try { $u = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
  }
  $script:Base = $u.Trim().TrimEnd('/')
  return $script:Base
}

function Invoke-Inbox([string]$Method, [string]$Path, $Body) {
  $base = Get-Base
  $wc = New-Object System.Net.WebClient
  $wc.Encoding = $Utf8
  $wc.Headers['User-Agent'] = "NuclearPaperless-ClaudeDesktop/$ServerVersion"
  $wc.Headers['Cache-Control'] = 'no-cache'
  try { if ($wc.Proxy) { $wc.Proxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials } } catch {}
  try {
    if ($Method -eq 'GET') { $t = $wc.DownloadString("$base/$Path") }
    else { $wc.Headers['Content-Type'] = 'application/json'; $t = $wc.UploadString("$base/$Path", 'POST', (ConvertTo-Json -InputObject $Body -Depth 10 -Compress)) }
  } catch {
    $e = $_.Exception; while ($e.InnerException -and -not ($e -is [Net.WebException])) { $e = $e.InnerException }
    $code = $null; try { $code = [int]$e.Response.StatusCode } catch {}
    if ($code -eq 404 -and $Path -in @('snapshot', 'remove')) { throw 'The Nuclear Paperless inbox (Cloudflare worker) is running old code. Paste the latest inbox-worker/worker.js into Cloudflare and click Deploy.' }
    if ($code -eq 404) { throw 'The Nuclear Paperless inbox did not recognise this computer''s address (404). The saved inbox address may be out of date: run the installer again.' }
    $msg = "$($e.Message)".Replace($base, '<inbox>')
    throw "Could not reach the Nuclear Paperless inbox$(if ($code) { " (HTTP $code)" }): $msg"
  } finally { $wc.Dispose() }
  if (-not $t -or $t -eq 'null') { return $null }
  return ($t | ConvertFrom-Json)
}

# ---------- Dates ----------
function Today { (Get-Date).ToString('yyyy-MM-dd', $Inv) }
function AddDays([string]$d, [int]$n) { [datetime]::ParseExact($d, 'yyyy-MM-dd', $Inv).AddDays($n).ToString('yyyy-MM-dd', $Inv) }
function DayLabel([string]$d) {
  if (-not $d) { return '' }
  $t = Today
  if ($d -eq $t) { return 'Today' }; if ($d -eq (AddDays $t 1)) { return 'Tomorrow' }; if ($d -eq (AddDays $t -1)) { return 'Yesterday' }
  [datetime]::ParseExact($d, 'yyyy-MM-dd', $Inv).ToString('ddd MMM d', $Inv)
}
$WeekDays = @('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday')
function Resolve-Date([string]$w, [switch]$IncludeToday) {
  $w = "$w".Trim().ToLower()
  if (-not $w -or $w -eq 'today') { return Today }
  if ($w -eq 'tomorrow') { return AddDays (Today) 1 }
  if ($w -eq 'yesterday') { return AddDays (Today) -1 }
  if ($w -match '^\d{4}-\d{2}-\d{2}$') { [void][datetime]::ParseExact($w, 'yyyy-MM-dd', $Inv); return $w }
  if ($w -match '^in (\d+) days?$') { return AddDays (Today) ([int]$Matches[1]) }
  $w2 = $w -replace '^(next|this|on)\s+', ''
  for ($i = 0; $i -lt 7; $i++) {
    if ($w2.Length -ge 3 -and $WeekDays[$i].StartsWith($w2.Substring(0, 3)) -and $w2 -match '^[a-z]+$') {
      $start = if ($IncludeToday) { 0 } else { 1 }
      for ($k = $start; $k -le 7; $k++) { $d = AddDays (Today) $k; if ([int][datetime]::ParseExact($d, 'yyyy-MM-dd', $Inv).DayOfWeek -eq $i) { return $d } }
    }
  }
  $p = [datetime]::MinValue
  if ([datetime]::TryParse($w, $Inv, [Globalization.DateTimeStyles]::None, [ref]$p)) { return $p.ToString('yyyy-MM-dd', $Inv) }
  throw "I couldn't read the date '$w'. Use YYYY-MM-DD, today, tomorrow or a weekday."
}
function Format-Time([string]$t) {
  $t = "$t".Trim().ToLower() -replace '\.', ''
  if (-not $t) { return $null }
  if ($t -notmatch '^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$') { throw "I couldn't read the time '$t'. Use something like 2:30 PM." }
  $h = [int]$Matches[1]; $m = if ($Matches[2]) { [int]$Matches[2] } else { 0 }; $ap = $Matches[3]
  if ($ap) { if ($h -lt 1 -or $h -gt 12) { throw "Bad time '$t'" }; if ($ap[0] -eq 'p' -and $h -lt 12) { $h += 12 }; if ($ap[0] -eq 'a' -and $h -eq 12) { $h = 0 } }
  elseif ($h -gt 23 -or $m -gt 59) { throw "Bad time '$t'" }
  $h12 = $h % 12; if ($h12 -eq 0) { $h12 = 12 }
  return ('{0}:{1:00} {2}' -f $h12, $m, $(if ($h -lt 12) { 'AM' } else { 'PM' }))
}

# ---------- Reading ----------
$SectionOrder = @{ plan = 0; work = 1; must = 2; should = 3; want = 4; project = 5 }
function Get-Data {
  $snap = Invoke-Inbox GET 'snapshot'
  $pending = @(); try { $p = Invoke-Inbox GET 'pending'; if ($p) { $pending = @($p.items | Where-Object { $_ -and -not $_.action }) } } catch { Log "pending: $($_.Exception.Message)" }
  if (-not $snap) { throw 'Nuclear Paperless has not shared your lists yet. Open the app once while online, then try again.' }
  $items = New-Object System.Collections.ArrayList
  if ($snap.open) {
    foreach ($o in $snap.open) { [void]$items.Add($o) }
  } else {
    # Older app version: only titles are available.
    foreach ($dp in $snap.days.PSObject.Properties) { foreach ($s in $dp.Value.sections) { foreach ($t in $s.items) {
      [void]$items.Add([pscustomobject]@{ id = ''; title = $t; date = $dp.Name; section = $(if ($s.key -eq 'sec') { 'project' } else { $s.key }); list = $s.name; order = 0 }) } } }
    foreach ($l in $snap.lists) { foreach ($t in $l.items) { [void]$items.Add([pscustomobject]@{ id = ''; title = $t; list = $l.name; order = 0 }) } }
  }
  $lists = New-Object System.Collections.ArrayList
  if ($snap.allLists) { foreach ($l in $snap.allLists) { [void]$lists.Add($l) } }
  else {
    foreach ($n in 'Day Plan', 'Work', 'Must Do', 'Should Do', 'Want to Do') { [void]$lists.Add([pscustomobject]@{ name = $n; kind = 'day' }) }
    foreach ($l in $snap.lists) { [void]$lists.Add([pscustomobject]@{ name = $l.name; kind = $(if ($l.name -eq 'Not Yet Filed') { 'inbox' } else { 'list' }); readOnly = ($l.name -match '\(AnyList\)$') }) }
  }
  $age = ''
  if ($snap.atIso) { $mins = [int]((Get-Date).ToUniversalTime() - [datetime]::Parse($snap.atIso, $Inv).ToUniversalTime()).TotalMinutes; $age = if ($mins -lt 2) { 'just now' } elseif ($mins -lt 120) { "$mins minutes ago" } else { "$([int]($mins / 60)) hours ago" } }
  elseif ($snap.at) { $age = "at $($snap.at)" }
  [pscustomobject]@{ snap = $snap; items = $items; lists = $lists; pending = $pending; age = $age; v2 = [bool]$snap.open }
}
function Sort-Items($items) {
  @($items | Sort-Object @{ e = { if ($_.date) { $_.date } else { '9999' } } }, @{ e = { if ($SectionOrder.ContainsKey("$($_.section)")) { $SectionOrder["$($_.section)"] } else { 9 } } }, @{ e = { "$($_.list)" } }, @{ e = { if ($_.time) { [datetime]::ParseExact($_.time, 'h:mm tt', $Inv).TimeOfDay.TotalMinutes } else { -1 } } }, @{ e = { [double]$_.order } })
}
function Format-Item($o, [switch]$ShowDay) {
  $where = @(); if ($o.list) { $where += $o.list }; if ($ShowDay -and $o.date) { $where += (DayLabel $o.date) }
  $line = "- $($o.title)"
  if ($where.Count) { $line += "  [$($where -join $Dot)]" }
  $tags = @()
  if ($o.from -match 'claude' -and $o.inboxId) { $tags += "added by Claude, remove_id: $($o.inboxId)" }
  elseif ($o.from) { $tags += "from $($o.from)" }
  if ($o.calendar) { $tags += "calendar: $($o.calendar)" }
  if ($o.photos) { $tags += "$($o.photos) photo(s)" }
  if ($o.readOnly) { $tags += 'read-only AnyList mirror' }
  if ($tags.Count) { $line += "  ($($tags -join '; '))" }
  if ($o.notes) { $line += "`n    " + (("$($o.notes)" -split "`r?`n" | Where-Object { $_ }) -join "`n    ") }
  $line
}
function Format-Pending($p) {
  $where = @(); if ($p.list) { $where += $p.list }; if ($p.date) { $where += $p.date }
  "- $(("$($p.text)" -split "`n")[0])$(if ($where.Count) { "  [$($where -join $Dot)]" })  (waiting for Nuclear Paperless to open and collect it; from $($p.source)$(if ($p.source -match 'claude') { ", remove_id: $($p.id)" }))"
}
function Footer($d) {
  $f = "`n(Lists as last shared by Nuclear Paperless $($d.age). Today is $((Get-Date).ToString('dddd', $Inv)), $(Today).)"
  if (-not $d.v2) { $f += "`n(Note: the app hasn't sent the detailed copy yet; open Nuclear Paperless once so details, ids and overdue items are available.)" }
  $f
}
function Norm([string]$s) { ("$s".ToLower().Trim() -replace '^(my|the)\s+', '' -replace '\s+(list|section|project)$', '').Trim() }
$DayKeys = [ordered]@{ plan = '^(day ?plan|plan|schedule|calendar|agenda)$'; work = '^work$'; must = '^(must( do)?|urgent|to ?do|todo|to-do|tasks?|reminders?)$'; should = '^should( do)?$'; want = '^(want( to do)?|wants?)$' }
$DayNames = @{ plan = 'Day Plan'; work = 'Work'; must = 'Must Do'; should = 'Should Do'; want = 'Want to Do' }
function Resolve-List($d, [string]$name) {
  $q = Norm $name
  if (-not $q) { return $null }
  foreach ($k in $DayKeys.Keys) { if ($q -match $DayKeys[$k]) { return [pscustomobject]@{ name = $DayNames[$k]; kind = 'day'; key = $k } } }
  $all = @($d.lists | Where-Object { $_.kind -ne 'day' })
  $hit = @($all | Where-Object { (Norm $_.name) -eq $q })
  if (-not $hit.Count -and $q -match 'shop|grocer|food') { $hit = @($all | Where-Object { $_.name -match 'grocer|shop' -and -not $_.readOnly }); if (-not $hit.Count) { $hit = @($all | Where-Object { $_.name -match 'grocer|shop' }) } }
  if (-not $hit.Count) { $hit = @($all | Where-Object { (Norm $_.name).Contains($q) -or $q.Contains((Norm $_.name)) }) }
  $writable = @($hit | Where-Object { -not $_.readOnly }); if ($writable.Count) { $hit = $writable }
  if ($hit.Count -ge 1) { return ($hit | Sort-Object @{ e = { if ($_.date) { $_.date } else { '0' } } } | Select-Object -First 1) }
  return $null
}
function List-Names($d) { (@($d.lists | Where-Object { $_.kind -ne 'project' -or $_.date -ge (Today) }) | ForEach-Object { $_.name + $(if ($_.readOnly) { ' (read-only)' } elseif ($_.date) { " (project on $(DayLabel $_.date))" } else { '' }) }) -join ', ' }
function Match-List($o, $target) {
  if (-not $target) { return $true }
  if ($target.kind -eq 'day') { return $o.section -eq $target.key }
  return (Norm $o.list) -eq (Norm $target.name)
}

function Tool-ListLists($a) {
  $d = Get-Data; $t = Today
  $out = @('Day lists (one set per day):')
  foreach ($k in 'plan', 'work', 'must', 'should', 'want') { $n = @($d.items | Where-Object { $_.date -eq $t -and $_.section -eq $k }).Count; $out += "- $($DayNames[$k]): $n open today" }
  $out += ''; $out += 'Standing lists:'
  foreach ($l in @($d.lists | Where-Object { $_.kind -eq 'list' -or $_.kind -eq 'inbox' })) {
    $n = @($d.items | Where-Object { -not $_.date -and (Norm $_.list) -eq (Norm $l.name) }).Count
    $out += "- $($l.name): $n open$(if ($l.readOnly) { ' (read-only copy of AnyList; add to it in AnyList)' })$(if ($l.kind -eq 'inbox') { ' (Siri items waiting to be filed)' })"
  }
  $proj = @($d.lists | Where-Object { $_.kind -eq 'project' -and $_.date -ge $t })
  if ($proj.Count) { $out += ''; $out += 'Project sections on upcoming days:'; foreach ($l in $proj) { $out += "- $($l.name) ($(DayLabel $l.date))" } }
  if ($d.pending.Count) { $out += ''; $out += "$($d.pending.Count) new item(s) are waiting for the app to collect them." }
  ($out -join "`n") + (Footer $d)
}

function Tool-GetTasks($a) {
  $d = Get-Data
  $target = $null; if ($a.list) { $target = Resolve-List $d $a.list; if (-not $target) { throw "There's no list called '$($a.list)'. Lists: $(List-Names $d)." } }
  if ($target -and ($target.kind -eq 'list' -or $target.kind -eq 'inbox')) {
    $rows = Sort-Items @($d.items | Where-Object { -not $_.date -and (Norm $_.list) -eq (Norm $target.name) })
    $txt = "$($target.name)$(if ($target.readOnly) { ' (read-only copy of AnyList)' }): $(if ($rows.Count) { "$($rows.Count) open" } else { 'empty' })"
    if ($rows.Count) { $txt += "`n" + (($rows | ForEach-Object { Format-Item $_ }) -join "`n") }
    $pend = @($d.pending | Where-Object { (Norm $_.list) -eq (Norm $target.name) }); if ($pend.Count) { $txt += "`nWaiting to be collected:`n" + (($pend | ForEach-Object { Format-Pending $_ }) -join "`n") }
    return $txt + (Footer $d)
  }
  $from = Resolve-Date $a.date -IncludeToday; $to = if ($a.end_date) { Resolve-Date $a.end_date -IncludeToday } else { $from }
  if ($to -lt $from) { $x = $from; $from = $to; $to = $x }
  $rows = Sort-Items @($d.items | Where-Object { $_.date -and $_.date -ge $from -and $_.date -le $to -and (Match-List $_ $target) })
  $range = if ($from -eq $to) { "$(DayLabel $from) ($from)" } else { "$(DayLabel $from) to $(DayLabel $to) ($from to $to)" }
  $out = @("Open activities$(if ($target) { " in $($target.name)" }), $($range): $($rows.Count)")
  $cur = $null
  foreach ($r in $rows) {
    $hdr = if ($from -ne $to) { "$(DayLabel $r.date) $($r.date)" } else { '' }
    if ($hdr -and $hdr -ne $cur) { $out += ''; $out += "## $hdr"; $cur = $hdr }
    $out += (Format-Item $r)
  }
  if ($from -le (Today) -and $to -ge (Today) -and -not $target) {
    $od = @($d.items | Where-Object { $_.date -and $_.date -lt (Today) }).Count
    if ($od) { $out += ''; $out += "Also $od overdue activit$(if ($od -eq 1) { 'y' } else { 'ies' }) from earlier days (use get_overdue_tasks)." }
  }
  $pend = @($d.pending | Where-Object { $pd = if ($_.date) { try { Resolve-Date $_.date -IncludeToday } catch { '' } } else { '' }; ($pd -and $pd -ge $from -and $pd -le $to) -or (-not $pd -and -not $_.list -and $from -le (Today) -and $to -ge (Today)) })
  if ($pend.Count) { $out += ''; $out += 'Added recently, waiting for Nuclear Paperless to collect:'; $pend | ForEach-Object { $out += (Format-Pending $_) } }
  ($out -join "`n") + (Footer $d)
}

function Tool-Overdue($a) {
  $d = Get-Data
  $rows = Sort-Items @($d.items | Where-Object { $_.date -and $_.date -lt (Today) })
  $txt = if ($rows.Count) { "Overdue (still open on earlier days, up to 60 days back; past Day Plan appointments are left out): $($rows.Count)`n" + (($rows | ForEach-Object { Format-Item $_ -ShowDay }) -join "`n") } else { 'Nothing is overdue.' }
  $txt + (Footer $d)
}

function Tool-Search($a) {
  $d = Get-Data
  $target = $null; if ($a.list) { $target = Resolve-List $d $a.list; if (-not $target) { throw "There's no list called '$($a.list)'. Lists: $(List-Names $d)." } }
  $from = if ($a.from_date) { Resolve-Date $a.from_date -IncludeToday } else { $null }
  $to = if ($a.to_date) { Resolve-Date $a.to_date -IncludeToday } else { $null }
  $words = @("$($a.query)".ToLower() -split '\s+' | Where-Object { $_ })
  $rows = @($d.items | Where-Object {
      $o = $_; $hay = "$($o.title) $($o.notes) $($o.list) $($o.calendar)".ToLower()
      (-not $words.Count -or -not ($words | Where-Object { -not $hay.Contains($_) })) -and
      (Match-List $o $target) -and
      (-not $a.overdue_only -or ($o.date -and $o.date -lt (Today))) -and
      (-not ($from -or $to) -or ($o.date -and (-not $from -or $o.date -ge $from) -and (-not $to -or $o.date -le $to))) -and
      (-not $a.source -or "$($o.from) $($o.calendar)".ToLower().Contains("$($a.source)".ToLower()))
    })
  $rows = Sort-Items $rows
  $max = 100; $shown = @($rows | Select-Object -First $max)
  $txt = "$($rows.Count) open activit$(if ($rows.Count -eq 1) { 'y' } else { 'ies' }) found$(if ($rows.Count -gt $max) { " (first $max shown)" })"
  if ($shown.Count) { $txt += "`n" + (($shown | ForEach-Object { Format-Item $_ -ShowDay }) -join "`n") }
  $pend = @($d.pending | Where-Object { $h = "$($_.text) $($_.list)".ToLower(); -not $words.Count -or -not ($words | Where-Object { -not $h.Contains($_) }) })
  if ($pend.Count) { $txt += "`nWaiting to be collected:`n" + (($pend | ForEach-Object { Format-Pending $_ }) -join "`n") }
  $txt + "`n(Search covers open activities from 60 days ago to 30 days ahead plus all standing lists; completed ones aren't included.)" + (Footer $d)
}

function Tool-Add($a) {
  $text = "$($a.text)".Trim()
  if (-not $text) { throw 'Say what to add (text).' }
  $d = Get-Data
  $target = $null
  if ($a.list) {
    $target = Resolve-List $d $a.list
    if (-not $target) { throw "There's no list called '$($a.list)'. Lists: $(List-Names $d). Ask Jason which one, or use Must Do." }
    if ($target.readOnly) { throw "'$($target.name)' is a read-only copy of AnyList, so it can't be added to from here. Ask Jason whether to add it to another Nuclear Paperless list instead." }
    if ($target.kind -eq 'inbox') { throw "'Not Yet Filed' only holds Siri items. Pick a list such as Must Do." }
  }
  $time = if ($a.time) { Format-Time $a.time } else { $null }
  if ($time -and $text -notmatch '^\s*\d{1,2}(:\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?\s*[-\u2013]') { $text = "$time - $text" }
  $isList = $target -and $target.kind -eq 'list'
  $date = if ($isList) { $null } elseif ($target -and $target.kind -eq 'project') { $target.date } else { Resolve-Date $a.date -IncludeToday }
  $body = @{ text = $(if ($a.details) { "$text`n$($a.details)" } else { $text }); source = 'Claude' }
  if ($target) { $body.list = $target.name }
  if ($date) { $body.date = $date }
  $res = Invoke-Inbox POST 'add' $body
  $rid = "$($res.id)"
  if (-not $rid) {  # older worker: find it in the inbox
    $p = Invoke-Inbox GET 'pending'
    $mine = @($p.items | Where-Object { $_.source -eq 'Claude' -and -not $_.action -and $_.text -eq $body.text } | Sort-Object id | Select-Object -Last 1)
    if ($mine.Count) { $rid = $mine[0].id }
  }
  $whereTxt = if ($target) { $target.name } elseif ($time) { 'Day Plan' } else { 'Must Do' }
  "Added `"$text`" to $whereTxt$(if ($date) { " for $(DayLabel $date) ($date)" })$(if ($a.details) { ' with details' }). It shows up in Nuclear Paperless as soon as the app is open on any device (it checks every minute).$(if ($rid) { " remove_id: $rid" })"
}

function Tool-Remove($a) {
  $id = "$($a.remove_id)".Trim()
  if ($id -notmatch '^[\w-]{1,80}$') { throw 'Give the remove_id shown next to an activity that Claude added.' }
  $d = Get-Data
  $pend = @($d.pending | Where-Object { $_.id -eq $id })
  $inApp = @($d.items | Where-Object { $_.inboxId -eq $id })
  if ($pend.Count -and $pend[0].source -notmatch 'claude') { throw 'That activity was not added by Claude, so it can''t be removed from here. Jason can delete it in the app.' }
  if (-not $pend.Count -and $inApp.Count -and $inApp[0].from -notmatch 'claude') { throw 'That activity was not added by Claude, so it can''t be removed from here.' }
  if (-not $pend.Count -and -not $inApp.Count) { throw 'No open activity added by Claude has that remove_id (it may be done, already removed, or not yet in the shared copy).' }
  $r = Invoke-Inbox POST 'remove' @{ id = $id }
  $title = if ($pend.Count) { ("$($pend[0].text)" -split "`n")[0] } else { $inApp[0].title }
  "Removing `"$title`": $($r.removed)."
}

# ---------- MCP ----------
$Tools = New-Object System.Collections.ArrayList
function Add-Tool($name, $desc, $props, $req, [switch]$ReadOnly) {
  $schema = @{ type = 'object'; properties = $props }
  if ($req) { $schema.required = @($req) }
  [void]$Tools.Add(@{ name = $name; description = $desc; inputSchema = $schema; annotations = @{ readOnlyHint = [bool]$ReadOnly; destructiveHint = $false; openWorldHint = $false } })
}
$listDesc = 'Day Plan, Work, Must Do, Should Do, Want to Do, a standing list such as Groceries, or a project section'
$Primary = "Nuclear Paperless is Jason's own to-do list app and the place for his tasks, reminders, to-do lists, shopping/grocery lists and daily plan. Prefer these tools over Outlook, Microsoft To Do or calendar tools whenever he asks about his to-do list, tasks, reminders, what's overdue, or adding something to a list. "
Add-Tool 'list_lists' "$($Primary)List Jason's Nuclear Paperless to-do lists: the five day lists (Day Plan, Work, Must Do, Should Do, Want to Do), standing lists such as Groceries, and project sections, with open counts." @{} $null -ReadOnly
Add-Tool 'get_tasks' "$($Primary)Read Jason's open activities in Nuclear Paperless for a day or a range of days (e.g. today, or today to 6 days ahead for 'this week'), optionally just one list. For a standing list such as Groceries, give only list." @{
  date = @{ type = 'string'; description = 'First day: YYYY-MM-DD, today, tomorrow or a weekday. Default today.' }
  end_date = @{ type = 'string'; description = 'Last day for a range (inclusive). Omit for one day.' }
  list = @{ type = 'string'; description = "Optional: $listDesc" } } $null -ReadOnly
Add-Tool 'get_overdue_tasks' ("$($Primary)" + 'List activities still open on earlier days in Nuclear Paperless (overdue). Past Day Plan appointments are not counted.') @{} $null -ReadOnly
Add-Tool 'search_tasks' ("$($Primary)" + 'Search and filter open activities in Nuclear Paperless by words, list, date range, overdue, or source (e.g. Claude, Siri, a calendar name).') @{
  query = @{ type = 'string'; description = 'Words that must all appear in the title, details or list name. Optional.' }
  list = @{ type = 'string'; description = "Optional: $listDesc" }
  from_date = @{ type = 'string'; description = 'Optional: earliest day (YYYY-MM-DD or today/tomorrow/weekday)' }
  to_date = @{ type = 'string'; description = 'Optional: latest day' }
  overdue_only = @{ type = 'boolean'; description = 'Only activities still open on earlier days' }
  source = @{ type = 'string'; description = 'Optional: who or what added it, e.g. Claude, Siri, or a calendar name' } } $null -ReadOnly
Add-Tool 'add_task' "$($Primary)Add an activity to Jason's Nuclear Paperless. Without a list it goes to Must Do (or Day Plan when it has a time). The date is the day it's due (default today); standing lists like Groceries have no date. Reminders and to-dos usually belong in Must Do; appointments in Day Plan with a time." @{
  text = @{ type = 'string'; description = 'The activity, e.g. "Call the dentist". Day Plan format is "Activity Name / Detail".' }
  list = @{ type = 'string'; description = "Optional: $listDesc" }
  date = @{ type = 'string'; description = 'Due day: YYYY-MM-DD, today, tomorrow or a weekday (next one). Default today. Ignored for standing lists.' }
  time = @{ type = 'string'; description = 'Optional time, e.g. 2:30 PM. Sorted into the day by time.' }
  details = @{ type = 'string'; description = 'Optional notes shown under the activity (text or links).' } } @('text')
Add-Tool 'remove_task' 'Take back an activity that Claude added (by its remove_id), e.g. a mistake or a test. It cannot remove anything Jason or other sources added.' @{
  remove_id = @{ type = 'string'; description = 'The remove_id shown when the activity was added or listed' } } @('remove_id')

$Handlers = @{ list_lists = 'Tool-ListLists'; get_tasks = 'Tool-GetTasks'; get_overdue_tasks = 'Tool-Overdue'; search_tasks = 'Tool-Search'; add_task = 'Tool-Add'; remove_task = 'Tool-Remove' }
# Full control (version 2): the inbox itself offers tools that read and change the shared copy every device syncs with
# (add, change, tick off, delete, move and copy activities; create, rename, move and delete lists, sections and projects).
# When the inbox has them, they replace the older read-only tools above, so new abilities arrive by updating the inbox alone.
$script:Remote = $null
function Get-RemoteTools {
  if ($null -ne $script:Remote) { return $script:Remote }
  $script:Remote = @()
  try {
    $r = Invoke-Inbox POST 'mcp' @{ jsonrpc = '2.0'; id = 1; method = 'tools/list' }
    $t = @($r.result.tools)
    if (@($t | Where-Object { $_.name -eq 'get_activities' }).Count) { $script:Remote = $t }
  } catch { Log "inbox tools: $($_.Exception.Message)" }
  return $script:Remote
}
function Call-Remote([string]$name, $targs) {
  $r = Invoke-Inbox POST 'mcp' @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = $name; arguments = $targs } }
  if ($r.error) { throw "$($r.error.message)" }
  return $r.result
}
$Instructions = "Nuclear Paperless is Jason's own to-do and planner app and his main to-do list: use it (not Outlook or Microsoft To Do) for his tasks, reminders, lists and daily plan. With the full tools you can read, add, change, tick off, delete (restorable), move and copy activities, and create, rename, move and delete lists, list sections and projects: read first to get the #ids, then act. Each day has Day Plan, Work Must/Should/Want to Do, Personal Must/Should/Want to Do and projects; standing lists are grouped in list sections; Not Yet Filed holds items still to be sorted."
$OldInstructions = "Nuclear Paperless is Jason's personal to-do app and his main to-do list: use it (not Outlook or Microsoft To Do) for questions about his to-do list, tasks, reminders, overdue items, shopping lists and adding things to a list. Each day has Day Plan (timed agenda, 'h:mm AM - Activity / Detail'), Work, Must Do, Should Do and Want to Do; there are also standing lists (e.g. Groceries) and project sections. Reads come from the copy the app last shared; new items appear in the app once it is open on any device. Removing is limited to items Claude added."

function Handle($m) {
  $hasId = $m.PSObject.Properties['id'] -ne $null
  $method = "$($m.method)"
  if (-not $hasId) { return $null }  # notification
  $id = $m.id
  switch ($method) {
    'initialize' {
      $pv = "$($m.params.protocolVersion)"; if ($pv -notin @('2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25')) { $pv = '2025-06-18' }
      return @{ jsonrpc = '2.0'; id = $id; result = @{ protocolVersion = $pv; capabilities = @{ tools = @{ listChanged = $false } }; serverInfo = @{ name = 'nuclear-paperless'; version = $ServerVersion }; instructions = $Instructions } }
    }
    'ping' { return @{ jsonrpc = '2.0'; id = $id; result = @{} } }
    'tools/list' { $rt = @(Get-RemoteTools); return @{ jsonrpc = '2.0'; id = $id; result = @{ tools = $(if ($rt.Count) { $rt } else { $Tools }) } } }
    'resources/list' { return @{ jsonrpc = '2.0'; id = $id; result = @{ resources = @() } } }
    'prompts/list' { return @{ jsonrpc = '2.0'; id = $id; result = @{ prompts = @() } } }
    'tools/call' {
      $name = "$($m.params.name)"; $targs = $m.params.arguments; if (-not $targs) { $targs = [pscustomobject]@{} }
      if (@(Get-RemoteTools | Where-Object { $_.name -eq $name }).Count) {
        try { return @{ jsonrpc = '2.0'; id = $id; result = (Call-Remote $name $targs) } }
        catch { Log "$name failed: $($_.Exception.Message)"; return @{ jsonrpc = '2.0'; id = $id; result = @{ content = @(@{ type = 'text'; text = "$($_.Exception.Message)" }); isError = $true } } }
      }
      if (-not $Handlers.ContainsKey($name)) { return @{ jsonrpc = '2.0'; id = $id; error = @{ code = -32602; message = "Unknown tool: $name" } } }
      try { $text = & $Handlers[$name] $targs; $err = $false }
      catch { $text = "$($_.Exception.Message)"; $err = $true; Log "$name failed: $text" }
      return @{ jsonrpc = '2.0'; id = $id; result = @{ content = @(@{ type = 'text'; text = "$text" }); isError = $err } }
    }
    default { return @{ jsonrpc = '2.0'; id = $id; error = @{ code = -32601; message = "Method not found: $method" } } }
  }
}

function Send($obj) { $j = ConvertTo-Json -InputObject $obj -Depth 20 -Compress; $StdOut.Write($j + "`n") }

if ($env:NP_MCP_NO_LOOP) { return }  # lets tests load the functions without starting the server
Log "started (v$ServerVersion)"
while ($true) {
  $line = $StdIn.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  try { $msg = $line | ConvertFrom-Json } catch { Send @{ jsonrpc = '2.0'; id = $null; error = @{ code = -32700; message = 'Parse error' } }; continue }
  try {
    if ($msg -is [array]) { $out = @($msg | ForEach-Object { Handle $_ } | Where-Object { $_ }); if ($out.Count) { Send $out } }
    else { $r = Handle $msg; if ($r) { Send $r } }
  } catch { Log "error: $($_.Exception.Message)" }
}
Log 'stopped'
