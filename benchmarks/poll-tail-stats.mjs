const referenceFields = ["poll_1_ns", "accept_1_ns", "clock_ns"];
const ascending = (a, b) => a - b;

// Nearest rank for tail percentiles, midpoint median for even sample counts.
function rank(sorted, permille) {
  return sorted[Math.ceil(sorted.length * permille / 1000) - 1];
}

function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summary(sorted) {
  return { p50: median(sorted), p95: rank(sorted, 950), max: sorted.at(-1) };
}

function describeBatch(row) {
  const sorted = [...row.poll_2_ns].sort(ascending);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const max = sorted.at(-1);
  const index = row.poll_2_ns.indexOf(max);
  const topCount = Math.ceil(sorted.length / 100);
  const topSum = sorted.slice(-topCount).reduce((a, b) => a + b, 0);
  return {
    pair: row.pair, sessions: row.sessions,
    poll_2_mean_ns: sum / sorted.length,
    poll_2_p50_ns: median(sorted), poll_2_p95_ns: rank(sorted, 950), poll_2_max_ns: max,
    max_index: index, max_offset_ns: row.poll_2_offset_ns[index],
    mean_without_max_ns: sorted.length > 1 ? (sum - max) / (sorted.length - 1) : null,
    top_1pct_share: sum > 0 ? topSum / sum : null,
    batch_elapsed_ns: row.batch_elapsed_ns, batch_thread_cpu_ns: row.batch_thread_cpu_ns,
    at_max: Object.fromEntries(referenceFields.map(field => [field, row[field][index]])),
  };
}

function summarizeGroup(rows) {
  const pooled = field => rows.flatMap(row => row[field]).sort(ascending);
  const polls = pooled("poll_2_ns");
  const batches = rows.map(describeBatch).sort((a, b) => a.poll_2_mean_ns - b.poll_2_mean_ns || a.pair - b.pair);
  return {
    batches: batches.length, calls: polls.length,
    poll_2_call_ns: { ...summary(polls), p99: rank(polls, 990), p999: rank(polls, 999) },
    poll_2_batch_mean_ns: summary(batches.map(batch => batch.poll_2_mean_ns)),
    median_poll_2_batch_p95_ns: median(batches.map(batch => batch.poll_2_p95_ns).sort(ascending)),
    reference_call_ns: Object.fromEntries(referenceFields.map(field => [field, summary(pooled(field))])),
    by_batch_mean: { p95: rank(batches, 950), max: batches.at(-1) },
  };
}

// The driver validates row identities, lengths, timing bounds and VM outcomes.
export function summarizeTails(rows) {
  const groups = {};
  for (const row of rows) {
    const group = groups[row.mode] ??= {};
    (group[row.build] ??= []).push(row);
  }
  const result = {};
  for (const [mode, builds] of Object.entries(groups)) {
    result[mode] = Object.fromEntries(Object.entries(builds).map(([build, group]) => [build, summarizeGroup(group)]));
  }
  return result;
}
