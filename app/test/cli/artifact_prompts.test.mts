import { expect, test, vi } from "vitest";
import { configureProfile, chooseOne, type Catalog } from "../../src/cli/artifact-prompts.ts";
import { chooseItems } from "../../src/cli/terminal/terminal-choice.ts";
import { prompt } from "../../src/cli/terminal/project-prompt.ts";
import type { ArtifactProfile } from "../../src/core/artifacts/artifact-catalog.ts";

vi.mock("../../src/cli/terminal/terminal-choice.ts", () => ({ chooseItems: vi.fn() }));
vi.mock("../../src/cli/terminal/project-prompt.ts", () => ({ prompt: vi.fn() }));

test("selecting profile outputs keeps their recipes and cancellation leaves the template unchanged", async () => {
  const profile: ArtifactProfile = {
    projects: ["demo"],
    builder: "native",
    workspace: "host",
    variants: [{ kind: "release", recipe: "build", target: "linux", formats: ["archive", "oci"] }],
  };
  const catalog: Catalog = {
    profiles: { demo: profile },
    targets: { linux: { platform: "linux-x64" } },
    recipes: {},
    destinations: {},
    publication: {},
  };
  const before = structuredClone(catalog);
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    vi.mocked(chooseItems).mockResolvedValueOnce([]).mockResolvedValueOnce(["1"]);
    expect(await configureProfile(catalog, catalog.profiles)).toBeUndefined();
    expect(await configureProfile(catalog, catalog.profiles, profile)).toEqual({
      ...profile,
      variants: [{ kind: "release", recipe: "build", target: "linux", formats: ["oci"] }],
    });
    expect(catalog).toEqual(before);
    vi.mocked(prompt).mockResolvedValueOnce("0");
    await expect(
      chooseOne("Template", [
        { name: "a", label: "A" },
        { name: "b", label: "B" },
      ]),
    ).rejects.toThrow("Select a number from 1 to 2");
  } finally {
    output.mockRestore();
  }
});
