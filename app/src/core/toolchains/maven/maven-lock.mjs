// Generated from maven-lock.mts; edit the TypeScript source.
function mavenArtifactPath(value) {
  if (!/^[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+){3,}\.(?:pom|jar|klib|aar|module)$/.test(value) || value.split("/").some((part) => part === "." || part === ".."))
    throw new Error(`Invalid Maven artifact path: ${value}`);
  return value;
}
function mavenChecksums(text) {
  const entries = /* @__PURE__ */ new Map();
  for (const line of text.trim().split(/\r?\n/).filter(Boolean)) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) throw new Error("Invalid Maven checksum entry");
    const path = mavenArtifactPath(match[2]);
    if (entries.has(path)) throw new Error(`Duplicate Maven checksum: ${path}`);
    entries.set(path, match[1]);
  }
  return entries;
}
function assertMavenAdditionalArtifacts(paths, checksums) {
  for (const path of paths) {
    if (!checksums.has(path)) throw new Error(`Missing reviewed checksum for late Maven artifact: ${path}`);
  }
}
export {
  assertMavenAdditionalArtifacts,
  mavenArtifactPath,
  mavenChecksums
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hdmVuLWxvY2subXRzIl0sInNvdXJjZXNDb250ZW50IjpbImV4cG9ydCBmdW5jdGlvbiBtYXZlbkFydGlmYWN0UGF0aCh2YWx1ZTogc3RyaW5nKTogc3RyaW5nIHtcbiAgaWYgKFxuICAgICEvXltBLVphLXowLTlfKy4tXSsoPzpcXC9bQS1aYS16MC05XysuLV0rKXszLH1cXC4oPzpwb218amFyfGtsaWJ8YWFyfG1vZHVsZSkkLy50ZXN0KHZhbHVlKSB8fFxuICAgIHZhbHVlLnNwbGl0KFwiL1wiKS5zb21lKChwYXJ0KSA9PiBwYXJ0ID09PSBcIi5cIiB8fCBwYXJ0ID09PSBcIi4uXCIpXG4gIClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgTWF2ZW4gYXJ0aWZhY3QgcGF0aDogJHt2YWx1ZX1gKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbWF2ZW5DaGVja3N1bXModGV4dDogc3RyaW5nKTogTWFwPHN0cmluZywgc3RyaW5nPiB7XG4gIGNvbnN0IGVudHJpZXMgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nPigpO1xuICBmb3IgKGNvbnN0IGxpbmUgb2YgdGV4dC50cmltKCkuc3BsaXQoL1xccj9cXG4vKS5maWx0ZXIoQm9vbGVhbikpIHtcbiAgICBjb25zdCBtYXRjaCA9IC9eKFthLWYwLTldezY0fSkgezJ9KC4rKSQvLmV4ZWMobGluZSk7XG4gICAgaWYgKCFtYXRjaD8uWzFdIHx8ICFtYXRjaFsyXSkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBNYXZlbiBjaGVja3N1bSBlbnRyeVwiKTtcbiAgICBjb25zdCBwYXRoID0gbWF2ZW5BcnRpZmFjdFBhdGgobWF0Y2hbMl0pO1xuICAgIGlmIChlbnRyaWVzLmhhcyhwYXRoKSkgdGhyb3cgbmV3IEVycm9yKGBEdXBsaWNhdGUgTWF2ZW4gY2hlY2tzdW06ICR7cGF0aH1gKTtcbiAgICBlbnRyaWVzLnNldChwYXRoLCBtYXRjaFsxXSk7XG4gIH1cbiAgcmV0dXJuIGVudHJpZXM7XG59XG5cbi8qKiBMYXRlIGlucHV0cyBkZWNsYXJlZCBieSBhIGJ1aWxkIHRvb2wgbXVzdCBiZSBwcmVzZW50IGJlZm9yZSBhbiBvZmZsaW5lIGxpZmVjeWNsZSBzdGFydHMuICovXG5leHBvcnQgZnVuY3Rpb24gYXNzZXJ0TWF2ZW5BZGRpdGlvbmFsQXJ0aWZhY3RzKHBhdGhzOiByZWFkb25seSBzdHJpbmdbXSwgY2hlY2tzdW1zOiBSZWFkb25seU1hcDxzdHJpbmcsIHN0cmluZz4pOiB2b2lkIHtcbiAgZm9yIChjb25zdCBwYXRoIG9mIHBhdGhzKSB7XG4gICAgaWYgKCFjaGVja3N1bXMuaGFzKHBhdGgpKSB0aHJvdyBuZXcgRXJyb3IoYE1pc3NpbmcgcmV2aWV3ZWQgY2hlY2tzdW0gZm9yIGxhdGUgTWF2ZW4gYXJ0aWZhY3Q6ICR7cGF0aH1gKTtcbiAgfVxufVxuIl0sIm1hcHBpbmdzIjoiO0FBQU8sU0FBUyxrQkFBa0IsT0FBdUI7QUFDdkQsTUFDRSxDQUFDLDRFQUE0RSxLQUFLLEtBQUssS0FDdkYsTUFBTSxNQUFNLEdBQUcsRUFBRSxLQUFLLENBQUMsU0FBUyxTQUFTLE9BQU8sU0FBUyxJQUFJO0FBRTdELFVBQU0sSUFBSSxNQUFNLGdDQUFnQyxLQUFLLEVBQUU7QUFDekQsU0FBTztBQUNUO0FBRU8sU0FBUyxlQUFlLE1BQW1DO0FBQ2hFLFFBQU0sVUFBVSxvQkFBSSxJQUFvQjtBQUN4QyxhQUFXLFFBQVEsS0FBSyxLQUFLLEVBQUUsTUFBTSxPQUFPLEVBQUUsT0FBTyxPQUFPLEdBQUc7QUFDN0QsVUFBTSxRQUFRLDJCQUEyQixLQUFLLElBQUk7QUFDbEQsUUFBSSxDQUFDLFFBQVEsQ0FBQyxLQUFLLENBQUMsTUFBTSxDQUFDLEVBQUcsT0FBTSxJQUFJLE1BQU0sOEJBQThCO0FBQzVFLFVBQU0sT0FBTyxrQkFBa0IsTUFBTSxDQUFDLENBQUM7QUFDdkMsUUFBSSxRQUFRLElBQUksSUFBSSxFQUFHLE9BQU0sSUFBSSxNQUFNLDZCQUE2QixJQUFJLEVBQUU7QUFDMUUsWUFBUSxJQUFJLE1BQU0sTUFBTSxDQUFDLENBQUM7QUFBQSxFQUM1QjtBQUNBLFNBQU87QUFDVDtBQUdPLFNBQVMsK0JBQStCLE9BQTBCLFdBQThDO0FBQ3JILGFBQVcsUUFBUSxPQUFPO0FBQ3hCLFFBQUksQ0FBQyxVQUFVLElBQUksSUFBSSxFQUFHLE9BQU0sSUFBSSxNQUFNLHNEQUFzRCxJQUFJLEVBQUU7QUFBQSxFQUN4RztBQUNGOyIsIm5hbWVzIjpbXSwiZmlsZSI6ImFwcC9zcmMvY29yZS90b29sY2hhaW5zL21hdmVuL21hdmVuLWxvY2subWpzIn0=
