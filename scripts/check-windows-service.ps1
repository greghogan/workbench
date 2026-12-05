param(
    [Parameter(Mandatory)][string] $Node,
    [Parameter(Mandatory)][string] $Archive,
    [Parameter(Mandatory)][string] $Digest,
    [ValidateRange(1024, 49151)][int] $Port = 37947,
    [string] $Replacement,
    [string] $ReplacementDigest,
    [switch] $ResumeWorker,
    [switch] $IdleWorkers,
    [switch] $PrivateService,
    [switch] $Handoff,
    [switch] $Recovery,
    [switch] $DesktopTask,
    [string] $WorkerNinja
)

$ErrorActionPreference = 'Stop'
$service = 'WorkbenchApplication'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
    (Get-Service -Name $service -ErrorAction SilentlyContinue)) {
    throw 'Use a disposable administrator-capable Windows host without an installed Workbench service.'
}
if ($Digest -notmatch '^[a-f0-9]{64}$' -or [bool]$Replacement -ne [bool]$ReplacementDigest) {
    throw 'Supply the exact candidate checksum and both replacement inputs when exercising upgrades.'
}
$Archive = (Resolve-Path -LiteralPath $Archive).ProviderPath
if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Digest) {
    throw 'The candidate archive checksum differs from its verified record.'
}
if ($Replacement) {
    $Replacement = (Resolve-Path -LiteralPath $Replacement).ProviderPath
    if ($ReplacementDigest -notmatch '^[a-f0-9]{64}$' -or $ReplacementDigest -eq $Digest -or
        (Get-FileHash -LiteralPath $Replacement -Algorithm SHA256).Hash.ToLowerInvariant() -ne $ReplacementDigest) {
        throw 'Supply a distinct replacement archive with a matching checksum.'
    }
}
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$root = Join-Path $env:ProgramFiles "WorkbenchServiceTest-$suffix"
$nodeExe = Join-Path $root node.exe
$external = Join-Path $root workbench/bin/workbench.mjs
$launcher = Join-Path $root installed/workbench.cjs
$accounts = @()
$origin = ([Uri]"http://127.0.0.1:$port/").GetLeftPart([UriPartial]::Authority)
$systemProfile = Get-ItemPropertyValue -LiteralPath (
    'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\S-1-5-18'
) -Name ProfileImagePath
$serviceLogs = Join-Path ([Environment]::ExpandEnvironmentVariables($systemProfile)) 'AppData/Local/workbench/state/logs/server'
$previousLogs = @(Get-ChildItem -LiteralPath $serviceLogs -Directory -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty FullName)
$created = $false
$registered = $false
$desktopAccount = $null
$desktopSession = 0
$client = [Net.Http.HttpClient]::new()
$client.Timeout = [TimeSpan]::FromSeconds(20)

function Invoke-Checked($Label, [ScriptBlock] $Command) {
    $response = & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Label failed with exit code $LASTEXITCODE." }
    return $response
}

function Workbench([string[]] $Arguments) {
    Push-Location -LiteralPath $root
    try { Invoke-Checked 'Installed Workbench' { & $nodeExe $launcher @Arguments } }
    finally { Pop-Location }
}

function Start-FixtureNode([string[]] $Arguments, $Account) {
    $start = [Diagnostics.ProcessStartInfo]::new($nodeExe)
    foreach ($part in $Arguments) { $start.ArgumentList.Add($part) }
    $start.WorkingDirectory = if ($Account) { $Account.project } else { $root }
    if ($Account.password) {
        $start.Domain = $env:COMPUTERNAME
        $start.UserName = $Account.name
        $start.Password = $Account.password
        $start.LoadUserProfile = $true
    }
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.CreateNoWindow = $true
    $process = [Diagnostics.Process]::Start($start)
    if (-not $process) { throw 'Could not start the fixture command.' }
    return @{ process = $process; output = $process.StandardOutput.ReadToEndAsync(); errors = $process.StandardError.ReadToEndAsync() }
}

function Close-FixtureNode($Running) {
    try {
        if (-not $Running.process.HasExited) {
            $Running.process.Kill($true)
            if (-not $Running.process.WaitForExit(10000)) { throw 'The fixture command remained running.' }
        }
    } finally { $Running.process.Dispose() }
}

function Read-FixtureDiagnostic($Running) {
    $messages = foreach ($stream in $Running.errors, $Running.output) {
        if ($stream.Wait(5000)) { $stream.GetAwaiter().GetResult() }
    }
    return ($messages -join "`n") -replace '(?m)(Sign-in password: ).*', '$1[redacted]'
}

function Read-FixtureOutput($Running) {
    if (-not $Running.process.WaitForExit(60000)) { throw 'The fixture command did not finish.' }
    if (-not $Running.output.Wait(10000) -or -not $Running.errors.Wait(10000)) {
        throw 'The fixture command exited with its output still open.'
    }
    if ($Running.process.ExitCode -ne 0) {
        throw "Fixture command failed. $(Read-FixtureDiagnostic $Running)"
    }
    return $Running.output.GetAwaiter().GetResult()
}

function Invoke-FixtureNode([string[]] $Arguments, $Account) {
    $running = Start-FixtureNode $Arguments $Account
    try { return Read-FixtureOutput $running } finally { Close-FixtureNode $running }
}

function Invoke-AccountNode($Account, [string[]] $Arguments) {
    return Invoke-FixtureNode $Arguments $Account
}

function Invoke-Account($Account, [string[]] $Arguments) {
    Invoke-AccountNode $Account (@($Account.launcher ?? $launcher) + $Arguments)
}

function Assert-PortOwnership([bool] $Protected) {
    $probe = @'
const {createServer} = require('node:net');
const [host, port, protectedOrigin] = process.argv.slice(1);
const server = createServer();
const expected = protectedOrigin === 'true';
server.once('error', (error) => {
  if (!expected || !['EACCES', 'EADDRINUSE'].includes(error.code)) throw error;
});
server.listen({host, port: Number(port), exclusive: true}, () => {
  server.close();
  if (expected) throw new Error('An ordinary account claimed the installed service port');
});
'@
    foreach ($account in $accounts) {
        foreach ($address in '127.0.0.1', '0.0.0.0', '::') {
            Invoke-AccountNode $account @('-e', $probe, $address, [string]$port,
                $Protected.ToString().ToLowerInvariant()) | Out-Null
        }
    }
}

function Sign-In($Account, [string[]] $Arguments = @('serve')) {
    return Read-SignIn $Account (Invoke-Account $Account $Arguments)
}

function Read-SignIn($Account, [string] $text) {
    $url = [regex]::Match($text, '(?m)^Workbench web UI: ([^\r\n]+)').Groups[1].Value
    $user = [regex]::Match($text, '(?m)^Sign-in username: ([^\r\n]+)').Groups[1].Value
    $secret = [regex]::Match($text, '(?m)^Sign-in password: ([A-Za-z0-9_-]{43})').Groups[1].Value
    if ($url -ne $origin -or $user -ne $Account.name -or -not $secret) {
        throw 'The real installed CLI did not report the expected shared listener and account.'
    }
    return [Net.Http.Headers.AuthenticationHeaderValue]::new(
        'Basic', [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${user}:$secret"))
    )
}

function Browse($Authentication, [string] $Path, [string] $Method = 'GET', [string] $WebOrigin = $origin) {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($Method), "$WebOrigin$Path")
    if ($Authentication) { $request.Headers.Authorization = $Authentication }
    if ($Method -eq 'POST') { $request.Headers.Add('Origin', $WebOrigin) }
    try {
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        try {
            return @{
                status = [int]$response.StatusCode
                body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            }
        } finally {
            $response.Dispose()
        }
    } finally {
        $request.Dispose()
    }
}

function Wait-Service([string] $State) {
    $item = Get-Service -Name $service
    try { $item.WaitForStatus($State, [TimeSpan]::FromSeconds(60)) } finally { $item.Dispose() }
    if ($State -ne 'Running') { return }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ((Service-Readiness) -ne 'running') {
        if ((Get-Service -Name $service).Status -eq 'Stopped' -or $timer.Elapsed.TotalSeconds -ge 60) {
            throw 'The running SCM supervisor did not publish browser readiness.'
        }
        Start-Sleep -Milliseconds 200
    }
}

