# Elixir reference

## Starter checks

The command counts whitespace-delimited words. Its checked-in Mix lock includes a
Mix dependency and an Erlang dependency built by Rebar3.

```sh
workbench tools install
workbench prepare
workbench check
```

With Elixir 1.19 and Erlang/OTP 28 already installed, use `mix deps.get
--check-locked` and `mix test` to run the tests directly. Workbench keeps its
prepared dependencies and compiled output in the configured project storage.

Use `workbench check --role format-write` to format source. The reference checks
enforce a 90% line coverage floor and write `coverage-summary.json`. The native
release bundles its OTP runtime. Use a compatible OS and architecture. On Linux,
use a distribution compatible with the build host's glibc, OpenSSL, and terminal
libraries. On Windows, the x64 release requires the Microsoft Visual C++ runtime.

The managed release is intended for local command execution. Use
`RELEASE_DISTRIBUTION=none RELEASE_COOKIE=workbench_reference bin/workbench_count eval
'WorkbenchCount.main("one two three")'` on a compatible release host.

To adopt an existing project, use `workbench init --adopt --language elixir`.
Pass `--root app` when the Mix project is below the repository root.
Select the bundled checks in `workbench/automation.toml` if they fit the project:

```toml
[[check_suite]]
language = "elixir"
path = "."
```

Use the same path in both commands. Copy or adapt the reference coverage tool
when selecting the bundled coverage check, and keep the threshold in `mix.exs`.
