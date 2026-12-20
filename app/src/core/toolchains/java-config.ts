import { pomChild, readMavenPom } from "./maven/maven-pom.js";
import { join } from "node:path";

/** Temurin pins retain the security update, optional patch, and upstream build number. */
export function exactJavaVersion(value: unknown, source: string): string {
  if (typeof value !== "string" || !/^\d+(?:\.\d+\.\d+(?:\.\d+)?)?\+\d+$/.test(value))
    throw new Error(`${source}: expected an exact Java release and build, such as 25.0.4.1+1`);
  return value;
}

/** Planning reads literal root properties; inherited or interpolated targets require a local adapter. */
export function javaSupport(directory: string): { release: number; minimum: string } {
  const path = join(directory, "pom.xml");
  const properties = pomChild(readMavenPom(path), "properties");
  const property = (name: string) => {
    const node = properties && pomChild(properties, name);
    const value = node?.text.trim();
    if (!node || !value || node.children.length) throw new Error(`${path}: declare one literal ${name} property`);
    return value;
  };
  const target = property("maven.compiler.release");
  if (!/^[1-9][0-9]*$/.test(target)) throw new Error(`${path}: Java release must be a literal integer at least 17`);
  const release = Number(target);
  const minimum = exactJavaVersion(property("java.minimum"), path);
  if (!Number.isSafeInteger(release) || release < 17 || Number(minimum.split(/[.+]/)[0]) !== release)
    throw new Error(`${path}: Java release must be at least 17 and agree with java.minimum`);
  return { release, minimum };
}
