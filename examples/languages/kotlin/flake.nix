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
          extra = builtins.fromJSON (builtins.readFile ./managed-extra-inputs.json);
          ktlintAsset = builtins.head (builtins.filter (entry: entry.destination == "ktlint/ktlint.jar") extra.inputs);
          ktlintJar = pkgs.fetchurl { inherit (ktlintAsset) url hash; name = "ktlint.jar"; };
          ktlint = pkgs.writeShellScriptBin "ktlint" ''
            exec java --enable-native-access=ALL-UNNAMED -jar ${ktlintJar} "$@"
          '';
          shell = dependencies: pkgs.mkShell {
            packages = with pkgs; [ jdk25 maven nodejs_24 git ktlint ]
              ++ pkgs.lib.optionals dependencies [ (import ./check-inputs.nix { inherit pkgs; }) ];
            JAVA_HOME = pkgs.jdk25;
          };
        in { default = shell true; toolchain = shell false; });
    };
}
