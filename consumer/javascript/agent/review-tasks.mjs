import { isDeepStrictEqual } from "node:util";
import { ReviewCommands } from "./review.mts";
import { worker } from "./worker.mjs";
import { bindOperations, descriptor } from "./generated/review/bindings.mjs";

function matchesRecord({ control, record, editing }) {
  const value = editing ? "draft_conflict" : record.status;
  return control.identifier === "review" && control.role === "button"
    && control.value === value && control.clicks === record.completions
    && control.enabled === (value === "pending") && !control.editable;
}

function verifyReview(objectId, { plan, before, after, receipts, report }) {
  if (!matchesRecord(before) || !matchesRecord(after) || report.result.value !== after.control.value) return false;
  if (plan.task === "read_review") return isDeepStrictEqual(before, after) && !receipts.length;
  return plan.task === "complete_review" && before.record.status === "pending" && after.record.status === "done"
    && after.record.completions === before.record.completions + 1
    && receipts.length === 1 && receipts[0].value === objectId;
}

function reviewRegistry(commands) {
  const generated = bindOperations(commands);
  return {
    describe: generated.describe,
    dispatch(name, args, authority) {
      if (name === "review.complete") {
        // A button reader can synchronously navigate, revoke or cancel.
        // Run it before the generated handler checks authority and commits.
        if (!authority.allows("review.read")) throw new Error("review_unavailable");
        commands.board.checkButton();
      }
      return generated.dispatch(name, args, authority);
    },
  };
}

export class ReviewPage {
  #visit;

  constructor(board) {
    this.visit("inbox", board);
  }

  visit(view, board) {
    // Object identity is the visit generation, even for the same page and item.
    this.#visit = Object.freeze({ view, objectId: board?.id, board });
  }

  bind(grants = () => []) {
    const visit = this.#visit, { board } = visit;
    if (visit.view !== "inbox" || !board) throw new Error("no_review_selected");
    const sameVisit = () => this.#visit === visit && board.id === visit.objectId;
    const commands = new ReviewCommands(board, sameVisit);
    function currentGrants() {
      if (!commands.current()) return [];
      const live = grants();
      return commands.current() ? live : [];
    }
    return {
      executable: process.platform === "win32" ? worker + ".exe" : worker,
      descriptor,
      registry: reviewRegistry(commands),
      grants: currentGrants,
      observe() {
        // The host can sample before the first Effect and again after the last.
        const live = currentGrants();
        if (!Array.isArray(live) || !live.includes("review.read")) throw new Error("review_unavailable");
        const control = board.readOnly.observe()[0];
        if (!commands.current()) throw new Error("stale_intent");
        return { control, record: board.record(), editing: board.draft !== null };
      },
      receiptOperations: ["review.complete"],
      verify: evidence => verifyReview(visit.objectId, evidence),
    };
  }
}
