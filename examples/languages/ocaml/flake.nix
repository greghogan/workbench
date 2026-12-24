{
  description = "Workbench OCaml reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs =
    { nixpkgs, ... }:
    let
      forAllSystems =
        f:
        nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: { default = import ./package.nix { inherit pkgs; }; });
      devShells = forAllSystems (
        pkgs:
        let
          project = import ./package.nix { inherit pkgs; };
          ocaml = pkgs.ocaml-ng.ocamlPackages_4_14;
          shell =
            withDependencies:
            pkgs.mkShell {
              inputsFrom = pkgs.lib.optional withDependencies project;
              packages = [
                ocaml.ocaml
                ocaml.findlib
                ocaml.ocamlformat
                ocaml.bisect_ppx
                pkgs.dune_3
                pkgs.opam
                pkgs.nodejs_24
                pkgs.git
              ];
            };
        in
        {
          default = shell true;
          toolchain = shell false;
        }
      );
    };
}
