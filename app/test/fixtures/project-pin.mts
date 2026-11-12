import { vi } from "vitest";
import { toolSpecification } from "../../src/core/toolchains/tool-pin.ts";

export const fixtureExecutablePin = { repository: "https://workbench.example/fixture.git", revision: "a".repeat(40) };

export const fixtureToolTable = `[tool]\nrepository = "${fixtureExecutablePin.repository}"\nrevision = "${fixtureExecutablePin.revision}"\n`;

/** A subprocess testing this fixture already runs its selected Workbench executable. */
export function selectFixtureExecutable() {
  const pin = fixtureExecutablePin;
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", toolSpecification(pin));
  return pin;
}
