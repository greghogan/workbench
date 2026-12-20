// Generated from maven-lock.mts; edit the TypeScript source.
function mavenArtifactPath(value) {
  if (!/^[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+){3,}\.(?:pom|jar|klib)$/.test(value) || value.split("/").some((part) => part === "." || part === ".."))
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hdmVuLWxvY2subXRzIl0sInNvdXJjZXNDb250ZW50IjpbImV4cG9ydCBmdW5jdGlvbiBtYXZlbkFydGlmYWN0UGF0aCh2YWx1ZTogc3RyaW5nKTogc3RyaW5nIHtcbiAgaWYgKFxuICAgICEvXltBLVphLXowLTlfKy4tXSsoPzpcXC9bQS1aYS16MC05XysuLV0rKXszLH1cXC4oPzpwb218amFyfGtsaWIpJC8udGVzdCh2YWx1ZSkgfHxcbiAgICB2YWx1ZS5zcGxpdChcIi9cIikuc29tZSgocGFydCkgPT4gcGFydCA9PT0gXCIuXCIgfHwgcGFydCA9PT0gXCIuLlwiKVxuICApXG4gICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIE1hdmVuIGFydGlmYWN0IHBhdGg6ICR7dmFsdWV9YCk7XG4gIHJldHVybiB2YWx1ZTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG1hdmVuQ2hlY2tzdW1zKHRleHQ6IHN0cmluZyk6IE1hcDxzdHJpbmcsIHN0cmluZz4ge1xuICBjb25zdCBlbnRyaWVzID0gbmV3IE1hcDxzdHJpbmcsIHN0cmluZz4oKTtcbiAgZm9yIChjb25zdCBsaW5lIG9mIHRleHQudHJpbSgpLnNwbGl0KC9cXHI/XFxuLykuZmlsdGVyKEJvb2xlYW4pKSB7XG4gICAgY29uc3QgbWF0Y2ggPSAvXihbYS1mMC05XXs2NH0pIHsyfSguKykkLy5leGVjKGxpbmUpO1xuICAgIGlmICghbWF0Y2g/LlsxXSB8fCAhbWF0Y2hbMl0pIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgTWF2ZW4gY2hlY2tzdW0gZW50cnlcIik7XG4gICAgY29uc3QgcGF0aCA9IG1hdmVuQXJ0aWZhY3RQYXRoKG1hdGNoWzJdKTtcbiAgICBpZiAoZW50cmllcy5oYXMocGF0aCkpIHRocm93IG5ldyBFcnJvcihgRHVwbGljYXRlIE1hdmVuIGNoZWNrc3VtOiAke3BhdGh9YCk7XG4gICAgZW50cmllcy5zZXQocGF0aCwgbWF0Y2hbMV0pO1xuICB9XG4gIHJldHVybiBlbnRyaWVzO1xufVxuXG4vKiogTGF0ZSBpbnB1dHMgZGVjbGFyZWQgYnkgYSBidWlsZCB0b29sIG11c3QgYmUgcHJlc2VudCBiZWZvcmUgYW4gb2ZmbGluZSBsaWZlY3ljbGUgc3RhcnRzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGFzc2VydE1hdmVuQWRkaXRpb25hbEFydGlmYWN0cyhwYXRoczogcmVhZG9ubHkgc3RyaW5nW10sIGNoZWNrc3VtczogUmVhZG9ubHlNYXA8c3RyaW5nLCBzdHJpbmc+KTogdm9pZCB7XG4gIGZvciAoY29uc3QgcGF0aCBvZiBwYXRocykge1xuICAgIGlmICghY2hlY2tzdW1zLmhhcyhwYXRoKSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIHJldmlld2VkIGNoZWNrc3VtIGZvciBsYXRlIE1hdmVuIGFydGlmYWN0OiAke3BhdGh9YCk7XG4gIH1cbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFPLFNBQVMsa0JBQWtCLE9BQXVCO0FBQ3ZELE1BQ0UsQ0FBQyxpRUFBaUUsS0FBSyxLQUFLLEtBQzVFLE1BQU0sTUFBTSxHQUFHLEVBQUUsS0FBSyxDQUFDLFNBQVMsU0FBUyxPQUFPLFNBQVMsSUFBSTtBQUU3RCxVQUFNLElBQUksTUFBTSxnQ0FBZ0MsS0FBSyxFQUFFO0FBQ3pELFNBQU87QUFDVDtBQUVPLFNBQVMsZUFBZSxNQUFtQztBQUNoRSxRQUFNLFVBQVUsb0JBQUksSUFBb0I7QUFDeEMsYUFBVyxRQUFRLEtBQUssS0FBSyxFQUFFLE1BQU0sT0FBTyxFQUFFLE9BQU8sT0FBTyxHQUFHO0FBQzdELFVBQU0sUUFBUSwyQkFBMkIsS0FBSyxJQUFJO0FBQ2xELFFBQUksQ0FBQyxRQUFRLENBQUMsS0FBSyxDQUFDLE1BQU0sQ0FBQyxFQUFHLE9BQU0sSUFBSSxNQUFNLDhCQUE4QjtBQUM1RSxVQUFNLE9BQU8sa0JBQWtCLE1BQU0sQ0FBQyxDQUFDO0FBQ3ZDLFFBQUksUUFBUSxJQUFJLElBQUksRUFBRyxPQUFNLElBQUksTUFBTSw2QkFBNkIsSUFBSSxFQUFFO0FBQzFFLFlBQVEsSUFBSSxNQUFNLE1BQU0sQ0FBQyxDQUFDO0FBQUEsRUFDNUI7QUFDQSxTQUFPO0FBQ1Q7QUFHTyxTQUFTLCtCQUErQixPQUEwQixXQUE4QztBQUNySCxhQUFXLFFBQVEsT0FBTztBQUN4QixRQUFJLENBQUMsVUFBVSxJQUFJLElBQUksRUFBRyxPQUFNLElBQUksTUFBTSxzREFBc0QsSUFBSSxFQUFFO0FBQUEsRUFDeEc7QUFDRjsiLCJuYW1lcyI6W10sImZpbGUiOiJhcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9tYXZlbi9tYXZlbi1sb2NrLm1qcyJ9
