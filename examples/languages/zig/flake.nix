{
  description = "Workbench Zig reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
        (system: f nixpkgs.legacyPackages.${system});
      shell = pkgs: pkgs.mkShell {
        packages = [ pkgs.zig_0_17 pkgs.nodejs_24 pkgs.coreutils pkgs.git pkgs.gnutar pkgs.gzip ];
      };
    in {
      packages = forAllSystems (pkgs: { default = import ./package.nix { inherit pkgs; }; });
      devShells = forAllSystems (pkgs: { default = shell pkgs; toolchain = shell pkgs; });
    };
}
