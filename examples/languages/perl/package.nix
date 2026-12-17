{ pkgs }:
let
  runtime = pkgs.perl.withPackages (packages: [ packages.JSONXS ]);
in pkgs.stdenvNoCC.mkDerivation {
  pname = "workbench-perl-reference";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./bin ./lib ./t ./LICENSE ];
  };
  nativeBuildInputs = [ runtime pkgs.makeWrapper ];
  dontConfigure = true;
  dontBuild = true;
  doCheck = true;
  checkPhase = ''
    runHook preCheck
    perl -Ilib t/count.t
    runHook postCheck
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p "$out/share/workbench-perl" "$out/bin"
    cp -r lib bin "$out/share/workbench-perl/"
    makeWrapper ${runtime}/bin/perl "$out/bin/workbench-count" \
      --add-flags "$out/share/workbench-perl/bin/workbench-count" \
      --prefix PERL5LIB : "$out/share/workbench-perl/lib"
    install -Dm644 LICENSE "$out/share/licenses/$pname/LICENSE"
    runHook postInstall
  '';
  meta.license = pkgs.lib.licenses.asl20;
}
