// Generated from verify-managed.mts; edit the TypeScript source.
import { mountFields } from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { record, required, string, isStringArray } from "../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openSync, closeSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
const [artifact, source, nixImage, builder, repository] = process.argv.slice(2);
const directory = resolve(required(artifact, "Missing release artifact"));
const sourceRoot = resolve(required(source, "Missing release source"));
const metadata = record(
  JSON.parse(readFileSync(join(directory, "managed-release.json"), "utf8")),
  "Invalid managed release metadata"
);
const checkMetadata = record(metadata.check, "Invalid release check contract");
const packagePath = string(metadata.package, "Missing release package");
if (metadata.version !== 1 || builder !== "guix" && builder !== "nix" || metadata.builder !== builder)
  throw new Error("Invalid managed release metadata");
const expected = record(
  JSON.parse(readFileSync(join(sourceRoot, "managed-release-check.json"), "utf8")),
  "Invalid expected release contract"
);
assert.deepEqual(checkMetadata, expected, "Release behavior must match the source-owned verification contract");
const executableRuntime = checkMetadata.runtime === void 0 ? void 0 : string(checkMetadata.runtime, "Invalid runtime name");
if (executableRuntime && !/^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/.test(executableRuntime))
  throw new Error("Invalid managed runtime executable");
const prefix = metadata.builder === "nix" ? "nix" : "gnu";
if (!new RegExp(`^/${prefix}/store/[a-z0-9]{32}-[A-Za-z0-9+._-]+$`).test(packagePath))
  throw new Error("Invalid package store identity");