function Service-Readiness {
    $helper = Join-Path (Split-Path -Parent $launcher) '.workbench-installation/workbench-scm.exe'
    $status = Invoke-Checked 'Inspect Workbench browser readiness' { & $helper status $service } | ConvertFrom-Json
    return $status.state
}

function Assert-ActiveRelease([string] $Expected) {
    $selector = Join-Path (Split-Path -Parent $launcher) '.workbench-installation/active.json'
    $selected = Get-Content -LiteralPath $selector -Raw | ConvertFrom-Json
    if ($selected.sha256 -ne $Expected) { throw 'The installed launcher selected the wrong archive.' }
}

function New-ServiceTestArchive([string] $Name, [string] $Fault, [string[]] $Markers) {
    $package = Join-Path $root "$Name.tar.gz"
    $helper = Join-Path $PSScriptRoot 'service-update-fixture.mts'
    $options = if ($Fault) { @($Fault) + $Markers } else { @() }
    $variantDigest = Invoke-Checked 'Create service activation fixture' {
        & $nodeExe $helper $Archive $package @options
    }
    if ($variantDigest -notmatch '^[a-f0-9]{64}$' -or $variantDigest -eq $Digest) {
        throw 'The service activation fixture must differ from the active archive.'
    }
    return @{ path = $package; digest = $variantDigest }
}

function Start-ReleaseUpdate($Package) {
    return Start-FixtureNode @($launcher, 'update', '--archive', $Package.path, '--sha256', $Package.digest)
}

function Assert-ReleaseRecovery {
    Write-Output 'Reject a verified candidate that fails when started by SCM.'
    $previous = Service-ProcessId
    $broken = New-ServiceTestArchive failed-start scm-fail
    $update = Start-ReleaseUpdate $broken
    try {
        if (-not $update.process.WaitForExit(90000) -or -not $update.errors.Wait(10000)) {
            throw 'The failed service activation did not finish restoring the previous release.'
        }
        if ($update.process.ExitCode -ne 1) { throw 'The broken service release was not rejected.' }
        Assert-ActiveRelease $Digest
        # The updater waits for browser readiness. A stopped service here has already failed recovery.
        $restored = Get-CimInstance Win32_Service -Filter "Name='$service'"
        if ($restored.State -eq 'Stopped') {
            $reason = [ComponentModel.Win32Exception]::new([int]$restored.ExitCode).Message
            throw "Restored service stopped with Win32 error $($restored.ExitCode) ($reason), service code $($restored.ServiceSpecificExitCode)."
        }
        Wait-Service 'Running'
    } catch {
        Write-Warning "Failed activation diagnostics: $(Read-FixtureDiagnostic $update)"
        throw
    } finally { Close-FixtureNode $update }
    if ((Service-ProcessId) -eq $previous) { throw 'The failed update did not exercise a service restart.' }
    if ((Browse (Sign-In $accounts[0]) '/projects').status -ne 200) {
        throw 'Failed activation did not restore the previous ordinary account service.'
    }
    Write-Output 'Windows restored the verified running release after failed managed activation.'

    Write-Output 'Interrupt the update after the selected coordinator launches and before it is ready.'
    $installation = Join-Path (Split-Path -Parent $launcher) .workbench-installation
    $receipt = Join-Path $installation update.json
    $selection = Join-Path $installation active.json
    $marker = Join-Path $root 'interrupted-start.ready'
    $waiting = New-ServiceTestArchive interrupted-start scm-interrupt @($marker)
    $update = Start-ReleaseUpdate $waiting
    try {
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (-not (Test-Path -LiteralPath $receipt) -or -not (Test-Path -LiteralPath $marker) -or
            (Get-Content -LiteralPath $selection -Raw | ConvertFrom-Json).sha256 -ne $waiting.digest) {
            if ($update.process.HasExited -or $timer.Elapsed.TotalSeconds -ge 45) {
                throw 'The interrupted update never selected the prepared archive.'
            }
            Start-Sleep -Milliseconds 100
        }
    } finally { Close-FixtureNode $update }
    Invoke-FixtureNode @($launcher, 'update', '--recover') | Out-Null
    Assert-ActiveRelease $Digest
    Wait-Service 'Running'
    $recovered = Service-ProcessId
    Invoke-FixtureNode @($launcher, 'update', '--recover') | Out-Null
    if ((Test-Path -LiteralPath $receipt) -or (Service-ProcessId) -ne $recovered) {
        throw 'Repeating recovery changed the already restored Windows service.'
    }
    Write-Output 'Windows recovered an interrupted release selection and kept a repeated recovery idempotent.'

    Write-Output 'Repair the damaged stable launcher from the original verified archive.'
    $originalLauncher = [IO.File]::ReadAllBytes($launcher)
    $damaged = "#!/usr/bin/env node`n// Workbench archive launcher.`nthrow new Error('owned launcher damage fixture');`n"
    [IO.File]::WriteAllText($launcher, $damaged)
    try {
        Invoke-FixtureNode @($external, 'install', '--repair', '--archive', $Archive, '--sha256', $Digest,
            '--directory', (Split-Path -Parent $launcher)) | Out-Null
    } catch {
        [IO.File]::WriteAllBytes($launcher, $originalLauncher)
        throw
    }
    $backup = @(Get-ChildItem -LiteralPath (Join-Path $installation repair) -File)
    if ($backup.Count -ne 1 -or [IO.File]::ReadAllText($backup[0].FullName) -cne $damaged -or
        (Service-ProcessId) -ne $recovered -or (Browse (Sign-In $accounts[0]) '/projects').status -ne 200) {
        throw 'Repair did not preserve the damaged launcher and its running service.'
    }
    Write-Output 'Windows repaired the owned installation launcher without interrupting the running service.'
}

function Service-ProcessId {
    (Get-CimInstance Win32_Service -Filter "Name = '$service'").ProcessId
}

function Account-Worker($Account) {
    $parent = Service-ProcessId
    $matching = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $parent" |
        Where-Object { $_.CommandLine -match '\bweb-windows-account$' -and
            (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $Account.sid })
    if ($matching.Count -ne 1) { throw 'The test could not identify its ordinary-account worker.' }
    return Get-Process -Id $matching[0].ProcessId
}

function Assert-PinnedProjects($SignIns) {
    $inputs = for ($index = 0; $index -lt $accounts.Count; $index++) {
        @{ authorization = $SignIns[$index].ToString(); executable = $accounts[$index].pinned }
    }
    $json = ConvertTo-Json -InputObject @($inputs) -Compress
    Invoke-Checked 'Verify pinned browser requests' { $json | & $nodeExe $pinnedFixture verify $origin }
    $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'")
    $workers = foreach ($account in $accounts) {
        $matching = @($processes | Where-Object {
            $_.CommandLine -match ('(?<!\S)"?' + [regex]::Escape($account.pinned) + '"?\s+web-pinned\s')
        })
        if ($matching.Count -ne 1 -or
            (Invoke-CimMethod -InputObject $matching[0] -MethodName GetOwnerSid).Sid -ne $account.sid) {
            throw 'Each pinned Workbench process must run under the account that owns its installation.'
        }
        $matching[0].ProcessId
    }
    if (@($workers | Select-Object -Unique).Count -ne 2) {
        throw 'The two accounts did not receive separate pinned Workbench processes.'
    }
}

