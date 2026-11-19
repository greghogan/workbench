/** Normalize Git transport URLs to a credential-free project identity, including nested GitLab namespaces. */
export function repositoryIdentity(remote: string): string {
  if (/[\s\\\p{Cc}]/u.test(remote))
    throw new Error("Git remote must be an HTTPS or SSH repository without credentials");
  let parsed: URL;
  try {
    parsed = new URL(remote.replace(/^([^/@:]+@)?([^/:]+):([^/].*)$/, "ssh://$1$2/$3"));
  } catch {
    throw new Error("Invalid HTTPS or SSH Git remote identity");
  }
  const parts = parsed.pathname
    .replace(/\.git\/?$/, "")
    .replace(/^\/|\/$/g, "")
    .split("/");
  if (
    !["https:", "ssh:"].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.password ||
    (parsed.protocol === "https:" && parsed.username) ||
    parsed.search ||
    parsed.hash ||
    parts.length < 2 ||
    parts.some((part) => !/^[A-Za-z0-9_.-]+$/.test(part) || [".", ".."].includes(part))
  )
    throw new Error("Git remote must identify an HTTPS or SSH project without embedded credentials");
  const path = parts.join("/");
  return `https://${parsed.protocol === "ssh:" ? parsed.hostname : parsed.host}/${parsed.hostname === "github.com" ? path.toLowerCase() : path}`;
}
