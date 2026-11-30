import { projectRecordFileExists, readProjectRecordFile } from "./archive-store.js";
import { required } from "../runtime/invariants.js";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { readConfig, readProjects } from "../projects/project-configuration.js";
import { rootOf } from "../projects/project-context.js";
import { splitFrontmatter } from "./record-document.js";
import { decisionScopes } from "./decisions.js";
import { inspectCollection } from "../collections/collections.js";
import { sourceMapErrors } from "./source-maps.js";
import { relativeRecordOwner } from "./record-identity.js";
import { markdownDestination, markdownAnchors, markdownLinks } from "./markdown-links.js";
import { ownedPath } from "../runtime/paths.js";

function within(root: string, path: string): boolean {
  const value = relative(root, path);
  return value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value);
}

function anchors(contents: string) {
  return markdownAnchors(splitFrontmatter(contents)?.body ?? contents);
}

function linkErrors(root: string, markdownFiles: string[]): string[] {
  const errors: string[] = [];
  // Staged snapshots retain local policy outside the project; allow only its verified files.
  const scopes = decisionScopes(root);
  const exported = new Set(
    scopes
      .filter((scope) => scope.local)
      .flatMap((scope) =>
        [...inspectCollection(scope.directory, scope.source).files.keys()].map((path) =>
          resolve(scope.directory, path),
        ),
      ),
  );
  const owners = new Map<string, string | undefined>();
  const ownerOf = (path: string) => {
    if (owners.has(path)) return owners.get(path);
    for (const { recordsDirectory } of scopes) {
      if (!within(recordsDirectory, path)) continue;
      const owner = relativeRecordOwner(relative(recordsDirectory, path).split(sep).join("/"));
      if (owner) {
        const resolved = resolve(recordsDirectory, owner);
        owners.set(path, resolved);
        return resolved;
      }
    }
    owners.set(path, undefined);
    return undefined;
  };
  const cache = new Map<string, Set<string>>();
  for (const source of markdownFiles) {
    const contents = readProjectRecordFile(root, source).toString();
    const owner = ownerOf(source);
    for (const { target, image } of markdownLinks(contents)) {
      const link = markdownDestination(target);
      if (link?.external) continue;
      const label = relative(root, source);
      if (!link) {
        errors.push(`${label}: invalid link encoding or destination '${target}'`);
        continue;
      }
      const { path, anchor } = link;
      const candidate = path ? resolve(dirname(source), path) : source;
      if (!within(root, candidate) && !exported.has(candidate)) {
        errors.push(`${label}: link escapes the project: '${target}'`);
        continue;
      }
      if (within(root, candidate)) {
        try {
          ownedPath(root, relative(root, candidate).split(sep).join("/"));
        } catch (error) {
          errors.push(`${label}: invalid link target '${target}': ${String(error)}`);
          continue;
        }
      }
      if (!projectRecordFileExists(root, candidate)) {
        errors.push(`${label}: missing link target '${target}'`);
        continue;
      }
      if (owner) {
        const destination = ownerOf(candidate);
        if (!destination || (owner !== destination && (image || destination !== candidate))) {
          const reason = image
            ? "Embed an image stored alongside this record."
            : destination
              ? "This file belongs to " + relative(root, destination) + ". Link to that record instead."
              : "Link to a record or include the necessary detail here.";
          errors.push(`${label}: '${target}' is outside the record's supporting files. ${reason}`);
          continue;
        }
      }
      if (anchor && extname(candidate).toLowerCase() === ".md") {
        if (!cache.has(candidate)) cache.set(candidate, anchors(readProjectRecordFile(root, candidate).toString()));
        if (!required(cache.get(candidate), "expected cache.get(candidate)").has(anchor)) {
          errors.push(`${label}: missing Markdown anchor '${target}'`);
        }
      }
    }
  }
  return errors;
}

function safePath(value: string): boolean {
  return !!value && !isAbsolute(value) && !value.split(/[\\/]/).some((part) => part === "..");
}

export function documentationErrors(root: string, markdownFiles: string[]): string[] {
  const errors = linkErrors(root, markdownFiles);
  const config = readConfig(root) as {
    documentation?: { project?: string; source_map?: string; source_paths?: string[]; source_excludes?: string[] }[];
  };
  const projects = readProjects(root);
  const seen = new Set<string>();
  for (const section of config.documentation ?? []) {
    const id = section.project ?? projects[0]?.id;
    const project = projects.find((candidate) => candidate.id === id);
    if (!project) {
      errors.push(`documentation names unknown project '${String(id)}'`);
      continue;
    }
    if (seen.has(project.id)) {
      errors.push(`project '${project.id}' has more than one documentation entry`);
      continue;
    }
    seen.add(project.id);
    if (
      !section.source_map ||
      !safePath(section.source_map) ||
      !Array.isArray(section.source_paths) ||
      !section.source_paths.length ||
      section.source_paths.some((source) => !safePath(source))
    ) {
      errors.push("documentation source map or source paths are invalid");
      continue;
    }
    errors.push(
      ...sourceMapErrors(rootOf(root, project), section.source_map, section.source_paths, section.source_excludes),
    );
  }
  return errors;
}
