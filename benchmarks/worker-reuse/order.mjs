// A 64-call lifetime otherwise always starts with the same arm. Alternate
// within each lifetime and start consecutive lifetimes in ABBA order.
export const pairedOrder = "lifetime-abba";

export function pairedTurn(pair, task) {
  const lifetime = Math.floor(pair / 64);
  return pair + task + Math.floor((lifetime + 1) / 2);
}

export const validBurst = size => Number.isInteger(size) && size >= 1 && size <= 32;

// A final short cycle still gives the two tasks exactly the same call count.
export function taskAt(pair, count, reverse, burst = 1) {
  const offset = pair % (2 * burst);
  const cycleStart = pair - offset;
  const width = Math.min(burst, (count - cycleStart) / 2);
  return (Number(offset >= width) + Number(reverse)) % 2;
}
