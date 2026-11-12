import { toolSpecification } from "../../src/core/toolchains/tool-pin.ts";

export const fixtureExecutablePin = { repository: "https://workbench.example/fixture.git", revision: "a".repeat(40) };
export const fixtureToolTable = `[tool]\nrepository = "${fixtureExecutablePin.repository}"\nrevision = "${fixtureExecutablePin.revision}"\n`;
export const fixtureExecutableEnvironment = { WORKBENCH_EXECUTING_SPEC: toolSpecification(fixtureExecutablePin) };
