{
  description = "Workbench Kotlin Multiplatform reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }: {
    devShells = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ] (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        extra = builtins.fromJSON (builtins.readFile ./managed-extra-inputs.json);
        asset = builtins.head (builtins.filter (entry: pkgs.lib.hasPrefix "gradle/" entry.destination) extra.inputs);
        ktlintAsset = builtins.head (builtins.filter (entry: entry.destination == "ktlint/ktlint.jar") extra.inputs);
        ktlintJar = pkgs.fetchurl { inherit (ktlintAsset) url hash; name = "ktlint.jar"; };
        ktlint = pkgs.writeShellScriptBin "ktlint" ''
          exec java --enable-native-access=ALL-UNNAMED -jar ${ktlintJar} "$@"
        '';
        gradle = pkgs.runCommand "workbench-gradle" { nativeBuildInputs = [ pkgs.unzip ]; } ''
          unzip -q ${pkgs.fetchurl { inherit (asset) url hash; }}
          mv gradle-* "$out"
        '';
        browser = pkgs.writeShellScriptBin "chrome-headless-shell" ''
          exec ${pkgs.chromium}/bin/chromium --headless "$@"
        '';
        shell = dependencies: pkgs.mkShell {
          packages = with pkgs; [ jdk25 nodejs_24 findutils git gradle browser ktlint ]
            ++ pkgs.lib.optionals dependencies [ (import ./check-inputs.nix { inherit pkgs; }) ];
          JAVA_HOME = pkgs.jdk25;
        };
      in { default = shell true; toolchain = shell false; });
  };
}
