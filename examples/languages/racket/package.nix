{ pkgs }:
let
  lock = (builtins.fromJSON (builtins.readFile ./racket.lock.json)).packages;
  archive = name:
    let entry = pkgs.lib.findFirst (item: item.name == name)
      (throw "Missing locked Racket package ${name}") lock;
    in pkgs.fetchurl {
      inherit (entry) url sha256;
      name = "${name}.${if entry.format == "zip" then "zip" else "tar.gz"}";
    };
in pkgs.stdenvNoCC.mkDerivation {
  pname = "workbench-racket-reference";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [
      ./bin/workbench-count.rkt
      ./lib/count.rkt
      ./scripts/managed-release.sh
    ];
  };

  nativeBuildInputs = [ pkgs.racket-minimal pkgs.gnutar pkgs.gzip ];
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    sh scripts/managed-release.sh "$out" \
      ${archive "threading-lib"} ${archive "compiler-lib"} \
      ${archive "scheme-lib"} ${archive "zo-lib"}
    runHook postInstall
  '';
}
