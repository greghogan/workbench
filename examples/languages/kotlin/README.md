# Kotlin reference

The Maven starter counts words with one Kotlin and Java build. The compiler uses the Java 17 API and bytecode level independently of the development JDK.

## Workbench workflow

```sh
workbench tools install
workbench prepare
workbench check
workbench check --role release
```

## Starter checks

Maven owns compilation and test configuration in `pom.xml`. Use `workbench check --role format-write` to format
sources, and `workbench check --role test` to run the ordinary tests. The coverage variant runs the same Maven
tests with JaCoCo. The release role packages the application under `dist/count`. Run the JAR with Java 17 or later.
