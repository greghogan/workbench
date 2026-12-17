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
function readCpanLock(directory) {
  const raw = record(JSON.parse(cpanFile(directory, cpanLockFile)), "Invalid CPAN archive lock");
  if (raw.schema_version !== 1) throw new Error("Unknown CPAN archive lock version");
  const bootstrap = strings(raw.bootstrap, "CPAN archive lock needs an ordered installer bootstrap");
  if (!/^Carton-v?[\d.]+\.tar\.gz$/.test(bootstrap.at(-1)?.split("/").at(-1) ?? "") || new Set(bootstrap).size !== bootstrap.length)
    throw new Error("CPAN bootstrap must list distinct Carton dependencies and end with Carton");
  const snapshot = cpanFile(directory, "cpanfile.snapshot");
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
  readCpanLock
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNwYW4tbG9jay5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHN0cmluZ1JlY29yZCwgc3RyaW5ncyB9IGZyb20gXCIuLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcblxuZXhwb3J0IGNvbnN0IGNwYW5Mb2NrRmlsZSA9IFwiY3Bhbi1hcmNoaXZlcy5qc29uXCI7XG5leHBvcnQgY29uc3QgY3BhbklucHV0RmlsZXMgPSBbXCJjcGFuZmlsZVwiLCBcImNwYW5maWxlLnNuYXBzaG90XCIsIGNwYW5Mb2NrRmlsZV0gYXMgY29uc3Q7XG5jb25zdCBhcmNoaXZlUGF0aCA9IC9eKFtBLVpdKVxcLyhbQS1aXVtBLVowLTldKVxcLyhbQS1aXVtBLVowLTldKylcXC8oW0EtWmEtejAtOV1bQS1aYS16MC05Xy4rLV0qKD86XFwudGFyXFwuZ3p8XFwudGd6KSkkLztcblxuZXhwb3J0IGZ1bmN0aW9uIGNwYW5GaWxlKGRpcmVjdG9yeTogc3RyaW5nLCBuYW1lOiAodHlwZW9mIGNwYW5JbnB1dEZpbGVzKVtudW1iZXJdKTogc3RyaW5nIHtcbiAgcmV0dXJuIHJlYWRGaWxlU3luYyhqb2luKGRpcmVjdG9yeSwgbmFtZSksIFwidXRmOFwiKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDcGFuTG9jayhkaXJlY3Rvcnk6IHN0cmluZykge1xuICBjb25zdCByYXcgPSByZWNvcmQoSlNPTi5wYXJzZShjcGFuRmlsZShkaXJlY3RvcnksIGNwYW5Mb2NrRmlsZSkpLCBcIkludmFsaWQgQ1BBTiBhcmNoaXZlIGxvY2tcIik7XG4gIGlmIChyYXcuc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihcIlVua25vd24gQ1BBTiBhcmNoaXZlIGxvY2sgdmVyc2lvblwiKTtcbiAgY29uc3QgYm9vdHN0cmFwID0gc3RyaW5ncyhyYXcuYm9vdHN0cmFwLCBcIkNQQU4gYXJjaGl2ZSBsb2NrIG5lZWRzIGFuIG9yZGVyZWQgaW5zdGFsbGVyIGJvb3RzdHJhcFwiKTtcbiAgaWYgKFxuICAgICEvXkNhcnRvbi12P1tcXGQuXStcXC50YXJcXC5neiQvLnRlc3QoYm9vdHN0cmFwLmF0KC0xKT8uc3BsaXQoXCIvXCIpLmF0KC0xKSA/PyBcIlwiKSB8fFxuICAgIG5ldyBTZXQoYm9vdHN0cmFwKS5zaXplICE9PSBib290c3RyYXAubGVuZ3RoXG4gIClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDUEFOIGJvb3RzdHJhcCBtdXN0IGxpc3QgZGlzdGluY3QgQ2FydG9uIGRlcGVuZGVuY2llcyBhbmQgZW5kIHdpdGggQ2FydG9uXCIpO1xuICBjb25zdCBzbmFwc2hvdCA9IGNwYW5GaWxlKGRpcmVjdG9yeSwgXCJjcGFuZmlsZS5zbmFwc2hvdFwiKTtcbiAgaWYgKCEvXiMgY2FydG9uIHNuYXBzaG90IGZvcm1hdDogdmVyc2lvbiAxXFwuMFxccj9cXG5ESVNUUklCVVRJT05TXFxyPyQvbS50ZXN0KHNuYXBzaG90KSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJFeHBlY3RlZCBhIENhcnRvbiAxLjAgc25hcHNob3RcIik7XG4gIGNvbnN0IHBhY2thZ2VzID0gQXJyYXkuZnJvbShzbmFwc2hvdC5tYXRjaEFsbCgvXiB7NH1wYXRobmFtZTogKFxcUyspXFxyPyQvZ20pLCAoWywgcGF0aF0pID0+IHBhdGggPz8gXCJcIik7XG4gIGlmICghcGFja2FnZXMubGVuZ3RoIHx8IHBhY2thZ2VzLmxlbmd0aCAhPT0gbmV3IFNldChwYWNrYWdlcykuc2l6ZSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDUEFOIHNuYXBzaG90IHJlcXVpcmVzIGRpc3RpbmN0IGxvY2tlZCBhcmNoaXZlc1wiKTtcbiAgY29uc3QgaGFzaGVzID0gc3RyaW5nUmVjb3JkKHJhdy5hcmNoaXZlcywgXCJJbnZhbGlkIENQQU4gYXJjaGl2ZSBkaWdlc3RzXCIpO1xuICBjb25zdCBhcmNoaXZlcyA9IG5ldyBNYXAoXG4gICAgWy4uLm5ldyBTZXQoWy4uLmJvb3RzdHJhcCwgLi4ucGFja2FnZXNdKV0ubWFwKChwYXRoKSA9PiB7XG4gICAgICBjb25zdCBwYXJ0cyA9IGFyY2hpdmVQYXRoLmV4ZWMocGF0aCk7XG4gICAgICBjb25zdCBzaGEyNTYgPSBPYmplY3QuaGFzT3duKGhhc2hlcywgcGF0aCkgPyBoYXNoZXNbcGF0aF0gOiB1bmRlZmluZWQ7XG4gICAgICBpZiAoIXBhcnRzIHx8IHBhcnRzWzFdICE9PSBwYXJ0c1szXT8uc2xpY2UoMCwgMSkgfHwgcGFydHNbMl0gIT09IHBhcnRzWzNdPy5zbGljZSgwLCAyKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIENQQU4gZGlzdHJpYnV0aW9uIHBhdGg6ICR7cGF0aH1gKTtcbiAgICAgIGlmICghc2hhMjU2IHx8ICEvXlthLWYwLTldezY0fSQvLnRlc3Qoc2hhMjU2KSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIENQQU4gYXJjaGl2ZSBjaGVja3N1bTogJHtwYXRofWApO1xuICAgICAgcmV0dXJuIFtwYXRoLCB7IHVybDogYGh0dHBzOi8vY3Bhbi5tZXRhY3Bhbi5vcmcvYXV0aG9ycy9pZC8ke3BhdGh9YCwgc2hhMjU2IH1dO1xuICAgIH0pLFxuICApO1xuICBpZiAoYXJjaGl2ZXMuc2l6ZSAhPT0gT2JqZWN0LmtleXMoaGFzaGVzKS5sZW5ndGgpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ1BBTiBhcmNoaXZlIGxvY2sgY29udGFpbnMgZW50cmllcyBvdXRzaWRlIGl0cyBzbmFwc2hvdCBhbmQgYm9vdHN0cmFwXCIpO1xuICByZXR1cm4geyBib290c3RyYXAsIGFyY2hpdmVzIH07XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFlBQVk7QUFDckIsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxRQUFRLGNBQWMsZUFBZTtBQUV2QyxNQUFNLGVBQWU7QUFDckIsTUFBTSxpQkFBaUIsQ0FBQyxZQUFZLHFCQUFxQixZQUFZO0FBQzVFLE1BQU0sY0FBYztBQUViLFNBQVMsU0FBUyxXQUFtQixNQUErQztBQUN6RixTQUFPLGFBQWEsS0FBSyxXQUFXLElBQUksR0FBRyxNQUFNO0FBQ25EO0FBRU8sU0FBUyxhQUFhLFdBQW1CO0FBQzlDLFFBQU0sTUFBTSxPQUFPLEtBQUssTUFBTSxTQUFTLFdBQVcsWUFBWSxDQUFDLEdBQUcsMkJBQTJCO0FBQzdGLE1BQUksSUFBSSxtQkFBbUIsRUFBRyxPQUFNLElBQUksTUFBTSxtQ0FBbUM7QUFDakYsUUFBTSxZQUFZLFFBQVEsSUFBSSxXQUFXLHdEQUF3RDtBQUNqRyxNQUNFLENBQUMsNkJBQTZCLEtBQUssVUFBVSxHQUFHLEVBQUUsR0FBRyxNQUFNLEdBQUcsRUFBRSxHQUFHLEVBQUUsS0FBSyxFQUFFLEtBQzVFLElBQUksSUFBSSxTQUFTLEVBQUUsU0FBUyxVQUFVO0FBRXRDLFVBQU0sSUFBSSxNQUFNLDJFQUEyRTtBQUM3RixRQUFNLFdBQVcsU0FBUyxXQUFXLG1CQUFtQjtBQUN4RCxNQUFJLENBQUMsaUVBQWlFLEtBQUssUUFBUTtBQUNqRixVQUFNLElBQUksTUFBTSxnQ0FBZ0M7QUFDbEQsUUFBTSxXQUFXLE1BQU0sS0FBSyxTQUFTLFNBQVMsNEJBQTRCLEdBQUcsQ0FBQyxDQUFDLEVBQUUsSUFBSSxNQUFNLFFBQVEsRUFBRTtBQUNyRyxNQUFJLENBQUMsU0FBUyxVQUFVLFNBQVMsV0FBVyxJQUFJLElBQUksUUFBUSxFQUFFO0FBQzVELFVBQU0sSUFBSSxNQUFNLGlEQUFpRDtBQUNuRSxRQUFNLFNBQVMsYUFBYSxJQUFJLFVBQVUsOEJBQThCO0FBQ3hFLFFBQU0sV0FBVyxJQUFJO0FBQUEsSUFDbkIsQ0FBQyxHQUFHLG9CQUFJLElBQUksQ0FBQyxHQUFHLFdBQVcsR0FBRyxRQUFRLENBQUMsQ0FBQyxFQUFFLElBQUksQ0FBQyxTQUFTO0FBQ3RELFlBQU0sUUFBUSxZQUFZLEtBQUssSUFBSTtBQUNuQyxZQUFNLFNBQVMsT0FBTyxPQUFPLFFBQVEsSUFBSSxJQUFJLE9BQU8sSUFBSSxJQUFJO0FBQzVELFVBQUksQ0FBQyxTQUFTLE1BQU0sQ0FBQyxNQUFNLE1BQU0sQ0FBQyxHQUFHLE1BQU0sR0FBRyxDQUFDLEtBQUssTUFBTSxDQUFDLE1BQU0sTUFBTSxDQUFDLEdBQUcsTUFBTSxHQUFHLENBQUM7QUFDbkYsY0FBTSxJQUFJLE1BQU0sbUNBQW1DLElBQUksRUFBRTtBQUMzRCxVQUFJLENBQUMsVUFBVSxDQUFDLGlCQUFpQixLQUFLLE1BQU0sRUFBRyxPQUFNLElBQUksTUFBTSxrQ0FBa0MsSUFBSSxFQUFFO0FBQ3ZHLGFBQU8sQ0FBQyxNQUFNLEVBQUUsS0FBSyx3Q0FBd0MsSUFBSSxJQUFJLE9BQU8sQ0FBQztBQUFBLElBQy9FLENBQUM7QUFBQSxFQUNIO0FBQ0EsTUFBSSxTQUFTLFNBQVMsT0FBTyxLQUFLLE1BQU0sRUFBRTtBQUN4QyxVQUFNLElBQUksTUFBTSx1RUFBdUU7QUFDekYsU0FBTyxFQUFFLFdBQVcsU0FBUztBQUMvQjsiLCJuYW1lcyI6W10sImZpbGUiOiJhcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9jcGFuLWxvY2subWpzIn0=
