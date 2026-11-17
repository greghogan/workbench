import type { ComponentChild, JSX } from "preact";

import type { ViewContext } from "../workspace/view-context.js";
import { Route } from "../routes/routes.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import { mutationForm } from "./action-forms.js";
import { submitButton } from "./components.js";

export function approvalRequestForm(context: ViewContext, reference: string, expected: string) {
  const state = context.taskState(reference);
  if (state !== TaskLifecycle.Planned && state !== TaskLifecycle.AwaitingApproval) return null;
  const requested = state === TaskLifecycle.AwaitingApproval;
  return mutationForm({
    action: Route.ApprovalRequest,
    context,
    csrf: context.csrf,
    fields: { reference, expected, intent: requested ? "defer" : "request" },
    children: () => submitButton(requested ? "Return to Plans" : "Request approval", { secondary: true }),
  });
}

export function taskDecisionActions(
  kind: "plan" | "task",
  primary: JSX.Element | null,
  secondary: readonly ComponentChild[],
): JSX.Element | null {
  const actions = secondary.filter(Boolean);
  if (!actions.length) return primary ? <div class="task-actions">{primary}</div> : null;
  return (
    <div class="task-decision-actions" data-primary={primary ? "1" : undefined}>
      <details>
        <summary class="button secondary">
          <span class="task-show-actions">Show {kind} actions</span>
          <span class="task-hide-actions">Hide {kind} actions</span>
        </summary>
        <div class="task-secondary-actions">{actions}</div>
      </details>
      {primary && <div class="task-primary-action">{primary}</div>}
    </div>
  );
}
