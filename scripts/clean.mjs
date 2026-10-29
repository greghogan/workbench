// Generated from clean.mts; edit the TypeScript source.
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join, isAbsolute } from "node:path";
function remove(path) {
  if (isAbsolute(path) || path.split(/[\\/]/).some((part) => !part || part === "." || part === ".."))
    throw new Error(`cleanup requires a project-relative path: ${path}`);
  const parts = path.split(/[\\/]/);
  for (let index = 1; index < parts.length; index++) {
    const parent = join(...parts.slice(0, index));
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink())
      throw new Error(`cleanup refuses a symlinked parent: ${parent}`);
  }
  rmSync(path, { force: true, recursive: true });
}
function pythonCaches(directory) {
  if (!existsSync(directory) || lstatSync(directory).isSymbolicLink()) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(directory, entry.name);
    if (entry.name === "__pycache__" || entry.name.endsWith(".egg-info")) remove(path);
    else pythonCaches(path);
  }
}
for (const path of process.argv.slice(2)) {
  if (path === "--python-caches") {
    pythonCaches("src");
    pythonCaches("tests");
  } else remove(path);
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNsZWFuLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBleGlzdHNTeW5jLCBsc3RhdFN5bmMsIHJlYWRkaXJTeW5jLCBybVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiwgaXNBYnNvbHV0ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcblxuLy8gVGhlIHByb2plY3QgZGVjbGFyZXMgZGlzcG9zYWJsZSBwYXRocy4gTmV2ZXIgZm9sbG93IGxpbmtzIGludG8gc2hhcmVkIGNhY2hlcy5cbmZ1bmN0aW9uIHJlbW92ZShwYXRoOiBzdHJpbmcpIHtcbiAgaWYgKGlzQWJzb2x1dGUocGF0aCkgfHwgcGF0aC5zcGxpdCgvW1xcXFwvXS8pLnNvbWUoKHBhcnQpID0+ICFwYXJ0IHx8IHBhcnQgPT09IFwiLlwiIHx8IHBhcnQgPT09IFwiLi5cIikpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBjbGVhbnVwIHJlcXVpcmVzIGEgcHJvamVjdC1yZWxhdGl2ZSBwYXRoOiAke3BhdGh9YCk7XG4gIGNvbnN0IHBhcnRzID0gcGF0aC5zcGxpdCgvW1xcXFwvXS8pO1xuICBmb3IgKGxldCBpbmRleCA9IDE7IGluZGV4IDwgcGFydHMubGVuZ3RoOyBpbmRleCsrKSB7XG4gICAgY29uc3QgcGFyZW50ID0gam9pbiguLi5wYXJ0cy5zbGljZSgwLCBpbmRleCkpO1xuICAgIGlmIChleGlzdHNTeW5jKHBhcmVudCkgJiYgbHN0YXRTeW5jKHBhcmVudCkuaXNTeW1ib2xpY0xpbmsoKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgY2xlYW51cCByZWZ1c2VzIGEgc3ltbGlua2VkIHBhcmVudDogJHtwYXJlbnR9YCk7XG4gIH1cbiAgcm1TeW5jKHBhdGgsIHsgZm9yY2U6IHRydWUsIHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbn1cblxuZnVuY3Rpb24gcHl0aG9uQ2FjaGVzKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gIGlmICghZXhpc3RzU3luYyhkaXJlY3RvcnkpIHx8IGxzdGF0U3luYyhkaXJlY3RvcnkpLmlzU3ltYm9saWNMaW5rKCkpIHJldHVybjtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiByZWFkZGlyU3luYyhkaXJlY3RvcnksIHsgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KSkge1xuICAgIGlmICghZW50cnkuaXNEaXJlY3RvcnkoKSkgY29udGludWU7XG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyZWN0b3J5LCBlbnRyeS5uYW1lKTtcbiAgICBpZiAoZW50cnkubmFtZSA9PT0gXCJfX3B5Y2FjaGVfX1wiIHx8IGVudHJ5Lm5hbWUuZW5kc1dpdGgoXCIuZWdnLWluZm9cIikpIHJlbW92ZShwYXRoKTtcbiAgICBlbHNlIHB5dGhvbkNhY2hlcyhwYXRoKTtcbiAgfVxufVxuXG5mb3IgKGNvbnN0IHBhdGggb2YgcHJvY2Vzcy5hcmd2LnNsaWNlKDIpKSB7XG4gIGlmIChwYXRoID09PSBcIi0tcHl0aG9uLWNhY2hlc1wiKSB7XG4gICAgcHl0aG9uQ2FjaGVzKFwic3JjXCIpO1xuICAgIHB5dGhvbkNhY2hlcyhcInRlc3RzXCIpO1xuICB9IGVsc2UgcmVtb3ZlKHBhdGgpO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxZQUFZLFdBQVcsYUFBYSxjQUFjO0FBQzNELFNBQVMsTUFBTSxrQkFBa0I7QUFHakMsU0FBUyxPQUFPLE1BQWM7QUFDNUIsTUFBSSxXQUFXLElBQUksS0FBSyxLQUFLLE1BQU0sT0FBTyxFQUFFLEtBQUssQ0FBQyxTQUFTLENBQUMsUUFBUSxTQUFTLE9BQU8sU0FBUyxJQUFJO0FBQy9GLFVBQU0sSUFBSSxNQUFNLDZDQUE2QyxJQUFJLEVBQUU7QUFDckUsUUFBTSxRQUFRLEtBQUssTUFBTSxPQUFPO0FBQ2hDLFdBQVMsUUFBUSxHQUFHLFFBQVEsTUFBTSxRQUFRLFNBQVM7QUFDakQsVUFBTSxTQUFTLEtBQUssR0FBRyxNQUFNLE1BQU0sR0FBRyxLQUFLLENBQUM7QUFDNUMsUUFBSSxXQUFXLE1BQU0sS0FBSyxVQUFVLE1BQU0sRUFBRSxlQUFlO0FBQ3pELFlBQU0sSUFBSSxNQUFNLHVDQUF1QyxNQUFNLEVBQUU7QUFBQSxFQUNuRTtBQUNBLFNBQU8sTUFBTSxFQUFFLE9BQU8sTUFBTSxXQUFXLEtBQUssQ0FBQztBQUMvQztBQUVBLFNBQVMsYUFBYSxXQUFtQjtBQUN2QyxNQUFJLENBQUMsV0FBVyxTQUFTLEtBQUssVUFBVSxTQUFTLEVBQUUsZUFBZSxFQUFHO0FBQ3JFLGFBQVcsU0FBUyxZQUFZLFdBQVcsRUFBRSxlQUFlLEtBQUssQ0FBQyxHQUFHO0FBQ25FLFFBQUksQ0FBQyxNQUFNLFlBQVksRUFBRztBQUMxQixVQUFNLE9BQU8sS0FBSyxXQUFXLE1BQU0sSUFBSTtBQUN2QyxRQUFJLE1BQU0sU0FBUyxpQkFBaUIsTUFBTSxLQUFLLFNBQVMsV0FBVyxFQUFHLFFBQU8sSUFBSTtBQUFBLFFBQzVFLGNBQWEsSUFBSTtBQUFBLEVBQ3hCO0FBQ0Y7QUFFQSxXQUFXLFFBQVEsUUFBUSxLQUFLLE1BQU0sQ0FBQyxHQUFHO0FBQ3hDLE1BQUksU0FBUyxtQkFBbUI7QUFDOUIsaUJBQWEsS0FBSztBQUNsQixpQkFBYSxPQUFPO0FBQUEsRUFDdEIsTUFBTyxRQUFPLElBQUk7QUFDcEI7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9jbGVhbi5tanMifQ==
