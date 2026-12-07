//! Ordered wall-clock samples from the explicit two-Effect session.
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

use leselang_vm::embedding::{Poll, ScalarValue, Session};

use super::BATCH;

struct Marks {
    poll_one_start: Instant,
    poll_one_end: Instant,
    accept_one_start: Instant,
    poll_two_start: Instant,
    poll_two_end: Instant,
    clock_end: Instant,
}

pub(super) struct Batch {
    mode: &'static str,
    start: Instant,
    elapsed: Duration,
    thread_cpu_ns: Option<u64>,
    calls: usize,
    total: u64,
    fuel_left: u64,
    marks: Vec<Marks>,
}

impl Batch {
    fn column(&self, interval: impl Fn(&Marks) -> Duration) -> Vec<u128> {
        self.marks.iter().map(|m| interval(m).as_nanos()).collect()
    }

    pub(super) fn print(self) {
        let poll_two_ns = self.column(|m| m.poll_two_end - m.poll_two_start);
        println!(
            "{}",
            serde_json::json!({
                "mode": self.mode, "sessions": self.marks.len(), "calls": self.calls,
                "total": self.total, "fuel_left": self.fuel_left,
                "elapsed_ns": poll_two_ns.iter().sum::<u128>(),
                "batch_elapsed_ns": self.elapsed.as_nanos(), "batch_thread_cpu_ns": self.thread_cpu_ns,
                "poll_1_ns": self.column(|m| m.poll_one_end - m.poll_one_start),
                "accept_1_ns": self.column(|m| m.poll_two_start - m.accept_one_start),
                "poll_2_ns": poll_two_ns,
                "clock_ns": self.column(|m| m.clock_end - m.poll_two_end),
                "poll_2_offset_ns": self.column(|m| m.poll_two_start - self.start),
            })
        );
    }
}

#[cfg(target_os = "macos")]
fn thread_cpu_ns() -> Option<u64> {
    use std::ffi::c_uint;
    unsafe extern "C" {
        fn clock_gettime_nsec_np(clock_id: c_uint) -> u64;
    }
    // Darwin <time.h>, CLOCK_THREAD_CPUTIME_ID (macOS 10.12 and later).
    // SAFETY: the call takes only this supported clock ID and returns nanoseconds.
    let ns = unsafe { clock_gettime_nsec_np(16) };
    (ns != 0).then_some(ns)
}

#[cfg(not(target_os = "macos"))]
fn thread_cpu_ns() -> Option<u64> {
    None
}

pub(super) fn measure<'p, 'h, 'a: 'h>(
    mode: &'static str,
    start_session: impl Fn() -> Session<'p, 'h, 'a>,
    calls: &Cell<usize>,
    total: &Cell<u64>,
    expected: u64,
    expected_fuel: u64,
) -> Batch {
    let mut marks = Vec::with_capacity(BATCH);
    let mut run_batch = || {
        marks.clear();
        calls.set(0);
        let start = Instant::now();
        let cpu_start = thread_cpu_ns();
        for _ in 0..BATCH {
            total.set(0);
            let mut session = start_session();
            let poll_one_start = Instant::now();
            let Poll::Request(first) = session.poll().unwrap() else {
                panic!("expected first Effect")
            };
            let poll_one_end = Instant::now();
            let grant = session.authorize(first).unwrap();
            let receipt = session.dispatch(grant).unwrap();
            let accept_one_start = Instant::now();
            session.accept(receipt).unwrap();
            let poll_two_start = Instant::now();
            let Poll::Request(second) = session.poll().unwrap() else {
                panic!("expected second Effect")
            };
            let poll_two_end = Instant::now();
            let clock_end = Instant::now();
            let grant = session.authorize(second).unwrap();
            let receipt = session.dispatch(grant).unwrap();
            session.accept(receipt).unwrap();
            assert!(
                matches!(session.poll().unwrap(), Poll::Value(ScalarValue::Integer(n)) if n == expected)
            );
            assert_eq!(total.get(), expected);
            assert_eq!(session.fuel_remaining(), expected_fuel);
            marks.push(Marks {
                poll_one_start,
                poll_one_end,
                accept_one_start,
                poll_two_start,
                poll_two_end,
                clock_end,
            });
        }
        let cpu_end = thread_cpu_ns();
        let elapsed = start.elapsed();
        assert_eq!(calls.get(), 2 * BATCH);
        let cpu = cpu_start
            .zip(cpu_end)
            .and_then(|(begin, end)| end.checked_sub(begin));
        (start, elapsed, cpu)
    };
    run_batch();
    run_batch();
    let (start, elapsed, thread_cpu_ns) = run_batch();
    Batch {
        mode,
        start,
        elapsed,
        thread_cpu_ns,
        calls: calls.get(),
        total: total.get(),
        fuel_left: expected_fuel,
        marks,
    }
}
