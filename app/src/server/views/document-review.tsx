import type { ComponentChildren, JSX } from "preact";
import type { ViewContext } from "../workspace/view-context.js";
import { Route } from "../routes/routes.js";
import { reviewFields, type Confirmation } from "../review/review-request.js";
import type { ComparisonResult } from "../review/comparison-result.js";
import { mutationForm } from "./action-forms.js";
import { panel, submitButton } from "./components.js";
import { comparisonView, sourceDiffView, type DifferenceContext } from "./diff-view.js";
import { type MarkdownRecord, markdown } from "./markdown-view.js";
import { type readingReview, unchangedReview } from "./reading-review.js";
import type { currentDocument } from "./document-freshness.js";

export function reviewDifference({
  before,
  after,
  unchanged,
  comparison,
  context,
  split,
}: {
  before: string;
  after: string;
  unchanged: boolean;
  comparison?: ComparisonResult;
  context: DifferenceContext & { record: MarkdownRecord };
  split?: boolean | undefined;
}) {
  if (unchanged) return unchangedReview(markdown(after, context.record, context.records, context.pageTitle));
  if (comparison?.state === "available") return comparisonView(comparison, context, split);
  const diff = sourceDiffView({ before, after }, context, split);
  return comparison ? (
    <>
      {comparisonView(comparison, context, split)}
      {diff}
    </>
  ) : (
    diff
  );
}

export function reviewPanel(
  body: ComponentChildren,
  reading: ReturnType<typeof readingReview> | undefined,
  options: {
    fallback?: ReturnType<typeof currentDocument>;
    files?: ComponentChildren;
    alternate?: string;
    working?: boolean;
    tabs?: JSX.Element | null;
    layout: JSX.Element | null;
  },
) {
  return panel(
    <>
      {reading ? reading.wrap(body) : options.fallback ? <div {...options.fallback}>{body}</div> : body}
      {options.files}
    </>,
    {
      center: reading?.start,
      tools: options.alternate ? reading?.workingCopy(options.alternate, !!options.working) : null,
      tabs: options.tabs ?? null,
      layout: options.layout,
    },
  );
}

export function fileConfirmation(
  context: ViewContext,
  {
    path,
    digest,
    charter,
    label,
    selection,
    refresh,
  }: {
    path: string;
    digest: string;
    charter: boolean;
    label: string;
    selection: Confirmation;
    refresh?: string;
  },
): JSX.Element {
  return mutationForm({
    action: Route.Approve,
    csrf: context.csrf,
    context,
    class: "review-action",
    fields: { path, digest, ...reviewFields(selection), reviewed: "yes" },
    children: (controls) => (
      <>
        {charter && controls.confirmation("human_written", "The displayed charter text was written by a human.")}
        {refresh && (
          <a
            href={refresh}
            class="button secondary"
            data-review-refresh=""
            hidden
            aria-label="Refresh displayed version"
          >
            Refresh
          </a>
        )}
        {submitButton(label, { approve: true, ariaLabel: label })}
      </>
    ),
  });
}
