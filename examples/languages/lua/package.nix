{ pkgs }:
let inputs = import ./check-inputs.nix { inherit pkgs; };
in pkgs.stdenvNoCC.mkDerivation {
  pname = "workbench-lua-reference";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./src ./scripts/install-release.sh ./scripts/launch-release.lua ./LICENSE ];
  };
  nativeBuildInputs = [ pkgs.lua5_4 pkgs.unzip inputs ];
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    sh scripts/install-release.sh "$out" ${pkgs.runtimeShell} ${inputs}/share/workbench/check-inputs
    runHook postInstall
  '';
  meta.license = pkgs.lib.licenses.asl20;
}
