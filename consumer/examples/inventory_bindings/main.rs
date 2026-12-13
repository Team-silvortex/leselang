//! Paired, in-process inventory benchmark. See benchmarks/README.md.
#[path = "../mapped_inventory/stock.rs"]
mod stock;
#[cfg(test)]
mod tests;

use leselang_interface::{
    MappedHost, TaskHost,
    embedding::{
        Arguments, Fuel, HostBuilder, HostFailure, Poll, ScalarType, ScalarValue, parameter,
    },
    schema::Interface,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    error::Error,
    hint::black_box,
    time::{Duration, Instant},
};
use stock::Stock;

type Result<T, E = Box<dyn Error>> = std::result::Result<T, E>;

// Identical descriptor and application. Change only the mapping from a checked
// Effect to a method, leaving authorization, fuel and verification in place.
struct Manual(Stock);

impl std::borrow::Borrow<Stock> for Manual {
    fn borrow(&self) -> &Stock {
        &self.0
    }
}

impl MappedHost for Manual {
    const INTERFACE_JSON: &'static str = Stock::INTERFACE_JSON;
    const CATALOG_JSON: &'static str = Stock::CATALOG_JSON;

    fn dispatch(&mut self, op: &str, args: &Arguments) -> Result<ScalarValue, HostFailure> {
        let invalid = || HostFailure::Failed("invalid inventory call".into());
        let value = match op {
            "stock.available" => self.0.available(),
            "stock.reserve" => {
                let Some(ScalarValue::String(item)) = args.get("item") else {
                    return Err(invalid());
                };
                self.0.reserve(item.clone())
            }
            "stock.remaining" => {
                let Some(ScalarValue::Integer(ticket)) = args.get("ticket") else {
                    return Err(invalid());
                };
                self.0.remaining(*ticket)
            }
            _ => return Err(invalid()),
        };
        Ok(ScalarValue::Integer(value))
    }
}

struct Case<'a> {
    task: &'a str,
    args: Vec<(&'a str, &'a str)>,
    grants: Vec<&'a str>,
    steps: Vec<&'a str>,
    fuel: u64,
    balance: u64,
    reservation: Option<(u64, &'a str)>,
}

const FIXTURE: &str =
    include_str!("../../../fixtures/application-operations/direct-task-outcomes.json");

impl<'a> Case<'a> {
    fn load(fixture: &'a Value, id: &str) -> Result<Self> {
        let case = fixture["cases"]
            .as_array()
            .ok_or("missing cases")?
            .iter()
            .find(|c| c["id"] == id)
            .ok_or("missing inventory case")?;
        let expected = &case["expected"];
        let outcome = &fixture["outcomes"][<&str>::deserialize(&expected["outcome"])?];
        let ledger = &fixture["ledgers"][<&str>::deserialize(&expected["ledger"])?];
        let steps = Vec::<&str>::deserialize(&expected["attempts"])?;
        if outcome["status"] != "verified"
            || outcome["possiblePartialEffects"] != false
            || outcome["result"]["type"] != "integer"
            || outcome["result"]["value"] != ledger["available"]
            || outcome["effects"] != steps.len()
        {
            return Err("inconsistent inventory fixture".into());
        }
        let args = BTreeMap::<&str, &str>::deserialize(&fixture["intents"][id]["arguments"])?;
        let rows = Vec::<(&str, &str)>::deserialize(&ledger["reservations"])?;
        Ok(Self {
            task: <&str>::deserialize(&expected["task"])?,
            args: args.into_iter().collect(),
            grants: Vec::deserialize(&case["grants"])?,
            steps,
            fuel: u64::deserialize(&outcome["fuel_remaining"])?,
            balance: <&str>::deserialize(&ledger["available"])?.parse()?,
            reservation: match rows.as_slice() {
                [] => None,
                [(ticket, item)] => Some((ticket.parse()?, *item)),
                _ => return Err("unexpected inventory ledger".into()),
            },
        })
    }

    fn verify(
        &self,
        app: &Stock,
        ticket: Option<u64>,
        result: u64,
        effects: usize,
        fuel: u64,
    ) -> bool {
        let (available, rows) = app.snapshot();
        result == self.balance
            && result == available
            && effects == self.steps.len()
            && fuel == self.fuel
            && match (self.reservation, ticket) {
                (None, None) => rows.is_empty(),
                (Some((id, item)), Some(actual)) => {
                    actual == id
                        && rows.len() == 1
                        && rows.get(&id).map(String::as_str) == Some(item)
                }
                _ => false,
            }
    }
}

fn mean(time: Duration, batch: usize) -> f64 {
    time.as_nanos() as f64 / batch as f64
}

