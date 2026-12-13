// One application ledger shared by the original pipeline and direct task hosts.
const firstTicket = 9_007_199_254_740_993n;

/**
 * @leseHost stock
 * @leseTask read_stock available Read available units without reserving an item.
 * @leseTask reserve_stock reserve|remaining Reserve one item and return remaining units.
 */
export class Stock {
  #available = 9_007_199_254_740_999n;
  #reservations = new Map<bigint, string>();

  /** @lese read stock.read */
  available(): bigint {
    return this.#available;
  }

  /** @lese write stock.write */
  reserve(item: string): bigint {
    if (this.#available === 0n) throw new Error("Stock exhausted");
    const ticket = firstTicket + BigInt(this.#reservations.size);
    this.#reservations.set(ticket, item);
    this.#available--;
    return ticket;
  }

  /** @lese read stock.read */
  remaining(ticket: bigint): bigint {
    if (!this.#reservations.has(ticket)) throw new Error("Unknown reservation");
    return this.#available;
  }

  // Application evidence is independent of the mapped method's return value.
  observe() {
    const count = this.#reservations.size;
    const ticket = firstTicket + BigInt(count) - 1n;
    return { count, available: this.#available.toString(), lastTicket: count ? ticket.toString() : null,
      lastItem: this.#reservations.get(ticket) ?? null };
  }

  snapshot() {
    return { available: this.#available, reservations: [...this.#reservations] };
  }
}
