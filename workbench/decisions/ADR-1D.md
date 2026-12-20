---
summary: Kotlin build systems, verified inputs, runtime targets, and portable verification.
---

# ADR-1D: Kotlin

Use Maven or Gradle for a Kotlin root. Maven roots share Java's pinned JDK, verified artifact repository, and offline
checks under workbench:ADR-14. The Maven starter declares a Java 17 runtime. A mixed Kotlin and Java root uses one build
lifecycle and one declared minimum Java runtime.

Gradle roots declare their targets in the project build. Pin Gradle and the Kotlin plugin, verify their inputs, and
resolve target tasks with the prepared toolchain. Keep dependency acquisition distinct from offline compilation, tests,
and packaging. Select additional runtimes, browsers, and SDKs according to the targets the project enables.

Use ktlint and compiler diagnostics. Use JUnit and JaCoCo line coverage for Maven JVM projects. Establish
executable-line attribution before enforcing coverage for another target. Record build and execution hosts in
qualification evidence because a cross-built artifact can be tested on a different host.
