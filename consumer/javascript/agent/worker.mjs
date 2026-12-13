import { fileURLToPath } from "node:url";

export const worker = fileURLToPath(new URL("../../../target/lean/leselang-agent-worker", import.meta.url));
