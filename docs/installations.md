# Install the Workbench command

Workbench's executable and adopted record collections have independent pins. Node.js 18.20.8 or newer can start the
launcher; the full CLI requires Node.js 22.23.3 or newer. Use the thin npm launcher or a release archive for your host.
JavaScript runtime libraries are bundled; pnpm, TypeScript, and build dependencies are not consumer prerequisites.

An installed Node satisfying the CLI requirement runs directly without acquisition or a Workbench artifact receipt. On
an older native Node satisfying the launcher minimum, Workbench hands off to its verified pinned runtime before loading
the CLI. It reuses a cached SDK or acquires one through the authenticated installer; first acquisition requires
connectivity and GnuPG to verify the selected Node release's signed checksum catalog. POSIX extraction also requires
`tar` and XZ utilities. This does not change the system Node installation or shell defaults. The bootstrap bundle uses
Brotli so older Node can load it independently of the application's selected compression.

Nix, Guix, prepared, and explicit Node compatibility environments retain their selected interpreter, which must satisfy
the full CLI minimum. A runtime below the launcher minimum fails before command loading or acquisition.

Project shells and check commands continue to select their own configured toolchains independently of the CLI's runtime.
Development pins govern those environments; a capable installed interpreter can run ordinary Workbench commands
directly.

Source and tests live in `app/src/` and `app/test/`; reference applications live in `examples/`. Workbench resolves
reference material from its distribution and immutable source identity, independently of the consuming project.
`workbench language` reports reference example locations, and `workbench language init` copies selected starters. Source
and test files are readable without development dependencies; running Workbench's own test suite requires its
development toolchain.

Container operations acquire the Dev Container CLI from its separate committed bootstrap manifest and npm lock under
`scripts/container-tools/`. They do not install Workbench's development dependencies.

## First installation

