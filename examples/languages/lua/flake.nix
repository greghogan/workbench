{
  description = "Workbench Lua reference";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { nixpkgs, ... }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ]
        (system: f nixpkgs.legacyPackages.${system});
    in {
      packages = forAllSystems (pkgs: { default = import ./package.nix { inherit pkgs; }; });
      devShells = forAllSystems (pkgs:
        let
          inputs = import ./check-inputs.nix { inherit pkgs; };
          tools = pkgs.runCommand "workbench-lua-tools" {
            nativeBuildInputs = with pkgs; [ gnutar gzip unzip ];
          } ''
            sh ${./scripts/install-dev-tools.sh} "$out" ${pkgs.lua5_4}/bin/lua ${pkgs.runtimeShell} \
              ${inputs}/share/workbench/check-inputs
          '';
          shell = dependencies: pkgs.mkShell {
            packages = with pkgs; [ lua5_4 git nodejs_24 findutils zip unzip gnutar gzip cmake ninja tools ]
              ++ pkgs.lib.optionals dependencies [ inputs ];
            WORKBENCH_LUA_RT_LIBDIR = "${pkgs.glibc}/lib";
          };
        in { default = shell true; toolchain = shell false; });
    };
}
