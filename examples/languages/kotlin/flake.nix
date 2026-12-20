{
  description = "Workbench Kotlin reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
        (system: f nixpkgs.legacyPackages.${system});
    in {
      packages = forAllSystems (pkgs: { default = import ./package.nix { inherit pkgs; }; });
      devShells = forAllSystems (pkgs:
        let
          shell = dependencies: pkgs.mkShell {
            packages = with pkgs; [ jdk25 maven nodejs_24 git ]
              ++ pkgs.lib.optionals dependencies [ (import ./check-inputs.nix { inherit pkgs; }) ];
            JAVA_HOME = pkgs.jdk25;
          };
        in { default = shell true; toolchain = shell false; });
    };
}
