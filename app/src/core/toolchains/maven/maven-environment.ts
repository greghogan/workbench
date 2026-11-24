const controlled = [
  "MAVEN_ARGS",
  "MAVEN_OPTS",
  "MAVEN_DEBUG_OPTS",
  "MAVEN_EXT_CLASS_PATH",
  "MAVEN_HOME",
  "M2_HOME",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "_JAVA_OPTIONS",
  "CLASSPATH",
  "MAVEN_SKIP_RC",
  "MAVEN_BASEDIR",
  "MAVEN_PROJECTBASEDIR",
] as const;
const controlledNames = new Set<string>(controlled);

/** Keep project-owned configuration while excluding inherited JVM and Maven injection. */
export function isolatedMavenEnvironment(
  input: NodeJS.ProcessEnv,
  directory: string,
  options?: string,
): NodeJS.ProcessEnv {
  const env = { ...input };
  for (const name of Object.keys(env)) if (controlledNames.has(name.toUpperCase())) Reflect.deleteProperty(env, name);
  return {
    ...env,
    MAVEN_SKIP_RC: "1",
    MAVEN_BASEDIR: directory,
    MAVEN_PROJECTBASEDIR: directory,
    ...(options === undefined ? {} : { MAVEN_OPTS: options }),
  };
}

/** Probe the installed launcher from its own directory without evaluating the project's .mvn configuration. */
export function mavenVersionInvocation(command: string[]): string[] {
  const variables = new Set<string>([
    ...controlled,
    ...Object.keys(process.env).filter((name) => /^[a-zA-Z_]+$/.test(name) && controlledNames.has(name.toUpperCase())),
  ]);
  const environment = Object.entries(isolatedMavenEnvironment({}, ".")).flatMap(([name, value]) =>
    value === undefined ? [] : [`${name}=${value}`],
  );
  const script = [
    'launcher=$(command -v "$1")',
    "shift",
    'cd "$(dirname "$launcher")"',
    `unset ${[...variables].join(" ")}`,
    `export ${environment.join(" ")}`,
    'exec "./${launcher##*/}" "$@"',
  ].join("\n");
  return ["sh", "-eu", "-c", script, "workbench-maven-version", ...command];
}
