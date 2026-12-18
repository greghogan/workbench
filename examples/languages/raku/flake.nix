{
  description = "Workbench Raku reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }: {
    packages = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system: {
      default = import ./package.nix { pkgs = nixpkgs.legacyPackages.${system}; };
    });
    devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        shell = dependencies: pkgs.mkShell {
          nativeBuildInputs = with pkgs; [ rakudo zef nodejs_24 git gnugrep ]
            ++ pkgs.lib.optionals dependencies [ (import ./check-inputs.nix { inherit pkgs; }) ];
        };
      in { default = shell true; toolchain = shell false; });
  };
}
