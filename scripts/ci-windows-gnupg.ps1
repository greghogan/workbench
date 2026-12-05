$ErrorActionPreference = 'Stop'
$pin = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'ci-windows-gnupg.json') | ConvertFrom-Json
$version = $pin.version
$executables = 'gpg.exe', 'gpgconf.exe', 'gpg-agent.exe'
$bin = @("$env:ProgramFiles\GnuPG\bin", "${env:ProgramFiles(x86)}\GnuPG\bin") | Where-Object {
  $directory = $_
  -not ($executables | Where-Object { -not (Test-Path (Join-Path $directory $_) -PathType Leaf) }) -and
    ((& "$_\gpg.exe" --version | Select-Object -First 1) -eq "gpg (GnuPG) $version")
} | Select-Object -First 1
if (-not $bin) {
  $installer = Join-Path $env:RUNNER_TEMP 'gnupg-w32.exe'
  curl.exe --fail --location --proto '=https' --retry 2 --max-time 60 --output $installer $pin.url
  if ($LASTEXITCODE -ne 0) { throw 'Could not download native GnuPG.' }
  if ((Get-FileHash $installer -Algorithm SHA256).Hash -ne $pin.sha256) {
    throw 'The native GnuPG installer differs from its pinned SHA-256.'
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $installer
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne $pin.publisher) {
    throw 'The native GnuPG publisher signature is invalid.'
  }
  $directory = Join-Path $env:RUNNER_TEMP 'workbench-gnupg'
  7z x -bd -y "-o$directory" $installer 'bin/*' 'share/*'
  if ($LASTEXITCODE -ne 0) { throw 'Could not extract the native GnuPG tools.' }
  $bin = Join-Path $directory 'bin'
}
foreach ($executable in $executables) {
  if (-not (Test-Path (Join-Path $bin $executable) -PathType Leaf)) { throw "Native GnuPG is missing $executable." }
}
$bin >> $env:GITHUB_PATH
"WORKBENCH_CI_GNUPG_BIN=$bin" >> $env:GITHUB_ENV
