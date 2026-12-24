{ pkgs }:
let
  inputs = import ./check-inputs.nix { inherit pkgs; };
  tools = [ pkgs.nim pkgs.nimble pkgs.nodejs_24 pkgs.gnutar pkgs.gzip ];
in pkgs.stdenv.mkDerivation {
  pname = "workbench-nim-reference";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [
      ./LICENSE ./workbench_count.nimble ./nimble.lock ./managed-extra-inputs.json ./src ./scripts
    ];
  };
  strictDeps = true;
  nativeBuildInputs = tools ++ [ inputs ];
  passthru = { inherit tools; };
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    export WORKBENCH_CHECK_INPUTS=${inputs}/share/workbench/check-inputs
    export WORKBENCH_CC="$(command -v "$CC")"
    export WORKBENCH_RELEASE_OUTPUT="$out"
    node scripts/managed-release.mjs
    mkdir -p "$out/share/licenses/workbench-nim-reference"
    mv "$out/bin/LICENSE" "$out/bin/jsony-LICENSE" "$out/share/licenses/workbench-nim-reference/"
    runHook postInstall
  '';
}
