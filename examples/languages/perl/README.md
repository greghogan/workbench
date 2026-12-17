# Perl reference

The command `workbench-count` reads a JSON array argument and prints a JSON object containing its count. It uses
`JSON::XS` to exercise the compiler and native Perl module loader as well as the interpreter.

Use these commands from the reference repository.

```sh
workbench tools install --path examples/languages/perl
workbench prepare --path examples/languages/perl
workbench check --path examples/languages/perl
```

In an initialized Perl project these commands use `--path .`. Development setup verifies and installs the CPAN archives
named in `cpan-archives.json` and `cpanfile.snapshot`. Workbench keys the installation by the selected Perl build and
the project inputs. Linux x64 native CI also checks coverage with Devel::Cover.

## Native build and run

To build independently, install Perl 5.36 or newer, JSON::XS 4.0 or newer, a C compiler, and Make. Run
`perl Makefile.PL FIRST_MAKEFILE=Makefile.perl` and `make -f Makefile.perl test` from the project directory. With
Strawberry Perl, use `gmake` in place of `make`. Run `perl -Ilib bin/workbench-count '[1,2]'` to check the command.

## Starter checks

Keep Perl::Critic policy in `.perlcriticrc`. Native Linux x64 also runs the TAP tests with statement coverage
and measures modules under `lib/` and commands under `bin/`. Set the statement floor in `workbench/quality.json`.

## Refresh locked dependencies

Edit `cpanfile` and resolve the proposed versions with Carton in a separate working copy, using a local CPAN mirror
whose archives you have already verified against PAUSE's signed author catalogs. Review the resulting
`cpanfile.snapshot`, including transitive versions. In `cpan-archives.json`, record the SHA-256 from the corresponding
signed `CHECKSUMS` catalog for every snapshot archive and each bootstrap archive, and remove obsolete entries.

Review both lock files together, then run `workbench prepare` and `workbench check`. Workbench authenticates the
catalogs and checks the archived bytes again before building dependencies. If you prepare dependencies for Nix or
Guix, refresh the corresponding managed-input pins with the lock files.

## Release installation

`MANIFEST` lists the project files staged for installation. The release check builds an owned installation and
runs the installed command with the locked Perl dependencies. Use the `release-verify` role to check that same
installation again.

## Distribution metadata

Use the selected interpreter to check the distribution definition.

```console
$ perl -c Makefile.PL 2>&1
Makefile.PL syntax OK
```

Use the [language guide](../../../docs/languages.md#supported-languages-and-platforms) for the reference matrix.
