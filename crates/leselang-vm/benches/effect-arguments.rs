//! Two precompiled Effects with complete or partially supplied named signatures.
use std::{cell::Cell, time::Instant};

use leselang_vm::embedding::{Fuel, HostBuilder, Poll, ScalarType, ScalarValue, parameter};

#[path = "support/effect_phases.rs"]
mod phases;
#[path = "support/effect_poll_tails.rs"]
mod tails;

const NAMES: [&str; 8] = [
    "left", "top", "width", "height", "scale", "layer", "page", "revision",
];
const BATCH: usize = 4_000;

#[derive(Clone, Copy)]
enum Profile {
    Sessions,
    Phases,
    PollTails,
}

fn measure(
    mode: &'static str,
    width: usize,
    reverse: bool,
    omitted: Option<usize>,
    profile: Profile,
) -> Option<tails::Batch> {
    let names = &NAMES[..width];
    let supplied: Vec<_> = names
        .iter()
        .enumerate()
        .filter(|(i, _)| Some(*i) != omitted)
        .map(|(i, &name)| (name, i as u64 + 1))
        .collect();
    let calls = Cell::new(0);
    let total = Cell::new(0);
    let mut builder = HostBuilder::new();
    builder
        .register(
            "canvas.update",
            names
                .iter()
                .enumerate()
                .map(|(i, &name)| {
                    let mut p = parameter(name, ScalarType::Integer);
                    p.required = Some(i) != omitted;
                    p
                })
                .collect(),
            ScalarType::Integer,
            "canvas.write",
            |args, _| {
                assert_eq!(args.iter().len(), supplied.len());
                let mut delta = 1;
                for ((name, value), &(expected_name, expected_value)) in args.iter().zip(&supplied)
                {
                    assert_eq!(name, expected_name);
                    let ScalarValue::Integer(value) = value else {
                        panic!("expected integer")
                    };
                    assert_eq!(*value, expected_value);
                    delta += *value;
                }
                calls.set(calls.get() + 1);
                total.set(total.get() + delta);
                Ok(ScalarValue::Integer(total.get()))
            },
        )
        .unwrap();
    let host = builder.build();
    let mut operands: Vec<_> = supplied
        .iter()
        .map(|(name, value)| format!("{name}: {value}"))
        .collect();
    if reverse {
        operands.reverse();
    }
    let call = format!("canvas.update({})", operands.join(", "));
    let source = format!("fn main() = bind(first: {call}, body: {call})");
    let grants = ["canvas.write"];
    let program = host.compile(&source, &grants).unwrap();
    let expected = 2 * (1 + supplied.iter().map(|(_, value)| value).sum::<u64>());
    // One bind, two Effect nodes, and one integer literal per supplied operand per Effect.
    let expected_fuel = 997 - 2 * supplied.len() as u64;
    let start_session = || host.start(&program, &grants, Fuel::new(1_000)).unwrap();
    match profile {
        Profile::PollTails => {
            return Some(tails::measure(
                mode,
                start_session,
                &calls,
                &total,
                expected,
                expected_fuel,
            ));
        }
        Profile::Phases => {
            phases::measure(mode, start_session, &calls, &total, expected, expected_fuel);
            return None;
        }
        Profile::Sessions => {}
    }
    for round in 0..3 {
        calls.set(0);
        let start = Instant::now();
        for _ in 0..BATCH {
            total.set(0);
            let mut session = host.start(&program, &grants, Fuel::new(1_000)).unwrap();
            for _ in 0..2 {
                let Poll::Request(request) = session.poll().unwrap() else {
                    panic!("expected Effect")
                };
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
        let elapsed_ns = start.elapsed().as_nanos();
        assert_eq!(calls.get(), 2 * BATCH);
        if round == 2 {
            println!(
                "{}",
                serde_json::json!({
                    "mode": mode, "sessions": BATCH, "elapsed_ns": elapsed_ns,
                    "calls": calls.get(), "total": total.get(), "fuel_left": expected_fuel
                })
            );
        }
    }
    None
}

fn main() {
    let rotation: usize = std::env::args().nth(1).map_or(0, |s| s.parse().unwrap());
    let profile = match std::env::args().nth(2).as_deref() {
        Some("--phases") => Profile::Phases,
        Some("--poll-tails") => Profile::PollTails,
        _ => Profile::Sessions,
    };
    let mut cases = [
        ("args-0", 0, false, None),
        ("args-1", 1, false, None),
        ("args-8", 8, false, None),
        ("args-8-reverse", 8, true, None),
        ("args-8-omit-scale", 8, false, Some(4)),
    ];
    let length = cases.len();
    cases.rotate_left(rotation % length);
    let mut batches = Vec::new();
    for (mode, width, reverse, omitted) in cases {
        if (matches!(profile, Profile::Sessions) || width <= 1)
            && let Some(batch) = measure(mode, width, reverse, omitted, profile)
        {
            batches.push(batch);
        }
    }
    for batch in batches {
        batch.print();
    }
}
