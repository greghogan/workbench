{ pkgs }:
let
  beam = pkgs.beam.packages.erlang_28.overrideScope (_: previous: {
    elixir = previous.elixir_1_19;
  });
  inputs = (builtins.fromJSON (builtins.readFile ./managed-extra-inputs.json)).inputs;
  locked = pkg: version:
    let
      url = "https://repo.hex.pm/tarballs/${pkg}-${version}.tar";
      input = pkgs.lib.findFirst (entry: entry.url == url) (throw "Missing locked Hex input ${url}") inputs;
    in beam.fetchHex { inherit pkg version; sha256 = input.hash; };
in beam.mixRelease {
  pname = "workbench_count";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./mix.exs ./mix.lock ./lib ./scripts/coverage.exs ];
  };
  mixNixDeps = {
    jason = beam.buildMix {
      name = "jason";
      version = "1.4.5";
      src = locked "jason" "1.4.5";
    };
    telemetry = beam.buildRebar3 {
      name = "telemetry";
      version = "1.4.2";
      src = locked "telemetry" "1.4.2";
    };
  };
}
