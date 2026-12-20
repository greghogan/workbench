{ pkgs }:
let
  inputs = import ./check-inputs.nix { inherit pkgs; };
in pkgs.stdenvNoCC.mkDerivation {
  pname = "workbench-kotlin-reference";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./pom.xml ./.mvn ./src ./scripts/install-release.sh ./LICENSE ];
  };
  nativeBuildInputs = [ pkgs.jdk25 pkgs.maven inputs ];
  JAVA_HOME = pkgs.jdk25;
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    sh scripts/install-release.sh "$out" ${pkgs.runtimeShell} ${inputs}/share/workbench/check-inputs
    runHook postInstall
  '';
  meta.license = pkgs.lib.licenses.asl20;
}
