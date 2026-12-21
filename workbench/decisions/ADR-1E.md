---
summary: Compatible Elixir and Erlang/OTP runtimes, frozen Hex inputs, and portable Mix checks.
---

# ADR-1E: Elixir

Use Mix for Elixir projects. Declare the language requirement in `mix.exs` and pin compatible Elixir and Erlang/OTP
releases independently for native development. Nix and Guix select the runtime pair through their pinned environments.
Build Linux OTP from the verified upstream source. Verify the upstream archives used on macOS and Windows before
installation.

Use `mix.lock` as the authority for exact Hex package versions and archive checksums. Verify the Hex registry and
package archives during preparation. Use a pinned Hex bootstrap and a verified Rebar3 when compiling Erlang
dependencies. Bind reusable preparation to the project’s Mix inputs, runtime pair, environment, and target. Keep
prepared source trees separate from compiled output.

Check Mix formatting, compilation with warnings treated as errors, and ExUnit, including doctests where present. Measure
executable application lines with OTP cover, including modules that tests never load. Run the advisory check against the
live registry separately from prepared checks. Verify the project's release command from a relocated package with its
intended runtime and declared system prerequisites.