function Assert-WorkerRestart($SignIns) {
    $helper = Join-Path (Split-Path -Parent $launcher) '.workbench-installation/workbench-scm.exe'
    $ordinaryCaller = @'
const {spawnSync} = require('node:child_process');
const [helper, service, sid] = process.argv.slice(1);
const request = spawnSync(helper, ['resume', service, sid], {encoding: 'utf8'});
if (request.error || request.status !== 5 || request.stdout) {
  throw new Error('An ordinary account was able to resume a Windows worker');
}
'@
    Invoke-AccountNode $accounts[1] @('-e', $ordinaryCaller, $helper, $service, $accounts[0].sid) | Out-Null
    Write-Output 'Windows denied an ordinary account access to worker recreation.'
    $worker = Account-Worker $accounts[0]
    try {
        $worker.Kill()
        if (-not $worker.WaitForExit(10000)) { throw 'The fixture worker did not exit.' }
    } finally {
        $worker.Dispose()
    }
    Write-Output 'Windows stopped the fixture worker to test session continuity.'
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $project = Browse $SignIns[0] '/projects'
        if ($project.status -ne 503 -or $timer.Elapsed.TotalSeconds -gt 20) { break }
        Start-Sleep -Milliseconds 100
    } while ($true)
    if ($project.status -ne 200 -or -not $project.body.Contains($accounts[0].marker) -or
        $project.body.Contains($accounts[1].marker) -or (Browse $SignIns[1] '/projects').status -ne 200) {
        throw 'Recreating the account worker did not preserve the same isolated browser sessions.'
    }
    Write-Output 'Windows recreated an exited account worker without another sign-in or cross-account access.'
}

function Write-WorkerDiagnostics {
    # Restrict hosted diagnostics to lifecycle fields. Browser sessions and requests contain credentials.
    $locations = @($serviceLogs)
    foreach ($account in $accounts) {
        $profile = Get-CimInstance Win32_UserProfile -Filter "SID = '$($account.sid)'"
        if ($profile.LocalPath) { $locations += Join-Path $profile.LocalPath 'AppData/Local/workbench/state/logs/server' }
    }
    foreach ($location in $locations) {
        $sessions = Get-ChildItem -LiteralPath $location -Directory -ErrorAction SilentlyContinue |
            Where-Object { $previousLogs -notcontains $_.FullName }
        foreach ($session in $sessions) {
            # Inspect the active segment directly, even if an update blocks the installed CLI.
            $events = Get-ChildItem -LiteralPath $session.FullName -Filter events.jsonl -Recurse -File -ErrorAction SilentlyContinue |
                Sort-Object FullName | Select-Object -Last 1
            if (-not $events) { continue }
            foreach ($line in (Get-Content -LiteralPath $events.FullName -Tail 50 -ErrorAction SilentlyContinue)) {
                try { $event = $line | ConvertFrom-Json -ErrorAction Stop } catch { continue }
                if ($event.operation -notin 'workspace.worker', 'web.service') { continue }
                $detail = $event.fields.component
                if ($event.error.message -match 'Could not (retire|resume) the Windows account worker( \(Windows error [0-9]+\))?') {
                    $detail = $Matches[0]
                }
                Write-Host "$($session.Name) $($event.time) $($event.operation) $($event.outcome) $detail"
            }
        }
    }
}

function Assert-IdleWorkers($SignIns) {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, "$origin/events")
    $request.Headers.Authorization = $SignIns[0]
    $response = $null
    $active = $null
    $inactive = $null
    try {
        $response = $client.SendAsync($request, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        if ([int]$response.StatusCode -ne 200 -or $response.Content.Headers.ContentType.MediaType -ne 'text/event-stream') {
            throw 'The authenticated account event stream did not start.'
        }
        $active = Account-Worker $accounts[0]
        if ((Browse $SignIns[1] '/projects').status -ne 200) { throw 'The second account worker was unavailable.' }
        $inactive = Account-Worker $accounts[1]
        if (-not $inactive.WaitForExit(30000)) { throw 'The idle Windows worker stayed running.' }
        if ($active.HasExited) { throw 'A Windows worker stopped while its event stream was open.' }
    } finally {
        if ($response) { $response.Dispose() }
        $request.Dispose()
        if ($inactive) { $inactive.Dispose() }
        if ($active) {
            try {
                if (-not $active.WaitForExit(30000)) { throw 'The Windows worker stayed running after its event stream closed.' }
            } finally { $active.Dispose() }
        }
    }
    for ($index = 0; $index -lt 2; $index++) {
        $project = Browse $SignIns[$index] '/projects'
        if ($project.status -ne 200 -or -not $project.body.Contains($accounts[$index].marker) -or
            $project.body.Contains($accounts[1 - $index].marker)) {
            throw 'Windows did not recreate an idle worker under its existing account session.'
        }
    }
    Write-Output 'Windows retired idle workers, preserved an open event stream, and recreated both workers from existing sessions.'
}

function Assert-CoordinatorDiagnostics($SignIns) {
    $sessions = @(Get-ChildItem -LiteralPath $serviceLogs -Directory |
        Where-Object { $previousLogs -notcontains $_.FullName })
    $observed = $false
    foreach ($session in $sessions) {
        if (Get-ChildItem -LiteralPath $session.FullName -Filter 'stdout.log*' -Recurse) {
            throw 'The SCM control stream entered the retained service transcript.'
        }
        $events = Workbench @('logs', 'read', $session.FullName) | Out-String
        if ($events -match '"operation":"web\.service"') { $observed = $true }
        foreach ($signIn in $SignIns) {
            $secret = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($signIn.Parameter)).Split(':', 2)[1]
            if ($events.Contains($secret)) { throw 'A sign-in credential entered structured service logs.' }
        }
    }
    if (-not $observed) { throw 'The Workbench SCM coordinator retained no service lifecycle event.' }
}

function Start-PrivateService($Account) {
    $text = Invoke-Account $Account @('serve', '--daemon', '--port', '0')
    $url = [regex]::Match($text, '(?m)^Workbench web UI: (http://127\.0\.0\.1:\d+)\r?$').Groups[1].Value
    $name = [regex]::Match($text, '(?m)^Sign-in username: ([^\r\n]+)').Groups[1].Value
    $secret = [regex]::Match($text, '(?m)^Sign-in password: ([A-Za-z0-9_-]{43})').Groups[1].Value
    $server = [regex]::Match($text, '(?m)^Server PID: ([0-9]+)').Groups[1].Value
    if (-not $url -or $name -ne $Account.name -or -not $secret -or -not $server) {
        throw 'Private Workbench discovery did not report the expected authority and listener.'
    }
    return @{
        url = $url; process = [int]$server
        authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new(
            'Basic', [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${name}:$secret"))
        )
    }
}

function Stop-PrivateService($Account) {
    if (-not $Account.privateAttempted) { return }
    $releaseDirectory = Join-Path (Split-Path -Parent ($Account.launcher ?? $launcher)) '.workbench-installation\releases\'
    $listeners = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
        $_.ExecutablePath -eq $nodeExe -and $_.CommandLine -and
        $_.CommandLine -match '(?:^|\s)"?serve"?\s+"?--service"?(?:\s|$)' -and
        $_.CommandLine.IndexOf($releaseDirectory, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
        (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $Account.sid
    })
    if ($Account.access -and $Account.access.process -notin $listeners.ProcessId -and
        (Get-Process -Id $Account.access.process -ErrorAction SilentlyContinue)) {
        throw 'Could not verify the recorded fixture listener before stopping it.'
    }
    foreach ($process in $listeners) {
        $server = $process.ProcessId
        $brokers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $server" |
            Where-Object { $_.CommandLine -match '\bprivate-listen\b' } |
            ForEach-Object { Get-Process -Id ([int]$_.ProcessId) -ErrorAction SilentlyContinue })
        $running = Get-Process -Id $server
        try {
            $running.Kill()
            if (-not $running.WaitForExit(10000)) { throw 'The private fixture listener did not exit.' }
            foreach ($broker in $brokers) {
                if (-not $broker.WaitForExit(10000)) { throw 'The private control broker outlived its listener.' }
            }
        } finally {
            $running.Dispose()
            foreach ($broker in $brokers) { $broker.Dispose() }
        }
    }
    $Account.access = $null
}

function Assert-WaitingForPrivate {
    for ($attempt = 0; $attempt -lt 4; $attempt++) {
        if ((Get-Service -Name $service).Status -ne 'Running' -or (Service-Readiness) -ne 'starting') {
            throw 'The SCM service did not remain stoppable while waiting for private listeners.'
        }
        $probe = [Net.Sockets.TcpClient]::new()
        try {
            $probe.Connect('127.0.0.1', $port)
            throw 'The shared browser port accepted a connection before private listeners stopped.'
        } catch [Net.Sockets.SocketException] {
            if ($_.Exception.SocketErrorCode -ne [Net.Sockets.SocketError]::ConnectionRefused) { throw }
        } finally {
            $probe.Dispose()
        }
        Start-Sleep -Milliseconds 250
    }
}

