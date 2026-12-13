import type { ReviewBoard } from "./review-board.mjs";

/**
 * @leseHost review
 * @leseTask read_review inspect Read the selected report's review status.
 * @leseTask complete_review inspect|complete|confirm Mark the selected report once and check the review button.
 */
export class ReviewCommands {
  readonly board: ReviewBoard;
  #revision: bigint;
  readonly #sameVisit: () => boolean;

  constructor(board: ReviewBoard, sameVisit: () => boolean) {
    this.#sameVisit = sameVisit;
    this.board = board;
    this.#revision = board.revision;
  }

  current() {
    return this.#sameVisit() === true && this.board.revision === this.#revision;
  }

  /** @lese read review.read */
  inspect(): string {
    return this.board.readOnly.observe()[0]!.value;
  }

  /** @lese write review.click */
  complete(observed: string): string {
    if (!this.current() || observed !== "pending") throw new Error("review_unavailable");
    this.board.mark();
    // Advance only over our own mutation. Never adopt the latest revision.
    this.#revision++;
    return this.board.id;
  }

  /** @lese read review.read */
  confirm(id: string): string {
    if (id !== this.board.id) throw new Error("wrong_review");
    return this.inspect();
  }
}
