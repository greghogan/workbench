$version = '2.5.24'
$bin = @("$env:ProgramFiles\GnuPG\bin", "${env:ProgramFiles(x86)}\GnuPG\bin") | Where-Object {
  (Test-Path "$_\gpgconf.exe") -and (Test-Path "$_\gpg.exe") -and (Test-Path "$_\gpg-agent.exe") -and
    ((& "$_\gpg.exe" --version | Select-Object -First 1) -eq "gpg (GnuPG) $version")
} | Select-Object -First 1
if (-not $bin) {
  $installer = Join-Path $env:RUNNER_TEMP 'gnupg-w32.exe'
  curl.exe --fail --location --proto '=https' --retry 2 --max-time 60 --output $installer "https://gnupg.org/ftp/gcrypt/binary/gnupg-w32-${version}_20260923.exe"
  if ($LASTEXITCODE -ne 0) { throw 'Could not download native GnuPG.' }
  if ((Get-FileHash $installer -Algorithm SHA256).Hash -ne 'EA6F9DEE2CCCD83287432625B8B399173805ADD81D27067FCAF019C0C4DA1AD8') {
    throw 'The native GnuPG installer differs from its pinned SHA-256.'
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $installer
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'g10 Code GmbH') {
    throw 'The native GnuPG publisher signature is invalid.'
  }
  $directory = Join-Path $env:RUNNER_TEMP 'workbench-gnupg'
  7z x -bd -y "-o$directory" $installer 'bin/*' 'share/*'
  if ($LASTEXITCODE -ne 0) { throw 'Could not extract the native GnuPG tools.' }
  $bin = Join-Path $directory 'bin'
}
if (-not (Test-Path "$bin\gpg-agent.exe")) { throw 'Native GnuPG agent is missing.' }
$bin >> $env:GITHUB_PATH
"WORKBENCH_CI_GNUPG_BIN=$bin" >> $env:GITHUB_ENV