function Assert-ServiceHandoff {
    foreach ($account in $accounts) {
        $account.privateAttempted = $true
        $account.access = Start-PrivateService $account
    }
    Start-Service -Name $service
    Assert-WaitingForPrivate
    Stop-Service -Name $service
    Wait-Service 'Stopped'
    foreach ($account in $accounts) {
        $same = Start-PrivateService $account
        if ($same.process -ne $account.access.process -or
            (Browse $account.access.authorization '/projects' 'GET' $account.access.url).status -ne 200) {
            throw 'Cancelling a waiting shared service disturbed a private listener.'
        }
    }
    Start-Service -Name $service
    Assert-WaitingForPrivate
    Stop-PrivateService $accounts[0]
    $pending = Start-FixtureNode @($launcher, 'serve', '--daemon', '--port', '0') $accounts[0]
    try {
        Assert-WaitingForPrivate
        if ($pending.process.HasExited) { throw 'The other account bypassed the waiting shared service.' }
        Stop-PrivateService $accounts[1]
        Wait-Service 'Running'
        $first = Read-SignIn $accounts[0] (Read-FixtureOutput $pending)
    } finally { Close-FixtureNode $pending }
    $owner = @($first, (Sign-In $accounts[1] @('serve', '--daemon', '--port', '0')))
    for ($index = 0; $index -lt 2; $index++) {
        $project = Browse $owner[$index] '/projects'
        if ($project.status -ne 200 -or -not $project.body.Contains($accounts[$index].marker) -or
            $project.body.Contains($accounts[1 - $index].marker)) {
            throw 'Shared-first background start did not use the isolated worker for that account.'
        }
    }
    Write-Output 'Windows verified private-first, shared-first, cross-account waiting, and cancellable startup.'
    Stop-Service -Name $service
    Wait-Service 'Stopped'
}

function Assert-PrivateServices {
    foreach ($account in $accounts) {
        $installation = Join-Path $account.project installed
        $account.launcher = Join-Path $installation workbench.cjs
        Write-Output 'Install a verified release under an ordinary account.'
        Invoke-AccountNode $account @($external, 'install', '--archive', $Archive, '--sha256', $Digest,
            '--directory', $installation) | Out-Null
        Write-Output 'Register and inspect an ordinary-account logon task.'
        Invoke-Account $account @('install', '--service', 'user', '--port', '0') | Out-Null
        $account.task = "Workbench.Private.$($account.sid)"
        Invoke-Account $account @('install', '--service', 'user', '--port', '0') | Out-Null
        $task = Get-ScheduledTask -TaskPath '\' -TaskName $account.task
        if ($task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited' -or
            $task.Actions.Arguments -notlike '*serve --service --port 0') {
            throw 'Windows registered the wrong private startup action or logon authority.'
        }
        Write-Output 'Start and rediscover the account-owned private listener.'
        $account.privateAttempted = $true
        $account.access = Start-PrivateService $account
        $same = Start-PrivateService $account
        if ($same.process -ne $account.access.process -or $same.url -ne $account.access.url -or
            $same.authorization.Parameter -cne $account.access.authorization.Parameter) {
            throw 'Windows private discovery opened a second listener or issued a different private credential.'
        }
    }
    for ($index = 0; $index -lt 2; $index++) {
        $account = $accounts[$index]
        $other = $accounts[1 - $index]
        $project = Browse $account.access.authorization '/projects' 'GET' $account.access.url
        if ($project.status -ne 200 -or -not $project.body.Contains($account.marker) -or
            $project.body.Contains($other.marker) -or
            (Browse $other.access.authorization '/projects' 'GET' $account.access.url).status -ne 401) {
            throw 'Windows private browser access crossed the authenticated account.'
        }
    }
    $parent = $accounts[0].access.process
    $child = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $parent" |
        Where-Object { $_.CommandLine -match '\bprivate-listen\b' })
    if ($child.Count -ne 1) { throw 'The private fixture control broker was unavailable.' }
    $instance = [regex]::Match($child[0].CommandLine, '\bprivate-listen ([a-f0-9]{32}) ').Groups[1].Value
    if (-not $instance) { throw 'The fixture control broker did not report its instance.' }
    $pipe = "\\.\pipe\Workbench-Private-$($accounts[0].sid)-$instance"
    $probe = @'
const {createConnection} = require('node:net');
const connection = createConnection({path: process.argv[1]});
connection.once('connect', () => {
  connection.destroy();
  throw new Error('Another Windows account opened the private Workbench pipe');
});
connection.once('error', (error) => {
  if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
});
'@
    Invoke-AccountNode $accounts[1] @('-e', $probe, $pipe) | Out-Null
    Write-Output 'Restart the private listener and verify its previous credential is refused.'
    $older = $accounts[0].access.authorization
    $previousProcess = $accounts[0].access.process
    Stop-PrivateService $accounts[0]
    $accounts[0].access = Start-PrivateService $accounts[0]
    if ($accounts[0].access.process -eq $previousProcess -or
        (Browse $older '/projects' 'GET' $accounts[0].access.url).status -ne 401) {
        throw 'The Windows private listener did not restart with fresh sign-in.'
    }
    Write-Output 'Windows verified two private listeners, duplicate discovery, and fresh credentials after restart.'
    Write-Output 'Windows denied another ordinary account access to the native private discovery pipe.'
    Write-Output 'Windows registered and inspected two ordinary-account interactive logon tasks.'
    Write-Output 'Interactive desktop logon is outside this secondary-logon fixture.'
}