A manual Git clone is optional. Install Node.js and npm first, using the
[Node.js downloads](https://nodejs.org/en/download) for Windows or macOS, or your selected Linux package manager or Node
distribution. Use a version satisfying the full CLI requirement above to run directly. Verify `node --version` and
`npm --version` (`npm.cmd --version` in Windows PowerShell). Workbench does not require pnpm, a TypeScript compiler, or
its development dependencies.

Install a verified release archive or the Workbench npm launcher. The launcher selects the project's exact Git revision
and stores signed releases in the configurable Workbench cache. The default release serves commands outside pinned
projects and provides the application for starting and managing the service.

## Install a release package

Install a supported Node.js runtime and npm. Download the npm tarball for your OS and CPU architecture and its adjacent
`.sig` file. For example, use `linux-x64` for an x86-64 Linux machine, `linux-arm64` for ARM Linux, `macos-arm64` for
Apple silicon, or `windows-x64` for x64 Windows. Provision the authenticated publisher certificate and full release
subkey fingerprint from a trusted source. Import the public certificate into your local GnuPG keyring and verify the
archive before installing:

```sh
gpg --import publisher.asc
gpg --status-fd 1 --verify workbench-VERSION-linux-x64.tar.gz.sig workbench-VERSION-linux-x64.tar.gz
```

Verify that GnuPG succeeds and reports the expected signing subkey and primary certificate fingerprints. Install the
verified local archive:

```sh
npm install --global --ignore-scripts ./workbench-VERSION-linux-x64.tar.gz
workbench --help
```

In Windows PowerShell use `npm.cmd install --global --ignore-scripts .\workbench-VERSION-windows-x64.tar.gz`, then
`workbench.cmd --help`. Ensure npm's executable directory is on `PATH`: the configured prefix on Windows, or its `bin`
subdirectory on Linux and macOS. `npm config get prefix` reports that prefix. npm's `--global` means installation
outside the current project; whether its prefix belongs to the user or the system depends on the Node/npm installation.
See [npm's directory conventions](https://docs.npmjs.com/cli/v11/configuring-npm/folders/).

npm creates the command in its configured installation prefix. A matching project pin runs directly from this package;
other pinned revisions use the Workbench-managed installation cache. The archive contains prebuilt JavaScript and the
service support for its platform. Installation requires no native compiler.

The archive also retains the original source `package.json` as `workbench-source-manifest.json` for installation
verification. Its bytes are covered by the archive checksum; the active package manifest omits development dependencies
and lifecycle scripts. The retained source manifest is evidence, not an installation instruction.

For direct use, extract the archive and run `node workbench/bin/workbench.mjs`. On Linux and macOS, adding the extracted
`workbench/bin` directory to `PATH` also exposes the `workbench` command. Keep the extracted distribution together so
its runtime and reference assets remain available.

For an archive-managed installation, calculate the SHA-256 digest of the same archive whose signature you verified. Use
`sha256sum FILE` on Linux, `shasum -a 256 FILE` on macOS, or
`(Get-FileHash FILE -Algorithm SHA256).Hash.ToLowerInvariant()` in PowerShell. Supply that digest to the extracted
launcher:

```sh
node workbench/bin/workbench.mjs install --archive ./workbench-VERSION-linux-x64.tar.gz --sha256 SHA256
```

The installer checks those bytes again and starts the packaged CLI before publishing the launcher. The launcher and a
native service registered through it select the same installed release. This installation keeps the application release
independent of project collection pins. To set up a shared installation, run the installer as an administrator and set
`--directory` to a protected executable directory accessible to users.

## Update or roll back an archive-managed release

Verify the new archive’s detached signature and calculate its digest as above. Then run the installed command:

```sh
workbench update --archive ./workbench-VERSION-linux-x64.tar.gz --sha256 SHA256
workbench update --rollback
```

For a shared installation, use its installed launcher with administrator access. An active systemd, launchd, or Windows
service drains its work and restarts using the selected version. Workbench waits for the replacement to listen and
restores the previous version if startup fails. A shared LaunchDaemon keeps its socket registration loaded during the
switch. Stop manual servers before updating. The installed launcher stays in the same location and project collections
update separately.

If the update process stopped during the switch, run `workbench update --recover` using the same installed command and
account. The launcher uses the previous verified release for recovery. Workbench restores that selection and restarts
the service if it was running before the update.

When rollback is no longer needed, use the installed launcher to remove verified inactive releases and discard the
rollback selection. Run the command as the installation owner (with administrator access for a shared installation).

```sh
workbench uninstall --unused-releases
```

The active release and service remain available. Rerun the command to finish interrupted cleanup.

Repair a missing or damaged launcher from a separately extracted copy of the verified archive.

```sh
node workbench/bin/workbench.mjs install --repair --directory /path/to/bin \
  --archive ./workbench-VERSION-linux-x64.tar.gz --sha256 SHA256
```

Use the active archive, or the previous archive during an interrupted update. The installer restores a missing launcher
or replaces a damaged launcher that still has its Workbench header. It saves a copy of the damaged file in the
installation's `repair` directory and preserves unrelated executables. Repair keeps the release selection intact. After
repairing the launcher for an interrupted update, use `workbench update --recover`.

## Install a user launcher

Build the thin npm archive from a clean Workbench checkout with
`node scripts/package-workbench.mjs --launcher workbench-launcher.tgz`. Install it with
`npm install --global --ignore-scripts ./workbench-launcher.tgz`. From a full Workbench release or development checkout,
`workbench install --user --repository https://HOST/TEAM/workbench.git --revision FULL_COMMIT` also creates a launcher
with a default pin. The executable directory may need to be added to PATH.

The default location for `workbench install --user` is `~/.local/bin/workbench` on Linux and macOS, or
`%LOCALAPPDATA%/workbench/bin/workbench.cmd` on Windows. Use `--directory PATH` to choose another location. The command
preserves unrelated executables and reports when the selected directory is absent from PATH.

User installation writes completion for the detected shell. To install it separately, run
`workbench completion install bash` (or `zsh`, `fish`, or `powershell`). Completions query the active executable.

## Administrator installation

For a shared command, install the verified release archive into a system-owned npm prefix. Use an npm executable
available to the administrator account. On Linux or macOS, a conventional prefix is `/usr/local`:

```sh
sudo npm install --global --ignore-scripts --prefix /usr/local /absolute/path/workbench.tar.gz
```

This places the command in `/usr/local/bin`. On Windows, open PowerShell as Administrator and select a shared prefix:

```powershell
npm.cmd install --global --ignore-scripts --prefix "$env:ProgramFiles\workbench" C:\Downloads\workbench.tar.gz
```

The Windows command is placed directly in that prefix. Replace the archive paths with the verified local download.
Arrange a supported Node.js runtime and the appropriate command directory on `PATH` for the intended users. Windows
machine `Path` changes require an administrator; user `Path` changes apply only to that account. The installer does not
change `PATH` automatically.

Use an ordinary account for subsequent project initialization, acquisition, configuration, and checks. Install shell
completion from that account with `workbench completion install SHELL`. For a single account with a user-managed Node
installation, the user installation above avoids maintaining a separate administrator environment.

## Register the Linux service

On a systemd host, register the service from the installed release. A user service runs under the account's own systemd
manager and uses the same private sign-in as a foreground server.

    workbench install --service user
    systemctl --user enable --now workbench.service

A shared system service uses the system-owned release and a protected loopback port. Run registration and startup with
administrator privileges.

    sudo /usr/local/bin/workbench install --service system
    sudo systemctl enable --now workbench.service

Registration reports the protected Node.js executable written to the unit. If Node.js is installed in a site-specific
location, pass its absolute executable path with `--service-node PATH`. A shared service requires a supported
administrator-owned runtime that ordinary accounts can execute, and `setpriv` from util-linux. Shared service workers
run with the account's primary and supplementary groups.

The starting ports are 8080 for a user service and 80 for a system service. Use `--port PORT` at registration to choose
a different port. A system port must be protected against ordinary user binds. Running `workbench serve` from an
ordinary account prints the active service's URL, your OS username, and the generated password to enter in the browser.
Opening `localhost` on the same port redirects to the printed URL.

Use `systemctl status workbench.service` and `journalctl -u workbench.service` to inspect the system service. For the
user service, add `--user` to both commands.

Remove the registration from the manager that owns it.

    workbench uninstall --service user
    sudo /usr/local/bin/workbench uninstall --service system

Each command drains and removes the selected Workbench-owned service. The other manager's registration, the installed
release, and its data remain available. Use systemd drop-ins for local overrides. Workbench preserves an edited base
definition.

Native qualification uses the candidate's `workbench-artifacts` directory and temporary OS accounts. The system check
uses two accounts to verify isolation and shared admission. Run it on a disposable Linux runner with systemd,
administrative access, and Bubblewrap with working user and network namespaces.

    bash scripts/check-linux-service.sh user /path/to/workbench-artifacts
    bash scripts/check-linux-service.sh system /path/to/workbench-artifacts

## Register the macOS user service

From a graphical login session, use the installed, verified command to register a LaunchAgent for your account.

    workbench install --service user
    launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/org.workbench.app.plist"

The LaunchAgent runs at graphical login. Run `workbench serve` to obtain the active listener's URL and sign-in. Each
restart invalidates the previous password. Inspect its status with `launchctl print "gui/$(id -u)/org.workbench.app"`.
Remove the registration with `workbench uninstall --service user`. Removal drains the listener and preserves application
files and user data.

To register a shared LaunchDaemon, use the archive-managed system installation with an administrator-owned Node.js
runtime. Select the installed Xcode or Command Line Tools with `xcode-select` so account workers can run Git without an
interactive setup prompt. The release archive includes the macOS launcher.

    sudo /usr/local/bin/workbench install --service system
    sudo launchctl bootstrap system /Library/LaunchDaemons/org.workbench.app.plist

Launchd owns the fixed loopback port while the registration is loaded. Choose it with `--port PORT` during registration.
Run `workbench serve` from each account for its URL, username, and password. The daemon's next process requires a new
sign-in. Use `sudo launchctl print system/org.workbench.app` to inspect the registration. Use
`sudo /usr/local/bin/workbench uninstall --service system` to remove it and preserve the installation and account data.

## Register the Windows service

Install a verified archive containing the native Windows service helper. A user registration uses Windows Task Scheduler
and starts under your account when you sign in. Use the installed command from that account.

```powershell
workbench install --service user
```

Run the start command printed by Workbench to start the registered task during the current Windows session. Run
`workbench serve` to get the listener URL and sign-in credentials. Use the same command with `--daemon` to start a
private background server without registering a logon task. A private server requires fresh browser sign-in after a
restart. An update of an active logon task drains the registered server and starts the selected release in the signed-in
Windows session.

For a shared installation, run registration and startup from an administrator PowerShell using the installed release in
a protected directory and a port Windows permits Workbench to reserve.

```powershell
workbench install --service system
Start-Service WorkbenchApplication
```

The shared service starts with Windows. An ordinary account runs `workbench serve` to sign in and open its own projects.
After a service restart, run it again for a fresh password. View registered user task status in Task Scheduler and
shared service status with `Get-Service WorkbenchApplication`. When private listeners are active, the shared service
waits before opening its browser port. Stop the private listeners to finish startup. `Stop-Service WorkbenchApplication`
cancels the wait and leaves the private listeners running.

Stop the user task in Task Scheduler before removing it with `workbench uninstall --service user`. Use an administrator
PowerShell to remove the shared service with `workbench uninstall --service system`. The installed release and its data
remain available.

### Extended service checks

Build the candidate release first. Set `WORKBENCH_EXTENDED_ARTIFACTS` to its absolute `workbench-artifacts` directory,
or place it in the default `dist/workbench-artifacts` directory. The runner verifies the archive against its
`SHA256SUMS` file. To test native service installation, restart, and removal on a disposable Linux, macOS, or Windows
host, run the following with the permissions the installed service needs.

```sh
WORKBENCH_EXTENDED_DISPOSABLE_HOST=1 workbench check --extended --role installed-services
```

The macOS shared-service check requires GNU Make 4.4 or newer on `PATH` as `gmake`. On Windows, install the pinned Ninja
before running the native service checks.

```powershell
workbench tools install --path examples/languages/c --tool ninja
```

Test automatic Windows startup from a Linux x64 host with access to KVM, QEMU, and `virt-customize` with its Windows
first-boot helper. Prepare a powered-down Windows Server 2025 Desktop Experience guest in a standalone qcow2 image that
boots with Q35. Retain a SHA-256 for that image and for the pinned, verified Windows x64 `node.exe`. Point
`WORKBENCH_WINDOWS_STARTUP_INPUTS` to an absolute JSON file with both inputs.

Use a base that `virt-inspector --format=qcow2 -a IMAGE` recognizes as Windows. If the host's NTFS reader cannot read
Compact OS files, run `compact.exe /CompactOS:never` inside the disposable Windows guest as administrator. Shut it down
before recording the new image checksum.
[Microsoft Compact OS documentation](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/compact)

```json
{
  "image": { "path": "/path/to/windows-server.qcow2", "sha256": "IMAGE_SHA256" },
  "node": { "path": "/path/to/node.exe", "sha256": "NODE_SHA256" }
}
```

For a UEFI image, add a `firmware` object with `code` and `variables` inputs in the same path-and-digest form. Use a
matching x64 OVMF pair. The runner gives the guest a private writable copy of the variables file. Omit `firmware` for a
BIOS image. If the VM tools are outside Workbench's native PATH, set `tools` to the absolute directory containing
`qemu-img`, `qemu-system-x86_64`, and `virt-customize`.

```sh
WORKBENCH_WINDOWS_STARTUP_INPUTS=/path/to/windows-inputs.json workbench check --extended --role windows-startup
```

Keep the verified base image unchanged while the check is running. The runner injects the candidate and verifier into a
fresh copy-on-write overlay, then boots without networking. The verifier checks SCM startup before desktop sign-in and
Task Scheduler startup in a fresh ordinary user's desktop. Workbench reports both results and discards the writable
overlay after shutdown or cancellation. If the runner is forcibly terminated, its next run can reclaim the overlay once
its owner and guest processes have exited. The ordinary Windows CI job continues to exercise installation, restart,
update, rollback, and removal.

## Select a project revision

```toml
[tool]
repository = "https://HOST/TEAM/workbench.git"
revision = "FULL_IMMUTABLE_GIT_COMMIT"
```

Use an actual full Git commit, not a branch or moving tag. From the project or a nested directory, run:

```sh
workbench validate
workbench record add task "First project task"
```

For published archives, configure the trusted publisher in `publishers.toml` in the Workbench user configuration
directory. Use the repository's normalized HTTPS URL as the key for GitHub and GitLab repositories. Configure the
certificate and its independently verified primary, release, and toolchain subkey fingerprints.

```toml
[publishers."https://github.com/owner/workbench"]
certificate = "publisher.asc"
primary = "CERTIFICATE_FINGERPRINT"
release = "RELEASE_SUBKEY_FINGERPRINT"
toolchain = "TOOLCHAIN_SUBKEY_FINGERPRINT"
```

The launcher can find a signed release in the configured public GitHub or GitLab repository. It verifies the downloaded bytes,
embedded source identity, and host platform before installing. To import locally, place the archive and its `.sig`
sidecar together and run `workbench install --pin --archive FILE` from the pinned checkout. If the revision has no
published archive, run `workbench install --pin --build`. This explicitly permits execution of that source's build
scripts. Workbench reads `.node-version` from the fetched revision. If the installer is running another Node version,
it reuses the verified SDK in the user cache or downloads and verifies it. Only setup and packaging use the build SDK.
The consuming project's Node selection and your shell defaults stay independent. On macOS, source builds also use
the Xcode command line tools to compile, inspect, and sign a universal service helper. An installed pin can run offline
with its required Node runtime available.
Pass `--revision FULL_COMMIT` to import or build a different revision from the same repository before updating the
project pin.

## Inspect the selected executable

If a shell finds an older installation first, it can reject settings understood by a newer installation. Use
`type -a workbench` in Bash or `Get-Command workbench -All` in PowerShell to see the launchers on your path. Run the
following from the project directory to include its revision selection.

```sh
workbench executable
workbench executable --json
workbench executable --selection
```

Use `--selection` to inspect the launcher, the project pin, and the selected executable before any acquisition. It
reports whether the executable is already available locally or must be acquired. The launcher prints the revision before
acquiring a signed release.

Plain inspection reports the Workbench copy actually running after project/default revision selection. JSON output has
`version: 1`, `repository`, `revision`, `directory`, and `node` fields. `node.executable` and `node.version` identify
the actual runtime. Repository and revision are `null` when a development copy has no recorded immutable source; they
are never inferred from a nearby checkout. Inspection requires no project initialization and acquires no additional
tools once the selected executable and runtime are available.

### Switch only the executable

To use a service fix while a project has edits in progress, install the exact archive and its adjacent signature in
the account that owns the project. Use a release from the repository already configured for that project.

```sh
workbench install --pin --revision FULL_COMMIT --archive FILE
workbench update FULL_COMMIT --pin-only
workbench executable --selection --json
workbench project status
git diff -- workbench/config.toml
```

The switch requires a verified local installation. It changes only `tool.revision` in tracked files and refreshes
managed personal skill links. It preserves hooks, collection pins, and the index. Reopen the project from the project
list to use the new executable. Save a draft before switching. A form sent to the previous executable is rejected and
must be opened again.

For a system rollout, install the pin for each affected account first. Use the system launcher's
`update --archive FILE --sha256 SHA256` with the authenticated digest, then check the active service and open a
project still on its old pin. Compare the running and selected revisions with the collection revisions before switching
individual projects. Roll back a project by selecting its previous installed pin. Service rollback is independent.

## Update a project pin

Preview the change with `workbench update FULL_COMMIT --plan`. Resolve incompatible task fields at the reported
working, staged, and outgoing versions. For example, remove `review_records` from a task and cite relevant decisions in
the review summary. Deliver new decisions with their task to group the confirmations. Workbench can compare the new
task against a parent containing the old links. The staged version must use the current schema, and publication still
requires the configured reviews.

From a clean, committed project checkout, run the installed Workbench command:

```sh
workbench update FULL_COMMIT
git diff
```

If your `workbench` command is archive-managed, use
`node /path/to/extracted/workbench/bin/workbench.mjs update FULL_COMMIT` from the same checkout. Both forms validate the
new revision in isolation and leave the project changes unstaged for review. Project collection updates use
`workbench collection update`. To change the release shared by the CLI and its service, follow
[archive update and rollback](#update-or-roll-back-an-archive-managed-release).

The installed release handles `update` even when the project selects an older executable. When the requested target
matches that installed release's recorded source identity, preparation and synchronization reuse it without another npm
acquisition. Other target revisions are acquired by their exact pin.

## Shell completion

`workbench completion install bash` installs completion; zsh, fish, and PowerShell are also supported. Completion and
launcher installation are separate explicit operations. Workbench's own source checkout continues to use
`node bin/workbench.mjs` while developing.

### Rehearse an update across projects

Use `workbench executable --selection --json` and `workbench project status` to compare the running executable,
the project selection and the collection references. Service activation changes the hub independently of these pins.
First open projects still on the prior revision. In a disposable consumer, run `workbench update COMMIT --plan --diff`
before applying the update. Reload any open document after switching. Confirm that a second project on the previous
release can still open its assets. Verify the consuming checks before separately reconciling any collection changes.

For release qualification, set `WORKBENCH_TEST_PRIOR_PACKAGE` to an independently verified extracted previous
Workbench package when running the pinned-project server tests. The fixture copies that package into isolated storage
and runs its project worker alongside the candidate without changing the system installation.
