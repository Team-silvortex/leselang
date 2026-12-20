import test from "node:test";

// Keep the fault injection, caller, reader and independent SQLite assertions
// identical. Only the jobs executor changes between the two runs.
export function executorTest(name, options, run) {
  for (const executor of ["node", "rust"]) {
    test(executor + " / " + name, options, t => run({ t, executor, outboundOnly: false }));
  }
}

// The same JS peers can also pair without advertising their own GUI or
// starting the standalone worker. B still embeds the full VM in this run.
export function jobTest(name, options, run) {
  executorTest(name, options, run);
  test("rust outbound / " + name, options, t => run({ t, executor: "rust", outboundOnly: true }));
}
