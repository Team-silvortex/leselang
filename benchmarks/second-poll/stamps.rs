//! Clock marks for an instrumented, single-threaded benchmark build.
use std::{cell::Cell, time::Instant};

pub const MARKS: usize = 9;
thread_local! {
    static TIMES: [Cell<Option<Instant>>; MARKS] = const { [const { Cell::new(None) }; MARKS] };
}

pub fn mark(index: usize) {
    TIMES.with(|times| times[index].set(Some(Instant::now())));
}

pub fn reset() {
    TIMES.with(|times| times.iter().for_each(|time| time.set(None)));
}

pub fn take() -> [Option<Instant>; MARKS] {
    TIMES.with(|times| std::array::from_fn(|index| times[index].take()))
}
