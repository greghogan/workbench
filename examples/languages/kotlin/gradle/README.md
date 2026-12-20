# Kotlin Multiplatform reference

One Kotlin implementation is compiled for the JVM, Node.js, and Chromium. The Maven starter is available as the default Kotlin
starter. Select this starter explicitly with `workbench init --language kotlin --build-system gradle`.

## Native build and run

```sh
workbench tools install
workbench prepare
workbench check
```

The checks compile shared sources for the JVM, JavaScript, and WebAssembly. The JavaScript and Wasm Web targets both
run in Node.js and Chromium. The WASI command uses Node.js's WASI runtime. Gradle uses a dedicated home and an
offline repository prepared from checksummed inputs. The Gradle distribution and compiler dependencies have
separate pins.

`workbench check --role release` packages the Wasm modules and their launchers. Run each packaged `.mjs` launcher
with Node.js from any directory.
