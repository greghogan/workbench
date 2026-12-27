{ pkgs }:
pkgs.stdenvNoCC.mkDerivation {
  pname = "workbench-count";
  version = "0.1.0";
  src = pkgs.lib.fileset.toSource {
    root = ./.;
    fileset = pkgs.lib.fileset.unions [ ./src ./build.zig ./build.zig.zon ./LICENSE ];
  };
  nativeBuildInputs = [ pkgs.zig_0_17 ];
  strictDeps = true;
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild
    export ZIG_GLOBAL_CACHE_DIR="$TMPDIR/zig-global"
    mkdir -p "$TMPDIR/packages"
    zig build test --system "$TMPDIR/packages" -j"$NIX_BUILD_CORES"
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    zig build --system "$TMPDIR/packages" -j"$NIX_BUILD_CORES" -Doptimize=ReleaseSafe --prefix "$out"
    install -Dm644 LICENSE "$out/share/licenses/workbench-zig-reference/LICENSE"
    runHook postInstall
  '';
  meta = { mainProgram = "workbench-count"; license = pkgs.lib.licenses.asl20; };
}
