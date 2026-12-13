import { createRegisteredApplication } from "@leselang/bridge";

// The button and the generated commands act on the same application record.
export class ReviewBoard {
  /** @readonly */
  id;
  #status = "pending";
  #completions = 0;
  #revision = 0n;
  /** @type {string | null} */
  #draft = null;
  #failAfterCommit;

  constructor(id = "item-7", failAfterCommit = false) {
    this.id = id;
    this.#failAfterCommit = failAfterCommit;
  }

  get revision() { return this.#revision; }

  get draft() { return this.#draft; }

  /** @param {string | null} text */
  editDraft(text) {
    this.#draft = text;
    this.#revision++;
    this.readOnly.changed("review");
    this.controls.changed("review");
  }

  get state() {
    return this.#draft === null ? this.#status : "draft_conflict";
  }

  record() {
    return { status: this.#status, completions: this.#completions };
  }

  button() {
    return { role: "button", title: "核对示例报告", value: this.state,
      enabled: this.state === "pending", editable: false, clicks: this.#completions };
  }

  /** @readonly */
  readOnly = createRegisteredApplication({ review: { read: () => this.button() } });

  /** @readonly */
  controls = createRegisteredApplication({ review: {
    read: () => this.button(),
    click: context => {
      this.checkButton();
      context.commit(() => this.#mark());
      if (this.#failAfterCommit) throw new Error("Review acknowledgement failed");
    },
  } });

  mark() {
    this.#mark();
    this.controls.changed("review");
  }

  checkButton() {
    const button = this.button();
    if (this.state !== "pending" || button.role !== "button" || button.enabled !== true ||
        button.editable || button.value !== "pending" || button.clicks !== this.#completions) {
      throw new Error("review_unavailable");
    }
  }

  #mark() {
    if (this.#draft !== null || this.#status !== "pending") throw new Error("review_unavailable");
    this.#status = "done";
    this.#completions++;
    this.#revision++;
    this.readOnly.changed("review");
  }
}
