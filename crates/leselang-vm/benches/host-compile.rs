//! Compare ordinary and scoped compilation on the same immutable scalar host.
use std::{cell::Cell, hint::black_box, time::Instant};

use leselang_vm::embedding::{
    Error, Fuel, Host, HostBuilder, Poll, ScalarType, ScalarValue, parameter,
};

const COUNTS: [usize; 4] = [1, 25, 32, 64];
const PROGRAMS: usize = 96;
const GRANTS: &[&str] = &["meter.write"];

fn host(count: usize, calls: &Cell<usize>) -> Host<'_> {
    let mut builder = HostBuilder::new();
    for index in 1..count {
        builder
            .register(
                &format!("catalog.op{index}"),
                vec![parameter("value", ScalarType::Integer)],
                ScalarType::Integer,
                "catalog.read",
                |_, _| panic!("unexpected dispatch"),
            )
            .unwrap();
    }
    builder
        .register(
            "meter.step",
            vec![parameter("value", ScalarType::Integer)],
            ScalarType::Integer,
            GRANTS[0],
            |args, _| {
                let Some(ScalarValue::Integer(value)) = args.get("value") else {
                    panic!("expected integer");
                };
                calls.set(calls.get() + 1);
                Ok(ScalarValue::Integer(value + 1))
            },
        )
        .unwrap();
    builder.build()
}

fn sources(pure: bool) -> Vec<String> {
    (0..PROGRAMS)
        .map(|i| {
            if pure {
                format!("fn main() = {i}")
            } else {
                format!("fn main() = bind(first: meter.step(value: {i}), body: meter.step(value: first))")
            }
        })
        .collect()
}

fn measure(host: &Host, calls: &Cell<usize>, sources: &[String], case: &str, scoped: bool) -> u128 {
    let pure = case == "pure-repeat";
    let mut programs = Vec::with_capacity(PROGRAMS);
    calls.set(0);
    let start = Instant::now();
    if !scoped {
        for source in sources {
            let program = if pure {
                host.compile(source, &[])
            } else {
                host.compile_task(source, "main", GRANTS)
            };
            programs.push(black_box(program.unwrap()));
        }
    } else {
        let group_size = match case {
            "effects-single" => 1,
            "effects-three" => 3,
            _ => sources.len(),
        };
        for group in sources.chunks(group_size) {
            host.with_compiler(|compiler| {
                for source in group {
                    let program = if pure {
                        compiler.compile(source, &[])
                    } else {
                        compiler.compile_task(source, "main", GRANTS)
                    };
                    programs.push(black_box(program.unwrap()));
                }
            });
        }
    }
    let elapsed = start.elapsed().as_nanos();

    let other = HostBuilder::new().build();
    assert_eq!(calls.get(), 0);
    let effects = if pure { 0 } else { 2 };
    for (index, program) in programs.iter().enumerate() {
        assert!(matches!(
            other.start(program, GRANTS, Fuel::new(1000)),
            Err(Error::ForeignProgram)
        ));
        let mut session = host.start(program, GRANTS, Fuel::new(1000)).unwrap();
        for _ in 0..effects {
            let Poll::Request(request) = session.poll().unwrap() else {
                panic!("expected an Effect");
            };
            assert_eq!(request.operation(), "meter.step");
            let work = session.authorize(request).unwrap();
            let receipt = session.dispatch(work).unwrap();
            session.accept(receipt).unwrap();
        }
        let expected = (index + effects) as u64;
        assert!(
            matches!(session.poll().unwrap(), Poll::Value(ScalarValue::Integer(n)) if n == expected)
        );
        assert_eq!(calls.get(), (index + 1) * effects);
        assert_eq!(session.fuel_remaining(), if pure { 999 } else { 995 });
    }
    elapsed
}

fn main() {
    let pair: usize = std::env::args().nth(1).map_or(0, |s| s.parse().unwrap());
    let cases = [
        "pure-repeat",
        "effects-repeat",
        "effects-three",
        "effects-single",
    ];
    let count_cases = COUNTS.len() * cases.len();
    for warmup in 0..=2 {
        for offset in 0..count_cases {
            let row = (pair + warmup + offset) % count_cases;
            let count = COUNTS[row / cases.len()];
            let case = cases[row % cases.len()];
            let sources = sources(case == "pure-repeat");
            let calls = Cell::new(0);
            let host = host(count, &calls);
            let scoped_first = (pair + warmup) % 2 == 1;
            let first = measure(&host, &calls, &sources, case, scoped_first);
            let second = measure(&host, &calls, &sources, case, !scoped_first);
            if warmup == 2 {
                let (ordinary_ns, scoped_ns) = if scoped_first {
                    (second, first)
                } else {
                    (first, second)
                };
                println!(
                    "{}",
                    serde_json::json!({
                        "case": case, "operations": count, "programs": PROGRAMS, "scoped_first": scoped_first,
                        "ordinary_ns": ordinary_ns, "scoped_ns": scoped_ns,
                    })
                );
            }
        }
    }
}
