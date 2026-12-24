{ pkgs }:
let
  ocaml = pkgs.ocaml-ng.ocamlPackages_4_14;
in
ocaml.buildDunePackage {
  pname = "workbench_count";
  version = "0.1.0";
  outputs = [ "out" ];
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [
      ./LICENSE
      ./dune
      ./dune-project
      ./workbench_count.opam
      ./bin
      ./lib
      ./test
    ];
  };
  propagatedBuildInputs = [ ocaml.yojson ];
  doCheck = true;
  meta = {
    license = pkgs.lib.licenses.asl20;
    mainProgram = "workbench-count";
  };
}
