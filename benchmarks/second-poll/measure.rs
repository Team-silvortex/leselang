//! Measure one resume of the ordinary two-Effect fixture in a private source copy.
use std::{cell::Cell, time::Duration};

use leselang_vm::{
    embedding::{Poll, ScalarValue, Session},
    native::hir::second_poll_stamps as stamps,
};

use super::BATCH;

#[path = "second_poll_profile.rs"]
mod profile;
use profile::MARK_POLL_EDGES;

struct Intervals {
    stages: &'static [&'static str],
    marks: &'static [usize],
}

impl Intervals {
    fn adjacent(stages: &'static [&'static str]) -> Self {
        const MARKS: [usize; stamps::MARKS] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
        Self {
            stages,
            marks: &MARKS[..=stages.len()],
        }
    }
}

pub(super) fn measure<'p, 'h, 'a: 'h>(
    mode: &str,
    start: impl Fn() -> Session<'p, 'h, 'a>,
    calls: &Cell<usize>,
    total: &Cell<u64>,
    expected: u64,
    expected_fuel: u64,
) {
    let intervals = profile::intervals(mode);
    assert_eq!(intervals.marks.len(), intervals.stages.len() + 1);
    for round in 0..3 {
        let mut elapsed = [Duration::ZERO; stamps::MARKS - 1];
        calls.set(0);
        for _ in 0..BATCH {
            total.set(0);
            let mut session = start();
            for effect in 0..2 {
                if effect == 1 {
                    stamps::reset();
                    if MARK_POLL_EDGES {
                        stamps::mark(0);
                    }
                }
                let Poll::Request(request) = session.poll().unwrap() else {
                    panic!("expected Effect")
                };
                if effect == 1 {
                    if MARK_POLL_EDGES {
                        stamps::mark(7);
                        stamps::mark(8);
                    }
                    let times = stamps::take();
                    assert_eq!(times.iter().flatten().count(), intervals.marks.len());
                    for (sum, edges) in elapsed.iter_mut().zip(intervals.marks.windows(2)) {
                        let begin = times[edges[0]].expect("missing start mark");
                        let end = times[edges[1]].expect("missing end mark");
                        *sum += end.duration_since(begin);
                    }
                }
                let grant = session.authorize(request).unwrap();
                let receipt = session.dispatch(grant).unwrap();
                session.accept(receipt).unwrap();
            }
            assert!(
                matches!(session.poll().unwrap(), Poll::Value(ScalarValue::Integer(n)) if n == expected)
            );
            assert_eq!(total.get(), expected);
            assert_eq!(session.fuel_remaining(), expected_fuel);
        }
        assert_eq!(calls.get(), 2 * BATCH);
        if round == 2 {
            for (stage, elapsed) in intervals.stages.iter().zip(elapsed) {
                println!(
                    "{}",
                    serde_json::json!({
                        "mode": format!("{mode}/{stage}"), "sessions": BATCH,
                        "elapsed_ns": elapsed.as_nanos(), "calls": calls.get(),
                        "total": total.get(), "fuel_left": expected_fuel,
                    })
                );
            }
        }
    }
}
