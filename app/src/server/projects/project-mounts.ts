import { InvalidInput } from "../../core/runtime/input-errors.js";
import { Route } from "../routes/routes.js";

export const demonstrationBase = Route.Demonstration;
export function projectBase(id: string): string {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new InvalidInput("Invalid project identity");
  return Route.Projects + "/" + id;
}
export function projectMount(path: string): { id: string; path: string } | undefined {
  const parts = path.split("/");
  const id = parts[2];
  if (parts[1] !== Route.Projects.slice(1) || !id || !/^[a-f0-9]{24}$/.test(id)) return;
  return { id, path: "/" + parts.slice(3).join("/") };
}

/** Keep form actions and assets tied to the release that rendered the page. */
export function pinnedProjectBase(id: string, revision: string): string {
  return `${projectBase(id)}/_release/${revision}`;
}

export function pinnedProjectMount(path: string): { revision?: string; path: string } {
  const match = /^\/_release\/([a-f0-9]{64})(\/.*)?$/.exec(path);
  return match?.[1] ? { revision: match[1], path: match[2] ?? "/" } : { path };
}
