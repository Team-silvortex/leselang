use std::{
    cell::Cell,
    time::{Duration, Instant},
};

use leselang_vm::embedding::{Poll, ScalarValue, Session};

use super::BATCH;

const STAGES: [&str; 12] = [
    "start",
    "poll-1",
    "authorize-1",
    "dispatch-1",
    "accept-1",
    "poll-2",
    "authorize-2",
    "dispatch-2",
    "accept-2",
    "poll-final",
    "verify-drop",
    "clock",
];

pub(super) fn measure<'p, 'h, 'a: 'h>(
    mode: &str,
    start: impl Fn() -> Session<'p, 'h, 'a>,
    calls: &Cell<usize>,
    total: &Cell<u64>,
    expected: u64,
    expected_fuel: u64,
) {
    for round in 0..3 {
        let mut elapsed = [Duration::ZERO; STAGES.len()];
        calls.set(0);
        for _ in 0..BATCH {
            total.set(0);
            let mut stamps = [Instant::now(); STAGES.len() + 1];
            stamps[0] = Instant::now();
            let mut session = start();
            stamps[1] = Instant::now();
            for effect in 0..2 {
                let offset = 2 + effect * 4;
                let Poll::Request(request) = session.poll().unwrap() else {
                    panic!("expected Effect")
                };
                stamps[offset] = Instant::now();
                let grant = session.authorize(request).unwrap();
                stamps[offset + 1] = Instant::now();
                let receipt = session.dispatch(grant).unwrap();
                stamps[offset + 2] = Instant::now();
                session.accept(receipt).unwrap();
                stamps[offset + 3] = Instant::now();
            }
            let result = session.poll().unwrap();
            stamps[10] = Instant::now();
            assert!(matches!(result, Poll::Value(ScalarValue::Integer(n)) if n == expected));
            assert_eq!(total.get(), expected);
            assert_eq!(session.fuel_remaining(), expected_fuel);
            drop(session);
            stamps[11] = Instant::now();
            // Back-to-back timestamps expose the floor of these short API measurements.
            stamps[12] = Instant::now();
            for (sum, times) in elapsed.iter_mut().zip(stamps.windows(2)) {
                *sum += times[1].duration_since(times[0]);
            }
        }
        assert_eq!(calls.get(), 2 * BATCH);
        if round == 2 {
            for (stage, elapsed) in STAGES.iter().zip(elapsed) {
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
