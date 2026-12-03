import test from "node:test";
import { defineSemanticCatalog } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { defaultWorker } from "./assistant.mjs";
import { checkDraftDecisions } from "./draft-decision-checks.mjs";

test("the independent agent chooses the draft action on a real Node worker", async () => {
  await checkDraftDecisions(semantics => createNodeAgentTransport({ executable: defaultWorker,
    catalog: base => defineSemanticCatalog(base, semantics), executionReports: "v1" }));
});
