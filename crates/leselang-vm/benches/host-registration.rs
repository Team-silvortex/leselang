//! Measure building a fresh native host from owned scalar operation declarations.
use std::{hint::black_box, time::Instant};

use leselang_vm::embedding::{HostBuilder, ScalarType, parameter};

const COUNTS: [usize; 4] = [1, 25, 32, 64];
const CAPABILITY: &str = "document.read";

fn measure(count: usize) -> (u128, usize) {
    let registries = 4096 / count;
    let names: Vec<_> = (0..count).map(|i| format!("document.op{i:02}")).collect();
    let signature = [parameter("title", ScalarType::String)];
    let inputs: Vec<_> = (0..registries)
        .map(|_| (0..count).map(|_| signature.to_vec()).collect::<Vec<_>>())
        .collect();
    let mut hosts = Vec::with_capacity(registries);
    let start = Instant::now();
    for catalog in inputs {
        let mut builder = HostBuilder::new();
        for (name, parameters) in names.iter().zip(catalog) {
            builder
                .register(name, parameters, ScalarType::String, CAPABILITY, |_, _| {
                    unreachable!("registration must never invoke a callback")
                })
                .unwrap();
        }
        hosts.push(black_box(builder.build()));
    }
    let elapsed = start.elapsed().as_nanos();
    for host in hosts {
        let description = host.describe();
        assert_eq!(description.operations().len(), count);
        for (operation, name) in description.operations().iter().zip(&names) {
            assert_eq!(operation.name(), name);
            assert_eq!(operation.parameters(), &signature);
            assert_eq!(operation.result_type(), ScalarType::String);
            assert_eq!(operation.required_capability(), CAPABILITY);
        }
    }
    (elapsed, registries)
}

fn main() {
    let rotation: usize = std::env::args()
        .nth(1)
        .unwrap_or_default()
        .parse()
        .unwrap_or(0);
    for round in 0..3 {
        for offset in 0..COUNTS.len() {
            let count = COUNTS[(rotation + round + offset) % COUNTS.len()];
            let (elapsed_ns, registries) = measure(count);
            if round == 2 {
                println!(
                    "{}",
                    serde_json::json!({
                        "mode": count.to_string(), "registries": registries, "elapsed_ns": elapsed_ns,
                    })
                );
            }
        }
    }
}
