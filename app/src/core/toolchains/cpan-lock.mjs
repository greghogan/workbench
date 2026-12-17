// Generated from cpan-lock.mts; edit the TypeScript source.
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { record, stringRecord, strings } from "../runtime/values.mjs";
const cpanLockFile = "cpan-archives.json";
const cpanInputFiles = ["cpanfile", "cpanfile.snapshot", cpanLockFile];
const archivePath = /^([A-Z])\/([A-Z][A-Z0-9])\/([A-Z][A-Z0-9]+)\/([A-Za-z0-9][A-Za-z0-9_.+-]*(?:\.tar\.gz|\.tgz))$/;
function cpanFile(directory, name) {
  return readFileSync(join(directory, name), "utf8");
}
function readCpanInputs(directory) {
  return {
    cpanfile: cpanFile(directory, "cpanfile"),
    "cpanfile.snapshot": cpanFile(directory, "cpanfile.snapshot"),
    [cpanLockFile]: cpanFile(directory, cpanLockFile)
  };
}
function readCpanLock(directory, inputs) {
  const raw = record(
    JSON.parse(inputs?.[cpanLockFile] ?? cpanFile(directory, cpanLockFile)),
    "Invalid CPAN archive lock"
  );
  if (raw.schema_version !== 1) throw new Error("Unknown CPAN archive lock version");
  const bootstrap = strings(raw.bootstrap, "CPAN archive lock needs an ordered installer bootstrap");
  if (!/^Carton-v?[\d.]+\.tar\.gz$/.test(bootstrap.at(-1)?.split("/").at(-1) ?? "") || new Set(bootstrap).size !== bootstrap.length)
    throw new Error("CPAN bootstrap must list distinct Carton dependencies and end with Carton");
  const snapshot = inputs?.["cpanfile.snapshot"] ?? cpanFile(directory, "cpanfile.snapshot");
  if (!/^# carton snapshot format: version 1\.0\r?\nDISTRIBUTIONS\r?$/m.test(snapshot))
    throw new Error("Expected a Carton 1.0 snapshot");
  const packages = Array.from(snapshot.matchAll(/^ {4}pathname: (\S+)\r?$/gm), ([, path]) => path ?? "");
  if (!packages.length || packages.length !== new Set(packages).size)
    throw new Error("CPAN snapshot requires distinct locked archives");
  const hashes = stringRecord(raw.archives, "Invalid CPAN archive digests");
  const archives = new Map(
    [.../* @__PURE__ */ new Set([...bootstrap, ...packages])].map((path) => {
      const parts = archivePath.exec(path);
      const sha256 = Object.hasOwn(hashes, path) ? hashes[path] : void 0;
      if (!parts || parts[1] !== parts[3]?.slice(0, 1) || parts[2] !== parts[3]?.slice(0, 2))
        throw new Error(`Invalid CPAN distribution path: ${path}`);
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`Missing CPAN archive checksum: ${path}`);
      return [path, { url: `https://cpan.metacpan.org/authors/id/${path}`, sha256 }];
    })
  );
  if (archives.size !== Object.keys(hashes).length)
    throw new Error("CPAN archive lock contains entries outside its snapshot and bootstrap");
  return { bootstrap, archives };
}
export {
  cpanFile,
  cpanInputFiles,
  cpanLockFile,
  readCpanInputs,
  readCpanLock
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNwYW4tbG9jay5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHN0cmluZ1JlY29yZCwgc3RyaW5ncyB9IGZyb20gXCIuLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcblxuZXhwb3J0IGNvbnN0IGNwYW5Mb2NrRmlsZSA9IFwiY3Bhbi1hcmNoaXZlcy5qc29uXCI7XG5leHBvcnQgY29uc3QgY3BhbklucHV0RmlsZXMgPSBbXCJjcGFuZmlsZVwiLCBcImNwYW5maWxlLnNuYXBzaG90XCIsIGNwYW5Mb2NrRmlsZV0gYXMgY29uc3Q7XG5jb25zdCBhcmNoaXZlUGF0aCA9IC9eKFtBLVpdKVxcLyhbQS1aXVtBLVowLTldKVxcLyhbQS1aXVtBLVowLTldKylcXC8oW0EtWmEtejAtOV1bQS1aYS16MC05Xy4rLV0qKD86XFwudGFyXFwuZ3p8XFwudGd6KSkkLztcblxuZXhwb3J0IGZ1bmN0aW9uIGNwYW5GaWxlKGRpcmVjdG9yeTogc3RyaW5nLCBuYW1lOiAodHlwZW9mIGNwYW5JbnB1dEZpbGVzKVtudW1iZXJdKTogc3RyaW5nIHtcbiAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGRpcmVjdG9yeSwgbmFtZSksIFwidXRmOFwiKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDcGFuSW5wdXRzKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gIHJldHVybiB7XG4gICAgY3BhbmZpbGU6IGNwYW5GaWxlKGRpcmVjdG9yeSwgXCJjcGFuZmlsZVwiKSxcbiAgICBcImNwYW5maWxlLnNuYXBzaG90XCI6IGNwYW5GaWxlKGRpcmVjdG9yeSwgXCJjcGFuZmlsZS5zbmFwc2hvdFwiKSxcbiAgICBbY3BhbkxvY2tGaWxlXTogY3BhbkZpbGUoZGlyZWN0b3J5LCBjcGFuTG9ja0ZpbGUpLFxuICB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZENwYW5Mb2NrKGRpcmVjdG9yeTogc3RyaW5nLCBpbnB1dHM/OiBSZXR1cm5UeXBlPHR5cGVvZiByZWFkQ3BhbklucHV0cz4pIHtcbiAgY29uc3QgcmF3ID0gcmVjb3JkKFxuICAgIEpTT04ucGFyc2UoaW5wdXRzPy5bY3BhbkxvY2tGaWxlXSA/PyBjcGFuRmlsZShkaXJlY3RvcnksIGNwYW5Mb2NrRmlsZSkpLFxuICAgIFwiSW52YWxpZCBDUEFOIGFyY2hpdmUgbG9ja1wiLFxuICApO1xuICBpZiAocmF3LnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIENQQU4gYXJjaGl2ZSBsb2NrIHZlcnNpb25cIik7XG4gIGNvbnN0IGJvb3RzdHJhcCA9IHN0cmluZ3MocmF3LmJvb3RzdHJhcCwgXCJDUEFOIGFyY2hpdmUgbG9jayBuZWVkcyBhbiBvcmRlcmVkIGluc3RhbGxlciBib290c3RyYXBcIik7XG4gIGlmIChcbiAgICAhL15DYXJ0b24tdj9bXFxkLl0rXFwudGFyXFwuZ3okLy50ZXN0KGJvb3RzdHJhcC5hdCgtMSk/LnNwbGl0KFwiL1wiKS5hdCgtMSkgPz8gXCJcIikgfHxcbiAgICBuZXcgU2V0KGJvb3RzdHJhcCkuc2l6ZSAhPT0gYm9vdHN0cmFwLmxlbmd0aFxuICApXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ1BBTiBib290c3RyYXAgbXVzdCBsaXN0IGRpc3RpbmN0IENhcnRvbiBkZXBlbmRlbmNpZXMgYW5kIGVuZCB3aXRoIENhcnRvblwiKTtcbiAgY29uc3Qgc25hcHNob3QgPSBpbnB1dHM/LltcImNwYW5maWxlLnNuYXBzaG90XCJdID8/IGNwYW5GaWxlKGRpcmVjdG9yeSwgXCJjcGFuZmlsZS5zbmFwc2hvdFwiKTtcbiAgaWYgKCEvXiMgY2FydG9uIHNuYXBzaG90IGZvcm1hdDogdmVyc2lvbiAxXFwuMFxccj9cXG5ESVNUUklCVVRJT05TXFxyPyQvbS50ZXN0KHNuYXBzaG90KSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJFeHBlY3RlZCBhIENhcnRvbiAxLjAgc25hcHNob3RcIik7XG4gIGNvbnN0IHBhY2thZ2VzID0gQXJyYXkuZnJvbShzbmFwc2hvdC5tYXRjaEFsbCgvXiB7NH1wYXRobmFtZTogKFxcUyspXFxyPyQvZ20pLCAoWywgcGF0aF0pID0+IHBhdGggPz8gXCJcIik7XG4gIGlmICghcGFja2FnZXMubGVuZ3RoIHx8IHBhY2thZ2VzLmxlbmd0aCAhPT0gbmV3IFNldChwYWNrYWdlcykuc2l6ZSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDUEFOIHNuYXBzaG90IHJlcXVpcmVzIGRpc3RpbmN0IGxvY2tlZCBhcmNoaXZlc1wiKTtcbiAgY29uc3QgaGFzaGVzID0gc3RyaW5nUmVjb3JkKHJhdy5hcmNoaXZlcywgXCJJbnZhbGlkIENQQU4gYXJjaGl2ZSBkaWdlc3RzXCIpO1xuICBjb25zdCBhcmNoaXZlcyA9IG5ldyBNYXAoXG4gICAgWy4uLm5ldyBTZXQoWy4uLmJvb3RzdHJhcCwgLi4ucGFja2FnZXNdKV0ubWFwKChwYXRoKSA9PiB7XG4gICAgICBjb25zdCBwYXJ0cyA9IGFyY2hpdmVQYXRoLmV4ZWMocGF0aCk7XG4gICAgICBjb25zdCBzaGEyNTYgPSBPYmplY3QuaGFzT3duKGhhc2hlcywgcGF0aCkgPyBoYXNoZXNbcGF0aF0gOiB1bmRlZmluZWQ7XG4gICAgICBpZiAoIXBhcnRzIHx8IHBhcnRzWzFdICE9PSBwYXJ0c1szXT8uc2xpY2UoMCwgMSkgfHwgcGFydHNbMl0gIT09IHBhcnRzWzNdPy5zbGljZSgwLCAyKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIENQQU4gZGlzdHJpYnV0aW9uIHBhdGg6ICR7cGF0aH1gKTtcbiAgICAgIGlmICghc2hhMjU2IHx8ICEvXlthLWYwLTldezY0fSQvLnRlc3Qoc2hhMjU2KSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIENQQU4gYXJjaGl2ZSBjaGVja3N1bTogJHtwYXRofWApO1xuICAgICAgcmV0dXJuIFtwYXRoLCB7IHVybDogYGh0dHBzOi8vY3Bhbi5tZXRhY3Bhbi5vcmcvYXV0aG9ycy9pZC8ke3BhdGh9YCwgc2hhMjU2IH1dO1xuICAgIH0pLFxuICApO1xuICBpZiAoYXJjaGl2ZXMuc2l6ZSAhPT0gT2JqZWN0LmtleXMoaGFzaGVzKS5sZW5ndGgpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ1BBTiBhcmNoaXZlIGxvY2sgY29udGFpbnMgZW50cmllcyBvdXRzaWRlIGl0cyBzbmFwc2hvdCBhbmQgYm9vdHN0cmFwXCIpO1xuICByZXR1cm4geyBib290c3RyYXAsIGFyY2hpdmVzIH07XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFlBQVk7QUFDckIsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxRQUFRLGNBQWMsZUFBZTtBQUV2QyxNQUFNLGVBQWU7QUFDckIsTUFBTSxpQkFBaUIsQ0FBQyxZQUFZLHFCQUFxQixZQUFZO0FBQzVFLE1BQU0sY0FBYztBQUViLFNBQVMsU0FBUyxXQUFtQixNQUErQztBQUN6RixTQUFPLGFBQWEsS0FBSyxXQUFXLElBQUksR0FBRyxNQUFNO0FBQ25EO0FBRU8sU0FBUyxlQUFlLFdBQW1CO0FBQ2hELFNBQU87QUFBQSxJQUNMLFVBQVUsU0FBUyxXQUFXLFVBQVU7QUFBQSxJQUN4QyxxQkFBcUIsU0FBUyxXQUFXLG1CQUFtQjtBQUFBLElBQzVELENBQUMsWUFBWSxHQUFHLFNBQVMsV0FBVyxZQUFZO0FBQUEsRUFDbEQ7QUFDRjtBQUVPLFNBQVMsYUFBYSxXQUFtQixRQUE0QztBQUMxRixRQUFNLE1BQU07QUFBQSxJQUNWLEtBQUssTUFBTSxTQUFTLFlBQVksS0FBSyxTQUFTLFdBQVcsWUFBWSxDQUFDO0FBQUEsSUFDdEU7QUFBQSxFQUNGO0FBQ0EsTUFBSSxJQUFJLG1CQUFtQixFQUFHLE9BQU0sSUFBSSxNQUFNLG1DQUFtQztBQUNqRixRQUFNLFlBQVksUUFBUSxJQUFJLFdBQVcsd0RBQXdEO0FBQ2pHLE1BQ0UsQ0FBQyw2QkFBNkIsS0FBSyxVQUFVLEdBQUcsRUFBRSxHQUFHLE1BQU0sR0FBRyxFQUFFLEdBQUcsRUFBRSxLQUFLLEVBQUUsS0FDNUUsSUFBSSxJQUFJLFNBQVMsRUFBRSxTQUFTLFVBQVU7QUFFdEMsVUFBTSxJQUFJLE1BQU0sMkVBQTJFO0FBQzdGLFFBQU0sV0FBVyxTQUFTLG1CQUFtQixLQUFLLFNBQVMsV0FBVyxtQkFBbUI7QUFDekYsTUFBSSxDQUFDLGlFQUFpRSxLQUFLLFFBQVE7QUFDakYsVUFBTSxJQUFJLE1BQU0sZ0NBQWdDO0FBQ2xELFFBQU0sV0FBVyxNQUFNLEtBQUssU0FBUyxTQUFTLDRCQUE0QixHQUFHLENBQUMsQ0FBQyxFQUFFLElBQUksTUFBTSxRQUFRLEVBQUU7QUFDckcsTUFBSSxDQUFDLFNBQVMsVUFBVSxTQUFTLFdBQVcsSUFBSSxJQUFJLFFBQVEsRUFBRTtBQUM1RCxVQUFNLElBQUksTUFBTSxpREFBaUQ7QUFDbkUsUUFBTSxTQUFTLGFBQWEsSUFBSSxVQUFVLDhCQUE4QjtBQUN4RSxRQUFNLFdBQVcsSUFBSTtBQUFBLElBQ25CLENBQUMsR0FBRyxvQkFBSSxJQUFJLENBQUMsR0FBRyxXQUFXLEdBQUcsUUFBUSxDQUFDLENBQUMsRUFBRSxJQUFJLENBQUMsU0FBUztBQUN0RCxZQUFNLFFBQVEsWUFBWSxLQUFLLElBQUk7QUFDbkMsWUFBTSxTQUFTLE9BQU8sT0FBTyxRQUFRLElBQUksSUFBSSxPQUFPLElBQUksSUFBSTtBQUM1RCxVQUFJLENBQUMsU0FBUyxNQUFNLENBQUMsTUFBTSxNQUFNLENBQUMsR0FBRyxNQUFNLEdBQUcsQ0FBQyxLQUFLLE1BQU0sQ0FBQyxNQUFNLE1BQU0sQ0FBQyxHQUFHLE1BQU0sR0FBRyxDQUFDO0FBQ25GLGNBQU0sSUFBSSxNQUFNLG1DQUFtQyxJQUFJLEVBQUU7QUFDM0QsVUFBSSxDQUFDLFVBQVUsQ0FBQyxpQkFBaUIsS0FBSyxNQUFNLEVBQUcsT0FBTSxJQUFJLE1BQU0sa0NBQWtDLElBQUksRUFBRTtBQUN2RyxhQUFPLENBQUMsTUFBTSxFQUFFLEtBQUssd0NBQXdDLElBQUksSUFBSSxPQUFPLENBQUM7QUFBQSxJQUMvRSxDQUFDO0FBQUEsRUFDSDtBQUNBLE1BQUksU0FBUyxTQUFTLE9BQU8sS0FBSyxNQUFNLEVBQUU7QUFDeEMsVUFBTSxJQUFJLE1BQU0sdUVBQXVFO0FBQ3pGLFNBQU8sRUFBRSxXQUFXLFNBQVM7QUFDL0I7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qcyJ9
