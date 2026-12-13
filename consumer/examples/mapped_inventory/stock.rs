use leselang_interface::lese_host;
use std::collections::BTreeMap;

pub const INITIAL: u64 = 9_007_199_254_740_999;
pub const FIRST_TICKET: u64 = 9_007_199_254_740_993;

pub struct Stock {
    available: u64,
    reservations: BTreeMap<u64, String>,
    // The parity harness can simulate a stale display independently of the ledger.
    pub(super) displayed_balance: Option<u64>,
}

#[lese_host(stock)]
#[lese_task(
    read_stock,
    "Read available units without reserving an item.",
    available
)]
#[lese_task(
    reserve_stock,
    "Reserve one item and return remaining units.",
    reserve,
    remaining
)]
impl Stock {
    pub fn new() -> Self {
        Self {
            available: INITIAL,
            reservations: BTreeMap::new(),
            displayed_balance: None,
        }
    }

    #[lese(read, "stock.read")]
    pub fn available(&self) -> u64 {
        self.available
    }

    #[lese(write, "stock.write")]
    pub fn reserve(&mut self, item: String) -> u64 {
        let ticket = FIRST_TICKET + self.reservations.len() as u64;
        self.available -= 1;
        self.reservations.insert(ticket, item);
        ticket
    }

    #[lese(read, "stock.read")]
    pub fn remaining(&self, ticket: u64) -> u64 {
        assert!(self.reservations.contains_key(&ticket));
        self.displayed_balance.unwrap_or(self.available)
    }

    pub fn snapshot(&self) -> (u64, &BTreeMap<u64, String>) {
        (self.available, &self.reservations)
    }
}
