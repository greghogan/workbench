{
  description = "Workbench Nim reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
        (system: f nixpkgs.legacyPackages.${system});
      reference = pkgs: import ./package.nix { inherit pkgs; };
    in {
      packages = forAllSystems (pkgs: { default = reference pkgs; });
      devShells = forAllSystems (pkgs:
        let
          package = reference pkgs;
          checkTools = [ pkgs.git pkgs.coreutils ];
        in {
          default = pkgs.mkShell {
            inputsFrom = [ package ];
            packages = checkTools;
          };
          toolchain = pkgs.mkShell {
            packages = package.tools ++ checkTools;
          };
        });
    };
}
