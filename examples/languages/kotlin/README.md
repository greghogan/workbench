# Kotlin reference

The Maven starter counts words with one Kotlin and Java build. The compiler uses the Java 17 API and bytecode level independently of the development JDK.

## Native build and run

```sh
workbench tools install
workbench check
workbench check --role release
```

The release operation packages the application under `dist/count`. Run the JAR with Java 17 or later.
