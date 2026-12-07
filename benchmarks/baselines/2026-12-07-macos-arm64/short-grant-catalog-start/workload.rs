//! First and second live-grant startup on the same freshly compiled immutable host.
use std::{cell::Cell, hint::black_box, time::Instant};

use leselang_vm::embedding::{Fuel, HostBuilder, Limits, Poll, ScalarType, ScalarValue};

const HOSTS: usize = 96;
const SOURCE: &str = "fn main() = bind(first: meter.step(), body: meter.step())";
const GRANT: &str = "meter.write";

fn measure(operations: usize, report: bool) {
    let mut elapsed = [0u128; 2];
    let mut calls = [0usize; 2];
    let mut fuel_left = [0u64; 2];
    let mut balance = [0u64; 2];
    for _ in 0..HOSTS {
        let writes = Cell::new(0u64);
        let mut limits = Limits::default();
        limits.catalog.max_operations = limits.catalog.max_operations.max(operations);
        let mut builder = HostBuilder::with_limits(limits);
        for id in 1..operations {
            builder
                .register(
                    &format!("catalog.op{id}"),
                    vec![],
                    ScalarType::Integer,
                    &format!("catalog.cap{id}"),
                    |_, _| panic!("unexpected dispatch"),
                )
                .unwrap();
        }
        builder
            .register("meter.step", vec![], ScalarType::Integer, GRANT, |_, _| {
                writes.set(writes.get() + 1);
                Ok(ScalarValue::Integer(writes.get()))
            })
            .unwrap();
        let host = builder.build();
        let program = host.compile(SOURCE, &[GRANT]).unwrap();
        for stage in 0..2 {
            writes.set(0);
            let at = Instant::now();
            let mut session = black_box(
                host.start(&program, black_box(&[GRANT]), Fuel::new(1_000))
                    .unwrap(),
            );
            elapsed[stage] += at.elapsed().as_nanos();
            for _ in 0..2 {
                let Poll::Request(request) = session.poll().unwrap() else {
                    panic!("expected Effect")
                };
                let authorized = session.authorize(request).unwrap();
                let receipt = session.dispatch(authorized).unwrap();
                session.accept(receipt).unwrap();
            }
            assert!(matches!(
                session.poll().unwrap(),
                Poll::Value(ScalarValue::Integer(2))
            ));
            balance[stage] = writes.get();
            fuel_left[stage] = session.fuel_remaining();
            assert_eq!(balance[stage], 2);
            assert_eq!(fuel_left[stage], 997);
            calls[stage] += writes.get() as usize;
        }
    }
    if report {
        for (stage, name) in ["first", "second"].iter().enumerate() {
            println!(
                "{}",
                serde_json::json!({
                    "mode": format!("ops-{operations}/{name}"), "fresh_hosts": HOSTS,
                    "sessions": HOSTS, "calls": calls[stage], "balance": balance[stage],
                    "fuel_left": fuel_left[stage], "elapsed_ns": elapsed[stage],
                })
            );
        }
    }
}

fn main() {
    let rotation: usize = std::env::args()
        .nth(1)
        .unwrap_or_default()
        .parse()
        .unwrap_or(0);
    let mut sizes = [2, 64, 65];
    sizes.rotate_left(rotation % 3);
    for ops in sizes {
        for round in 0..3 {
            measure(ops, round == 2);
        }
    }
}
