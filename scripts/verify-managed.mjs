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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInZlcmlmeS1tYW5hZ2VkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBtb3VudEZpZWxkcyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHJlcXVpcmVkLCBzdHJpbmcsIGlzU3RyaW5nQXJyYXkgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBTcGF3blN5bmNPcHRpb25zV2l0aFN0cmluZ0VuY29kaW5nLCBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgYXNzZXJ0IGZyb20gXCJub2RlOmFzc2VydC9zdHJpY3RcIjtcblxuaW1wb3J0IHsgcmFuZG9tVVVJRCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgb3BlblN5bmMsIGNsb3NlU3luYywgcmVhZEZpbGVTeW5jLCBta2R0ZW1wU3luYywgcm1TeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuXG5jb25zdCBbYXJ0aWZhY3QsIHNvdXJjZSwgbml4SW1hZ2UsIGJ1aWxkZXIsIHJlcG9zaXRvcnldID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDIpO1xuY29uc3QgZGlyZWN0b3J5ID0gcmVzb2x2ZShyZXF1aXJlZChhcnRpZmFjdCwgXCJNaXNzaW5nIHJlbGVhc2UgYXJ0aWZhY3RcIikpO1xuY29uc3Qgc291cmNlUm9vdCA9IHJlc29sdmUocmVxdWlyZWQoc291cmNlLCBcIk1pc3NpbmcgcmVsZWFzZSBzb3VyY2VcIikpO1xuY29uc3QgbWV0YWRhdGEgPSByZWNvcmQoXG4gIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCBcIm1hbmFnZWQtcmVsZWFzZS5qc29uXCIpLCBcInV0ZjhcIikpLFxuICBcIkludmFsaWQgbWFuYWdlZCByZWxlYXNlIG1ldGFkYXRhXCIsXG4pO1xuY29uc3QgY2hlY2tNZXRhZGF0YSA9IHJlY29yZChtZXRhZGF0YS5jaGVjaywgXCJJbnZhbGlkIHJlbGVhc2UgY2hlY2sgY29udHJhY3RcIik7XG5jb25zdCBwYWNrYWdlUGF0aCA9IHN0cmluZyhtZXRhZGF0YS5wYWNrYWdlLCBcIk1pc3NpbmcgcmVsZWFzZSBwYWNrYWdlXCIpO1xuaWYgKG1ldGFkYXRhLnZlcnNpb24gIT09IDEgfHwgKGJ1aWxkZXIgIT09IFwiZ3VpeFwiICYmIGJ1aWxkZXIgIT09IFwibml4XCIpIHx8IG1ldGFkYXRhLmJ1aWxkZXIgIT09IGJ1aWxkZXIpXG4gIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgbWFuYWdlZCByZWxlYXNlIG1ldGFkYXRhXCIpO1xuY29uc3QgZXhwZWN0ZWQgPSByZWNvcmQoXG4gIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4oc291cmNlUm9vdCwgXCJtYW5hZ2VkLXJlbGVhc2UtY2hlY2suanNvblwiKSwgXCJ1dGY4XCIpKSxcbiAgXCJJbnZhbGlkIGV4cGVjdGVkIHJlbGVhc2UgY29udHJhY3RcIixcbik7XG5hc3NlcnQuZGVlcEVxdWFsKGNoZWNrTWV0YWRhdGEsIGV4cGVjdGVkLCBcIlJlbGVhc2UgYmVoYXZpb3IgbXVzdCBtYXRjaCB0aGUgc291cmNlLW93bmVkIHZlcmlmaWNhdGlvbiBjb250cmFjdFwiKTtcbmNvbnN0IGV4ZWN1dGFibGVSdW50aW1lID1cbiAgY2hlY2tNZXRhZGF0YS5ydW50aW1lID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiBzdHJpbmcoY2hlY2tNZXRhZGF0YS5ydW50aW1lLCBcIkludmFsaWQgcnVudGltZSBuYW1lXCIpO1xuaWYgKGV4ZWN1dGFibGVSdW50aW1lICYmICEvXlthLXpBLVowLTldW2EtekEtWjAtOS5fKy1dKiQvLnRlc3QoZXhlY3V0YWJsZVJ1bnRpbWUpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG1hbmFnZWQgcnVudGltZSBleGVjdXRhYmxlXCIpO1xuY29uc3QgcHJlZml4ID0gbWV0YWRhdGEuYnVpbGRlciA9PT0gXCJuaXhcIiA/IFwibml4XCIgOiBcImdudVwiO1xuaWYgKCFuZXcgUmVnRXhwKGBeLyR7cHJlZml4fS9zdG9yZS9bYS16MC05XXszMn0tW0EtWmEtejAtOSsuXy1dKyRgKS50ZXN0KHBhY2thZ2VQYXRoKSlcbiAgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBwYWNrYWdlIHN0b3JlIGlkZW50aXR5XCIpO1xuY29uc3QgYmFzZSA9IG1ldGFkYXRhLmJ1aWxkZXIgPT09IFwibml4XCIgPyBuaXhJbWFnZSA6IHN0cmluZyhleHBlY3RlZC5pbWFnZSwgXCJNaXNzaW5nIHZlcmlmaWNhdGlvbiBpbWFnZVwiKTtcbmlmICghYmFzZSB8fCAhL0BzaGEyNTY6W2EtZjAtOV17NjR9JC8udGVzdChiYXNlKSkgdGhyb3cgbmV3IEVycm9yKFwiVmVyaWZpY2F0aW9uIHJlcXVpcmVzIGEgZGlnZXN0LXBpbm5lZCBiYXNlIGltYWdlXCIpO1xuY29uc3QgZG9ja2VyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX0RPQ0tFUiA/PyBcImRvY2tlclwiO1xuZnVuY3Rpb24gZXhlY3V0ZShcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiByZWFkb25seSBzdHJpbmdbXSxcbiAgb3B0aW9uczogT21pdDxTcGF3blN5bmNPcHRpb25zV2l0aFN0cmluZ0VuY29kaW5nLCBcImVuY29kaW5nXCI+ID0ge30sXG4pIHtcbiAgY29uc3QgcmVzdWx0ID0gc3Bhd25TeW5jKGNvbW1hbmQsIGFyZ3MsIHsgZW5jb2Rpbmc6IFwidXRmOFwiLCAuLi5vcHRpb25zIH0pO1xuICBpZiAocmVzdWx0LmVycm9yIHx8IHJlc3VsdC5zdGF0dXMgIT09IDApXG4gICAgdGhyb3cgbmV3IEVycm9yKGAke2NvbW1hbmR9IGZhaWxlZDogJHtTdHJpbmcocmVzdWx0LmVycm9yID8/IChyZXN1bHQuc3RkZXJyIHx8IHJlc3VsdC5zdGF0dXMpKX1gKTtcbiAgcmV0dXJuIHJlc3VsdC5zdGRvdXQudHJpbSgpO1xufVxuZnVuY3Rpb24gY29udGFpbmVyKGFyZ3M6IHN0cmluZ1tdLCBvcHRpb25zOiBPbWl0PFNwYXduU3luY09wdGlvbnNXaXRoU3RyaW5nRW5jb2RpbmcsIFwiZW5jb2RpbmdcIj4gPSB7fSkge1xuICByZXR1cm4gZXhlY3V0ZShkb2NrZXIsIGFyZ3MsIG9wdGlvbnMpO1xufVxuY29uc3QgbmFtZSA9IGB3b3JrYmVuY2gtcmVsZWFzZS0ke3JhbmRvbVVVSUQoKX1gO1xuY29uc3QgdGVtcG9yYXJ5ID0gbWtkdGVtcFN5bmMoam9pbih0bXBkaXIoKSwgXCJ3b3JrYmVuY2gtbWFuYWdlZC12ZXJpZnktXCIpKTtcbmxldCBjcmVhdGVkID0gZmFsc2U7XG50cnkge1xuICBjb250YWluZXIoW1wicHVsbFwiLCBiYXNlXSk7XG4gIGNvbnRhaW5lcihbXG4gICAgXCJjcmVhdGVcIixcbiAgICBcIi0tbmFtZVwiLFxuICAgIG5hbWUsXG4gICAgXCItLW5ldHdvcms9bm9uZVwiLFxuICAgIFwiLS1tb3VudFwiLFxuICAgIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtkaXJlY3Rvcnl9YCwgXCJkc3Q9L2FydGlmYWN0c1wiLCBcInJlYWRvbmx5XCIpLFxuICAgIGJhc2UsXG4gICAgXCJzbGVlcFwiLFxuICAgIFwiaW5maW5pdHlcIixcbiAgXSk7XG4gIGNyZWF0ZWQgPSB0cnVlO1xuICBjb250YWluZXIoW1wic3RhcnRcIiwgbmFtZV0pO1xuICBjb25zdCBiaW4gPSBtZXRhZGF0YS5idWlsZGVyID09PSBcIm5peFwiID8gYCR7cGFja2FnZVBhdGh9L2JpbmAgOiBcIi90bXAvcGFja2FnZS9iaW5cIjtcbiAgbGV0IHJ1bnRpbWUgPSBiaW47XG4gIGlmIChtZXRhZGF0YS5idWlsZGVyID09PSBcIm5peFwiKSB7XG4gICAgY29uc3QgaW5wdXQgPSBvcGVuU3luYyhqb2luKGRpcmVjdG9yeSwgXCJjbG9zdXJlLm5hclwiKSwgXCJyXCIpO1xuICAgIHRyeSB7XG4gICAgICBjb250YWluZXIoW1wiZXhlY1wiLCBcIi1pXCIsIG5hbWUsIFwibml4LXN0b3JlXCIsIFwiLS1pbXBvcnRcIl0sIHsgc3RkaW86IFtpbnB1dCwgXCJwaXBlXCIsIFwicGlwZVwiXSB9KTtcbiAgICB9IGZpbmFsbHkge1xuICAgICAgY2xvc2VTeW5jKGlucHV0KTtcbiAgICB9XG4gICAgY29udGFpbmVyKFtcImV4ZWNcIiwgbmFtZSwgXCJ0ZXN0XCIsIFwiLWRcIiwgcGFja2FnZVBhdGhdKTtcbiAgICBpZiAoZXhlY3V0YWJsZVJ1bnRpbWUpIHtcbiAgICAgIGNvbnN0IHByb3BhZ2F0ZWQgPSBjb250YWluZXIoW1wiZXhlY1wiLCBuYW1lLCBcImNhdFwiLCBgJHtwYWNrYWdlUGF0aH0vbml4LXN1cHBvcnQvcHJvcGFnYXRlZC1idWlsZC1pbnB1dHNgXSkuc3BsaXQoXG4gICAgICAgIC9cXHMrLyxcbiAgICAgICk7XG4gICAgICBjb25zdCBjYW5kaWRhdGVzID0gcHJvcGFnYXRlZC5maWx0ZXIoXG4gICAgICAgIChwYXRoKSA9PiBzcGF3blN5bmMoZG9ja2VyLCBbXCJleGVjXCIsIG5hbWUsIFwidGVzdFwiLCBcIi14XCIsIGAke3BhdGh9L2Jpbi8ke2V4ZWN1dGFibGVSdW50aW1lfWBdKS5zdGF0dXMgPT09IDAsXG4gICAgICApO1xuICAgICAgYXNzZXJ0LmVxdWFsKGNhbmRpZGF0ZXMubGVuZ3RoLCAxLCBcIkV4cGVjdGVkIG9uZSBzZWxlY3RlZCBydW50aW1lIGluIHRoZSByZWxlYXNlIGNsb3N1cmVcIik7XG4gICAgICBydW50aW1lID0gYCR7U3RyaW5nKGNhbmRpZGF0ZXNbMF0pfS9iaW5gO1xuICAgIH1cbiAgfSBlbHNlIHtcbiAgICBjb250YWluZXIoW1xuICAgICAgXCJleGVjXCIsXG4gICAgICBuYW1lLFxuICAgICAgXCJzaFwiLFxuICAgICAgXCItZXVcIixcbiAgICAgIFwiLWNcIixcbiAgICAgIFwibWtkaXIgL3RtcC9wYWNrYWdlOyB0YXIgLXh6ZiAvYXJ0aWZhY3RzL3BhY2thZ2UudGFyLmd6IC1DIC90bXAvcGFja2FnZVwiLFxuICAgIF0pO1xuICB9XG4gIGlmIChjaGVja01ldGFkYXRhLnNpdGUpIHtcbiAgICBpZiAoY2hlY2tNZXRhZGF0YS5zaXRlICE9PSBcInNoYXJlL3NpdGVcIikgdGhyb3cgbmV3IEVycm9yKFwiVW5zdXBwb3J0ZWQgc3RhdGljLXNpdGUgb3V0cHV0IHBhdGhcIik7XG4gICAgY29uc3QgcGF0aCA9IGAke21ldGFkYXRhLmJ1aWxkZXIgPT09IFwiZ3VpeFwiID8gXCIvdG1wL3BhY2thZ2VcIiA6IFwiXCJ9JHtwYWNrYWdlUGF0aH0vJHtjaGVja01ldGFkYXRhLnNpdGV9YDtcbiAgICBjb25zdCBzaXRlID0gam9pbih0ZW1wb3JhcnksIFwic2l0ZVwiKTtcbiAgICBjb250YWluZXIoW1xuICAgICAgXCJleGVjXCIsXG4gICAgICBuYW1lLFxuICAgICAgXCJzaFwiLFxuICAgICAgXCItZXVcIixcbiAgICAgIFwiLWNcIixcbiAgICAgICdta2RpciAvdG1wL3ZlcmlmaWVkLXNpdGU7IGNwIC1yIFwiJDFcIi8uIC90bXAvdmVyaWZpZWQtc2l0ZS87IGNobW9kIC1SIHUrcndYIC90bXAvdmVyaWZpZWQtc2l0ZScsXG4gICAgICBcInZlcmlmeS1zaXRlXCIsXG4gICAgICBwYXRoLFxuICAgIF0pO1xuICAgIGNvbnRhaW5lcihbXCJjcFwiLCBgJHtuYW1lfTovdG1wL3ZlcmlmaWVkLXNpdGVgLCBzaXRlXSk7XG4gICAgY29uc3Qgcm9vdCA9IHJlc29sdmUocmVxdWlyZWQocmVwb3NpdG9yeSwgXCJNaXNzaW5nIHNpdGUgdmVyaWZpZXIgcHJvamVjdFwiKSk7XG4gICAgY29uc3QgY2xpID0gcmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uL2Jpbi93b3JrYmVuY2gubWpzXCIpO1xuICAgIGNvbnN0IHNlbGVjdGVkUm9vdCA9IFtcIi0tcGF0aFwiLCByZWxhdGl2ZShyb290LCBzb3VyY2VSb290KS5zcGxpdChzZXApLmpvaW4oXCIvXCIpXTtcbiAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIFwidG9vbHNcIiwgXCJpbnN0YWxsXCIsIC4uLnNlbGVjdGVkUm9vdF0sIHsgY3dkOiByb290IH0pO1xuICAgIGNvbnN0IHNlbGVjdGlvbiA9IFsuLi5zZWxlY3RlZFJvb3QsIFwiLS1lbnZpcm9ubWVudFwiLCBcIm5hdGl2ZVwiXTtcbiAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIFwicHJlcGFyZVwiLCAuLi5zZWxlY3Rpb25dLCB7IGN3ZDogcm9vdCB9KTtcbiAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIFwiY2hlY2tcIiwgXCItLXJvbGVcIiwgXCJyZWxlYXNlLXZlcmlmeVwiLCBcIi0tbm8tY2FjaGVcIiwgLi4uc2VsZWN0aW9uXSwge1xuICAgICAgY3dkOiByb290LFxuICAgICAgZW52OiB7IC4uLnByb2Nlc3MuZW52LCBXT1JLQkVOQ0hfUkVMRUFTRV9BUlRJRkFDVDogdGVtcG9yYXJ5IH0sXG4gICAgfSk7XG4gIH0gZWxzZSB7XG4gICAgaWYgKCFBcnJheS5pc0FycmF5KGNoZWNrTWV0YWRhdGEuY29tbWFuZHMpIHx8ICFjaGVja01ldGFkYXRhLmNvbW1hbmRzLmxlbmd0aClcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIlJlbGVhc2UgdmVyaWZpY2F0aW9uIG11c3QgY29udGFpbiBiZWhhdmlvcmFsIGNvbW1hbmRzXCIpO1xuICAgIGZvciAoY29uc3QgdmFsdWUgb2YgY2hlY2tNZXRhZGF0YS5jb21tYW5kcykge1xuICAgICAgY29uc3QgY2hlY2sgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCByZWxlYXNlIGNvbW1hbmRcIik7XG4gICAgICBpZiAoIWlzU3RyaW5nQXJyYXkoY2hlY2suYXJndikgfHwgIWNoZWNrLmFyZ3YubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIHJlbGVhc2UgdmVyaWZpY2F0aW9uIGFyZ3VtZW50c1wiKTtcbiAgICAgIGNvbnN0IGFyZ3MgPSBjaGVjay5hcmd2Lm1hcCgodmFsdWUpID0+XG4gICAgICAgIHZhbHVlLnJlcGxhY2UoL1xceyhwYWNrYWdlfGJpbnxydW50aW1lKVxcfS9nLCAoXywga2V5OiBzdHJpbmcpID0+XG4gICAgICAgICAga2V5ID09PSBcInBhY2thZ2VcIiA/IHBhY2thZ2VQYXRoIDoga2V5ID09PSBcImJpblwiID8gYmluIDogcnVudGltZSxcbiAgICAgICAgKSxcbiAgICAgICk7XG4gICAgICBjb25zdCByZXN1bHQgPSBzcGF3blN5bmMoXG4gICAgICAgIGRvY2tlcixcbiAgICAgICAgW1wiZXhlY1wiLCBcIi0td29ya2RpclwiLCBcIi90bXBcIiwgXCItLWVudlwiLCBcIkdVSVhfRVhFQ1VUSU9OX0VOR0lORT1wcm9vdFwiLCBuYW1lLCAuLi5hcmdzXSxcbiAgICAgICAgeyBlbmNvZGluZzogXCJ1dGY4XCIgfSxcbiAgICAgICk7XG4gICAgICBpZiAocmVzdWx0LmVycm9yKSB0aHJvdyByZXN1bHQuZXJyb3I7XG4gICAgICBhc3NlcnQub2soTnVtYmVyLmlzSW50ZWdlcihyZXN1bHQuc3RhdHVzKSwgYFJlbGVhc2UgY29tbWFuZCBkaWQgbm90IGNvbXBsZXRlOiAke1N0cmluZyhyZXN1bHQuc2lnbmFsKX1gKTtcbiAgICAgIGlmIChjaGVjay5zdGF0dXMgPT09IFwibm9uemVyb1wiKSBhc3NlcnQubm90RXF1YWwocmVzdWx0LnN0YXR1cywgMCwgcmVzdWx0LnN0ZG91dCk7XG4gICAgICBlbHNlIGFzc2VydC5lcXVhbChyZXN1bHQuc3RhdHVzLCBjaGVjay5zdGF0dXMgPz8gMCwgcmVzdWx0LnN0ZGVyciB8fCByZXN1bHQuc3Rkb3V0IHx8IEpTT04uc3RyaW5naWZ5KGFyZ3MpKTtcbiAgICAgIGlmIChjaGVjay5zdGRvdXQgIT09IHVuZGVmaW5lZCkgYXNzZXJ0LmVxdWFsKHJlc3VsdC5zdGRvdXQsIGNoZWNrLnN0ZG91dCk7XG4gICAgfVxuICB9XG4gIGNvbnNvbGUubG9nKGBWZXJpZmllZCAke1N0cmluZyhtZXRhZGF0YS5idWlsZGVyKX0gcmVsZWFzZSBvZmZsaW5lIG91dHNpZGUgdGhlIGNoZWNrb3V0IGFuZCBob3N0IHN0b3Jlcy5gKTtcbn0gZmluYWxseSB7XG4gIGlmIChjcmVhdGVkKSBjb250YWluZXIoW1wicm1cIiwgXCItLWZvcmNlXCIsIG5hbWVdKTtcbiAgcm1TeW5jKHRlbXBvcmFyeSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxtQkFBbUI7QUFDNUIsU0FBUyxRQUFRLFVBQVUsUUFBUSxxQkFBcUI7QUFDeEQsU0FBa0QsaUJBQWlCO0FBQ25FLE9BQU8sWUFBWTtBQUVuQixTQUFTLGtCQUFrQjtBQUMzQixTQUFTLFVBQVUsV0FBVyxjQUFjLGFBQWEsY0FBYztBQUN2RSxTQUFTLGNBQWM7QUFDdkIsU0FBUyxNQUFNLFVBQVUsU0FBUyxXQUFXO0FBRTdDLE1BQU0sQ0FBQyxVQUFVLFFBQVEsVUFBVSxTQUFTLFVBQVUsSUFBSSxRQUFRLEtBQUssTUFBTSxDQUFDO0FBQzlFLE1BQU0sWUFBWSxRQUFRLFNBQVMsVUFBVSwwQkFBMEIsQ0FBQztBQUN4RSxNQUFNLGFBQWEsUUFBUSxTQUFTLFFBQVEsd0JBQXdCLENBQUM7QUFDckUsTUFBTSxXQUFXO0FBQUEsRUFDZixLQUFLLE1BQU0sYUFBYSxLQUFLLFdBQVcsc0JBQXNCLEdBQUcsTUFBTSxDQUFDO0FBQUEsRUFDeEU7QUFDRjtBQUNBLE1BQU0sZ0JBQWdCLE9BQU8sU0FBUyxPQUFPLGdDQUFnQztBQUM3RSxNQUFNLGNBQWMsT0FBTyxTQUFTLFNBQVMseUJBQXlCO0FBQ3RFLElBQUksU0FBUyxZQUFZLEtBQU0sWUFBWSxVQUFVLFlBQVksU0FBVSxTQUFTLFlBQVk7QUFDOUYsUUFBTSxJQUFJLE1BQU0sa0NBQWtDO0FBQ3BELE1BQU0sV0FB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R0FBRyxRQUFRLEtBQUssNEJBQTRCLFVBQVU7QUFBQSxJQUMvRCxDQUFDO0FBQUEsRUFDSCxPQUFPO0FBQ0wsUUFBSSxDQUFDLE1BQU0sUUFBUSxjQUFjLFFBQVEsS0FBSyxDQUFDLGNBQWMsU0FBUztBQUNwRSxZQUFNLElBQUksTUFBTSx1REFBdUQ7QUFDekUsZUFBVyxTQUFTLGNBQWMsVUFBVTtBQUMxQyxZQUFNLFFBQVEsT0FBTyxPQUFPLHlCQUF5QjtBQUNyRCxVQUFJLENBQUMsY0FBYyxNQUFNLElBQUksS0FBSyxDQUFDLE1BQU0sS0FBSyxPQUFRLE9BQU0sSUFBSSxNQUFNLHdDQUF3QztBQUM5RyxZQUFNLE9BQU8sTUFBTSxLQUFLO0FBQUEsUUFBSSxDQUFDQSxXQUMzQkEsT0FBTTtBQUFBLFVBQVE7QUFBQSxVQUE4QixDQUFDLEdBQUcsUUFDOUMsUUFBUSxZQUFZLGNBQWMsUUFBUSxRQUFRLE1BQU07QUFBQSxRQUMxRDtBQUFBLE1BQ0Y7QUFDQSxZQUFNLFNBQVM7QUFBQSxRQUNiO0FBQUEsUUFDQSxDQUFDLFFBQVEsYUFBYSxRQUFRLFNBQVMsK0JBQStCLE1BQU0sR0FBRyxJQUFJO0FBQUEsUUFDbkYsRUFBRSxVQUFVLE9BQU87QUFBQSxNQUNyQjtBQUNBLFVBQUksT0FBTyxNQUFPLE9BQU0sT0FBTztBQUMvQixhQUFPLEdBQUcsT0FBTyxVQUFVLE9BQU8sTUFBTSxHQUFHLHFDQUFxQyxPQUFPLE9BQU8sTUFBTSxDQUFDLEVBQUU7QUFDdkcsVUFBSSxNQUFNLFdBQVcsVUFBVyxRQUFPLFNBQVMsT0FBTyxRQUFRLEdBQUcsT0FBTyxNQUFNO0FBQUEsVUFDMUUsUUFBTyxNQUFNLE9BQU8sUUFBUSxNQUFNLFVBQVUsR0FBRyxPQUFPLFVBQVUsT0FBTyxVQUFVLEtBQUssVUFBVSxJQUFJLENBQUM7QUFDMUcsVUFBSSxNQUFNLFdBQVcsT0FBVyxRQUFPLE1BQU0sT0FBTyxRQUFRLE1BQU0sTUFBTTtBQUFBLElBQzFFO0FBQUEsRUFDRjtBQUNBLFVBQVEsSUFBSSxZQUFZLE9BQU8sU0FBUyxPQUFPLENBQUMsd0RBQXdEO0FBQzFHLFVBQUU7QUFDQSxNQUFJLFFBQVMsV0FBVSxDQUFDLE1BQU0sV0FBVyxJQUFJLENBQUM7QUFDOUMsU0FBTyxXQUFXLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQ3BEOyIsIm5hbWVzIjpbInZhbHVlIl0sImZpbGUiOiJzY3JpcHRzL3ZlcmlmeS1tYW5hZ2VkLm1qcyJ9
