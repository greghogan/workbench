import { Route } from "../routes/routes.js";
import type { JSX } from "preact";
import { projectPath, comparisonPreferenceForRequest } from "../routes/project-paths.js";

export function linkButton(label: string, href: string, secondary = false): JSX.Element {
  return (
    <a class={"button" + (secondary ? " secondary" : "")} href={projectPath(href)}>
      {label}
    </a>
  );
}

export function tabs(choices: { label: string; href: string; current: boolean }[], label: string): JSX.Element {
  return (
    <nav class="tabs" aria-label={label}>
      {choices.map((choice) => (
        <a key={choice.href} href={projectPath(choice.href)} aria-current={choice.current ? "page" : undefined}>
          {choice.label}
        </a>
      ))}
    </nav>
  );
}

export function diffLayout(): JSX.Element {
  const { mode: current, controls } = comparisonPreferenceForRequest() ?? { mode: "auto" };
  return (
    <form class="diff-layout" method="post" action={projectPath(Route.ComparisonChoice)}>
      <input type="hidden" name="csrf" value={controls?.csrf} />
      <input type="hidden" name="destination" value={controls?.path} />
      <fieldset class="tabs" aria-label="Difference layout">
        {(["auto", "unified", "split"] as const).map((mode) => (
          <button type="submit" name="mode" value={mode} data-diff-layout={mode} aria-pressed={current === mode}>
            {mode === "auto" ? "Auto" : mode === "split" ? "Side-by-side" : "Unified"}
          </button>
        ))}
      </fieldset>
    </form>
  );
}
