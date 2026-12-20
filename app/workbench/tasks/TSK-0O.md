---
status: Accepted
---

# TSK-O: Add Kotlin language support

## Review summary

Add Kotlin as one Workbench language. Support JVM applications with Maven and shared-code applications with Gradle
Multiplatform. Gradle targets include the JVM, JavaScript, WebAssembly, native desktops, Android, and iOS. The support
matrix records the build system, output target, and qualified build and test hosts for each workflow.

### JVM with Maven

Run `workbench init --language kotlin` to create a project with the Maven starter, or `workbench language init kotlin`
to add the starter to a Workbench project. Adopt an existing root with `workbench init --adopt --language kotlin`. The
starter builds a runnable JAR and targets Java 17, matching the Java reference. Projects declare their own minimum
runtime independently of the development JDK. Use the existing JDK selection, Maven dependency verification, and Maven
advisory checks. A mixed Kotlin and Java Maven root uses one build and test lifecycle.
[Kotlin Maven configuration](https://kotlinlang.org/docs/maven-configure-project.html) · workbench:ADR-14

### Multiplatform with Gradle

Select the Gradle starter with `workbench init --language kotlin --build-system gradle` or
`workbench language init kotlin --build-system gradle`. The starter builds JVM and Node.js applications. Additional
target profiles share application code and tests in one Gradle reference project. Workbench uses Gradle's target names
in check results and artifact selection. Projects select the targets and SDKs they use.
[Kotlin Multiplatform targets](https://kotlinlang.org/docs/multiplatform/multiplatform-dsl-reference.html)

### JavaScript and WebAssembly

Run Kotlin/JS output in Node.js and in a browser. Qualify Wasm separately with `wasmJs` for Node.js and browsers and
`wasmWasi` for a WASI runtime. Prepare the required npm and runtime inputs before compilation and tests.
[Kotlin/JS project setup](https://kotlinlang.org/docs/js-project-setup.html) ·
[Kotlin/Wasm overview](https://kotlinlang.org/docs/wasm-overview.html)

### Native desktop and mobile

Build and test Kotlin/Native executables for Linux x64, Linux ARM64, macOS ARM64, and Windows x64. Cross-build Linux
ARM64 on a supported compiler host and verify execution on ARM64. Build an Android APK and test it on an emulator. Build
an iOS device framework and test an app in the iOS Simulator on macOS ARM64 with Xcode.
[Kotlin/Native target support](https://kotlinlang.org/docs/native-target-support.html) ·
[Kotlin Multiplatform mobile setup](https://kotlinlang.org/docs/multiplatform/build-and-run-kmp.html)

### Platform and check coverage

Qualify the JVM and JavaScript workflows on native Linux x64, Linux ARM64, macOS ARM64, and Windows x64, plus Nix and
Guix on both Linux architectures. Record build hosts and execution targets separately for the Wasm, native, and mobile
workflows. Use compiler diagnostics and ktlint. Use JUnit and JaCoCo line coverage on the JVM. Qualify source
attribution and executable-line counts before setting a coverage floor for another target. Record the checks each target
supports in the Kotlin ADR and the verified platforms in the support matrix. [ktlint](https://github.com/ktlint/ktlint)
· [JaCoCo changelog](https://www.jacoco.org/jacoco/trunk/doc/changes.html)

## Delivery checklist

- [x] Deliver JVM support through Maven, including the starter, verified dependencies, runnable JAR, and native, Nix,
      and Guix qualification.
- [x] Deliver the Gradle Multiplatform starter and qualify its JVM and JavaScript outputs in Node.js and browsers.
- [x] Deliver and qualify WebAssembly for Node.js, browsers, and WASI.
- [x] Deliver and qualify Kotlin/Native desktop executables and Linux ARM64 cross-builds.
- [x] Deliver the Android APK workflow and qualify it with an emulator.
- [x] Deliver the iOS device framework workflow and qualify the app and tests in the iOS Simulator.

## Implementing-agent detail

- Discover a Maven root with a declared Kotlin compiler plugin as Kotlin. Preserve Java-only discovery and allow
  explicit adoption for inherited or ambiguous declarations. Use a single suite for mixed Java and Kotlin Maven sources.
  Apply the reference's Java 17 target to syntax, bytecode, and Java SE APIs. Reuse the existing Maven preparation and
  checks for the compiler, plugins, and transitive libraries.
- Make the Gradle starter an explicit selection. For adopted projects, keep Gradle's target declarations authoritative.
  Discover candidate roots without evaluating build scripts. Resolve authoritative Gradle target metadata during
  prepared execution. Use one Gradle project registration for its common and target-specific checks and packages.
- Pin Gradle and the Kotlin plugin. Verify the Gradle distribution and any wrapper JAR before invoking them. Lock and
  verify Gradle's project and plugin dependencies. Use Workbench's selected JDK and Node.js and lock the JavaScript
  dependencies for both application and tool execution. Prepare the Gradle and JavaScript inputs before compilation and
  tests. Reuse prepared inputs from an owned cache and keep offline checks independent of the user's existing Gradle or
  npm caches. [Gradle build tool verification](https://docs.gradle.org/current/userguide/securing_build_tool.html) ·
  [Gradle dependency verification](https://docs.gradle.org/current/userguide/dependency_verification.html)
- Derive managed build and development inputs from package definitions, sharing verified dependency identities with the
  corresponding native workflow. Keep the Maven reference independently usable while adding Gradle support.
- Prepare browsers, WASI runtimes, native toolchains, and mobile SDKs only for targets that use them. Verify acquired
  inputs using the applicable Workbench rules. Check separately provisioned Android or Xcode prerequisites before the
  operation that needs them and report missing SDKs with the installation or configuration action.
- Keep Android device deployment and iOS device code signing and store publication outside the development packaging
  workflow. Use the emulator and simulator for repeatable tests.

## Verification

- Initialize a Maven Kotlin project and adopt a mixed Java and Kotlin Maven root. Verify Java-only roots still use the
  Java suite. Reject missing or altered build inputs. Run the packaged JAR outside the checkout on the declared minimum
  runtime and the development JDK.
- Initialize and adopt Gradle Multiplatform projects. Run common tests with JVM, Node.js, and browser outputs and verify
  that a target-specific failure and the package results identify the correct target. Run the packaged outputs outside
  the source tree and build cache. Exercise cold acquisition, warm reuse, and offline Linux checks for the Maven and
  Gradle deliveries, including a missing prepared input. Run the Nix and Guix packages on both Linux architectures.
- Run the Wasm outputs in Node.js, a browser, and a WASI runtime. Build and run desktop packages on their listed
  targets, using a supported compiler host and an ARM64 runtime for Linux ARM64. Build and install the Android APK on an
  emulator. Build the iOS device framework and exercise the app and common tests on the iOS Simulator.
- Verify that each reported line-coverage result counts executed lines, missed lines, and untouched shipped source.
  Record qualified checks and build and execution platforms, including any gaps found during qualification.

## Implementation account

The shared Maven runner verifies late compiler artifacts and maps coverage to staged Java and Kotlin sources. The
offline fixture exercises a mixed project, runs its packaged JAR on the declared Java 17 runtime and the development
JDK, and rejects a post-Java-17 API. A missed method and an untouched source file appear in the retained JaCoCo report
and cause the coverage gate to fail.

The Maven starter runs ktlint with a verified standalone distribution. Its Kotlin compiler plugin uses reviewed Guava
and Plexus versions, and the frozen dependency graph is checked by the normal Maven advisory gate.

The Gradle starter shares application code across JVM, JavaScript, and WebAssembly. Node.js and Chromium run the same
JavaScript and WebAssembly outputs. Node.js also runs the WASI command. Workbench prepares the verified compiler and
library inputs before offline checks. Workbench reads the targets and their operations from the configured Gradle build,
including targets defined in subprojects. Native release profiles package and verify the generated launchers. Scoped
Linux checks reuse one writable Gradle project view for the same read-only inputs. Automatic adoption recognizes Kotlin
Gradle plugin declarations and local version-catalog aliases without evaluating the build. Frozen check sessions reuse
the verified target inventory.

The desktop reference uses publisher-signed Kotlin/Native inputs and mounts the prepared compiler and dependencies read-
only during scoped checks. Linux x64 builds the Linux x64, Linux ARM64, and Windows x64 executables. macOS ARM64 uses
the selected Xcode to build the desktop binary and the iOS device and simulator frameworks. The simulator app calls the
shared word-count function through the Kotlin framework. The Android build shares that function and uses a verified
dependency graph for the Android Gradle plugin. Focused CI can run the Android emulator check and verify the cross-built
desktop applications on their native runners. The preflight and Gradle consume the same platform and build-tools
versions from the SDK manifest.
