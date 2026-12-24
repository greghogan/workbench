{ pkgs }:
let
  haskellTools = [ pkgs.haskellPackages.ghc pkgs.cabal-install ];
  inputs = import ./check-inputs.nix { inherit pkgs; };
in pkgs.stdenv.mkDerivation {
  pname = "workbench-count";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [
      ./app ./src ./test ./workbench-count.cabal ./cabal.project ./cabal.project.freeze ./hackage-lock.json
      ./LICENSE ./SPLIT-LICENSE ./README.md
      ./scripts/managed-release.mts ./scripts/cabal-plan.mts ./scripts/hackage-lock.mts
    ];
  };
  nativeBuildInputs = haskellTools ++ [ pkgs.nodejs_24 ];
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    node scripts/managed-release.mts "$out" "${inputs}/share/workbench/check-inputs" \
      "${pkgs.haskellPackages.ghc}/bin/ghc" "${pkgs.cabal-install}/bin/cabal"
    runHook postInstall
  '';
  passthru = { inherit haskellTools; };
  meta = {
    description = "Count whitespace-delimited words";
    mainProgram = "workbench-count";
    license = pkgs.lib.licenses.asl20;
  };
}
