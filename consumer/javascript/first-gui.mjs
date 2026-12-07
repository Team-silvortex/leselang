const usage = `Usage: node consumer/javascript/first-gui.mjs [--allow-review] [--fail-after-commit]
  --allow-review       Grant the review button one click in this run.
  --fail-after-commit  Make the granted click fail after completing the review.
  --help               Show this help.
  Setup and examples: docs/node-agent-host.md
`;

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--help") {
  process.stdout.write(usage);
} else if (args.some(arg => arg !== "--allow-review" && arg !== "--fail-after-commit") || new Set(args).size !== args.length) {
  process.stderr.write(usage);
  process.exitCode = 2;
} else {
  try {
    const { firstReview } = await import("./agent/first-review.mjs");
    const outcome = await firstReview({
      allowReview: args.includes("--allow-review"), failAfterCommit: args.includes("--fail-after-commit"),
    });
    console.log(JSON.stringify(outcome));
    if (!outcome.verified) process.exitCode = 1;
  } catch (error) {
    console.error(error.code === "ERR_MODULE_NOT_FOUND"
      ? "Build the local SDK and install the Consumer dependencies as described in docs/node-agent-host.md."
      : error.message);
    process.exitCode = 1;
  }
}
