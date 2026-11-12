// Generated from managed-inputs.mts; edit the TypeScript source.
import { isMainScript } from "./script-entry.mjs";
import { required, record, records, string } from "../app/src/core/runtime/values.mjs";
import { replaceManagedFiles } from "./managed-files.mjs";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseToml, parseAllDocuments } from "../app/src/core/configuration/runtime-parsers.mjs";
import { managedCheckInputs } from "../app/src/core/execution/environments/managed/managed-check-inputs.mjs";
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtaW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBpc01haW5TY3JpcHQgfSBmcm9tIFwiLi9zY3JpcHQtZW50cnkubWpzXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCByZWNvcmRzLCBzdHJpbmcgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuXG5pbXBvcnQgeyByZXBsYWNlTWFuYWdlZEZpbGVzIH0gZnJvbSBcIi4vbWFuYWdlZC1maWxlcy5tanNcIjtcbmltcG9ydCB7IHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBqb2luLCByZXNvbHZlIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGFyc2VBcmdzIH0gZnJvbSBcIm5vZGU6dXRpbFwiO1xuaW1wb3J0IHsgcGFyc2VUb21sLCBwYXJzZUFsbERvY3VtZW50cyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvY29uZmlndXJhdGlvbi9ydW50aW1lLXBhcnNlcnMubWpzXCI7XG5pbXBvcnQgeyBtYW5hZ2VkQ2hlY2tJbnB1dHMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNoZWNrLWlucHV0cy5tanNcIjtcbmltcG9ydCB7IGd1aXhDaGVja0lucHV0cywgbml4Q2hlY2tJbnB1dHMgfSBmcm9tIFwiLi9tYW5hZ2VkLWlucHV0LXJlY2lwZXMubWpzXCI7XG5cbi8vIERlcml2ZSBidWlsZGVyIGFjcXVpc2l0aW9uIGlucHV0cyBmcm9tIGxhbmd1YWdlIGxvY2tzOyBuZXZlciByZXNvbHZlIHBhY2thZ2UgdmVyc2lvbnMgaGVyZS5cbmV4cG9ydCBmdW5jdGlvbiBydXN0SW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwiQ2FyZ28ubG9ja1wiKSwgXCJ1dGY4XCIpKTtcbiAgaWYgKCFBcnJheS5pc0FycmF5KGxvY2sucGFja2FnZSkpIHRocm93IG5ldyBFcnJvcihcIkNhcmdvLmxvY2sgaGFzIG5vIHBhY2thZ2UgbGlzdFwiKTtcbiAgY29uc3QgY3JhdGVzID0gbG9jay5wYWNrYWdlXG4gICAgLm1hcCgoZW50cnkpID0+IHJlY29yZChlbnRyeSwgXCJJbnZhbGlkIGxvY2tlZCBSdXN0IHBhY2thZ2VcIikpXG4gICAgLmZpbHRlcigoZW50cnkpID0+IGVudHJ5LnNvdXJjZSlcbiAgICAubWFwKChlbnRyeSkgPT4gKHtcbiAgICAgIHNvdXJjZTogc3RyaW5nKGVudHJ5LnNvdXJjZSwgXCJNaXNzaW5nIFJ1c3Qgc291cmNlXCIpLFxuICAgICAgbmFtZTogc3RyaW5nKGVudHJ5Lm5hbWUsIFwiTWlzc2luZyBjcmF0ZSBuYW1lXCIpLFxuICAgICAgdmVyc2lvbjogc3RyaW5nKGVudHJ5LnZlcnNpb24sIFwiTWlzc2luZyBjcmF0ZSB2ZXJzaW9uXCIpLFxuICAgICAgY2hlY2tzdW06IHN0cmluZyhlbnRyeS5jaGVja3N1bSwgXCJNaXNzaW5nIGNyYXRlIGNoZWNrc3VtXCIpLFxuICAgIH0pKTtcbiAgZm9yIChjb25zdCBjcmF0ZSBvZiBjcmF0ZXMpXG4gICAgaWYgKFxuICAgICAgY3JhdGUuc291cmNlICE9PSBcInJlZ2lzdHJ5K2h0dHBzOi8vZ2l0aHViLmNvbS9ydXN0LWxhbmcvY3JhdGVzLmlvLWluZGV4XCIgfHxcbiAgICAgICEvXlthLWYwLTldezY0fSQvLnRlc3QoY3JhdGUuY2hlY2tzdW0pXG4gICAgKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBVbnN1cHBvcnRlZCBsb2NrZWQgUnVzdCBzb3VyY2U6ICR7Y3JhdGUubmFtZX1gKTtcbiAgcmV0dXJuIChcbiAgICBcIjs7IEdlbmVyYXRlZCBmcm9tIENhcmdvLmxvY2sgYnkgc2NyaXB0cy9tYW5hZ2VkLWlucHV0cy5tanM7IGRvIG5vdCBlZGl0LlxcblwiICtcbiAgICBcIih1c2UtbW9kdWxlcyAoZ3VpeCBwYWNrYWdlcykgKGd1aXggZG93bmxvYWQpIChndWl4IGJhc2UxNikpXFxuXFxuKGxpc3RcXG5cIiArXG4gICAgY3JhdGVzXG4gICAgICAubWFwKFxuICAgICAgICAoY3JhdGUpID0+IGAgKGxpc3QgXCJydXN0LSR7Y3JhdGUubmFtZX0tJHtjcmF0ZS52ZXJzaW9ufVwiXG4gICAgICAgKG9yaWdpblxuICAgICAgICAgKG1ldGhvZCB1cmwtZmV0Y2gpXG4gICAgICAgICAodXJpIFwiaHR0cHM6Ly9zdGF0aWMuY3JhdGVzLmlvL2NyYXRlcy8ke2NyYXRlLm5hbWV9LyR7Y3JhdGUubmFtZX0tJHtjcmF0ZS52ZXJzaW9ufS5jcmF0ZVwiKVxuICAgICAgICAgKGZpbGUtbmFtZSBcIiR7Y3JhdGUubmFtZX0tJHtjcmF0ZS52ZXJzaW9ufS5jcmF0ZVwiKVxuICAgICAgICAgKGhhc2ggKGNvbnRlbnQtaGFzaCAoYmFzZTE2LXN0cmluZy0+Ynl0ZXZlY3RvciBcIiR7Y3JhdGUuY2hlY2tzdW19XCIpIHNoYTI1NikpKSlgLFxuICAgICAgKVxuICAgICAgLmpvaW4oXCJcXG5cIikgK1xuICAgIFwiKVxcblwiXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFjdElucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgZG9jdW1lbnRzID0gcGFyc2VBbGxEb2N1bWVudHMocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKSwgXCJ1dGY4XCIpKTtcbiAgZm9yIChjb25zdCBkb2N1bWVudCBvZiBkb2N1bWVudHMpXG4gICAgaWYgKGRvY3VtZW50LmVycm9ycy5sZW5ndGgpIHRocm93IHJlcXVpcmVkKGRvY3VtZW50LmVycm9yc1swXSwgXCJNaXNzaW5nIFlBTUwgcGFyc2UgZXJyb3JcIik7XG4gIGNvbnN0IHBhY2thZ2VzOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiA9IHt9O1xuICBmb3IgKGNvbnN0IGRvY3VtZW50IG9mIGRvY3VtZW50cylcbiAgICBPYmplY3QuYXNzaWduKFxuICAgICAgcGFja2FnZXMsXG4gICAgICByZWNvcmQocmVjb3JkKGRvY3VtZW50LnRvSlNPTigpLCBcIkludmFsaWQgbnBtIGxvY2sgZG9jdW1lbnRcIikucGFja2FnZXMgPz8ge30sIFwiSW52YWxpZCBucG0gcGFja2FnZSBtYXBcIiksXG4gICAgKTtcbiAgY29uc3QgbmFtZXMgPSBuZXcgU2V0KFtcInJlYWN0XCIsIFwicmVhY3QtZG9tXCIsIFwic2NoZWR1bGVyXCJdKTtcbiAgY29uc3QgaW5wdXRzID0gT2JqZWN0LmVudHJpZXMocGFja2FnZXMpXG4gICAgLmZpbHRlcigoW25hbWVdKSA9PiBuYW1lcy5oYXMobmFtZS5zbGljZSgwLCBuYW1lLmxhc3RJbmRleE9mKFwiQFwiKSkpKVxuICAgIC5tYXAoKFtrZXksIGVudHJ5XSkgPT4ge1xuICAgICAgY29uc3QgaW50ZWdyaXR5ID0gc3RyaW5nKFxuICAgICAgICByZWNvcmQocmVjb3JkKGVudHJ5LCBcIkludmFsaWQgbnBtIHBhY2thZ2VcIikucmVzb2x1dGlvbiwgXCJNaXNzaW5nIG5wbSByZXNvbHV0aW9uXCIpLmludGVncml0eSxcbiAgICAgICAgXCJNaXNzaW5nIG5wbSBpbnRlZ3JpdHlcIixcbiAgICAgICk7XG4gICAgICBjb25zdCBhdCA9IGtleS5sYXN0SW5kZXhPZihcIkBcIik7XG4gICAgICBjb25zdCBuYW1lID0ga2V5LnNsaWNlKDAsIGF0KTtcbiAgICAgIGNvbnN0IHZlcnNpb24gPSBrZXkuc2xpY2UoYXQgKyAxKTtcbiAgICAgIGlmICghL15zaGE1MTItW0EtWmEtejAtOSsvXSs9KiQvLnRlc3QoaW50ZWdyaXR5KSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIGxvY2tlZCBucG0gaW50ZWdyaXR5OiAke2tleX1gKTtcbiAgICAgIHJldHVybiB7XG4gICAgICAgIG5hbWUsXG4gICAgICAgIHZlcnNpb24sXG4gICAgICAgIHVybDogYGh0dHBzOi8vcmVnaXN0cnkubnBtanMub3JnLyR7bmFtZX0vLS8ke25hbWV9LSR7dmVyc2lvbn0udGd6YCxcbiAgICAgICAgaW50ZWdyaXR5OiBpbnRlZ3JpdHksXG4gICAgICB9O1xuICAgIH0pO1xuICBpZiAoaW5wdXRzLmxlbmd0aCAhPT0gbmFtZXMuc2l6ZSB8fCBuZXcgU2V0KGlucHV0cy5tYXAoKGVudHJ5KSA9PiBlbnRyeS5uYW1lKSkuc2l6ZSAhPT0gbmFtZXMuc2l6ZSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgUmVhY3QgcmVsZWFzZSBuZWVkcyBleGFjdGx5IG9uZSBsb2NrZWQgdmVyc2lvbiBvZiBlYWNoIHJ1bnRpbWUgZGVwZW5kZW5jeVwiKTtcbiAgcmV0dXJuIEpTT04uc3RyaW5naWZ5KGlucHV0cywgbnVsbCwgMikgKyBcIlxcblwiO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbWFuYWdlZElucHV0Um9vdHMocm9vdDogc3RyaW5nKTogc3RyaW5nW10ge1xuICBjb25zdCBwcm9qZWN0cyA9IHBhcnNlVG9tbChyZWFkRmlsZVN5bmMoam9pbihyb290LCBcIndvcmtiZW5jaC9wcm9qZWN0cy50b21sXCIpLCBcInV0ZjhcIikpO1xuICByZXR1cm4gW1xuICAgIC4uLm5ldyBTZXQoXG4gICAgICByZWNvcmRzKHByb2plY3RzLmxhbmd1YWdlX3Jvb3QsIFwiTWlzc2luZyBsYW5ndWFnZSByb290c1wiKS5tYXAoKGVudHJ5KSA9PlxuICAgICAgICBzdHJpbmcoZW50cnkucGF0aCwgXCJJbnZhbGlkIGxhbmd1YWdlIHJvb3RcIiksXG4gICAgICApLFxuICAgICksXG4gIF07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBkZXJpdmVNYW5hZ2VkSW5wdXRzKHJvb3Q6IHN0cmluZywgc2VsZWN0ZWQ/OiBzdHJpbmcsIHJlZ2lzdHJ5Qnl0ZXM/OiBCdWZmZXIpOiBbc3RyaW5nLCBzdHJpbmddW10ge1xuICBjb25zdCBvdXRwdXRzOiBbc3RyaW5nLCBzdHJpbmddW10gPSBbXTtcbiAgY29uc3Qgcm9vdHMgPSBtYW5hZ2VkSW5wdXRSb290cyhyb290KTtcbiAgaWYgKHNlbGVjdGVkICE9PSB1bmRlZmluZWQgJiYgIXJvb3RzLmluY2x1ZGVzKHNlbGVjdGVkKSkgdGhyb3cgbmV3IEVycm9yKGBVbmtub3duIGxhbmd1YWdlIHJvb3Q6ICR7c2VsZWN0ZWR9YCk7XG4gIGZvciAoY29uc3QgW2RpcmVjdG9yeSwgZmlsZSwgZ2VuZXJhdGVdIG9mIFtcbiAgICBbXCJleGFtcGxlcy9sYW5ndWFnZXMvcnVzdFwiLCBcImd1aXgtY3JhdGVzLnNjbVwiLCBydXN0SW5wdXRzXSxcbiAgICBbXCJleGFtcGxlcy9mcmFtZXdvcmtzL3JlYWN0XCIsIFwibWFuYWdlZC1kZXBlbmRlbmNpZXMuanNvblwiLCByZWFjdElucHV0c10sXG4gIF0gYXMgY29uc3QpIHtcbiAgICBpZiAoc2VsZWN0ZWQgIT09IHVuZGVmaW5lZCAmJiBzZWxlY3RlZCAhPT0gZGlyZWN0b3J5KSBjb250aW51ZTtcbiAgICBjb25zdCBsb2NhdGlvbiA9IGpvaW4ocm9vdCwgZGlyZWN0b3J5LCBmaWxlKTtcbiAgICBjb25zdCBleHBlY3RlZCA9IGdlbmVyYXRlKGpvaW4ocm9vdCwgZGlyZWN0b3J5KSk7XG4gICAgb3V0cHV0cy5wdXNoKFtsb2NhdGlvbiwgZXhwZWN0ZWRdKTtcbiAgfVxuICBmb3IgKGNvbnN0IGRpcmVjdG9yeSBvZiByb290cykge1xuICAgIGlmIChzZWxlY3RlZCAhPT0gdW5kZWZpbmVkICYmIHNlbGVjdGVkICE9PSBkaXJlY3RvcnkpIGNvbnRpbnVlO1xuICAgIGZvciAoY29uc3QgW2ZpbGUsIGV4cGVjdGVkXSBvZiBbXG4gICAgICBbXG4gICAgICAgIFwibWFuYWdlZC1jaGVjay1pbnB1dHMuanNvblwiLFxuICAgICAgICBgJHtKU09OLnN0cmluZ2lmeShtYW5hZ2VkQ2hlY2tJbnB1dHMoam9pbihyb290LCBkaXJlY3RvcnkpLCByZWdpc3RyeUJ5dGVzKSwgbnVsbCwgMil9XFxuYCxcbiAgICAgIF0sXG4gICAgICBbXCJjaGVjay1pbnB1dHMuc2NtXCIsIGd1aXhDaGVja0lucHV0c10sXG4gICAgICBbXCJjaGVjay1pbnB1dHMubml4XCIsIG5peENoZWNrSW5wdXRzXSxcbiAgICBdIGFzIGNvbnN0KSB7XG4gICAgICBjb25zdCBsb2NhdGlvbiA9IGpvaW4ocm9vdCwgZGlyZWN0b3J5LCBmaWxlKTtcbiAgICAgIG91dHB1dHMucHVzaChbbG9jYXRpb24sIGV4cGVjdGVkXSk7XG4gICAgfVxuICB9XG4gIHJldHVybiBvdXRwdXRzO1xufVxuXG5pZiAoaXNNYWluU2NyaXB0KGltcG9ydC5tZXRhLnVybCkpIHtcbiAgY29uc3QgeyB2YWx1ZXMgfSA9IHBhcnNlQXJncyh7IG9wdGlvbnM6IHsgY2hlY2s6IHsgdHlwZTogXCJib29sZWFuXCIgfSwgcGF0aDogeyB0eXBlOiBcInN0cmluZ1wiIH0gfSwgc3RyaWN0OiB0cnVlIH0pO1xuICBjb25zdCBvdXRwdXRzID0gZGVyaXZlTWFuYWdlZElucHV0cyhyZXNvbHZlKGltcG9ydC5tZXRhLmRpcm5hbWUsIFwiLi5cIiksIHZhbHVlcy5wYXRoKTtcbiAgaWYgKHZhbHVlcy5jaGVjaykge1xuICAgIGZvciAoY29uc3QgW3BhdGgsIGV4cGVjdGVkXSBvZiBvdXRwdXRzKVxuICAgICAgaWYgKHJlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikgIT09IGV4cGVjdGVkKSB0aHJvdyBuZXcgRXJyb3IoYCR7cGF0aH06IHJlZ2VuZXJhdGUgbWFuYWdlZCBpbnB1dHNgKTtcbiAgfSBlbHNlIHJlcGxhY2VNYW5hZ2VkRmlsZXMob3V0cHV0cyk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLG9CQUFvQjtBQUM3QixTQUFTLFVBQVUsUUFBUSxTQUFTLGNBQWM7QUFFbEQsU0FBUywyQkFBMkI7QUFDcEMsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxNQUFNLGVBQWU7QUFDOUIsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxXQUFXLHlCQUF5QjtBQUM3QyxTQUFTLDBCQUEwQjtBQUNuQyxTQUFTLGlCQUFpQixzQkFBc0I7QUFHekMsU0FBUyxXQUFXLE1BQWM7QUFDdkMsUUFBTSxPQUFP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QyxHQUFZO0FBQ1YsWUFBTSxXQUFXLEtBQUssTUFBTSxXQUFXLElBQUk7QUFDM0MsY0FBUSxLQUFLLENBQUMsVUFBVSxRQUFRLENBQUM7QUFBQSxJQUNuQztBQUFBLEVBQ0Y7QUFDQSxTQUFPO0FBQ1Q7QUFFQSxJQUFJLGFBQWEsWUFBWSxHQUFHLEdBQUc7QUFDakMsUUFBTSxFQUFFLE9BQU8sSUFBSSxVQUFVLEVBQUUsU0FBUyxFQUFFLE9BQU8sRUFBRSxNQUFNLFVBQVUsR0FBRyxNQUFNLEVBQUUsTUFBTSxTQUFTLEVBQUUsR0FBRyxRQUFRLEtBQUssQ0FBQztBQUNoSCxRQUFNLFVBQVUsb0JBQW9CLFFBQVEsWUFBWSxTQUFTLElBQUksR0FBRyxPQUFPLElBQUk7QUFDbkYsTUFBSSxPQUFPLE9BQU87QUFDaEIsZUFBVyxDQUFDLE1BQU0sUUFBUSxLQUFLO0FBQzdCLFVBQUksYUFBYSxNQUFNLE1BQU0sTUFBTSxTQUFVLE9BQU0sSUFBSSxNQUFNLEdBQUcsSUFBSSw2QkFBNkI7QUFBQSxFQUNyRyxNQUFPLHFCQUFvQixPQUFPO0FBQ3BDOyIsIm5hbWVzIjpbXSwiZmlsZSI6InNjcmlwdHMvbWFuYWdlZC1pbnB1dHMubWpzIn0=
