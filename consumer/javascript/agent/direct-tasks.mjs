// Offline caller for an application with one task per requested effect.
// Task selection is application policy. The caller has no access to grants,
// native handlers, the host's ledger or the test's fault controls.
export async function invokeByEffect(endpoint, effect, args) {
  const catalog = await endpoint.discover();
  if (catalog?.profile !== "lese.tasks" || catalog.schema_version !== 1 || !Array.isArray(catalog.tasks)) {
    throw new Error("unsupported task catalog");
  }
  const choices = catalog.tasks.filter(entry => entry.effect === effect);
  if (choices.length !== 1) throw new Error("expected a unique task for this effect");
  const task = choices[0].id;
  const outcome = await endpoint.invoke(task, args);
  return { catalog, task, outcome };
}
