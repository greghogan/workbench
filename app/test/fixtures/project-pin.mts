import { vi } from "vitest";
import { fixtureExecutableEnvironment, fixtureExecutablePin } from "./project-pin-data.mts";
export { fixtureExecutablePin, fixtureToolTable } from "./project-pin-data.mts";

/** A subprocess testing this fixture already runs its selected Workbench executable. */
export function selectFixtureExecutable() {
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", fixtureExecutableEnvironment.WORKBENCH_EXECUTING_SPEC);
  return fixtureExecutablePin;
}
