import { reviewWorkflows, type CommentSelection } from "../core/review/review-workflow.js";
import { InvalidInput } from "../core/runtime/input-errors.js";
import { DocumentReviewStore } from "../core/review/document-reviews.js";
import { checkStagedPolicies } from "../core/review/commit-policies.js";
import { registerAgentReviewCommands } from "./agent-review.js";
import { explainReview, reviewInteractively } from "./review.js";
import { resolve } from "node:path";
import { type Command, Option } from "commander";
import { registerCommand } from "./commands.js";

export function registerReviewCommands(program: Command, root: string): void {
  const review = registerCommand(program, "review")
    .description("Review protected records or record agent change and task review")
    .option("--commit <revision>", "Review protected files in one retained commit")
    .option("--explain <path>", "Explain confirmation of one project-relative file without changing it")
    .action((options: { commit?: string; explain?: string }) => {
      if (options.explain !== undefined) {
        explainReview(root, options.explain, options.commit);
        return;
      }
      return reviewInteractively(root, undefined, options.commit);
    });
  registerAgentReviewCommands(review, root);
  review
    .command("comments")
    .description("Read submitted document comments by review ID or list open reviews")
    .argument("[id...]")
    .option("--all", "Read all reviews awaiting an agent in this checkout")
    .option("--checkout <id>", "Require --all to run in the specified checkout")
    .option("--project <id>", "Limit --all to a project and its descendants")
    .option("--collection <id>", "Limit --all to a collection")
    .addOption(
      new Option("--workflow <page>", "Limit --all to the selected workflow page").choices([...reviewWorkflows]),
    )
    .action(async (ids: string[], options: CommentSelection & { all?: boolean }) => {
      const store = new DocumentReviewStore(root);
      if (Boolean(ids.length) === Boolean(options.all)) throw new InvalidInput("Supply either review IDs or --all");
      if (options.checkout !== undefined && !options.all) throw new InvalidInput("--checkout requires --all");
      if (!options.all && (options.project || options.collection || options.workflow))
        throw new InvalidInput("--project, --collection, and --workflow require --all");
      if (options.project && options.collection) throw new InvalidInput("Select either --project or --collection");
      const { openCommentIds, writeReviews } = await import("./review-comments.js");
      if (options.all) {
        ids = openCommentIds(root, store, options);
      }
      await writeReviews(store, ids, Boolean(options.all));
    });
  review
    .command("addressed")
    .description("Mark a document review as addressed")
    .argument("<id>")
    .action((id: string) => {
      new DocumentReviewStore(root).close(id);
      console.log("Marked review addressed.");
    });
  review
    .command("check", { hidden: true })
    .argument("<repository>", "Owning checkout for the staged review receipt")
    .action((repository: string) => {
      checkStagedPolicies(resolve(repository), process.env.WORKBENCH_REVIEW_TREE);
    });
}
