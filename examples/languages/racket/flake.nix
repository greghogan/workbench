{
  description = "Workbench Racket reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
        (system: f nixpkgs.legacyPackages.${system});
    in {
      packages = forAllSystems (pkgs: {
        default = import ./package.nix { inherit pkgs; };
      });
      devShells = forAllSystems (pkgs:
        let
          package = import ./package.nix { inherit pkgs; };
          inputs = import ./check-inputs.nix { inherit pkgs; };
          shell = dependencies: pkgs.mkShell {
            inputsFrom = [ package ];
            packages = with pkgs; [ nodejs_24 git coreutils gnutar gzip ]
              ++ pkgs.lib.optional dependencies inputs;
          };
        in { default = shell true; toolchain = shell false; });
    };
}
