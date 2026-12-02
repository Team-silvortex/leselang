//! Optimized Rust half of the paired benchmark in benchmarks/session-log.mjs.
use std::{cell::Cell, hint::black_box, time::Instant};

use leselang_vm::{
    embedding::{Fuel, HostBuilder, Poll, ScalarType, ScalarValue, Session, parameter},
    logging::{LogLevel, LogRecord, SessionLog},
};

const SOURCE: &str = r#"
fn main() = bind(
    first: counter.add(amount: 1),
    body: counter.add(amount: add(left: first, right: 1)),
)
"#;

fn finish(mut session: Session<'_, '_, '_>) -> u64 {
    loop {
        match session.poll().unwrap() {
            Poll::Request(request) => {
                let authorized = session.authorize(request).unwrap();
                let receipt = session.dispatch(authorized).unwrap();
                session.accept(receipt).unwrap();
            }
            Poll::Value(ScalarValue::Integer(3)) => return session.fuel_remaining(),
            other => panic!("unexpected result {other:?}"),
        }
    }
}

fn main() {
    // The JS driver supplies the same batch size and schedule to both benchmarks.
    let configuration = |name, default| {
        std::env::var(name).map_or(default, |value| value.parse::<usize>().unwrap())
    };
    let warmup = configuration("LESE_LOG_BENCH_WARMUP", 8);
    let samples = configuration("LESE_LOG_BENCH_SAMPLES", 32);
    let batch = configuration("LESE_LOG_BENCH_BATCH", 4_000);
    let total = Cell::new(0);
    let calls = Cell::new(0);
    let mut builder = HostBuilder::new();
    builder
        .register(
            "counter.add",
            vec![parameter("amount", ScalarType::Integer)],
            ScalarType::Integer,
            "counter.write",
            |arguments, _fuel| {
                let Some(ScalarValue::Integer(amount)) = arguments.get("amount") else {
                    panic!("expected integer amount")
                };
                total.set(total.get() + amount);
                calls.set(calls.get() + 1);
                Ok(ScalarValue::Integer(total.get()))
            },
        )
        .unwrap();
    let host = builder.build();
    let grants = ["counter.write"];
    let program = host.compile(SOURCE, &grants).unwrap();
    let fuel_left = finish(host.start(&program, &grants, Fuel::new(1_000)).unwrap());
    let delivered = Cell::new(0);
    let sink = |record: LogRecord<'_>| {
        black_box(record);
        delivered.set(delivered.get() + 1);
    };
    let encode = |record: LogRecord<'_>| {
        black_box(format!("{record}\n"));
        delivered.set(delivered.get() + 1);
    };
    let modes = [
        ("off", None, 0),
        ("filtered", Some(LogLevel::Error), 0),
        ("on", Some(LogLevel::Debug), 10),
        ("jsonl", Some(LogLevel::Debug), 10),
    ];
    for round in 0..warmup + samples {
        for offset in 0..modes.len() {
            let (mode, level, per_session) = modes[(round + offset) % modes.len()];
            let subscriber: &dyn Fn(LogRecord<'_>) = if mode == "jsonl" { &encode } else { &sink };
            let log = level.map(|level| SessionLog::new("bench", level, subscriber).unwrap());
            calls.set(0);
            delivered.set(0);
            let start = Instant::now();
            for _ in 0..batch {
                total.set(0);
                let fuel = Fuel::new(1_000);
                let session = match log.clone() {
                    Some(log) => host.start_logged(&program, &grants, fuel, log),
                    None => host.start(&program, &grants, fuel),
                }
                .unwrap();
                assert_eq!(finish(session), fuel_left);
                assert_eq!(total.get(), 3);
            }
            let elapsed_ns = start.elapsed().as_nanos();
            assert_eq!(calls.get(), 2 * batch);
            assert_eq!(delivered.get(), per_session * batch);
            if round >= warmup {
                println!(
                    "{}",
                    serde_json::json!({
                        "workload": "rust_two_effects", "round": round - warmup + 1,
                        "mode": mode, "elapsed_ns": elapsed_ns, "sessions": batch,
                        "records": delivered.get(),
                    })
                );
            }
        }
    }
}
