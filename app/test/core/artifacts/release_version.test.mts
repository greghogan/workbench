import { expect, test } from "vitest";
import {
  parseReleaseVersion,
  releaseDisposition,
  requireReleaseVersion,
  validateReleaseVersioning,
  type ReleaseVersioning,
} from "../../../src/core/artifacts/release-version.mjs";
import { configFromData } from "../../../src/core/projects/project-configuration.ts";

const calver: ReleaseVersioning = { scheme: "calver", pattern: "YYYY0M0D.MICRO" };
const sequential: ReleaseVersioning = { scheme: "sequential" };

test("release configuration accepts a calendar pattern alongside profile declarations", () => {
  const settings = { schema_version: 1, markdown: { wrap_width: 120 }, compatibility: { required: false } };
  expect(
    configFromData({ ...settings, release: { versioning: calver } }, undefined, "config.toml", {
      release: { profiles: [] },
    }).release,
  ).toEqual({ versioning: calver, profiles: [] });
  for (const pattern of ["YYYY.D", "YYYY.YY", "YYYY0MD", "YYYY.MICRO[.MICRO]", "YYYY.*"])
    expect(() => {
      validateReleaseVersioning({ scheme: "calver", pattern });
    }).toThrow();
});

test("release tags follow the selected format and classify previews", () => {
  expect(parseReleaseVersion("v1.2.3-rc.1+build")).toMatchObject({ version: "1.2.3-rc.1+build", prerelease: true });
  expect(parseReleaseVersion("v01.2.3")).toBeUndefined();
  expect(parseReleaseVersion("v20240229.0-beta.2", calver)).toMatchObject({
    order: [2024, 2, 29, 0, 0],
    prerelease: true,
  });
  for (const tag of ["20260229.0", "20261301.0", "20261000.1", "20260205.01", "20260205"])
    expect(parseReleaseVersion(tag, calver)).toBeUndefined();
  expect(parseReleaseVersion("2026.12.9", { scheme: "calver", pattern: "YYYY.M.D[.MICRO]" })).toBeDefined();
  expect(parseReleaseVersion("2026.12.9.0", { scheme: "calver", pattern: "YYYY.M.D[.MICRO]" })).toBeUndefined();
  expect(parseReleaseVersion("2026.12.9.0", { scheme: "calver", pattern: "YYYY.M.D.MICRO" })).toBeDefined();
  expect(parseReleaseVersion("2026.12.9.2", { scheme: "calver", pattern: "YYYY.M.D[.MICRO]" })).toBeDefined();
  expect(parseReleaseVersion("42-alpha", sequential)).toMatchObject({ version: "42-alpha", prerelease: true });
  expect(parseReleaseVersion("042", sequential)).toBeUndefined();
});

test("publication compares stable versions numerically and protects the release identity", () => {
  expect(releaseDisposition(requireReleaseVersion("v1.4.8"), [{ tag: "2.0.0" }])).toEqual({ latest: false });
  expect(releaseDisposition(requireReleaseVersion("v2.0.0"), [{ tag: "3.0.0-rc.1" }])).toEqual({ latest: true });
  expect(() => {
    releaseDisposition(requireReleaseVersion("v2.0.0"), [{ tag: "2.0.0" }]);
  }).toThrow(/already uses tag/);
  expect(releaseDisposition(requireReleaseVersion("20261209.10", calver), [{ tag: "20261209.9" }], calver)).toEqual({
    latest: true,
  });
  expect(() => {
    releaseDisposition(requireReleaseVersion("9", sequential), [{ tag: "10" }], sequential);
  }).toThrow(/must follow/);
  expect(releaseDisposition(requireReleaseVersion("9", sequential), [{ tag: "10" }, { tag: "9" }], sequential)).toEqual(
    { latest: false },
  );
});
