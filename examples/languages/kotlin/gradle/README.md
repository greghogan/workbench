# Kotlin Multiplatform reference

One Kotlin implementation is compiled for the JVM, Node.js, and Chromium. The Maven starter is available as the default Kotlin
starter. Select this starter explicitly with `workbench init --language kotlin --build-system gradle`.

## Native build and run

```sh
workbench tools install
workbench prepare
workbench check
```

The checks compile the shared sources and execute the JVM and JavaScript targets. The browser check runs the same
JavaScript modules as Node.js in a pinned Chromium process. Gradle uses a dedicated home and an offline repository
prepared from checksummed inputs. The official Gradle distribution and the project's compiler dependencies have
separate pins.
