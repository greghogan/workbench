{
  description = "Workbench Perl reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }: {
    packages = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system: {
      default = import ./package.nix { pkgs = nixpkgs.legacyPackages.${system}; };
    });
    devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        shell = dependencies: pkgs.mkShell {
          nativeBuildInputs = with pkgs; [ perl gnumake gnutar gzip git nodejs_24 ]
            ++ pkgs.lib.optionals dependencies [ (import ./check-inputs.nix { inherit pkgs; }) ];
          buildInputs = [ pkgs.zlib ];
        };
      in { default = shell true; toolchain = shell false; });
  };
}
