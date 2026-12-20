// Generated from maven-lock.mts; edit the TypeScript source.
function mavenArtifactPath(value) {
  if (!/^[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+){3,}\.(?:pom|jar)$/.test(value) || value.split("/").some((part) => part === "." || part === ".."))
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hdmVuLWxvY2subXRzIl0sInNvdXJjZXNDb250ZW50IjpbImV4cG9ydCBmdW5jdGlvbiBtYXZlbkFydGlmYWN0UGF0aCh2YWx1ZTogc3RyaW5nKTogc3RyaW5nIHtcbiAgaWYgKFxuICAgICEvXltBLVphLXowLTlfKy4tXSsoPzpcXC9bQS1aYS16MC05XysuLV0rKXszLH1cXC4oPzpwb218amFyKSQvLnRlc3QodmFsdWUpIHx8XG4gICAgdmFsdWUuc3BsaXQoXCIvXCIpLnNvbWUoKHBhcnQpID0+IHBhcnQgPT09IFwiLlwiIHx8IHBhcnQgPT09IFwiLi5cIilcbiAgKVxuICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBNYXZlbiBhcnRpZmFjdCBwYXRoOiAke3ZhbHVlfWApO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBtYXZlbkNoZWNrc3Vtcyh0ZXh0OiBzdHJpbmcpOiBNYXA8c3RyaW5nLCBzdHJpbmc+IHtcbiAgY29uc3QgZW50cmllcyA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmc+KCk7XG4gIGZvciAoY29uc3QgbGluZSBvZiB0ZXh0LnRyaW0oKS5zcGxpdCgvXFxyP1xcbi8pLmZpbHRlcihCb29sZWFuKSkge1xuICAgIGNvbnN0IG1hdGNoID0gL14oW2EtZjAtOV17NjR9KSB7Mn0oLispJC8uZXhlYyhsaW5lKTtcbiAgICBpZiAoIW1hdGNoPy5bMV0gfHwgIW1hdGNoWzJdKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIE1hdmVuIGNoZWNrc3VtIGVudHJ5XCIpO1xuICAgIGNvbnN0IHBhdGggPSBtYXZlbkFydGlmYWN0UGF0aChtYXRjaFsyXSk7XG4gICAgaWYgKGVudHJpZXMuaGFzKHBhdGgpKSB0aHJvdyBuZXcgRXJyb3IoYER1cGxpY2F0ZSBNYXZlbiBjaGVja3N1bTogJHtwYXRofWApO1xuICAgIGVudHJpZXMuc2V0KHBhdGgsIG1hdGNoWzFdKTtcbiAgfVxuICByZXR1cm4gZW50cmllcztcbn1cblxuLyoqIExhdGUgaW5wdXRzIGRlY2xhcmVkIGJ5IGEgYnVpbGQgdG9vbCBtdXN0IGJlIHByZXNlbnQgYmVmb3JlIGFuIG9mZmxpbmUgbGlmZWN5Y2xlIHN0YXJ0cy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBhc3NlcnRNYXZlbkFkZGl0aW9uYWxBcnRpZmFjdHMocGF0aHM6IHJlYWRvbmx5IHN0cmluZ1tdLCBjaGVja3N1bXM6IFJlYWRvbmx5TWFwPHN0cmluZywgc3RyaW5nPik6IHZvaWQge1xuICBmb3IgKGNvbnN0IHBhdGggb2YgcGF0aHMpIHtcbiAgICBpZiAoIWNoZWNrc3Vtcy5oYXMocGF0aCkpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyByZXZpZXdlZCBjaGVja3N1bSBmb3IgbGF0ZSBNYXZlbiBhcnRpZmFjdDogJHtwYXRofWApO1xuICB9XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBTyxTQUFTLGtCQUFrQixPQUF1QjtBQUN2RCxNQUNFLENBQUMsNERBQTRELEtBQUssS0FBSyxLQUN2RSxNQUFNLE1BQU0sR0FBRyxFQUFFLEtBQUssQ0FBQyxTQUFTLFNBQVMsT0FBTyxTQUFTLElBQUk7QUFFN0QsVUFBTSxJQUFJLE1BQU0sZ0NBQWdDLEtBQUssRUFBRTtBQUN6RCxTQUFPO0FBQ1Q7QUFFTyxTQUFTLGVBQWUsTUFBbUM7QUFDaEUsUUFBTSxVQUFVLG9CQUFJLElBQW9CO0FBQ3hDLGFBQVcsUUFBUSxLQUFLLEtBQUssRUFBRSxNQUFNLE9BQU8sRUFBRSxPQUFPLE9BQU8sR0FBRztBQUM3RCxVQUFNLFFBQVEsMkJBQTJCLEtBQUssSUFBSTtBQUNsRCxRQUFJLENBQUMsUUFBUSxDQUFDLEtBQUssQ0FBQyxNQUFNLENBQUMsRUFBRyxPQUFNLElBQUksTUFBTSw4QkFBOEI7QUFDNUUsVUFBTSxPQUFPLGtCQUFrQixNQUFNLENBQUMsQ0FBQztBQUN2QyxRQUFJLFFBQVEsSUFBSSxJQUFJLEVBQUcsT0FBTSxJQUFJLE1BQU0sNkJBQTZCLElBQUksRUFBRTtBQUMxRSxZQUFRLElBQUksTUFBTSxNQUFNLENBQUMsQ0FBQztBQUFBLEVBQzVCO0FBQ0EsU0FBTztBQUNUO0FBR08sU0FBUywrQkFBK0IsT0FBMEIsV0FBOEM7QUFDckgsYUFBVyxRQUFRLE9BQU87QUFDeEIsUUFBSSxDQUFDLFVBQVUsSUFBSSxJQUFJLEVBQUcsT0FBTSxJQUFJLE1BQU0sc0RBQXNELElBQUksRUFBRTtBQUFBLEVBQ3hHO0FBQ0Y7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvbWF2ZW4vbWF2ZW4tbG9jay5tanMifQ==