// Independent probe of the compiler work nested in TaskHost::bind. Use the
// same ordered schemas, task sources and grants, with no runnable callbacks.
fn compile_ns(batch: usize) -> Result<f64> {
    let interface = Interface::from_json(Stock::INTERFACE_JSON)?;
    let catalog = interface.catalog()?;
    let mut builder = HostBuilder::new();
    for op in &interface.operations {
        use leselang_interface::schema::Scalar;
        let mut args = Vec::new();
        for (name, kind) in &op.parameters {
            let ty = match kind {
                Scalar::String => ScalarType::String,
                Scalar::Integer => ScalarType::Integer,
                _ => return Err("unexpected inventory argument".into()),
            };
            args.push(parameter(name, ty));
        }
        builder.register(
            &op.name,
            args,
            ScalarType::Integer,
            &op.capability,
            |_, _| unreachable!(),
        )?;
    }
    let host = builder.build();
    let mut inputs = Vec::new();
    for task in &catalog.tasks {
        inputs.push((
            interface.source(&task.id)?,
            task.capabilities
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>(),
        ));
    }
    let mut elapsed = Duration::ZERO;
    for _ in 0..batch {
        let start = Instant::now();
        let programs = host.with_compiler(|compiler| {
            inputs
                .iter()
                .map(|(source, grants)| compiler.compile_task(source, "main", grants))
                .collect::<Result<Vec<_>, _>>()
        })?;
        elapsed += start.elapsed();
        black_box(programs);
    }
    Ok(mean(elapsed, batch))
}

fn measure<T: MappedHost + std::borrow::Borrow<Stock>>(
    case: &Case,
    batch: usize,
    wrap: impl Fn(Stock) -> T,
) -> Result<Value> {
    let app = RefCell::new(wrap(Stock::new()));
    let mut setup = Duration::ZERO;
    for _ in 0..batch {
        let start = Instant::now();
        let host = TaskHost::bind(&app)?;
        setup += start.elapsed();
        black_box(host);
    }

    let host = TaskHost::bind(&app)?;
    let select = || {
        black_box(host.discover())
            .tasks
            .iter()
            .find(|t| t.id == black_box(case.task))
    };
    let start = Instant::now();
    for _ in 0..batch {
        black_box(select().ok_or("inventory task missing")?);
    }
    let discover = start.elapsed();
    let task = select().ok_or("inventory task missing")?;
    if task.steps != case.steps || task.capabilities != case.grants {
        return Err("inventory catalog differs from fixture".into());
    }

    let mut invoke = Duration::ZERO;
    let mut verify = Duration::ZERO;
    for _ in 0..batch {
        app.replace(wrap(Stock::new()));
        let start = Instant::now();
        let mut session = host.start(&task.id, &case.args, &case.grants, Fuel::new(10_000))?;
        let mut ticket = None;
        let mut effects = 0;
        let balance = loop {
            match session.poll()? {
                Poll::Request(request) => {
                    if case.steps.get(effects).copied() != Some(request.operation()) {
                        return Err("unexpected inventory operation".into());
                    }
                    let reserve = request.operation() == "stock.reserve";
                    let permission = session.authorize(request)?;
                    let reply = session.dispatch(permission)?;
                    if reserve {
                        let ScalarValue::Integer(id) = reply.value() else {
                            return Err("missing ticket".into());
                        };
                        ticket = Some(*id);
                    }
                    session.accept(reply)?;
                    effects += 1;
                }
                Poll::Value(ScalarValue::Integer(value)) => break value,
                _ => return Err("missing balance".into()),
            }
        };
        let verify_start = Instant::now();
        if !case.verify(
            app.borrow().borrow(),
            ticket,
            balance,
            effects,
            session.fuel_remaining(),
        ) {
            return Err("inventory outcome or ledger differs from fixture".into());
        }
        let end = Instant::now();
        invoke += end - start;
        verify += end - verify_start;
    }
    Ok(json!({
        "setup_ns": mean(setup, batch),
        "discover_ns": mean(discover, batch),
        "invoke_ns": mean(invoke, batch),
        "verify_ns": mean(verify, batch),
        "compile_ns": compile_ns(batch)?,
    }))
}

fn run(pairs: usize, warmup: usize, batch: usize) -> Result<Vec<Value>> {
    if pairs == 0 || batch == 0 {
        return Err("pairs and batch must be positive".into());
    }
    let fixture: Value = serde_json::from_str(FIXTURE)?;
    let cases = [
        Case::load(&fixture, "read")?,
        Case::load(&fixture, "reserve")?,
    ];
    let mut rows = Vec::new();
    for (record, count) in [(false, warmup), (true, pairs)] {
        for pair in 0..count {
            for (i, case) in cases.iter().enumerate() {
                let manual = || measure(case, batch, Manual);
                let generated = || measure(case, batch, std::convert::identity);
                let (first, m, g) = if (pair + i).is_multiple_of(2) {
                    ("manual", manual()?, generated()?)
                } else {
                    let g = generated()?;
                    ("generated", manual()?, g)
                };
                if record {
                    rows.push(json!({
                        "task": case.task, "pair": pair, "first": first,
                        "manual": m, "generated": g,
                    }));
                }
            }
        }
    }
    Ok(rows)
}

fn main() -> Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let [pairs, warmup, batch] = args.as_slice() else {
        return Err("usage: inventory_bindings PAIRS WARMUP BATCH".into());
    };
    let rows = run(pairs.parse()?, warmup.parse()?, batch.parse()?)?;
    println!("{}", serde_json::to_string(&rows)?);
    Ok(())
}
