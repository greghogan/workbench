export interface ToolPin {
  repository: string;
  revision: string;
}
export function toolPin(value: unknown): ToolPin {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "repository,revision"
  )
    throw new Error("tool pin requires repository and revision fields");
  const pin = value as ToolPin;
  if (
    typeof pin.repository !== "string" ||
    typeof pin.revision !== "string" ||
    /[\s\\?#\p{Cc}]/u.test(pin.repository) ||
    !/^(?:https|ssh):\/\/[^/]/i.test(pin.repository.replace(/^git\+/, "")) ||
    !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(pin.revision)
  )
    throw new Error("tool pin requires an HTTPS or SSH Git repository URL and a full immutable Git commit");
  let repository: URL;
  try {
    repository = new URL(pin.repository.replace(/^git\+/, ""));
  } catch {
    throw new Error("tool repository must be an HTTPS or SSH Git URL");
  }
  if (
    !["https:", "ssh:"].includes(repository.protocol) ||
    !repository.hostname ||
    repository.password ||
    /^(?:git\+)?(?:https|ssh):\/\/[^/]*:@/iu.test(pin.repository) ||
    (repository.protocol === "https:" && repository.username)
  )
    throw new Error("tool repository must be an HTTPS or SSH Git URL without embedded credentials");
  return { repository: `git+${repository.href}`, revision: pin.revision };
}
export function toolSpecification(value: unknown): string {
  const pin = toolPin(value);
  return `${pin.repository}#${pin.revision}`;
}

/** Public forge transports name the same repository; other SSH users, ports and aliases remain distinct. */
export function toolPinIdentity(pin: ToolPin): string {
  const repository = new URL(pin.repository.replace(/^git\+/, "")),
    host = repository.hostname.toLowerCase();
  if (
    ["github.com", "gitlab.com"].includes(host) &&
    ((repository.protocol === "https:" && !repository.port) ||
      (repository.protocol === "ssh:" && repository.username === "git" && ["", "22"].includes(repository.port)))
  ) {
    let path = repository.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
    if (host === "github.com") path = path.toLowerCase();
    return `https://${host}${path}#${pin.revision}`;
  }
  return toolSpecification(pin);
}

/** A known public forge can advertise releases for a canonical repository identity. */
export function workbenchReleaseRepository(url: string) {
  const match = /^https:\/\/(github\.com|gitlab\.com)\/([a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)+)$/.exec(url);
  if (!match) return undefined;
  const [, host, path] = match;
  if (!path) return undefined;
  const parts = path.split("/");
  if (parts.some((part) => part === "." || part === "..") || (host === "github.com" && parts.length !== 2))
    return undefined;
  return host === "github.com"
    ? ({ kind: "github", path, api: `https://api.github.com/repos/${path}` } as const)
    : ({ kind: "gitlab", path, api: `https://gitlab.com/api/v4/projects/${encodeURIComponent(path)}` } as const);
}

export function sameToolPin(left: ToolPin, right: ToolPin): boolean {
  return toolPinIdentity(toolPin(left)) === toolPinIdentity(toolPin(right));
}

export function specificationPin(value: unknown): ToolPin | undefined {
  if (typeof value !== "string") return undefined;
  const parts = value.split("#");
  if (parts.length !== 2) return undefined;
  try {
    return toolPin({ repository: parts[0], revision: parts[1] });
  } catch {
    return undefined;
  }
}
