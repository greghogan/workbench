// Generated from managed-inputs.mts; edit the TypeScript source.
import { isMainScript } from "./script-entry.mjs";
import { required, record, records, string } from "./values.mjs";
import { replaceManagedFiles } from "./managed-files.mjs";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseToml, parseAllDocuments } from "./runtime-parsers.mjs";
import { managedCheckInputs } from "./managed-check-inputs.mjs";
import { guixCheckInputs, nixCheckInputs } from "./managed-input-recipes.mjs";
function rustInputs(root) {
  const lock = parseToml(readFileSync(join(root, "Cargo.lock"), "utf8"));
  if (!Array.isArray(lock.package)) throw new Error("Cargo.lock has no package list");
  const crates = lock.package.map((entry) => record(entry, "Invalid locked Rust package")).filter((entry) => entry.source).map((entry) => ({
    source: string(entry.source, "Missing Rust source"),
    name: string(entry.name, "Missing crate name"),
    version: string(entry.version, "Missing crate version"),
    checksum: string(entry.checksum, "Missing crate checksum")
  }));
  for (const crate of crates)
    if (crate.source !== "registry+https://github.com/rust-lang/crates.io-index" || !/^[a-f0-9]{64}$/.test(crate.checksum))
      throw new Error(`Unsupported locked Rust source: ${crate.name}`);
  return ";; Generated from Cargo.lock by scripts/managed-inputs.mjs; do not edit.\n(use-modules (guix packages) (guix download) (guix base16))\n\n(list\n" + crates.map(
    (crate) => ` (list "rust-${crate.name}-${crate.version}"
       (origin
         (method url-fetch)
         (uri "https://static.crates.io/crates/${crate.name}/${crate.name}-${crate.version}.crate")
         (file-name "${crate.name}-${crate.version}.crate")
         (hash (content-hash (base16-string->bytevector "${crate.checksum}") sha256))))`
  ).join("\n") + ")\n";
}
function reactInputs(root) {
  const documents = parseAllDocuments(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
  for (const document of documents)
    if (document.errors.length) throw required(document.errors[0], "Missing YAML parse error");
  const packages = {};
  for (const document of documents)
    Object.assign(
      packages,
      record(record(document.toJSON(), "Invalid npm lock document").packages ?? {}, "Invalid npm package map")
    );
  const names = /* @__PURE__ */ new Set(["react", "react-dom", "scheduler"]);
  const inputs = Object.entries(packages).filter(([name]) => names.has(name.slice(0, name.lastIndexOf("@")))).map(([key, entry]) => {
    const integrity = string(
      record(record(entry, "Invalid npm package").resolution, "Missing npm resolution").integrity,
      "Missing npm integrity"
    );
    const at = key.lastIndexOf("@");
    const name = key.slice(0, at);
    const version = key.slice(at + 1);
    if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) throw new Error(`Missing locked npm integrity: ${key}`);
    return {
      name,
      version,
      url: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
      integrity
    };
  });
  if (inputs.length !== names.size || new Set(inputs.map((entry) => entry.name)).size !== names.size)
    throw new Error("The React release needs exactly one locked version of each runtime dependency");
  return JSON.stringify(inputs, null, 2) + "\n";
}
function managedInputRoots(root) {
  const projects = parseToml(readFileSync(join(root, "workbench/projects.toml"), "utf8"));
  return [
    ...new Set(
      records(projects.language_root, "Missing language roots").map(
        (entry) => string(entry.path, "Invalid language root")
      )
    )
  ];
}
function deriveManagedInputs(root, selected, registryBytes) {
  const outputs = [];
  const roots = managedInputRoots(root);
  if (selected !== void 0 && !roots.includes(selected)) throw new Error(`Unknown language root: ${selected}`);
  for (const [directory, file, generate] of [
    ["examples/languages/rust", "guix-crates.scm", rustInputs],
    ["examples/frameworks/react", "managed-dependencies.json", reactInputs]
  ]) {
    if (selected !== void 0 && selected !== directory) continue;
    const location = join(root, directory, file);
    const expected = generate(join(root, directory));
    outputs.push([location, expected]);
  }
  for (const directory of roots) {
    if (selected !== void 0 && selected !== directory) continue;
    for (const [file, expected] of [
      [
        "managed-check-inputs.json",
        `${JSON.stringify(managedCheckInputs(join(root, directory), registryBytes), null, 2)}
`
      ],
      ["check-inputs.scm", guixCheckInputs],
      ["check-inputs.nix", nixCheckInputs]
    ]) {
      const location = join(root, directory, file);
      outputs.push([location, expected]);
    }
  }
  return outputs;
}
if (isMainScript(import.meta.url)) {
  const { values } = parseArgs({ options: { check: { type: "boolean" }, path: { type: "string" } }, strict: true });
  const outputs = deriveManagedInputs(resolve(import.meta.dirname, ".."), values.path);
  if (values.check) {
    for (const [path, expected] of outputs)
      if (readFileSync(path, "utf8") !== expected) throw new Error(`${path}: regenerate managed inputs`);
  } else replaceManagedFiles(outputs);
}
export {
  deriveManagedInputs,
  managedInputRoots,
  reactInputs,
  rustInputs
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtaW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBpc01haW5TY3JpcHQgfSBmcm9tIFwiLi9zY3JpcHQtZW50cnkubWpzXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCByZWNvcmRzLCBzdHJpbmcgfSBmcm9tIFwiLi92YWx1ZXMubWpzXCI7XG5cbmltcG9ydCB7IHJlcGxhY2VNYW5hZ2VkRmlsZXMgfSBmcm9tIFwiLi9tYW5hZ2VkLWZpbGVzLm1qc1wiO1xuaW1wb3J0IHsgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4sIHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBwYXJzZUFyZ3MgfSBmcm9tIFwibm9kZTp1dGlsXCI7XG5pbXBvcnQgeyBwYXJzZVRvbWwsIHBhcnNlQWxsRG9jdW1lbnRzIH0gZnJvbSBcIi4vcnVudGltZS1wYXJzZXJzLm1qc1wiO1xuaW1wb3J0IHsgbWFuYWdlZENoZWNrSW5wdXRzIH0gZnJvbSBcIi4vbWFuYWdlZC1jaGVjay1pbnB1dHMubWpzXCI7XG5pbXBvcnQgeyBndWl4Q2hlY2tJbnB1dHMsIG5peENoZWNrSW5wdXRzIH0gZnJvbSBcIi4vbWFuYWdlZC1pbnB1dC1yZWNpcGVzLm1qc1wiO1xuXG4vLyBEZXJpdmUgYnVpbGRlciBhY3F1aXNpdGlvbiBpbnB1dHMgZnJvbSBsYW5ndWFnZSBsb2NrczsgbmV2ZXIgcmVzb2x2ZSBwYWNrYWdlIHZlcnNpb25zIGhlcmUuXG5leHBvcnQgZnVuY3Rpb24gcnVzdElucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHBhcnNlVG9tbChyZWFkRmlsZVN5bmMoam9pbihyb290LCBcIkNhcmdvLmxvY2tcIiksIFwidXRmOFwiKSk7XG4gIGlmICghQXJyYXkuaXNBcnJheShsb2NrLnBhY2thZ2UpKSB0aHJvdyBuZXcgRXJyb3IoXCJDYXJnby5sb2NrIGhhcyBubyBwYWNrYWdlIGxpc3RcIik7XG4gIGNvbnN0IGNyYXRlcyA9IGxvY2sucGFja2FnZVxuICAgIC5tYXAoKGVudHJ5KSA9PiByZWNvcmQoZW50cnksIFwiSW52YWxpZCBsb2NrZWQgUnVzdCBwYWNrYWdlXCIpKVxuICAgIC5maWx0ZXIoKGVudHJ5KSA9PiBlbnRyeS5zb3VyY2UpXG4gICAgLm1hcCgoZW50cnkpID0+ICh7XG4gICAgICBzb3VyY2U6IHN0cmluZyhlbnRyeS5zb3VyY2UsIFwiTWlzc2luZyBSdXN0IHNvdXJjZVwiKSxcbiAgICAgIG5hbWU6IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgY3JhdGUgbmFtZVwiKSxcbiAgICAgIHZlcnNpb246IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgY3JhdGUgdmVyc2lvblwiKSxcbiAgICAgIGNoZWNrc3VtOiBzdHJpbmcoZW50cnkuY2hlY2tzdW0sIFwiTWlzc2luZyBjcmF0ZSBjaGVja3N1bVwiKSxcbiAgICB9KSk7XG4gIGZvciAoY29uc3QgY3JhdGUgb2YgY3JhdGVzKVxuICAgIGlmIChcbiAgICAgIGNyYXRlLnNvdXJjZSAhPT0gXCJyZWdpc3RyeStodHRwczovL2dpdGh1Yi5jb20vcnVzdC1sYW5nL2NyYXRlcy5pby1pbmRleFwiIHx8XG4gICAgICAhL15bYS1mMC05XXs2NH0kLy50ZXN0KGNyYXRlLmNoZWNrc3VtKVxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIFJ1c3Qgc291cmNlOiAke2NyYXRlLm5hbWV9YCk7XG4gIHJldHVybiAoXG4gICAgXCI7OyBHZW5lcmF0ZWQgZnJvbSBDYXJnby5sb2NrIGJ5IHNjcmlwdHMvbWFuYWdlZC1pbnB1dHMubWpzOyBkbyBub3QgZWRpdC5cXG5cIiArXG4gICAgXCIodXNlLW1vZHVsZXMgKGd1aXggcGFja2FnZXMpIChndWl4IGRvd25sb2FkKSAoZ3VpeCBiYXNlMTYpKVxcblxcbihsaXN0XFxuXCIgK1xuICAgIGNyYXRlc1xuICAgICAgLm1hcChcbiAgICAgICAgKGNyYXRlKSA9PiBgIChsaXN0IFwicnVzdC0ke2NyYXRlLm5hbWV9LSR7Y3JhdGUudmVyc2lvbn1cIlxuICAgICAgIChvcmlnaW5cbiAgICAgICAgIChtZXRob2QgdXJsLWZldGNoKVxuICAgICAgICAgKHVyaSBcImh0dHBzOi8vc3RhdGljLmNyYXRlcy5pby9jcmF0ZXMvJHtjcmF0ZS5uYW1lfS8ke2NyYXRlLm5hbWV9LSR7Y3JhdGUudmVyc2lvbn0uY3JhdGVcIilcbiAgICAgICAgIChmaWxlLW5hbWUgXCIke2NyYXRlLm5hbWV9LSR7Y3JhdGUudmVyc2lvbn0uY3JhdGVcIilcbiAgICAgICAgIChoYXNoIChjb250ZW50LWhhc2ggKGJhc2UxNi1zdHJpbmctPmJ5dGV2ZWN0b3IgXCIke2NyYXRlLmNoZWNrc3VtfVwiKSBzaGEyNTYpKSkpYCxcbiAgICAgIClcbiAgICAgIC5qb2luKFwiXFxuXCIpICtcbiAgICBcIilcXG5cIlxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhY3RJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGRvY3VtZW50cyA9IHBhcnNlQWxsRG9jdW1lbnRzKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwicG5wbS1sb2NrLnlhbWxcIiksIFwidXRmOFwiKSk7XG4gIGZvciAoY29uc3QgZG9jdW1lbnQgb2YgZG9jdW1lbnRzKVxuICAgIGlmIChkb2N1bWVudC5lcnJvcnMubGVuZ3RoKSB0aHJvdyByZXF1aXJlZChkb2N1bWVudC5lcnJvcnNbMF0sIFwiTWlzc2luZyBZQU1MIHBhcnNlIGVycm9yXCIpO1xuICBjb25zdCBwYWNrYWdlczogUmVjb3JkPHN0cmluZywgdW5rbm93bj4gPSB7fTtcbiAgZm9yIChjb25zdCBkb2N1bWVudCBvZiBkb2N1bWVudHMpXG4gICAgT2JqZWN0LmFzc2lnbihcbiAgICAgIHBhY2thZ2VzLFxuICAgICAgcmVjb3JkKHJlY29yZChkb2N1bWVudC50b0pTT04oKSwgXCJJbnZhbGlkIG5wbSBsb2NrIGRvY3VtZW50XCIpLnBhY2thZ2VzID8/IHt9LCBcIkludmFsaWQgbnBtIHBhY2thZ2UgbWFwXCIpLFxuICAgICk7XG4gIGNvbnN0IG5hbWVzID0gbmV3IFNldChbXCJyZWFjdFwiLCBcInJlYWN0LWRvbVwiLCBcInNjaGVkdWxlclwiXSk7XG4gIGNvbnN0IGlucHV0cyA9IE9iamVjdC5lbnRyaWVzKHBhY2thZ2VzKVxuICAgIC5maWx0ZXIoKFtuYW1lXSkgPT4gbmFtZXMuaGFzKG5hbWUuc2xpY2UoMCwgbmFtZS5sYXN0SW5kZXhPZihcIkBcIikpKSlcbiAgICAubWFwKChba2V5LCBlbnRyeV0pID0+IHtcbiAgICAgIGNvbnN0IGludGVncml0eSA9IHN0cmluZyhcbiAgICAgICAgcmVjb3JkKHJlY29yZChlbnRyeSwgXCJJbnZhbGlkIG5wbSBwYWNrYWdlXCIpLnJlc29sdXRpb24sIFwiTWlzc2luZyBucG0gcmVzb2x1dGlvblwiKS5pbnRlZ3JpdHksXG4gICAgICAgIFwiTWlzc2luZyBucG0gaW50ZWdyaXR5XCIsXG4gICAgICApO1xuICAgICAgY29uc3QgYXQgPSBrZXkubGFzdEluZGV4T2YoXCJAXCIpO1xuICAgICAgY29uc3QgbmFtZSA9IGtleS5zbGljZSgwLCBhdCk7XG4gICAgICBjb25zdCB2ZXJzaW9uID0ga2V5LnNsaWNlKGF0ICsgMSk7XG4gICAgICBpZiAoIS9ec2hhNTEyLVtBLVphLXowLTkrL10rPSokLy50ZXN0KGludGVncml0eSkpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyBsb2NrZWQgbnBtIGludGVncml0eTogJHtrZXl9YCk7XG4gICAgICByZXR1cm4ge1xuICAgICAgICBuYW1lLFxuICAgICAgICB2ZXJzaW9uLFxuICAgICAgICB1cmw6IGBodHRwczovL3JlZ2lzdHJ5Lm5wbWpzLm9yZy8ke25hbWV9Ly0vJHtuYW1lfS0ke3ZlcnNpb259LnRnemAsXG4gICAgICAgIGludGVncml0eTogaW50ZWdyaXR5LFxuICAgICAgfTtcbiAgICB9KTtcbiAgaWYgKGlucHV0cy5sZW5ndGggIT09IG5hbWVzLnNpemUgfHwgbmV3IFNldChpbnB1dHMubWFwKChlbnRyeSkgPT4gZW50cnkubmFtZSkpLnNpemUgIT09IG5hbWVzLnNpemUpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIFJlYWN0IHJlbGVhc2UgbmVlZHMgZXhhY3RseSBvbmUgbG9ja2VkIHZlcnNpb24gb2YgZWFjaCBydW50aW1lIGRlcGVuZGVuY3lcIik7XG4gIHJldHVybiBKU09OLnN0cmluZ2lmeShpbnB1dHMsIG51bGwsIDIpICsgXCJcXG5cIjtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG1hbmFnZWRJbnB1dFJvb3RzKHJvb3Q6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgY29uc3QgcHJvamVjdHMgPSBwYXJzZVRvbWwocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJ3b3JrYmVuY2gvcHJvamVjdHMudG9tbFwiKSwgXCJ1dGY4XCIpKTtcbiAgcmV0dXJuIFtcbiAgICAuLi5uZXcgU2V0KFxuICAgICAgcmVjb3Jkcyhwcm9qZWN0cy5sYW5ndWFnZV9yb290LCBcIk1pc3NpbmcgbGFuZ3VhZ2Ugcm9vdHNcIikubWFwKChlbnRyeSkgPT5cbiAgICAgICAgc3RyaW5nKGVudHJ5LnBhdGgsIFwiSW52YWxpZCBsYW5ndWFnZSByb290XCIpLFxuICAgICAgKSxcbiAgICApLFxuICBdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZGVyaXZlTWFuYWdlZElucHV0cyhyb290OiBzdHJpbmcsIHNlbGVjdGVkPzogc3RyaW5nLCByZWdpc3RyeUJ5dGVzPzogQnVmZmVyKTogW3N0cmluZywgc3RyaW5nXVtdIHtcbiAgY29uc3Qgb3V0cHV0czogW3N0cmluZywgc3RyaW5nXVtdID0gW107XG4gIGNvbnN0IHJvb3RzID0gbWFuYWdlZElucHV0Um9vdHMocm9vdCk7XG4gIGlmIChzZWxlY3RlZCAhPT0gdW5kZWZpbmVkICYmICFyb290cy5pbmNsdWRlcyhzZWxlY3RlZCkpIHRocm93IG5ldyBFcnJvcihgVW5rbm93biBsYW5ndWFnZSByb290OiAke3NlbGVjdGVkfWApO1xuICBmb3IgKGNvbnN0IFtkaXJlY3RvcnksIGZpbGUsIGdlbmVyYXRlXSBvZiBbXG4gICAgW1wiZXhhbXBsZXMvbGFuZ3VhZ2VzL3J1c3RcIiwgXCJndWl4LWNyYXRlcy5zY21cIiwgcnVzdElucHV0c10sXG4gICAgW1wiZXhhbXBsZXMvZnJhbWV3b3Jrcy9yZWFjdFwiLCBcIm1hbmFnZWQtZGVwZW5kZW5jaWVzLmpzb25cIiwgcmVhY3RJbnB1dHNdLFxuICBdIGFzIGNvbnN0KSB7XG4gICAgaWYgKHNlbGVjdGVkICE9PSB1bmRlZmluZWQgJiYgc2VsZWN0ZWQgIT09IGRpcmVjdG9yeSkgY29udGludWU7XG4gICAgY29uc3QgbG9jYXRpb24gPSBqb2luKHJvb3QsIGRpcmVjdG9yeSwgZmlsZSk7XG4gICAgY29uc3QgZXhwZWN0ZWQgPSBnZW5lcmF0ZShqb2luKHJvb3QsIGRpcmVjdG9yeSkpO1xuICAgIG91dHB1dHMucHVzaChbbG9jYXRpb24sIGV4cGVjdGVkXSk7XG4gIH1cbiAgZm9yIChjb25zdCBkaXJlY3Rvcnkgb2Ygcm9vdHMpIHtcbiAgICBpZiAoc2VsZWN0ZWQgIT09IHVuZGVmaW5lZCAmJiBzZWxlY3RlZCAhPT0gZGlyZWN0b3J5KSBjb250aW51ZTtcbiAgICBmb3IgKGNvbnN0IFtmaWxlLCBleHBlY3RlZF0gb2YgW1xuICAgICAgW1xuICAgICAgICBcIm1hbmFnZWQtY2hlY2staW5wdXRzLmpzb25cIixcbiAgICAgICAgYCR7SlNPTi5zdHJpbmdpZnkobWFuYWdlZENoZWNrSW5wdXRzKGpvaW4ocm9vdCwgZGlyZWN0b3J5KSwgcmVnaXN0cnlCeXRlcyksIG51bGwsIDIpfVxcbmAsXG4gICAgICBdLFxuICAgICAgW1wiY2hlY2staW5wdXRzLnNjbVwiLCBndWl4Q2hlY2tJbnB1dHNdLFxuICAgICAgW1wiY2hlY2staW5wdXRzLm5peFwiLCBuaXhDaGVja0lucHV0c10sXG4gICAgXSBhcyBjb25zdCkge1xuICAgICAgY29uc3QgbG9jYXRpb24gPSBqb2luKHJvb3QsIGRpcmVjdG9yeSwgZmlsZSk7XG4gICAgICBvdXRwdXRzLnB1c2goW2xvY2F0aW9uLCBleHBlY3RlZF0pO1xuICAgIH1cbiAgfVxuICByZXR1cm4gb3V0cHV0cztcbn1cblxuaWYgKGlzTWFpblNjcmlwdChpbXBvcnQubWV0YS51cmwpKSB7XG4gIGNvbnN0IHsgdmFsdWVzIH0gPSBwYXJzZUFyZ3MoeyBvcHRpb25zOiB7IGNoZWNrOiB7IHR5cGU6IFwiYm9vbGVhblwiIH0sIHBhdGg6IHsgdHlwZTogXCJzdHJpbmdcIiB9IH0sIHN0cmljdDogdHJ1ZSB9KTtcbiAgY29uc3Qgb3V0cHV0cyA9IGRlcml2ZU1hbmFnZWRJbnB1dHMocmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uXCIpLCB2YWx1ZXMucGF0aCk7XG4gIGlmICh2YWx1ZXMuY2hlY2spIHtcbiAgICBmb3IgKGNvbnN0IFtwYXRoLCBleHBlY3RlZF0gb2Ygb3V0cHV0cylcbiAgICAgIGlmIChyZWFkRmlsZVN5bmMocGF0aCwgXCJ1dGY4XCIpICE9PSBleHBlY3RlZCkgdGhyb3cgbmV3IEVycm9yKGAke3BhdGh9OiByZWdlbmVyYXRlIG1hbmFnZWQgaW5wdXRzYCk7XG4gIH0gZWxzZSByZXBsYWNlTWFuYWdlZEZpbGVzKG91dHB1dHMpO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxVQUFVLFFBQVEsU0FBUyxjQUFjO0FBRWxELFNBQVMsMkJBQTJCO0FBQ3BDLFNBQVMsb0JBQW9CO0FBQzdCLFNBQVMsTUFBTSxlQUFlO0FBQzlCLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsV0FBVyx5QkFBeUI7QUFDN0MsU0FBUywwQkFBMEI7QUFDbkMsU0FBUyxpQkFBaUIsc0JBQXNCO0FBR3pDLFNBQVMsV0FBVyxNQUFjO0FBQ3ZDLFFBQU0sT0FBTyxVQUFVLGFBQWEsS0FBSyxNQUFNLFlBQVksR0FBRyxNQUFNLENBQUM7QUFDckUsTUFBSSxDQUFDLE1BQU0sUUFBUSxLQUFLLE9BQU8sRUFBRyxPQUFNLElBQUksTUFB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LFFBQVEsU0FBUyxlQUFlLHdCQUF3QixFQUFFO0FBQUEsUUFBSSxDQUFDLFVBQzdELE9BQU8sTUFBTSxNQUFNLHVCQUF1QjtBQUFBLE1BQzVDO0FBQUEsSUFDRjtBQUFBLEVBQ0Y7QUFDRjtBQUVPLFNBQVMsb0JBQW9CLE1BQWMsVUFBbUIsZUFBNEM7QUFDL0csUUFBTSxVQUE4QixDQUFDO0FBQ3JDLFFBQU0sUUFBUSxrQkFBa0IsSUFBSTtBQUNwQyxNQUFJLGFBQWEsVUFBYSxDQUFDLE1BQU0sU0FBUyxRQUFRLEVBQUcsT0FBTSxJQUFJLE1BQU0sMEJBQTBCLFFBQVEsRUFBRTtBQUM3RyxhQUFXLENBQUMsV0FBVyxNQUFNLFFBQVEsS0FBSztBQUFBLElBQ3hDLENBQUMsMkJBQTJCLG1CQUFtQixVQUFVO0FBQUEsSUFDekQsQ0FBQyw2QkFBNkIsNkJBQTZCLFdBQVc7QUFBQSxFQUN4RSxHQUFZO0FBQ1YsUUFBSSxhQUFhLFVBQWEsYUFBYSxVQUFXO0FBQ3RELFVBQU0sV0FBVyxLQUFLLE1BQU0sV0FBVyxJQUFJO0FBQzNDLFVBQU0sV0FBVyxTQUFTLEtBQUssTUFBTSxTQUFTLENBQUM7QUFDL0MsWUFBUSxLQUFLLENBQUMsVUFBVSxRQUFRLENBQUM7QUFBQSxFQUNuQztBQUNBLGFBQVcsYUFBYSxPQUFPO0FBQzdCLFFBQUksYUFBYSxVQUFhLGFBQWEsVUFBVztBQUN0RCxlQUFXLENBQUMsTUFBTSxRQUFRLEtBQUs7QUFBQSxNQUM3QjtBQUFBLFFBQ0U7QUFBQSxRQUNBLEdBQUcsS0FBSyxVQUFVLG1CQUFtQixLQUFLLE1BQU0sU0FBUyxHQUFHLGFBQWEsR0FBRyxNQUFNLENBQUMsQ0FBQztBQUFBO0FBQUEsTUFDdEY7QUFBQSxNQUNBLENBQUMsb0JBQW9CLGVBQWU7QUFBQSxNQUNwQyxDQUFDLG9CQUFvQixjQUFjO0FBQUEsSUFDckMsR0FBWTtBQUNWLFlBQU0sV0FBVyxLQUFLLE1BQU0sV0FBVyxJQUFJO0FBQzNDLGNBQVEsS0FBSyxDQUFDLFVBQVUsUUFBUSxDQUFDO0FBQUEsSUFDbkM7QUFBQSxFQUNGO0FBQ0EsU0FBTztBQUNUO0FBRUEsSUFBSSxhQUFhLFlBQVksR0FBRyxHQUFHO0FBQ2pDLFFBQU0sRUFBRSxPQUFPLElBQUksVUFBVSxFQUFFLFNBQVMsRUFBRSxPQUFPLEVBQUUsTUFBTSxVQUFVLEdBQUcsTUFBTSxFQUFFLE1BQU0sU0FBUyxFQUFFLEdBQUcsUUFBUSxLQUFLLENBQUM7QUFDaEgsUUFBTSxVQUFVLG9CQUFvQixRQUFRLFlBQVksU0FBUyxJQUFJLEdBQUcsT0FBTyxJQUFJO0FBQ25GLE1BQUksT0FBTyxPQUFPO0FBQ2hCLGVBQVcsQ0FBQyxNQUFNLFFBQVEsS0FBSztBQUM3QixVQUFJLGFBQWEsTUFBTSxNQUFNLE1BQU0sU0FBVSxPQUFNLElBQUksTUFBTSxHQUFHLElBQUksNkJBQTZCO0FBQUEsRUFDckcsTUFBTyxxQkFBb0IsT0FBTztBQUNwQzsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL21hbmFnZWQtaW5wdXRzLm1qcyJ9
