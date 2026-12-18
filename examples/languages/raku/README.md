# Raku example

This application counts values in a JSON array. It uses Raku 6.d and the locked JSON::Fast distribution.

```sh
workbench tools install --path examples/languages/raku
workbench prepare --path examples/languages/raku
workbench check --path examples/languages/raku
```

In a generated standalone project, omit `--path`. With a configured Nix or Guix environment, add `--environment nix` or
`--environment guix` to preparation and checks. The native tool pin lives in `.tool-versions`. Nix and Guix get Rakudo
and Zef from their respective pinned environments.

`META6.json` declares the distribution and dependencies. `raku.lock.json` pins the external closure, recording the
distribution's version, authority, API, source URL, SHA-256, and available publisher authentication. Change both files
when updating dependencies. Workbench verifies the PAUSE catalog for this example and installs the local archives using
Zef. The checks compile the entry point, run TAP tests, and run an installed copy from outside the source tree. For a
direct build outside Workbench, use Rakudo and Zef with `zef install .` and `workbench-count '[1,2,3]'` in the resulting
installation.

A Raku formatter, executable-line coverage gate, and ecosystem advisory scanner are currently unavailable in this
definition. Compiler diagnostics and TAP tests run across the supported environments.

## Run the example

In the reference checkout, run the snippet through Workbench's docs check. It uses the prepared dependency repository
and runs from the application directory.

```console
$ raku -Ilib bin/workbench-count '[1,2,3]'
3
```

## Managed release packages

The `raku-nix-closure` and `raku-guix-portable` profiles package the reference on Linux x64 and ARM64. Each recipe
stages the locked JSON::Fast archive and includes Rakudo and the installed command. Package verification runs outside
the source checkout and checks valid arrays and rejection of a non-array argument.
