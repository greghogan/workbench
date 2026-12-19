{ pkgs }:
let
  inputs = import ./check-inputs.nix { inherit pkgs; };
in pkgs.stdenvNoCC.mkDerivation {
  pname = "workbench-raku-reference";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./META6.json ./LICENSE ./bin/workbench-count ./lib/Workbench/Count.rakumod ./scripts/install-release.sh ];
  };
  nativeBuildInputs = [ pkgs.rakudo inputs ];
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    sh scripts/install-release.sh "$out" ${pkgs.runtimeShell} ${inputs}/share/workbench/check-inputs
    runHook postInstall
  '';
  meta.license = pkgs.lib.licenses.asl20;
}