const base = metadata.builder === "nix" ? nixImage : string(expected.image, "Missing verification image");
if (!base || !/@sha256:[a-f0-9]{64}$/.test(base)) throw new Error("Verification requires a digest-pinned base image");
const docker = process.env.WORKBENCH_CI_DOCKER ?? "docker";
function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error || result.status !== 0)
    throw new Error(`${command} failed: ${String(result.error ?? (result.stderr || result.status))}`);
  return result.stdout.trim();
}
function container(args, options = {}) {
  return execute(docker, args, options);
}
const name = `workbench-release-${randomUUID()}`;
const temporary = mkdtempSync(join(tmpdir(), "workbench-managed-verify-"));
let created = false;
try {
  container(["pull", base]);
  container([
    "create",
    "--name",
    name,
    "--network=none",
    "--mount",
    mountFields("type=bind", `src=${directory}`, "dst=/artifacts", "readonly"),
    base,
    "sleep",
    "infinity"
  ]);
  created = true;
  container(["start", name]);
  const bin = metadata.builder === "nix" ? `${packagePath}/bin` : "/tmp/package/bin";
  let runtime = bin;
  if (metadata.builder === "nix") {
    const input = openSync(join(directory, "closure.nar"), "r");
    try {
      container(["exec", "-i", name, "nix-store", "--import"], { stdio: [input, "pipe", "pipe"] });
    } finally {
      closeSync(input);
    }
    container(["exec", name, "test", "-d", packagePath]);
    if (executableRuntime) {
      const propagated = container(["exec", name, "cat", `${packagePath}/nix-support/propagated-build-inputs`]).split(
        /\s+/
      );
      const candidates = propagated.filter(
        (path) => spawnSync(docker, ["exec", name, "test", "-x", `${path}/bin/${executableRuntime}`]).status === 0
      );
      assert.equal(candidates.length, 1, "Expected one selected runtime in the release closure");
      runtime = `${String(candidates[0])}/bin`;
    }
  } else {
    container([
      "exec",
      name,
      "sh",
      "-eu",
      "-c",
      "mkdir /tmp/package; tar -xzf /artifacts/package.tar.gz -C /tmp/package"
    ]);
  }
  if (checkMetadata.site) {
    if (checkMetadata.site !== "share/site") throw new Error("Unsupported static-site output path");
    const path = `${metadata.builder === "guix" ? "/tmp/package" : ""}${packagePath}/${checkMetadata.site}`;
    const site = join(temporary, "site");
    container([
      "exec",
      name,
      "sh",
      "-eu",
      "-c",
      'mkdir /tmp/verified-site; cp -r "$1"/. /tmp/verified-site/; chmod -R u+rwX /tmp/verified-site',
      "verify-site",
      path
    ]);
    container(["cp", `${name}:/tmp/verified-site`, site]);
    const root = resolve(required(repository, "Missing site verifier project"));
    const cli = resolve(import.meta.dirname, "../bin/workbench.mjs");
    const selectedRoot = ["--path", relative(root, sourceRoot).split(sep).join("/")];
    execute(process.execPath, [cli, "tools", "install", ...selectedRoot], { cwd: root });
    const selection = [...selectedRoot, "--environment", "native"];
    execute(process.execPath, [cli, "prepare", ...selection], { cwd: root });
    execute(process.execPath, [cli, "check", "--role", "release-verify", "--no-cache", ...selection], {
      cwd: root,
      env: { ...process.env, WORKBENCH_RELEASE_ARTIFACT: temporary }
    });
  } else {
    if (!Array.isArray(checkMetadata.commands) || !checkMetadata.commands.length)
      throw new Error("Release verification must contain behavioral commands");
    for (const value of checkMetadata.commands) {
      const check = record(value, "Invalid release command");
      if (!isStringArray(check.argv) || !check.argv.length) throw new Error("Invalid release verification arguments");
      const args = check.argv.map(
        (value2) => value2.replace(
          /\{(package|bin|runtime)\}/g,
          (_, key) => key === "package" ? packagePath : key === "bin" ? bin : runtime
        )
      );
      const result = spawnSync(
        docker,
        ["exec", "--workdir", "/tmp", "--env", "GUIX_EXECUTION_ENGINE=proot", name, ...args],
        { encoding: "utf8" }
      );
      if (result.error) throw result.error;
      assert.ok(Number.isInteger(result.status), `Release command did not complete: ${String(result.signal)}`);
      if (check.status === "nonzero") assert.notEqual(result.status, 0, result.stdout);
      else assert.equal(result.status, check.status ?? 0, result.stderr || result.stdout || JSON.stringify(args));
      if (check.stdout !== void 0) assert.equal(result.stdout, check.stdout);
    }
  }
  console.log(`Verified ${String(metadata.builder)} release offline outside the checkout and host stores.`);
} finally {
  if (created) container(["rm", "--force", name]);
  rmSync(temporary, { recursive: true, force: true });
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInZlcmlmeS1tYW5hZ2VkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBtb3VudEZpZWxkcyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHJlcXVpcmVkLCBzdHJpbmcsIGlzU3RyaW5nQXJyYXkgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBTcGF3blN5bmNPcHRpb25zV2l0aFN0cmluZ0VuY29kaW5nLCBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgYXNzZXJ0IGZyb20gXCJub2RlOmFzc2VydC9zdHJpY3RcIjtcblxuaW1wb3J0IHsgcmFuZG9tVVVJRCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgb3BlblN5bmMsIGNsb3NlU3luYywgcmVhZEZpbGVTeW5jLCBta2R0ZW1wU3luYywgcm1TeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuXG5jb25zdCBbYXJ0aWZhY3QsIHNvdXJjZSwgbml4SW1hZ2UsIGJ1aWxkZXIsIHJlcG9zaXRvcnldID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDIpO1xuY29uc3QgZGlyZWN0b3J5ID0gcmVzb2x2ZShyZXF1aXJlZChhcnRpZmFjdCwgXCJNaXNzaW5nIHJlbGVhc2UgYXJ0aWZhY3RcIikpO1xuY29uc3Qgc291cmNlUm9vdCA9IHJlc29sdmUocmVxdWlyZWQoc291cmNlLCBcIk1pc3NpbmcgcmVsZWFzZSBzb3VyY2VcIikpO1xuY29uc3QgbWV0YWRhdGEgPSByZWNvcmQoXG4gIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCBcIm1hbmFnZWQtcmVsZWFzZS5qc29uXCIpLCBcInV0ZjhcIikpLFxuICBcIkludmFsaWQgbWFuYWdlZCByZWxlYXNlIG1ldGFkYXRhXCIsXG4pO1xuY29uc3QgY2hlY2tNZXRhZGF0YSA9IHJlY29yZChtZXRhZGF0YS5jaGVjaywgXCJJbnZhbGlkIHJlbGVhc2UgY2hlY2sgY29udHJhY3RcIik7XG5jb25zdCBwYWNrYWdlUGF0aCA9IHN0cmluZyhtZXRhZGF0YS5wYWNrYWdlLCBcIk1pc3NpbmcgcmVsZWFzZSBwYWNrYWdlXCIpO1xuaWYgKG1ldGFkYXRhLnZlcnNpb24gIT09IDEgfHwgKGJ1aWxkZXIgIT09IFwiZ3VpeFwiICYmIGJ1aWxkZXIgIT09IFwibml4XCIpIHx8IG1ldGFkYXRhLmJ1aWxkZXIgIT09IGJ1aWxkZXIpXG4gIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgbWFuYWdlZCByZWxlYXNlIG1ldGFkYXRhXCIpO1xuY29uc3QgZXhwZWN0ZWQgPSByZWNvcmQoXG4gIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4oc291cmNlUm9vdCwgXCJtYW5hZ2VkLXJlbGVhc2UtY2hlY2suanNvblwiKSwgXCJ1dGY4XCIpKSxcbiAgXCJJbnZhbGlkIGV4cGVjdGVkIHJlbGVhc2UgY29udHJhY3RcIixcbik7XG5hc3NlcnQuZGVlcEVxdWFsKGNoZWNrTWV0YWRhdGEsIGV4cGVjdGVkLCBcIlJlbGVhc2UgYmVoYXZpb3IgbXVzdCBtYXRjaCB0aGUgc291cmNlLW93bmVkIHZlcmlmaWNhdGlvbiBjb250cmFjdFwiKTtcbmNvbnN0IGV4ZWN1dGFibGVSdW50aW1lID1cbiAgY2hlY2tNZXRhZGF0YS5ydW50aW1lID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBzdHJpbmcoY2hlY2tNZXRhZGF0YS5ydW50aW1lLCBcIkludmFsaWQgcnVudGltZSBuYW1lXCIpO1xuaWYgKGV4ZWN1dGFibGVSdW50aW1lICYmICEvXlthLXpBLVowLTldW2EtekEtWjAtOS5fKy1dKiQvLnRlc3QoZXhlY3V0YWJsZVJ1bnRpbWUpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG1hbmFnZWQgcnVudGltZSBleGVjdXRhYmxlXCIpO1xuY29uc3QgcHJlZml4ID0gbWV0YWRhdGEuYnVpbGRlciA9PT0gXCJuaXhcIiA/IFwibml4XCIgOiBcImdudVwiO1xuaWYgKCFuZXcgUmVnRXhwKGBeLyR7cHJlZml4fS9zdG9yZS9bYS16MC05XXszMn0tW0EtWmEtejAtOSsuXy1dKyRgKS50ZXN0KHBhY2thZ2VQYXRoKSlcbiAgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBwYWNrYWdlIHN0b3JlIGlkZW50aXR5XCIpO1xuY29uc3QgYmFzZSA9IG1ldGFkYXRhLmJ1aWxkZXIgPT09IFwibml4XCIgPyBuaXhJbWFnZSA6IHN0cmluZyhleHBlY3RlZC5pbWFnZSwgXCJNaXNzaW5nIHZlcmlmaWNhdGlvbiBpbWFnZVwiKTtcbmlmICghYmFzZSB8fCAhL0BzaGEyNTY6W2EtZjAtOV17NjR9JC8udGVzdChiYXNlKSkgdGhyb3cgbmV3IEVycm9yKFwiVmVyaWZpY2F0aW9uIHJlcXVpcmVzIGEgZGlnZXN0LXBpbm5lZCBiYXNlIGltYWdlXCIpO1xuY29uc3QgZG9ja2VyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX0RPQ0tFUiA/PyBcImRvY2tlclwiO1xuZnVuY3Rpb24gZXhlY3V0ZShcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiByZWFkb25seSBzdHJpbmdbXSxcbiAgb3B0aW9uczogT21pdDxTcGF3blN5bmNPcHRpb25zV2l0aFN0cmluZ0VuY29kaW5nLCBcImVuY29kaW5nXCI+ID0ge30sXG4pIHtcbiAgY29uc3QgcmVzdWx0ID0gc3Bhd25TeW5jKGNvbW1hbmQsIGFyZ3MsIHsgZW5jb2Rpbmc6IFwidXRmOFwiLCAuLi5vcHRpb25zIH0pO1xuICBpZiAocmVzdWx0LmVycm9yIHx8IHJlc3VsdC5zdGF0dXMgIT09IDApXG4gICAgdGhyb3cgbmV3IEVycm9yKGAke2NvbW1hbmR9IGZhaWxlZDogJHtTdHJpbmcocmVzdWx0LmVycm9yID8/IChyZXN1bHQuc3RkZXJyIHx8IHJlc3VsdC5zdGF0dXMpKX1gKTtcbiAgcmV0dXJuIHJlc3VsdC5zdGRvdXQudHJpbSgpO1xufVxuZnVuY3Rpb24gY29udGFpbmVyKGFyZ3M6IHN0cmluZ1tdLCBvcHRpb25zOiBPbWl0PFNwYXduU3luY09wdGlvbnNXaXRoU3RyaW5nRW5jb2RpbmcsIFwiZW5jb2RpbmdcIj4gPSB7fSkge1xuICByZXR1cm4gZXhlY3V0ZShkb2NrZXIsIGFyZ3MsIG9wdGlvbnMpO1xufVxuY29uc3QgbmFtZSA9IGB3b3JrYmVuY2gtcmVsZWFzZS0ke3JhbmRvbVVVSUQoKX1gO1xuY29uc3QgdGVtcG9yYXJ5ID0gbWtkdGVtcFN5bmMoam9pbih0bXBkaXIoKSwgXCJ3b3JrYmVuY2gtbWFuYWdlZC12ZXJpZnktXCIpKTtcbmxldCBjcmVhdGVkID0gZmFsc2U7XG50cnkge1xuICBjb250YWluZXIoW1wicHVsbFwiLCBiYXNlXSk7XG4gIGNvbnRhaW5lcihbXG4gICAgXCJjcmVhdGVcIixcbiAgICBcIi0tbmFtZVwiLFxuICAgIG5hbWUsXG4gICAgXCItLW5ldHdvcms9bm9uZVwiLFxuICAgIFwiLS1tb3VudFwiLFxuICAgIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtkaXJlY3Rvcnl9YCwgXCJkc3Q9L2FydGlmYWN0c1wiLCBcInJlYWRvbmx5XCIpLFxuICAgIGJhc2UsXG4gICAgXCJzbGVlcFwiLFxuICAgIFwiaW5maW5pdHlcIixcbiAgXSk7XG4gIGNyZWF0ZWQgPSB0cnVlO1xuICBjb250YWluZXIoW1wic3RhcnRcIiwgbmFtZV0pO1xuICBjb25zdCBiaW4gPSBtZXRhZGF0YS5idWlsZGVyID09PSBcIm5peFwiID8gYCR7cGFja2FnZVBhdGh9L2JpbmAgOiBcIi90bXAvcGFja2FnZS9iaW5cIjtcbiAgbGV0IHJ1bnRpbWUgPSBiaW47XG4gIGlmIChtZXRhZGF0YS5idWlsZGVyID09PSBcIm5peFwiKSB7XG4gICAgY29uc3QgaW5wdXQgPSBvcGVuU3luYyhqb2luKGRpcmVjdG9yeSwgXCJjbG9zdXJlLm5hclwiKSwgXCJyXCIpO1xuICAgIHRyeSB7XG4gICAgICBjb250YWluZXIoW1wiZXhlY1wiLCBcIi1pXCIsIG5hbWUsIFwibml4LXN0b3JlXCIsIFwiLS1pbXBvcnRcIl0sIHsgc3RkaW86IFtpbnB1dCwgXCJwaXBlXCIsIFwicGlwZVwiXSB9KTtcbiAgICB9IGZpbmFsbHkge1xuICAgICAgY2xvc2VTeW5jKGlucHV0KTtcbiAgICB9XG4gICAgY29udGFpbmVyKFtcImV4ZWNcIiwgbmFtZSwgXCJ0ZXN0XCIsIFwiLWRcIiwgcGFja2FnZVBhdGhdKTtcbiAgICBpZiAoZXhlY3V0YWJsZVJ1bnRpbWUpIHtcbiAgICAgIGNvbnN0IHByb3BhZ2F0ZWQgPSBjb250YWluZXIoW1wiZXhlY1wiLCBuYW1lLCBcImNhdFwiLCBgJHtwYWNrYWdlUGF0aH0vbml4LXN1cHBvcnQvcHJvcGFnYXRlZC1idWlsZC1pbnB1dHNgXSkuc3BsaXQoXG4gICAgICAgIC9cXHMrLyxcbiAgICAgICk7XG4gICAgICBjb25zdCBjYW5kaWRhdGVzID0gcHJvcGFnYXRlZC5maWx0ZXIoXG4gICAgICAgIChwYXRoKSA9PiBzcGF3blN5bmMoZG9ja2VyLCBbXCJleGVjXCIsIG5hbWUsIFwidGVzdFwiLCBcIi14XCIsIGAke3BhdGh9L2Jpbi8ke2V4ZWN1dGFibGVSdW50aW1lfWBdKS5zdGF0dXMgPT09IDAsXG4gICAgICApO1xuICAgICAgYXNzZXJ0LmVxdWFsKGNhbmRpZGF0ZXMubGVuZ3RoLCAxLCBcIkV4cGVjdGVkIG9uZSBzZWxlY3RlZCBydW50aW1lIGluIHRoZSByZWxlYXNlIGNsb3N1cmVcIik7XG4gICAgICBydW50aW1lID0gYCR7U3RyaW5nKGNhbmRpZGF0ZXNbMF0pfS9iaW5gO1xuICAgIH1cbiAgfSBlbHNlIHtcbiAgICBjb250YWluZXIoW1xuICAgICAgXCJleGVjXCIsXG4gICAgICBuYW1lLFxuICAgICAgXCJzaFwiLFxuICAgICAgXCItZXVcIixcbiAgICAgIFwiLWNcIixcbiAgICAgIFwibWtkaXIgL3RtcC9wYWNrYWdlOyB0YXIgLXh6ZiAvYXJ0aWZhY3RzL3BhY2thZ2UudGFyLmd6IC1DIC90bXAvcGFja2FnZVwiLFxuICAgIF0pO1xuICB9XG4gIGlmIChjaGVja01ldGFkYXRhLnNpdGUpIHtcbiAgICBpZiAoY2hlY2tNZXRhZGF0YS5zaXRlICE9PSBcInNoYXJlL3NpdGVcIikgdGhyb3cgbmV3IEVycm9yKFwiVW5zdXBwb3J0ZWQgc3RhdGljLXNpdGUgb3V0cHV0IHBhdGhcIik7XG4gICAgY29uc3QgcGF0aCA9IGAke21ldGFkYXRhLmJ1aWxkZXIgPT09IFwiZ3VpeFwiID8gXCIvdG1wL3BhY2thZ2VcIiA6IFwiXCJ9JHtwYWNrYWdlUGF0aH0vJHtjaGVja01ldGFkYXRhLnNpdGV9YDtcbiAgICBjb25zdCBzaXRlID0gam9pbih0ZW1wb3JhcnksIFwic2l0ZVwiKTtcbiAgICBjb250YWluZXIoW1xuICAgICAgXCJleGVjXCIsXG4gICAgICBuYW1lLFxuICAgICAgXCJzaFwiLFxuICAgICAgXCItZXVcIixcbiAgICAgIFwiLWNcIixcbiAgICAgICdta2RpciAvdG1wL3ZlcmlmaWVkLXNpdGU7IGNwIC1yIFwiJDFcIi8uIC90bXAvdmVyaWZpZWQtc2l0ZS87IGNobW9kIC1SIHUrcndYIC90bXAvdmVyaWZpZWQtc2l0ZScsXG4gICAgICBcInZlcmlmeS1zaXRlXCIsXG4gICAgICBwYXRoLFxuICAgIF0pO1xuICAgIGNvbnRhaW5lcihbXCJjcFwiLCBgJHtuYW1lfTovdG1wL3ZlcmlmaWVkLXNpdGVgLCBzaXRlXSk7XG4gICAgY29uc3Qgcm9vdCA9IHJlc29sdmUocmVxdWlyZWQocmVwb3NpdG9yeSwgXCJNaXNzaW5nIHNpdGUgdmVyaWZpZXIgcHJvamVjdFwiKSk7XG4gICAgY29uc3QgY2xpID0gcmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uL2Jpbi93b3JrYmVuY2gubWpzXCIpO1xuICAgIGNvbnN0IHNlbGVjdGVkUm9vdCA9IFtcIi0tcGF0aFwiLCByZWxhdGl2ZShyb290LCBzb3VyY2VSb290KS5zcGxpdChzZXApLmpvaW4oXCIvXCIpXTtcbiAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIFwidG9vbHNcIiwgXCJpbnN0YWxsXCIsIC4uLnNlbGVjdGVkUm9vdF0sIHsgY3dkOiByb290IH0pO1xuICAgIGNvbnN0IHNlbGVjdGlvbiA9IFsuLi5zZWxlY3RlZFJvb3QsIFwiLS1lbnZpcm9ubWVudFwiLCBcIm5hdGl2ZVwiXTtcbiAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIFwicHJlcGFyZVwiLCAuLi5zZWxlY3Rpb25dLCB7IGN3ZDogcm9vdCB9KTtcbiAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIFwiY2hlY2tcIiwgXCItLXJvbGVcIiwgXCJyZWxlYXNlLXZlcmlmeVwiLCBcIi0tbm8tY2FjaGVcIiwgLi4uc2VsZWN0aW9uXSwge1xuICAgICAgY3dkOiByb290LFxuICAgICAgZW52OiB7IC4uLnByb2Nlc3MuZW52LCBXT1JLQkVOQ0hfUkVMRUFTRV9BUlRJRkFDVDogdGVtcG9yYXJ5IH0sXG4gICAgfSk7XG4gIH0gZWxzZSB7XG4gICAgaWYgKCFBcnJheS5pc0FycmF5KGNoZWNrTWV0YWRhdGEuY29tbWFuZHMpIHx8ICFjaGVja01ldGFkYXRhLmNvbW1hbmRzLmxlbmd0aClcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIlJlbGVhc2UgdmVyaWZpY2F0aW9uIG11c3QgY29udGFpbiBiZWhhdmlvcmFsIGNvbW1hbmRzXCIpO1xuICAgIGZvciAoY29uc3QgdmFsdWUgb2YgY2hlY2tNZXRhZGF0YS5jb21tYW5kcykge1xuICAgICAgY29uc3QgY2hlY2sgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCByZWxlYXNlIGNvbW1hbmRcIik7XG4gICAgICBpZiAoIWlzU3RyaW5nQXJyYXkoY2hlY2suYXJndikgfHwgIWNoZWNrLmFyZ3YubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIHJlbGVhc2UgdmVyaWZpY2F0aW9uIGFyZ3VtZW50c1wiKTtcbiAgICAgIGNvbnN0IGFyZ3MgPSBjaGVjay5hcmd2Lm1hcCgodmFsdWU6IHN0cmluZykgPT5cbiAgICAgICAgdmFsdWUucmVwbGFjZSgvXFx7KHBhY2thZ2V8YmlufHJ1bnRpbWUpXFx9L2csIChfLCBrZXk6IHN0cmluZykgPT5cbiAgICAgICAgICBrZXkgPT09IFwicGFja2FnZVwiID8gcGFja2FnZVBhdGggOiBrZXkgPT09IFwiYmluXCIgPyBiaW4gOiBydW50aW1lLFxuICAgICAgICApLFxuICAgICAgKTtcbiAgICAgIGNvbnN0IHJlc3VsdCA9IHNwYXduU3luYyhcbiAgICAgICAgZG9ja2VyLFxuICAgICAgICBbXCJleGVjXCIsIFwiLS13b3JrZGlyXCIsIFwiL3RtcFwiLCBcIi0tZW52XCIsIFwiR1VJWF9FWEVDVVRJT05fRU5HSU5FPXByb290XCIsIG5hbWUsIC4uLmFyZ3NdLFxuICAgICAgICB7IGVuY29kaW5nOiBcInV0ZjhcIiB9LFxuICAgICAgKTtcbiAgICAgIGlmIChyZXN1bHQuZXJyb3IpIHRocm93IHJlc3VsdC5lcnJvcjtcbiAgICAgIGFzc2VydC5vayhOdW1iZXIuaXNJbnRlZ2VyKHJlc3VsdC5zdGF0dXMpLCBgUmVsZWFzZSBjb21tYW5kIGRpZCBub3QgY29tcGxldGU6ICR7U3RyaW5nKHJlc3VsdC5zaWduYWwpfWApO1xuICAgICAgaWYgKGNoZWNrLnN0YXR1cyA9PT0gXCJub256ZXJvXCIpIGFzc2VydC5ub3RFcXVhbChyZXN1bHQuc3RhdHVzLCAwLCByZXN1bHQuc3Rkb3V0KTtcbiAgICAgIGVsc2UgYXNzZXJ0LmVxdWFsKHJlc3VsdC5zdGF0dXMsIGNoZWNrLnN0YXR1cyA/PyAwLCByZXN1bHQuc3RkZXJyIHx8IHJlc3VsdC5zdGRvdXQgfHwgSlNPTi5zdHJpbmdpZnkoYXJncykpO1xuICAgICAgaWYgKGNoZWNrLnN0ZG91dCAhPT0gdW5kZWZpbmVkKSBhc3NlcnQuZXF1YWwocmVzdWx0LnN0ZG91dCwgY2hlY2suc3Rkb3V0KTtcbiAgICB9XG4gIH1cbiAgY29uc29sZS5sb2coYFZlcmlmaWVkICR7U3RyaW5nKG1ldGFkYXRhLmJ1aWxkZXIpfSByZWxlYXNlIG9mZmxpbmUgb3V0c2lkZSB0aGUgY2hlY2tvdXQgYW5kIGhvc3Qgc3RvcmVzLmApO1xufSBmaW5hbGx5IHtcbiAgaWYgKGNyZWF0ZWQpIGNvbnRhaW5lcihbXCJybVwiLCBcIi0tZm9yY2VcIiwgbmFtZV0pO1xuICBybVN5bmModGVtcG9yYXJ5LCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLFFBQVEsVUFBVSxRQUFRLHFCQUFxQjtBQUN4RCxTQUFrRCxpQkFBaUI7QUFDbkUsT0FBTyxZQUFZO0FBRW5CLFNBQVMsa0JBQWtCO0FBQzNCLFNBQVMsVUFBVSxXQUFXLGNBQWMsYUFBYSxjQUFjO0FBQ3ZFLFNBQVMsY0FBYztBQUN2QixTQUFTLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFFN0MsTUFBTSxDQUFDLFVBQVUsUUFBUSxVQUFVLFNBQVMsVUFBVSxJQUFJLFFBQVEsS0FBSyxNQUFNLENBQUM7QUFDOUUsTUFBTSxZQUFZLFFBQVEsU0FBUyxVQUFVLDBCQUEwQixDQUFDO0FBQ3hFLE1BQU0sYUFBYSxRQUFRLFNBQVMsUUFBUSx3QkFBd0IsQ0FBQztBQUNyRSxNQUFNLFdBQVc7QUFBQSxFQUNmLEtBQUssTUFBTSxhQUFhLEtBQUssV0FBVyxzQkFBc0IsR0FBRyxNQUFNLENBQUM7QUFBQSxFQUN4RTtBQUNGO0FBQ0EsTUFBTSxnQkFBZ0IsT0FBTyxTQUFTLE9BQU8sZ0NBQWdDO0FBQzdFLE1BQU0sY0FBYyxPQUFPLFNBQVMsU0FBUyx5QkFBeUI7QUFDdEUsSUFBSSxTQUFTLFlBQVksS0FBTSxZQUFZLFVBQVUsWUFBWSxTQUFVLFNBQVMsWUFBWTtBQUM5RixRQUFNLElBQUksTUFBTSxrQ0FBa0M7QUFDcEQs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QUssRUFBRSxHQUFHLFFBQVEsS0FBSyw0QkFBNEIsVUFBVTtBQUFBLElBQy9ELENBQUM7QUFBQSxFQUNILE9BQU87QUFDTCxRQUFJLENBQUMsTUFBTSxRQUFRLGNBQWMsUUFBUSxLQUFLLENBQUMsY0FBYyxTQUFTO0FBQ3BFLFlBQU0sSUFBSSxNQUFNLHVEQUF1RDtBQUN6RSxlQUFXLFNBQVMsY0FBYyxVQUFVO0FBQzFDLFlBQU0sUUFBUSxPQUFPLE9BQU8seUJBQXlCO0FBQ3JELFVBQUksQ0FBQyxjQUFjLE1BQU0sSUFBSSxLQUFLLENBQUMsTUFBTSxLQUFLLE9BQVEsT0FBTSxJQUFJLE1BQU0sd0NBQXdDO0FBQzlHLFlBQU0sT0FBTyxNQUFNLEtBQUs7QUFBQSxRQUFJLENBQUNBLFdBQzNCQSxPQUFNO0FBQUEsVUFBUTtBQUFBLFVBQThCLENBQUMsR0FBRyxRQUM5QyxRQUFRLFlBQVksY0FBYyxRQUFRLFFBQVEsTUFBTTtBQUFBLFFBQzFEO0FBQUEsTUFDRjtBQUNBLFlBQU0sU0FBUztBQUFBLFFBQ2I7QUFBQSxRQUNBLENBQUMsUUFBUSxhQUFhLFFBQVEsU0FBUywrQkFBK0IsTUFBTSxHQUFHLElBQUk7QUFBQSxRQUNuRixFQUFFLFVBQVUsT0FBTztBQUFBLE1BQ3JCO0FBQ0EsVUFBSSxPQUFPLE1BQU8sT0FBTSxPQUFPO0FBQy9CLGFBQU8sR0FBRyxPQUFPLFVBQVUsT0FBTyxNQUFNLEdBQUcscUNBQXFDLE9BQU8sT0FBTyxNQUFNLENBQUMsRUFBRTtBQUN2RyxVQUFJLE1BQU0sV0FBVyxVQUFXLFFBQU8sU0FBUyxPQUFPLFFBQVEsR0FBRyxPQUFPLE1BQU07QUFBQSxVQUMxRSxRQUFPLE1BQU0sT0FBTyxRQUFRLE1BQU0sVUFBVSxHQUFHLE9BQU8sVUFBVSxPQUFPLFVBQVUsS0FBSyxVQUFVLElBQUksQ0FBQztBQUMxRyxVQUFJLE1BQU0sV0FBVyxPQUFXLFFBQU8sTUFBTSxPQUFPLFFBQVEsTUFBTSxNQUFNO0FBQUEsSUFDMUU7QUFBQSxFQUNGO0FBQ0EsVUFBUSxJQUFJLFlBQVksT0FBTyxTQUFTLE9BQU8sQ0FBQyx3REFBd0Q7QUFDMUcsVUFBRTtBQUNBLE1BQUksUUFBUyxXQUFVLENBQUMsTUFBTSxXQUFXLElBQUksQ0FBQztBQUM5QyxTQUFPLFdBQVcsRUFBRSxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFDcEQ7IiwibmFtZXMiOlsidmFsdWUiXSwiZmlsZSI6InNjcmlwdHMvdmVyaWZ5LW1hbmFnZWQubWpzIn0=
