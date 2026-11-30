import { scenarioContext, type BrowserScenarioContext } from "./browser-scenario.mjs";
export { BrowserScenario } from "./browser-scenario.mjs";
import { visualScenarios } from "./scenarios-visual.mjs";
import { projectsScenarios } from "./scenarios-projects.mjs";
import { reviewScenarios } from "./scenarios-review.mjs";
import { referencesScenarios } from "./scenarios-references.mjs";
import { tasksScenarios } from "./scenarios-tasks.mjs";
import { commentsScenarios } from "./scenarios-comments.mjs";
import { navigationScenarios } from "./scenarios-navigation.mjs";

export function webBrowserScenarios(context: BrowserScenarioContext): { name: string; run: () => Promise<void> }[] {
  const shared = scenarioContext(context);
  return [
    ...visualScenarios(shared),
    ...projectsScenarios(shared),
    ...reviewScenarios(shared),
    ...referencesScenarios(shared),
    ...tasksScenarios(shared),
    ...commentsScenarios(shared),
    ...navigationScenarios(shared),
  ];
}