function Start-DesktopTask($Account) {
    Start-ScheduledTask -TaskPath '\' -TaskName $Account.task
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $listeners = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe' AND SessionId = $desktopSession" |
            Where-Object {
                $_.ExecutablePath -eq $nodeExe -and $_.CommandLine -and
                $_.CommandLine -match '(?:^|\s)"?serve"?\s+"?--service"?(?:\s|$)' -and
                $_.CommandLine.IndexOf($launcher, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
                (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $Account.sid
            })
        if ($listeners.Count -eq 1 -and
            (Get-ScheduledTask -TaskPath '\' -TaskName $Account.task).State -eq 'Running') { break }
        if ($timer.Elapsed.TotalSeconds -ge 45) {
            $result = (Get-ScheduledTaskInfo -TaskPath '\' -TaskName $Account.task).LastTaskResult
            throw "The installed interactive task did not launch one account-owned listener (result $result)."
        }
        Start-Sleep -Milliseconds 250
    } while ($true)
    $Account.access = Start-PrivateService $Account
    if ($Account.access.process -ne $listeners[0].ProcessId -or
        (Browse $Account.access.authorization '/projects' 'GET' $Account.access.url).status -ne 200) {
        throw 'The installed CLI did not discover the Task Scheduler listener in the signed-in desktop session.'
    }
}

function Stop-DesktopTask($Account) {
    $registration = Get-ScheduledTask -TaskPath '\' -TaskName $Account.task -ErrorAction SilentlyContinue
    if ($registration -and $registration.State -in 'Queued', 'Running') {
        Stop-ScheduledTask -TaskPath '\' -TaskName $Account.task
    }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (($Account.access -and (Get-Process -Id $Account.access.process -ErrorAction SilentlyContinue)) -or
        ($registration -and (Get-ScheduledTask -TaskPath '\' -TaskName $Account.task).State -in 'Queued', 'Running')) {
        if ($timer.Elapsed.TotalSeconds -ge 20) { throw 'Task Scheduler did not stop the owned fixture task.' }
        Start-Sleep -Milliseconds 250
    }
    $Account.access = $null
}

function Assert-DesktopTaskReleaseLifecycle {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $sid = $identity.User.Value
    $sessions = @(Get-CimInstance Win32_Process -Filter "Name = 'explorer.exe' AND SessionId > 0" |
        Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid).Sid -eq $sid } |
        Select-Object -ExpandProperty SessionId -Unique)
    if ($sessions.Count -ne 1) { throw 'The Windows user-service qualification needs one signed-in desktop session.' }
    $script:desktopSession = $sessions[0]
    $replacement = if ($Replacement) { @{ path = $Replacement; digest = $ReplacementDigest } }
        else { New-ServiceTestArchive 'private-replacement' }
    $project = (New-Item -ItemType Directory -Path (Join-Path $root desktop-fixture)).FullName
    $account = @{name = $identity.Name.Split('\')[-1]; sid = $identity.User.Value; launcher = $launcher; project = $project}
    if (Get-ScheduledTask -TaskPath '\' -TaskName "Workbench.Private.$($account.sid)" -ErrorAction SilentlyContinue) {
        throw 'Use an interactive disposable account without a pre-existing Workbench task.'
    }
    Workbench @('install', '--service', 'user', '--port', '0') | Out-Null
    $account.task = "Workbench.Private.$($account.sid)"
    $script:desktopAccount = $account
    $scheduled = Get-ScheduledTask -TaskPath '\' -TaskName $account.task
    if ($scheduled.Principal.LogonType -ne 'Interactive' -or $scheduled.Principal.RunLevel -ne 'Limited') {
        throw 'The installed logon task did not retain the expected logon and privilege settings.'
    }
    Start-DesktopTask $account
    $previous = $account.access
    Write-Output 'The native Task Scheduler started the installed private server in the signed-in desktop session.'

    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Get, "$($previous.url)/events")
    $request.Headers.Authorization = $previous.authorization
    $response = $null
    try {
        $response = $client.SendAsync($request, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        if ([int]$response.StatusCode -ne 200 -or $response.Content.Headers.ContentType.MediaType -ne 'text/event-stream') {
            throw 'The installed private listener did not open its authenticated event stream.'
        }
        Workbench @('update', '--archive', $replacement.path, '--sha256', $replacement.digest) | Out-Null
        Assert-ActiveRelease $replacement.digest
        $closed = $response.Content.ReadAsStringAsync()
        if (-not $closed.Wait(15000)) { throw 'The previous listener did not close its admitted event stream.' }
    } finally {
        if ($response) { $response.Dispose() }
        $request.Dispose()
    }
    $account.access = Start-PrivateService $account
    if ($account.access.process -eq $previous.process -or
        (Get-ScheduledTask -TaskPath '\' -TaskName $account.task).State -ne 'Running' -or
        (Browse $previous.authorization '/projects' 'GET' $account.access.url).status -ne 401 -or
        (Browse $account.access.authorization '/projects' 'GET' $account.access.url).status -ne 200) {
        throw 'The installed Workbench task did not become ready under the replacement release.'
    }
    Write-Output 'Windows drained an active installed Task Scheduler listener and restarted it with fresh authentication.'

    $latest = $account.access
    Workbench @('update', '--rollback') | Out-Null
    Assert-ActiveRelease $Digest
    $account.access = Start-PrivateService $account
    if ($account.access.process -eq $latest.process -or
        (Get-ScheduledTask -TaskPath '\' -TaskName $account.task).State -ne 'Running' -or
        (Browse $account.access.authorization '/projects' 'GET' $account.access.url).status -ne 200) {
        throw 'The rollback did not start the previous installed release through the native task.'
    }
    Write-Output 'Windows rolled back the active Task Scheduler release and confirmed readiness.'

    $latest = $account.access
    Invoke-Checked 'Permit the task to write its qualification markers' {
        icacls.exe $project /grant:r "*$($account.sid):(OI)(CI)M" /Q
    } | Out-Null
    $candidateReady = Join-Path $project 'candidate-private-listening'
    $candidateStopped = Join-Path $project 'candidate-private-exited'
    $broken = New-ServiceTestArchive 'private-invalid-readiness' task-invalid-readiness @($candidateReady, $candidateStopped)
    $update = Start-ReleaseUpdate $broken
    try {
        if (-not $update.process.WaitForExit(90000) -or -not $update.errors.Wait(10000)) {
            throw 'The failed active private update did not settle.'
        }
        $failure = ($update.errors.GetAwaiter().GetResult() -replace '\s+', ' ')
        if ($update.process.ExitCode -ne 1 -or $failure -notmatch 'previous Windows Workbench task is running') {
            throw "The failed active private update did not report successful restoration. $failure"
        }
    } finally { Close-FixtureNode $update }
    Assert-ActiveRelease $Digest
    $started = Get-Content -LiteralPath $candidateReady -Raw
    $stopped = Get-Content -LiteralPath $candidateStopped -Raw
    if ($started -notmatch '^[1-9][0-9]*$' -or $started -ne $stopped -or $started -eq $latest.process) {
        throw 'The invalid candidate listener was not observed to start and cooperatively stop before restoration.'
    }
    $account.access = Start-PrivateService $account
    if ($account.access.process -in @($latest.process, [int]$started) -or
        (Get-ScheduledTask -TaskPath '\' -TaskName $account.task).State -ne 'Running' -or
        (Browse $account.access.authorization '/projects' 'GET' $account.access.url).status -ne 200 -or
        (Test-Path -LiteralPath (Join-Path $root installed/.workbench-installation/update.json))) {
        throw 'The failed active update did not restore the installed private listener.'
    }
    Write-Output 'Windows drained a listening replacement with invalid readiness and restored the previous Task Scheduler release.'

    $launching = Join-Path $project interrupted-user-launching
    $listening = Join-Path $project interrupted-user-listening
    $exited = Join-Path $project interrupted-user-exited
    $interrupted = New-ServiceTestArchive 'interrupted-user-task' task-interrupt @($launching, $listening, $exited)
    $receipt = Join-Path $root installed/.workbench-installation/update.json
    $update = Start-ReleaseUpdate $interrupted
    try {
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (-not (Test-Path -LiteralPath $receipt) -or -not (Test-Path -LiteralPath $launching)) {
            if ($update.process.HasExited -or $timer.Elapsed.TotalSeconds -ge 45) {
                throw 'The interruptible replacement never launched as a managed Windows task.'
            }
            Start-Sleep -Milliseconds 100
        }
        Assert-ActiveRelease $interrupted.digest
    } finally { Close-FixtureNode $update }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath $listening)) {
        if ($timer.Elapsed.TotalSeconds -ge 20) { throw 'The replacement did not listen while recovery was pending.' }
        Start-Sleep -Milliseconds 100
    }
    Workbench @('update', '--recover') | Out-Null
    Assert-ActiveRelease $Digest
    $candidatePid = Get-Content -LiteralPath $listening -Raw
    if ($candidatePid -ne (Get-Content -LiteralPath $exited -Raw) -or (Test-Path -LiteralPath $receipt)) {
        throw 'Recovery did not gracefully drain the interrupted replacement and remove its transition receipt.'
    }
    $account.access = Start-PrivateService $account
    if ((Browse $account.access.authorization '/projects' 'GET' $account.access.url).status -ne 200) {
        throw 'The recovered Windows user task did not serve requests from the restored release.'
    }
    Write-Output 'Windows recovered an interrupted user-task upgrade with the replacement already listening.'

    Stop-DesktopTask $account
    $account.privateAttempted = $true
    $account.access = Start-PrivateService $account
    $manual = $account.access
    $update = Start-ReleaseUpdate $replacement
    try {
        if (-not $update.process.WaitForExit(60000) -or -not $update.errors.Wait(10000)) {
            throw 'The update request while a manual private server was active did not settle.'
        }
        $failure = ($update.errors.GetAwaiter().GetResult() -replace '\s+', ' ')
        if ($update.process.ExitCode -ne 1 -or $failure -notmatch 'before switching installed releases') {
            throw 'The installed updater did not report the expected manual listener guard.'
        }
    } finally { Close-FixtureNode $update }
    Assert-ActiveRelease $Digest
    if ((Start-PrivateService $account).process -ne $manual.process -or
        (Browse $manual.authorization '/projects' 'GET' $manual.url).status -ne 200) {
        throw 'The deferred update disrupted the manually started private listener.'
    }
    Stop-PrivateService $account
    Write-Output 'Windows preserved the separate manual listener when the registered task was stopped.'

}

function Get-JobserverGeneration($Account) {
    $helper = Join-Path (Split-Path -Parent $launcher) '.workbench-installation/workbench-scm.exe'
    $probe = @'
const { execFileSync } = require('node:child_process');
const [helper, service] = process.argv.slice(1);
const reply = JSON.parse(execFileSync(helper, ['job-control', service, 'probe'], { encoding: 'utf8' }));
if (reply.state !== 'ready' || !/^[a-f0-9]{32}$/.test(reply.generation)) throw Error('Invalid jobserver discovery');
console.log(reply.generation);
'@
    (Invoke-AccountNode $Account @('-e', $probe, $helper, $service)).Trim()
}

function Assert-MachineAdmission {
    $generation = Get-JobserverGeneration $accounts[0]
    if ((Get-JobserverGeneration $accounts[1]) -ne $generation) {
        throw 'The ordinary accounts discovered different Windows jobserver instances.'
    }
    $marker = @'
const { existsSync, writeFileSync } = require('node:fs');
const [started, finish] = process.argv.slice(1);
writeFileSync(started, String(process.pid), { flag: 'wx' });
const timer = setInterval(() => { if (existsSync(finish)) clearInterval(timer); }, 25);
'@
    function Wait-JobMarker([string] $File, $Running) {
        $deadline = [Diagnostics.Stopwatch]::StartNew()
        while (-not (Test-Path -LiteralPath $File)) {
            if ($Running.process.HasExited) { Read-FixtureOutput $Running | Out-Null; throw 'The check exited before admission.' }
            if ($deadline.ElapsedMilliseconds -gt 45000) { throw 'The shared Windows jobserver did not admit the waiting check.' }
            Start-Sleep -Milliseconds 100
        }
    }
    $firstStarted = Join-Path ($accounts[0].project) machine-first-started
    $firstFinish = Join-Path ($accounts[0].project) machine-first-finish
    $secondStarted = Join-Path ($accounts[1].project) machine-second-started
    $secondFinish = Join-Path ($accounts[1].project) machine-second-finish
    $first = Start-FixtureNode @($launcher, 'admitted-check', $generation, ('a' * 64), '--', $nodeExe, '-e', $marker, $firstStarted, $firstFinish) $accounts[0]
    try {
        Wait-JobMarker $firstStarted $first
        $firstPid = [int](Get-Content -LiteralPath $firstStarted)
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $firstPid"
        if ((Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -ne $accounts[0].sid) {
            throw 'The first admitted command did not run under the requesting account.'
        }
        $second = Start-FixtureNode @($launcher, 'admitted-check', $generation, ('b' * 64), '--', $nodeExe, '-e', $marker, $secondStarted, $secondFinish) $accounts[1]
        try {
            # The second launcher must reach its named-job handshake before the first is interrupted.
            $deadline = [Diagnostics.Stopwatch]::StartNew()
            while (-not (Get-CimInstance Win32_Process -Filter "ParentProcessId = $($second.process.Id) AND Name = 'powershell.exe'")) {
                if ($second.process.HasExited) { Read-FixtureOutput $second | Out-Null; throw 'The second launcher exited before admission.' }
                if ($deadline.ElapsedMilliseconds -gt 20000) { throw 'The second launcher did not prepare an owned Windows job.' }
                Start-Sleep -Milliseconds 100
            }
            if (Test-Path -LiteralPath $secondStarted) { throw 'The shared jobserver exceeded its one-job cap.' }
            $first.process.Kill()
            if (-not $first.process.WaitForExit(10000)) { throw 'The interrupted check launcher did not exit.' }
            Wait-JobMarker $secondStarted $second
            if (Get-Process -Id $firstPid -ErrorAction SilentlyContinue) {
                throw 'A different account was admitted before the interrupted command drained.'
            }
            $secondPid = [int](Get-Content -LiteralPath $secondStarted)
            $process = Get-CimInstance Win32_Process -Filter "ProcessId = $secondPid"
            if ((Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid).Sid -ne $accounts[1].sid) {
                throw 'The second admitted command did not run under the requesting account.'
            }
            New-Item -Path $secondFinish -ItemType File | Out-Null
            Read-FixtureOutput $second | Out-Null
        } finally { Close-FixtureNode $second }
    } finally { Close-FixtureNode $first }
    Write-Output 'Windows verified cross-account job admission and reclaimed a command lease after abrupt launcher exit.'
}

function Assert-WorkerSharing([string] $Ninja) {
    $tools = Join-Path $root verified-tools
    New-Item -ItemType Directory -Path $tools | Out-Null
    $executable = Join-Path $tools ninja.exe
    Copy-Item -LiteralPath (Resolve-Path -LiteralPath $Ninja).ProviderPath -Destination $executable
    # Adjust tool lookup inside the ordinary-account process without inheriting the administrator's profile environment.
    $startup = Join-Path $tools worker-path.cjs
    Set-Content -LiteralPath $startup -Value @'
if (require('node:os').availableParallelism() < 2) throw Error('Worker qualification requires two logical CPUs');
process.env.PATH = __dirname + ';' + (process.env.PATH || '');
process.env.WORKBENCH_CPU_BUDGET = '2';
'@
    $daemonFile = Join-Path $configuration config.toml
    $settings = Get-Content -LiteralPath $daemonFile
    Set-Content -LiteralPath $daemonFile -Value ($settings -replace '^job_limit = 1$', 'job_limit = 2' `
        -replace '^worker_slots = 1$', 'worker_slots = 2')
    Restart-Service -Name $service
    Wait-Service 'Running'
    $generation = Get-JobserverGeneration $accounts[0]
    $worker = @'
const { existsSync, writeFileSync } = require('node:fs');
const name = process.argv[2];
const auth = /(?:^|\s)--jobserver-auth=(Global\\Workbench-Workers-[a-f0-9-]+)(?:\s|$)/.exec(process.env.MAKEFLAGS || '');
if (!auth) throw Error('Ninja did not receive its Windows worker semaphore');
writeFileSync(name, auth[1], { flag: 'wx' });
const timer = setInterval(() => { if (existsSync(name + '.finish')) clearInterval(timer); }, 25);
'@
    $manifest = @'
rule worker
  command = "@NODE@" worker.cjs $out
build first.started: worker
build second.started: worker
'@.Replace('@NODE@', $nodeExe)
    foreach ($account in $accounts) {
        Set-Content -LiteralPath (Join-Path $account.project worker.cjs) -Value $worker
        Set-Content -LiteralPath (Join-Path $account.project build.ninja) -Value $manifest
    }
    Add-Content -LiteralPath (Join-Path $accounts[0].project build.ninja) -Value 'build held.started: worker first.started second.started'
    Set-Content -LiteralPath (Join-Path $accounts[1].project build.ninja) -Value @'
rule worker
  command = "@NODE@" worker.cjs $out
build first.started: worker
build second.started: worker first.started
build third.started: worker first.started
'@.Replace('@NODE@', $nodeExe)
    function Wait-Worker([string] $Path, $Running, [int] $TimeoutMilliseconds = 45000) {
        $deadline = [Diagnostics.Stopwatch]::StartNew()
        while (-not (Test-Path -LiteralPath $Path)) {
            if ($Running.process.HasExited) { Read-FixtureOutput $Running | Out-Null; throw 'A Ninja worker did not start.' }
            if ($deadline.ElapsedMilliseconds -gt $TimeoutMilliseconds) {
                # Capture the launcher, supervisor and target before killing them. Command lines can contain credentials.
                $processes = @(Get-CimInstance Win32_Process -Property Name, ProcessId, ParentProcessId)
                $below = @($Running.process.Id)
                $tree = while ($below.Count) {
                    $children = @($processes | Where-Object { $_.ParentProcessId -in $below })
                    foreach ($child in $children) { "$($child.Name) [$($child.ProcessId), parent $($child.ParentProcessId)]" }
                    $processes = @($processes | Where-Object { $_.ParentProcessId -notin $below })
                    $below = @($children | ForEach-Object { $_.ProcessId })
                }
                if (-not $Running.process.HasExited) { $Running.process.Kill($true) }
                $null = $Running.process.WaitForExit(10000)
                throw "Timed out waiting for Ninja worker marker '$Path'. Launcher $($Running.process.Id), descendants: $($tree -join ', '). $(Read-FixtureDiagnostic $Running)"
            }
            Start-Sleep -Milliseconds 100
        }
    }
    $a = $accounts[0].project
    $b = $accounts[1].project
    $first = Start-FixtureNode @('-r', $startup, $launcher, 'admitted-check', $generation, ('a' * 64), '--workers', 'ninja', '--worker-limit', '2', '--', $executable) $accounts[0]
    try {
        Wait-Worker (Join-Path $a first.started) $first
        Wait-Worker (Join-Path $a second.started) $first
        Write-Output 'The first account started two Ninja workers with its jobserver semaphore.'
        $probe = @'
const { spawnSync } = require('node:child_process');
const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  'try { [Threading.Semaphore]::OpenExisting($env:WORKBENCH_TEST_SEMAPHORE).Dispose(); exit 1 } catch [UnauthorizedAccessException] { exit 0 }'],
  { env: { ...process.env, WORKBENCH_TEST_SEMAPHORE: process.argv[1] }, encoding: 'utf8' });
if (result.status !== 0) throw Error('A second account could open the semaphore or its access was unverified: ' + result.stderr);
'@
        Invoke-AccountNode $accounts[1] @('-e', $probe, (Get-Content -LiteralPath (Join-Path $a second.started))) | Out-Null
        $second = Start-FixtureNode @('-r', $startup, $launcher, 'admitted-check', $generation, ('b' * 64), '--workers', 'ninja', '--worker-limit', '2', '--', $executable) $accounts[1]
        try {
            $deadline = [Diagnostics.Stopwatch]::StartNew()
            while (-not (Get-CimInstance Win32_Process -Filter "ParentProcessId = $($second.process.Id) AND Name = 'powershell.exe'")) {
                if ($second.process.HasExited) { Read-FixtureOutput $second | Out-Null; throw 'The second Ninja command did not queue.' }
                if ($deadline.ElapsedMilliseconds -gt 20000) { throw 'The second Ninja command did not reach admission.' }
                Start-Sleep -Milliseconds 100
            }
            if ((Test-Path -LiteralPath (Join-Path $b first.started)) -or (Test-Path -LiteralPath (Join-Path $b second.started))) {
                throw 'The shared service admitted a third worker.'
            }
            foreach ($name in 'first', 'second') {
                New-Item -Path (Join-Path $a "$name.started.finish") -ItemType File | Out-Null
            }
            Wait-Worker (Join-Path $a held.started) $first
            Wait-Worker (Join-Path $b first.started) $second
            if ($first.process.HasExited) {
                throw 'Ninja commands did not share the two-slot pool.'
            }
            $semaphore = Get-Content -LiteralPath (Join-Path $b first.started)
            if ((Get-Content -LiteralPath (Join-Path $a second.started)) -eq $semaphore) {
                throw 'The service exposed the same semaphore to both accounts.'
            }
            $first.process.Kill()
            # Ninja checks for a new slot when one of its current subprocesses completes.
            Invoke-AccountNode $accounts[1] @('-e', @'
const { spawnSync } = require('node:child_process');
const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
  $semaphore = [Threading.Semaphore]::OpenExisting($env:WORKBENCH_TEST_SEMAPHORE);
  try {
    if (-not $semaphore.WaitOne(30000)) { exit 1 }
    $null = $semaphore.Release()
  } finally { $semaphore.Dispose() }
`], { env: { ...process.env, WORKBENCH_TEST_SEMAPHORE: process.argv[1] }, encoding: 'utf8' });
if (result.status !== 0) throw Error('The surviving job did not recover the slot: ' + result.stderr);
'@, $semaphore) | Out-Null
            New-Item -Path (Join-Path $b first.started.finish) -ItemType File | Out-Null
            Wait-Worker (Join-Path $b second.started) $second
            Wait-Worker (Join-Path $b third.started) $second
            foreach ($name in 'second', 'third') {
                New-Item -Path (Join-Path $b "$name.started.finish") -ItemType File | Out-Null
            }
            Read-FixtureOutput $second | Out-Null
        } finally { Close-FixtureNode $second }
    } finally { Close-FixtureNode $first }
    Write-Output 'Windows Ninja shared worker slots across accounts and recovered capacity after interruption.'

    Restart-Service -Name $service
    Wait-Service 'Running'
    $restarted = Get-JobserverGeneration $accounts[0]
    if ($restarted -eq $generation) { throw 'The restarted jobserver kept its previous generation.' }
    foreach ($name in 'first.started', 'second.started', 'held.started', 'first.started.finish', 'second.started.finish') {
        Remove-Item -LiteralPath (Join-Path $a $name)
    }
    Set-Content -LiteralPath (Join-Path $a workbench/config.toml) -Value @'
schema_version = 1

[markdown]
wrap_width = 100

[compatibility]
required = false

[checks]
pass_environment = ["PATH"]

[[check]]
name = "Native Ninja workers"
role = "test"
command = ["ninja"]
'@
    $pin = Get-Content -LiteralPath (Join-Path $root workbench/workbench-source.json) -Raw | ConvertFrom-Json
    $repository = ConvertTo-Json -InputObject $pin.repository -Compress
    $revision = ConvertTo-Json -InputObject $pin.revision -Compress
    Add-Content -LiteralPath (Join-Path $a workbench/config.toml) -Value "`n[tool]`nrepository = $repository`nrevision = $revision"
    $afterRestart = Start-FixtureNode @('-r', $startup, $launcher, 'check', $a, '--stage', 'commit', '--role', 'test', '--environment', 'native', '--plain', '--verbose', '--no-cache') $accounts[0]
    try {
        foreach ($name in 'first.started', 'second.started') {
            $marker = Join-Path $a $name
            Wait-Worker $marker $afterRestart 120000
            if ((Get-Content -LiteralPath $marker) -notlike "Global\Workbench-Workers-$restarted-*") {
                throw 'Ninja did not join the restarted jobserver.'
            }
        }
        foreach ($name in 'first.started.finish', 'second.started.finish', 'held.started.finish') {
            New-Item -Path (Join-Path $a $name) -ItemType File | Out-Null
        }
        Read-FixtureOutput $afterRestart | Out-Null
    } finally { Close-FixtureNode $afterRestart }
    Write-Output 'Windows Ninja acquired a new semaphore after the service restarted.'
}

try {
    New-Item -ItemType Directory -Path $root | Out-Null
    $created = $true
    Copy-Item -LiteralPath (Resolve-Path -LiteralPath $Node).ProviderPath -Destination $nodeExe
    Invoke-Checked 'Extract candidate installer' { & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf $Archive -C $root } | Out-Null
    Invoke-Checked 'Verified archive installation' {
        & $nodeExe $external install --archive $Archive --sha256 $Digest --directory (Split-Path -Parent $launcher)
    } | Out-Null
    Assert-ActiveRelease $Digest
    if ($DesktopTask) {
        Assert-DesktopTaskReleaseLifecycle
        return
    }
    $pinnedFixture = Join-Path $root service-pinned-fixture.mts
    if ($ResumeWorker) {
        $pinnedGit = (Get-Command git.exe).Source
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot service-pinned-fixture.mts) -Destination $pinnedFixture
    }
    Invoke-Checked 'Protect fixture ownership' { icacls.exe $root /setowner '*S-1-5-32-544' /T /Q } | Out-Null
    Invoke-Checked 'Protect fixture permissions' {
        icacls.exe $root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /Q
    } | Out-Null

    $group = Get-LocalGroup -SID ([Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'))
    foreach ($index in 1, 2) {
        $name = "wb$suffix$index"
        $password = ConvertTo-SecureString ('Aa1!' + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
        $user = New-LocalUser -Name $name -Password $password
        $project = Join-Path $root $user.SID.Value
        $marker = "Windows qualification project $index"
        $account = @{name = $name; sid = $user.SID.Value; password = $password; project = $project; marker = $marker}
        $accounts += $account
        if (-not (Get-LocalGroupMember -Group $group | Where-Object { $_.SID -eq $user.SID })) {
            Add-LocalGroupMember -Group $group -Member $user
        }
        New-Item -ItemType Directory -Path (Join-Path $project workbench) -Force | Out-Null
        $sid = $user.SID.Value
        Invoke-Checked 'Protect separate account project' {
            icacls.exe $project /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*${sid}:(OI)(CI)M" /Q
        } | Out-Null
        [IO.File]::WriteAllText((Join-Path $project workbench/projects.toml),
            "[[project]]`nid = `"qualification`"`nname = `"$marker`"`npath = `".`"`n")
        Invoke-Account $account @('project', 'add', $project) | Out-Null
    }
    if ($PrivateService) {
        Assert-PrivateServices
        return
    }
    Assert-PortOwnership $false
    Workbench @('install', '--service', 'system', '--port', [string]$port) | Out-Null
    $registered = $true
    Workbench @('install', '--service', 'system', '--port', [string]$port) | Out-Null
    if (-not $Replacement) {
        $startMode = (Get-Service -Name $service).StartType
        if ($startMode -ne [System.ServiceProcess.ServiceStartMode]::Automatic) {
            throw "The installed system service has startup mode $startMode. Expected Automatic."
        }
    }
    $configuration = Join-Path $root daemon-config
    New-Item -ItemType Directory -Path $configuration | Out-Null
    $daemonSettings = @('[daemon]', 'job_limit = 1', 'worker_slots = 1', 'memory_reserve_bytes = 0')
    if ($IdleWorkers) { $daemonSettings += 'worker_idle_seconds = 8' }
    Set-Content -LiteralPath (Join-Path $configuration config.toml) -Value $daemonSettings
    $environment = @{
        Path = "HKLM:\SYSTEM\CurrentControlSet\Services\$service"
        Name = 'Environment'
        PropertyType = 'MultiString'
        Value = @("WORKBENCH_CONFIG_HOME=$configuration")
    }
    New-ItemProperty @environment | Out-Null
    if ($Handoff) { Assert-ServiceHandoff }
    Assert-PortOwnership $true
    Start-Service -Name $service
    Wait-Service 'Running'
    Assert-PortOwnership $true
    if ((Browse $null '/projects').status -ne 401) { throw 'The protected origin accepted an anonymous browser.' }
    Assert-MachineAdmission
    if ($WorkerNinja) {
        Assert-WorkerSharing $WorkerNinja
        return
    }
    if ($ResumeWorker) {
        # Keep the admission test on the installed launcher before exercising project pins.
        foreach ($account in $accounts) {
            $profile = Get-CimInstance Win32_UserProfile -Filter "SID = '$($account.sid)'"
            if (-not $profile.LocalPath) { throw 'The fixture account did not obtain a Windows profile.' }
            $cache = Join-Path $profile.LocalPath 'AppData/Local/workbench/cache'
            $account.pinned = (Invoke-AccountNode $account @($pinnedFixture, 'prepare',
                (Join-Path $root workbench), $cache, $account.project, $Digest, $pinnedGit)).Trim()
        }
    }
    $signIns = @((Sign-In $accounts[0]), (Sign-In $accounts[1]))
    for ($index = 0; $index -lt 2; $index++) {
        $project = Browse $signIns[$index] '/projects'
        if ($project.status -ne 200 -or -not $project.body.Contains($accounts[$index].marker) -or
            $project.body.Contains($accounts[1 - $index].marker)) {
            throw 'A Windows browser session did not stay in its authenticated account.'
        }
    }
    if ($ResumeWorker) {
        Assert-PinnedProjects $signIns
        Assert-WorkerRestart $signIns
    }
    if ($IdleWorkers) { Assert-IdleWorkers $signIns }
    if ((Browse $signIns[1] '/sign-out' 'POST').status -ne 200 -or
        (Browse $signIns[1] '/projects').status -ne 401 -or (Browse $signIns[0] '/projects').status -ne 200) {
        throw 'Windows browser sign-out affected the wrong credential.'
    }
    if ($Recovery) { Assert-ReleaseRecovery }
    if ($Replacement) {
        $originalProcess = Service-ProcessId
        Workbench @('update', '--archive', $Replacement, '--sha256', $ReplacementDigest) | Out-Null
        Wait-Service 'Running'
        Assert-ActiveRelease $ReplacementDigest
        $replacementProcess = Service-ProcessId
        if (-not $replacementProcess -or $replacementProcess -eq $originalProcess) {
            throw 'The update did not restart the managed Workbench process.'
        }
        $replacementSignIn = Sign-In $accounts[0]
        $signIns += $replacementSignIn
        if ((Browse $replacementSignIn '/projects').status -ne 200) { throw 'The replacement did not serve projects.' }
        Workbench @('update', '--rollback') | Out-Null
        Wait-Service 'Running'
        Assert-ActiveRelease $Digest
        $rollbackProcess = Service-ProcessId
        if (-not $rollbackProcess -or $rollbackProcess -eq $replacementProcess) {
            throw 'Rollback did not restart the managed Workbench process.'
        }
        Write-Output "Windows verified installed update and rollback between archives $Digest and $ReplacementDigest."
    } else {
        Restart-Service -Name $service
        Wait-Service 'Running'
    }
    if ((Browse $signIns[0] '/projects').status -ne 401) {
        throw 'A Windows credential survived loss of the original account token.'
    }
    $fresh = Sign-In $accounts[0]
    if ((Browse $fresh '/projects').status -ne 200) { throw 'The restarted installed service did not accept fresh sign-in.' }
    Stop-Service -Name $service
    Wait-Service 'Stopped'
    Assert-CoordinatorDiagnostics ($signIns + $fresh)
    Assert-PortOwnership $true
    Workbench @('uninstall', '--service', 'system') | Out-Null
    $registered = $false
    Assert-PortOwnership $false
    if (-not (Test-Path -LiteralPath $launcher) -or -not (Test-Path -LiteralPath $accounts[0].project)) {
        throw 'Service removal deleted the installed command or account data.'
    }
    Write-Output 'Windows verified installed CLI sign-in, account isolation, restart, and owned service removal.'
} catch {
    Write-Host $_.ScriptStackTrace
    if ($registered) {
        try { Write-WorkerDiagnostics } catch { Write-Warning 'Service lifecycle diagnostics unavailable.' }
    }
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    throw
} finally {
    $client.Dispose()
    $cleanup = @()
    if ($desktopAccount) {
        try {
            if ($desktopAccount.privateAttempted) { Stop-PrivateService $desktopAccount }
            Stop-DesktopTask $desktopAccount
            Workbench @('uninstall', '--service', 'user') | Out-Null
            if (Get-ScheduledTask -TaskPath '\' -TaskName $desktopAccount.task -ErrorAction SilentlyContinue) {
                throw 'The interactive Workbench fixture registration survived owned removal.'
            }
        } catch { $cleanup += $_ }
    }
    if ($registered) {
        try {
            if ((Get-Service -Name $service).Status -ne 'Stopped') { Stop-Service -Name $service -NoWait }
            Wait-Service 'Stopped'
            if (Test-Path -LiteralPath (Join-Path $root installed/.workbench-installation/update.json)) {
                Workbench @('update', '--recover') | Out-Null
                Stop-Service -Name $service -NoWait
                Wait-Service 'Stopped'
            }
            Workbench @('uninstall', '--service', 'system') | Out-Null
            $registered = $false
        } catch { $cleanup += $_ }
    }
    foreach ($account in $accounts) {
        try {
            Stop-PrivateService $account
            if ($account.task) {
                Invoke-Account $account @('uninstall', '--service', 'user') | Out-Null
                if (Get-ScheduledTask -TaskPath '\' -TaskName $account.task -ErrorAction SilentlyContinue) {
                    throw 'The Workbench private logon task survived removal.'
                }
                if (-not (Test-Path -LiteralPath $account.launcher)) {
                    throw 'Removing the Workbench logon task deleted the installed launcher.'
                }
            }
            Remove-LocalUser -Name $account.name
            $profile = Get-CimInstance Win32_UserProfile -Filter "SID = '$($account.sid)'"
            if ($profile -and $profile.Loaded) { throw 'A fixture account profile remained loaded after shutdown.' }
            if ($profile) { Remove-CimInstance -InputObject $profile }
        } catch { $cleanup += $_ }
    }
    try {
        if ($created -and -not $registered) { Remove-Item -LiteralPath $root -Force -Recurse }
    } catch { $cleanup += $_ }
    foreach ($issue in $cleanup) { Write-Error -ErrorRecord $issue -ErrorAction Continue }
    if ($cleanup.Count) { throw 'Windows qualification cleanup was incomplete.' }
}
