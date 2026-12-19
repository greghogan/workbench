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

### Update a locked dependency

For example, to update JSON::Fast, select the desired release and change its version in `META6.json`. List the exact
distributions required by the updated project in `raku.lock.json`, including transitive build and test dependencies. For
each archive, record its distribution name, version, authority, API, HTTPS URL, and SHA-256. For a PAUSE release, set
`pause` to the archive path under `authors/id/`. For a publisher without authentication, record the source checked and
reason in `authentication_unavailable`. Use empty strings for absent authority or API.

Workbench accepts dependency specifications as strings, including `JSON::Fast:ver<0.17>:auth<cpan:TIMOTIMO>`, and
requires a single provider for each dependency. Platform-conditional and native-system dependency specifications require
separate support. Configure external tools in the project environment.

Run `workbench prepare` followed by `workbench check` with the updated lock. Preparation verifies the archive and
publisher evidence. When a project has a managed input declaration, regenerate it from the changed lock before preparing
Nix or Guix. In this repository, use `node scripts/managed-inputs.mjs` from the repository root, then check the example
under both managed environments.

A Raku formatter, executable-line coverage gate, and ecosystem advisory scanner are currently unavailable in this
definition. Compiler diagnostics and TAP tests run across the supported environments.

## Starter checks

The test role runs the TAP suite. The type check verifies syntax, and the build role verifies the installed command.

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
