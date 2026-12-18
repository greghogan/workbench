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
        package = import ./package.nix { inherit pkgs; };
        shell = dependencies: pkgs.mkShell {
          inputsFrom = pkgs.lib.optional dependencies package;
          packages = with pkgs; [ zef nodejs_24 git gnugrep ]
            ++ pkgs.lib.optional (!dependencies) rakudo;
        };
      in { default = shell true; toolchain = shell false; });
  };
}
