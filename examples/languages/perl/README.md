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
named in `cpan-archives.json` and `cpanfile.snapshot`. Change `cpanfile` and refresh both lock files together when
changing dependencies. Workbench installs the locked archive bytes in a cache keyed by Perl build and project inputs.
Linux x64 native CI also checks coverage with Devel::Cover.

To build independently, install Perl 5.36 or newer, JSON::XS 4.0 or newer, a C compiler, and Make. Run
`perl Makefile.PL FIRST_MAKEFILE=Makefile.perl` and `make -f Makefile.perl test` from the project directory. With
Strawberry Perl, use `gmake` in place of `make`.

Use the selected interpreter to check the distribution definition.

```console
$ perl -c Makefile.PL 2>&1
Makefile.PL syntax OK
```

Use the [language guide](../../../docs/languages.md#supported-languages-and-platforms) for the reference matrix.
