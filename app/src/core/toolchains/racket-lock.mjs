// Generated from racket-lock.mts; edit the TypeScript source.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { record, records, string, strings } from "../runtime/values.mjs";
const racketLockFile = "racket.lock.json";
const racketInputs = ["info.rkt", racketLockFile];
function readRacketLock(root) {
  const context = `${racketLockFile}: invalid locked Racket package`;
  const lock = record(JSON.parse(readFileSync(join(root, racketLockFile), "utf8")), context);
  if (lock.schema_version !== 1) throw new Error(`${racketLockFile}: unsupported schema version`);
  const names = /* @__PURE__ */ new Set();
  return records(lock.packages, context).map((entry) => {
    const name = string(entry.name, context);
    const url = string(entry.url, context);
    const sha256 = string(entry.sha256, context);
    const revision = string(entry.revision, context);
    const catalog = string(entry.catalog, context);
    const checksum = string(entry.catalog_checksum, context);
    const format = entry.format;
    const platforms = entry.platforms === void 0 ? void 0 : strings(entry.platforms, context);
    const subdirectory = entry.subdirectory === void 0 ? void 0 : string(entry.subdirectory, context);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name) || names.has(name.toLowerCase()) || !/^[a-f0-9]{64}$/.test(sha256) || !revision || new URL(url).protocol !== "https:" || new URL(catalog).protocol !== "https:" || !/^[a-f0-9]{40}$/.test(checksum) || format !== "zip" && format !== "tar")
      throw new Error(`${context}: ${name}`);
    names.add(name.toLowerCase());
    return {
      name,
      url,
      sha256,
      catalogChecksum: checksum,
      format,
      ...platforms ? { platforms } : {},
      ...subdirectory ? { subdirectory } : {}
    };
  });
}
function racketArchiveDestination({ name, format }) {
  return `racket/${name}.${format === "zip" ? "zip" : "tar.gz"}`;
}
export {
  racketArchiveDestination,
  racketInputs,
  racketLockFile,
  readRacketLock
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInJhY2tldC1sb2NrLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZWFkRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHJlY29yZCwgcmVjb3Jkcywgc3RyaW5nLCBzdHJpbmdzIH0gZnJvbSBcIi4uL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuXG5leHBvcnQgY29uc3QgcmFja2V0TG9ja0ZpbGUgPSBcInJhY2tldC5sb2NrLmpzb25cIjtcbmV4cG9ydCBjb25zdCByYWNrZXRJbnB1dHMgPSBbXCJpbmZvLnJrdFwiLCByYWNrZXRMb2NrRmlsZV07XG5cbmludGVyZmFjZSBSYWNrZXRQYWNrYWdlIHtcbiAgbmFtZTogc3RyaW5nO1xuICB1cmw6IHN0cmluZztcbiAgc2hhMjU2OiBzdHJpbmc7XG4gIGNhdGFsb2dDaGVja3N1bTogc3RyaW5nO1xuICBmb3JtYXQ6IFwidGFyXCIgfCBcInppcFwiO1xuICBwbGF0Zm9ybXM/OiBzdHJpbmdbXTtcbiAgc3ViZGlyZWN0b3J5Pzogc3RyaW5nO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZFJhY2tldExvY2socm9vdDogc3RyaW5nKTogUmFja2V0UGFja2FnZVtdIHtcbiAgY29uc3QgY29udGV4dCA9IGAke3JhY2tldExvY2tGaWxlfTogaW52YWxpZCBsb2NrZWQgUmFja2V0IHBhY2thZ2VgO1xuICBjb25zdCBsb2NrID0gcmVjb3JkKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgcmFja2V0TG9ja0ZpbGUpLCBcInV0ZjhcIikpLCBjb250ZXh0KTtcbiAgaWYgKGxvY2suc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihgJHtyYWNrZXRMb2NrRmlsZX06IHVuc3VwcG9ydGVkIHNjaGVtYSB2ZXJzaW9uYCk7XG4gIGNvbnN0IG5hbWVzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIHJldHVybiByZWNvcmRzKGxvY2sucGFja2FnZXMsIGNvbnRleHQpLm1hcCgoZW50cnkpID0+IHtcbiAgICBjb25zdCBuYW1lID0gc3RyaW5nKGVudHJ5Lm5hbWUsIGNvbnRleHQpO1xuICAgIGNvbnN0IHVybCA9IHN0cmluZyhlbnRyeS51cmwsIGNvbnRleHQpO1xuICAgIGNvbnN0IHNoYTI1NiA9IHN0cmluZyhlbnRyeS5zaGEyNTYsIGNvbnRleHQpO1xuICAgIGNvbnN0IHJldmlzaW9uID0gc3RyaW5nKGVudHJ5LnJldmlzaW9uLCBjb250ZXh0KTtcbiAgICBjb25zdCBjYXRhbG9nID0gc3RyaW5nKGVudHJ5LmNhdGFsb2csIGNvbnRleHQpO1xuICAgIGNvbnN0IGNoZWNrc3VtID0gc3RyaW5nKGVudHJ5LmNhdGFsb2dfY2hlY2tzdW0sIGNvbnRleHQpO1xuICAgIGNvbnN0IGZvcm1hdCA9IGVudHJ5LmZvcm1hdDtcbiAgICBjb25zdCBwbGF0Zm9ybXMgPSBlbnRyeS5wbGF0Zm9ybXMgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IHN0cmluZ3MoZW50cnkucGxhdGZvcm1zLCBjb250ZXh0KTtcbiAgICBjb25zdCBzdWJkaXJlY3RvcnkgPSBlbnRyeS5zdWJkaXJlY3RvcnkgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IHN0cmluZyhlbnRyeS5zdWJkaXJlY3RvcnksIGNvbnRleHQpO1xuICAgIGlmIChcbiAgICAgICEvXlthLXpBLVowLTldW2EtekEtWjAtOV8tXSokLy50ZXN0KG5hbWUpIHx8XG4gICAgICBuYW1lcy5oYXMobmFtZS50b0xvd2VyQ2FzZSgpKSB8fFxuICAgICAgIS9eW2EtZjAtOV17NjR9JC8udGVzdChzaGEyNTYpIHx8XG4gICAgICAhcmV2aXNpb24gfHxcbiAgICAgIG5ldyBVUkwodXJsKS5wcm90b2NvbCAhPT0gXCJodHRwczpcIiB8fFxuICAgICAgbmV3IFVSTChjYXRhbG9nKS5wcm90b2NvbCAhPT0gXCJodHRwczpcIiB8fFxuICAgICAgIS9eW2EtZjAtOV17NDB9JC8udGVzdChjaGVja3N1bSkgfHxcbiAgICAgIChmb3JtYXQgIT09IFwiemlwXCIgJiYgZm9ybWF0ICE9PSBcInRhclwiKVxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgJHtjb250ZXh0fTogJHtuYW1lfWApO1xuICAgIG5hbWVzLmFkZChuYW1lLnRvTG93ZXJDYXNlKCkpO1xuICAgIHJldHVybiB7XG4gICAgICBuYW1lLFxuICAgICAgdXJsLFxuICAgICAgc2hhMjU2LFxuICAgICAgY2F0YWxvZ0NoZWNrc3VtOiBjaGVja3N1bSxcbiAgICAgIGZvcm1hdCxcbiAgICAgIC4uLihwbGF0Zm9ybXMgPyB7IHBsYXRmb3JtcyB9IDoge30pLFxuICAgICAgLi4uKHN1YmRpcmVjdG9yeSA/IHsgc3ViZGlyZWN0b3J5IH0gOiB7fSksXG4gICAgfTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByYWNrZXRBcmNoaXZlRGVzdGluYXRpb24oeyBuYW1lLCBmb3JtYXQgfTogUmFja2V0UGFja2FnZSkge1xuICByZXR1cm4gYHJhY2tldC8ke25hbWV9LiR7Zm9ybWF0ID09PSBcInppcFwiID8gXCJ6aXBcIiA6IFwidGFyLmd6XCJ9YDtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsb0JBQW9CO0FBQzdCLFNBQVMsWUFBWTtBQUNyQixTQUFTLFFBQVEsU0FBUyxRQUFRLGVBQWU7QUFFMUMsTUFBTSxpQkFBaUI7QUFDdkIsTUFBTSxlQUFlLENBQUMsWUFBWSxjQUFjO0FBWWhELFNBQVMsZUFBZSxNQUErQjtBQUM1RCxRQUFNLFVBQVUsR0FBRyxjQUFjO0FBQ2pDLFFBQU0sT0FBTyxPQUFPLEtBQUssTUFBTSxhQUFhLEtBQUssTUFBTSxjQUFjLEdBQUcsTUFBTSxDQUFDLEdBQUcsT0FBTztBQUN6RixNQUFJLEtBQUssbUJBQW1CLEVBQUcsT0FBTSxJQUFJLE1BQU0sR0FBRyxjQUFjLDhCQUE4QjtBQUM5RixRQUFNLFFBQVEsb0JBQUksSUFBWTtBQUM5QixTQUFPLFFBQVEsS0FBSyxVQUFVLE9BQU8sRUFBRSxJQUFJLENBQUMsVUFBVTtBQUNwRCxVQUFNLE9BQU8sT0FBTyxNQUFNLE1BQU0sT0FBTztBQUN2QyxVQUFNLE1BQU0sT0FBTyxNQUFNLEtBQUssT0FBTztBQUNyQyxVQUFNLFNBQVMsT0FBTyxNQUFNLFFBQVEsT0FBTztBQUMzQyxVQUFNLFdBQVcsT0FBTyxNQUFNLFVBQVUsT0FBTztBQUMvQyxVQUFNLFVBQVUsT0FBTyxNQUFNLFNBQVMsT0FBTztBQUM3QyxVQUFNLFdBQVcsT0FBTyxNQUFNLGtCQUFrQixPQUFPO0FBQ3ZELFVBQU0sU0FBUyxNQUFNO0FBQ3JCLFVBQU0sWUFBWSxNQUFNLGNBQWMsU0FBWSxTQUFZLFFBQVEsTUFBTSxXQUFXLE9BQU87QUFDOUYsVUFBTSxlQUFlLE1BQU0saUJBQWlCLFNBQVksU0FBWSxPQUFPLE1BQU0sY0FBYyxPQUFPO0FBQ3RHLFFBQ0UsQ0FBQyw4QkFBOEIsS0FBSyxJQUFJLEtBQ3hDLE1BQU0sSUFBSSxLQUFLLFlBQVksQ0FBQyxLQUM1QixDQUFDLGlCQUFpQixLQUFLLE1BQU0sS0FDN0IsQ0FBQyxZQUNELElBQUksSUFBSSxHQUFHLEVBQUUsYUFBYSxZQUMxQixJQUFJLElBQUksT0FBTyxFQUFFLGFBQWEsWUFDOUIsQ0FBQyxpQkFBaUIsS0FBSyxRQUFRLEtBQzlCLFdBQVcsU0FBUyxXQUFXO0FBRWhDLFlBQU0sSUFBSSxNQUFNLEdBQUcsT0FBTyxLQUFLLElBQUksRUFBRTtBQUN2QyxVQUFNLElBQUksS0FBSyxZQUFZLENBQUM7QUFDNUIsV0FBTztBQUFBLE1BQ0w7QUFBQSxNQUNBO0FBQUEsTUFDQTtBQUFBLE1BQ0EsaUJBQWlCO0FBQUEsTUFDakI7QUFBQSxNQUNBLEdBQUksWUFBWSxFQUFFLFVBQVUsSUFBSSxDQUFDO0FBQUEsTUFDakMsR0FBSSxlQUFlLEVBQUUsYUFBYSxJQUFJLENBQUM7QUFBQSxJQUN6QztBQUFBLEVBQ0YsQ0FBQztBQUNIO0FBRU8sU0FBUyx5QkFBeUIsRUFBRSxNQUFNLE9BQU8sR0FBa0I7QUFDeEUsU0FBTyxVQUFVLElBQUksSUFBSSxXQUFXLFFBQVEsUUFBUSxRQUFRO0FBQzlEOyIsIm5hbWVzIjpbXSwiZmlsZSI6ImFwcC9zcmMvY29yZS90b29sY2hhaW5zL3JhY2tldC1sb2NrLm1qcyJ9
