import { artifactHost, readArtifactCatalog, type ArtifactProfile } from "../core/artifacts/artifact-catalog.js";
import { InvalidInput } from "../core/runtime/input-errors.js";
import { required } from "../core/runtime/invariants.js";
import { chooseItems } from "./terminal/terminal-choice.js";
import { profileRequiresBinfmt } from "../core/artifacts/image-emulation.js";
import { prompt } from "./terminal/project-prompt.js";
interface Choice<T extends string> {
  name: T;
  label: string;
}

export async function chooseOne<T extends string>(title: string, values: Choice<T>[]) {
  const first = required(values[0], `No choices for ${title.toLowerCase()}`);
  console.log(title);
  if (values.length === 1) {
    console.log(`  ${first.label}`);
    return first.name;
  }
  for (const [index, { label }] of values.entries()) console.log(`  ${String(index + 1)}. ${label}`);
  const answer = await prompt("Selection", "1");
  const selected = /^\d+$/.test(answer) ? values[Number(answer) - 1] : undefined;
  if (!selected) throw new InvalidInput(`Select a number from 1 to ${String(values.length)}`);
  return selected.name;
}

export async function chooseMany(title: string, values: Choice<string>[], defaults: string[]) {
  return values.length === 1 ? [await chooseOne(title, values)] : chooseItems(title, values, defaults);
}

export type Catalog = ReturnType<typeof readArtifactCatalog>;

export function artifactTargets(catalog: Catalog, profile: ArtifactProfile) {
  const host = artifactHost();
  return [...new Set(profile.variants.map(({ target }) => target))].sort(
    (a, b) => Number(catalog.targets[b]?.platform === host) - Number(catalog.targets[a]?.platform === host),
  );
}

export function buildableProfile(catalog: Catalog, profile: ArtifactProfile): ArtifactProfile {
  const host = artifactHost();
  return {
    ...profile,
    variants: profile.variants.filter(({ target, formats }) => {
      const platform = catalog.targets[target]?.platform;
      return formats.includes("oci")
        ? process.platform === "linux" &&
            (platform === host || !profileRequiresBinfmt(platform === "linux-arm64" ? "arm64" : "x64"))
        : platform === host && profile.workspace === "host";
    }),
  };
}

export function profileChoices(profiles: Record<string, ArtifactProfile>) {
  return Object.entries(profiles).map(([name, profile]) => ({
    name,
    label: `${name}  ${profile.projects.join(", ")}`,
  }));
}

export async function configureProfile(
  catalog: Catalog,
  templates: Record<string, ArtifactProfile>,
  current?: ArtifactProfile,
) {
  const usable = Object.fromEntries(
    Object.entries(templates).filter(
      ([, profile]) =>
        !current ||
        (profile.builder === current.builder &&
          profile.workspace === current.workspace &&
          profile.projects.length === current.projects.length &&
          profile.projects.every((project) => current.projects.includes(project))),
    ),
  );
  const template = await chooseOne("Use recipes from", profileChoices(usable));
  const profile = required(usable[template], "Unknown artifact profile");
  const targets = artifactTargets(catalog, profile);
  const targetDefaults = current
    ? targets.filter((target) => current.variants.some((variant) => variant.target === target))
    : targets.filter((target) => catalog.targets[target]?.platform === artifactHost());
  const selected = await chooseMany(
    "Select profile targets",
    targets.map((name) => ({ name, label: name })),
    targetDefaults.length ? targetDefaults : targets.slice(0, 1),
  );
  if (!selected?.length) return;
  const outputs = profile.variants
    .filter((variant) => selected.includes(variant.target))
    .flatMap((variant) => variant.formats.map((format) => ({ variant, format })));
  const choices = outputs.map(({ variant, format }, index) => ({
    name: String(index),
    label: `${variant.target}  ${variant.kind}  ${format}  ${catalog.recipes[variant.recipe]?.owner ?? ""}`,
  }));
  const defaults = choices.filter(({ name }) => {
    const { variant, format } = required(outputs[Number(name)], "Unknown artifact output");
    const existingTarget = current?.variants.some((existing) => existing.target === variant.target);
    return (
      !existingTarget ||
      current?.variants.some(
        (existing) =>
          existing.target === variant.target &&
          existing.kind === variant.kind &&
          existing.recipe === variant.recipe &&
          existing.formats.includes(format),
      )
    );
  });
  const kept = await chooseMany(
    "Select available outputs for this profile",
    choices,
    defaults.map(({ name }) => name),
  );
  if (!kept?.length) return;
  const variants = new Map<ArtifactProfile["variants"][number], ArtifactProfile["variants"][number]>();
  for (const name of kept) {
    const { variant, format } = required(outputs[Number(name)], "Unknown artifact output");
    const entry = variants.get(variant);
    if (entry) entry.formats.push(format);
    else variants.set(variant, { ...variant, formats: [format] });
  }
  return { ...profile, variants: [...variants.values()] };
}
