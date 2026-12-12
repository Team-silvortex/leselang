import { join } from "node:path";
import { root, runtimePaths, verifiedObservations as verify } from "./consumer-observations.mjs";

export { root, recordsWithPrefix, runConsumer } from "./consumer-observations.mjs";
export const publicationFixture = join(root, "fixtures/registered-gui/publication.json");

export function consumerPaths(benchmark) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const native = join(root, "target", benchmark ? "release" : "lean");
  return {
    rust: join(native, "leselang-registered-host-consumer" + suffix),
    ...runtimePaths(benchmark),
    nodeScript: join(root, "consumer/javascript/agent/registered-gui.mjs"),
  };
}

export function consumerCommands(fixture, mode = "--registered-gui") {
  const benchmark = mode !== "--registered-gui";
  const { rust, worker, nodeScript, dotnet } = consumerPaths(benchmark);
  const commands = [
    ["node", process.execPath, [nodeScript, ...(benchmark ? [mode] : []), worker, fixture]],
    ["dotnet", dotnet, [mode, worker, fixture]],
  ];
  if (mode !== "--profile-registered-gui") commands.unshift(["rust", rust, [mode, fixture]]);
  return commands;
}

export function verifiedObservations(stdout, expected, name) {
  return verify(stdout, expected, name, "LESE_GUI ");
}
