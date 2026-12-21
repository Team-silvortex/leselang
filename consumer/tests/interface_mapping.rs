use leselang_interface::embedding::{Error, Fuel, Poll, ScalarValue, Session};
use leselang_interface::{MappedHost, lese_host};
use leselang_interface::{TaskError, TaskHost};
use serde_json::Value;
use std::cell::RefCell;

#[path = "../examples/mapped_inventory/stock.rs"]
mod stock;
use stock::{FIRST_TICKET, INITIAL, Stock};

fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../fixtures/application-operations/interface-v1.json"
    ))
    .unwrap()
}

fn vector(id: &str) -> Value {
    vectors()["valid"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap()
        .clone()
}

#[test]
fn inventory_is_mapped_without_constructing_the_application() {
    let case = vector("stock");
    let interface: Value = serde_json::from_str(Stock::INTERFACE_JSON).unwrap();
    let catalog: Value = serde_json::from_str(Stock::CATALOG_JSON).unwrap();
    let expected: Value = serde_json::from_str(include_str!(
        "../../fixtures/host-semantics/stock-tasks-v1.json"
    ))
    .unwrap();
    assert_eq!(interface, case["descriptor"]);
    assert_eq!(catalog, expected);
    assert!(!Stock::INTERFACE_JSON.contains("snapshot"));
}

const GRANTS: &[&str] = &["stock.read", "stock.write"];

fn drive(mut session: Session<'_, '_, '_>) -> (ScalarValue, Vec<(String, ScalarValue)>) {
    let mut effects = Vec::new();
    loop {
        match session.poll().unwrap() {
            Poll::Request(request) => {
                let operation = request.operation().to_owned();
                let permission = session.authorize(request).unwrap();
                let receipt = session.dispatch(permission).unwrap();
                effects.push((operation, receipt.value().clone()));
                session.accept(receipt).unwrap();
            }
            Poll::Value(result) => return (result, effects),
            _ => panic!("unexpected session state"),
        }
    }
}

fn run_fixture<T: MappedHost>(
    app: &RefCell<T>,
    id: &str,
    grants: &[&str],
    reverse: bool,
) -> Vec<(String, ScalarValue)> {
    let row = vector(id);
    let call = &row["call"];
    let catalog = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../fixtures/host-semantics")
        .join(row["catalog"].as_str().unwrap());
    let expected: Value = serde_json::from_slice(&std::fs::read(catalog).unwrap()).unwrap();
    let host = TaskHost::bind(app).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(T::INTERFACE_JSON).unwrap(),
        row["descriptor"]
    );
    assert_eq!(
        serde_json::from_str::<Value>(T::CATALOG_JSON).unwrap(),
        expected
    );
    assert_eq!(serde_json::to_value(host.discover()).unwrap(), expected);

    let task = call["task"].as_str().unwrap();
    let mut args: Vec<_> = call["arguments"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(key, value)| (key.as_str(), value.as_str().unwrap()))
        .collect();
    if reverse {
        args.reverse();
    }
    let (result, effects) = drive(host.start(task, &args, grants, Fuel::new(10000)).unwrap());
    let wire = match result {
        ScalarValue::Integer(n) => serde_json::json!({"type":"integer","value":n.to_string()}),
        ScalarValue::Boolean(b) => serde_json::json!({"type":"boolean","value":b}),
        ScalarValue::String(s) => serde_json::json!({"type":"string","value":s}),
        _ => panic!("unexpected fixture result"),
    };
    assert_eq!(wire, call["result"]);
    assert_eq!(effects.len(), call["effects"].as_u64().unwrap() as usize);
    let declared = expected["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == task)
        .unwrap();
    assert_eq!(
        serde_json::json!(effects.iter().map(|(name, _)| name).collect::<Vec<_>>()),
        declared["steps"]
    );
    effects
}

#[test]
fn logged_task_keeps_preflight_and_observes_only_its_own_execution() {
    use leselang_interface::logging::{LogLevel, LogRecord, SessionLog};
    let app = RefCell::new(Stock::new());
    let host = TaskHost::bind(&app).unwrap();
    let rows = RefCell::new(Vec::new());
    let sink = |record: LogRecord| rows.borrow_mut().push(record.to_string());
    let log = || SessionLog::new("owner-call", LogLevel::Debug, &sink).unwrap();
    let args = &[("item", "private-item")];
    for (inputs, grants) in [(args.as_slice(), &["stock.read"][..]), (&[][..], GRANTS)] {
        assert!(matches!(
            host.start_logged("reserve_stock", inputs, grants, Fuel::new(10000), log()),
            Err(TaskError::Denied | TaskError::InvalidArguments(_))
        ));
    }
    assert!(rows.borrow().is_empty());
    assert!(app.borrow().snapshot().1.is_empty());
    let (observed, effects) = drive(
        host.start_logged("reserve_stock", args, GRANTS, Fuel::new(10000), log())
            .unwrap(),
    );
    assert_eq!(observed, ScalarValue::Integer(INITIAL - 1));
    assert_eq!(effects.len(), 2);
    assert_eq!(app.borrow().snapshot().1[&FIRST_TICKET], "private-item");
    let (plain, _) = drive(
        host.start("read_stock", &[], &["stock.read"], Fuel::new(10000))
            .unwrap(),
    );
    assert_eq!(plain, observed);
    let rows = rows.into_inner();
    assert_eq!(rows.len(), 10);
    for line in rows {
        assert!(!line.contains("private-item") && !line.contains(&FIRST_TICKET.to_string()));
        let row: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(row["session_id"], "owner-call");
    }
}

#[test]
fn read_and_reserve_verify_the_real_ledger_and_exact_ticket() {
    let app = RefCell::new(Stock::new());
    let host = TaskHost::bind(&app).unwrap();
    let (result, effects) = drive(
        host.start("read_stock", &[], &["stock.read"], Fuel::new(10000))
            .unwrap(),
    );
    assert_eq!(result, ScalarValue::Integer(INITIAL));
    assert_eq!(effects, [("stock.available".to_owned(), result)]);
    assert!(app.borrow().snapshot().1.is_empty());

    let effects = run_fixture(&app, "stock", GRANTS, false);
    assert_eq!(effects[0].1, ScalarValue::Integer(FIRST_TICKET));
    let ledger = app.borrow();
    let (available, rows) = ledger.snapshot();
    assert_eq!(available, INITIAL - 1);
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[&FIRST_TICKET],
        vector("stock")["call"]["arguments"]["item"]
    );
}

#[test]
fn refuse_invalid_requests_before_any_effect() {
    let app = RefCell::new(Stock::new());
    let host = TaskHost::bind(&app).unwrap();
    let args = &[("item", "private")];
    let start = |id: &str, args: &[(&str, &str)], grants: &[&str]| {
        host.start(id, args, grants, Fuel::new(10000))
    };
    assert!(matches!(
        start("stock.reserve", args, GRANTS),
        Err(TaskError::UnknownTask)
    ));
    for grants in [
        &["stock.write"][..],
        &["stock.read"],
        &["stock.read", "stock.write", "stock.read"],
        &["stock.read", "stock.write", "extra.read"],
    ] {
        assert!(matches!(
            start("reserve_stock", args, grants),
            Err(TaskError::Denied)
        ));
    }
    for args in [
        &[][..],
        &[("wrong", "private")],
        &[("item", "bad\0data")],
        &[("item", &"中".repeat(1366))],
    ] {
        assert!(matches!(
            start("reserve_stock", args, GRANTS),
            Err(TaskError::InvalidArguments(_))
        ));
    }
    let mut empty = host
        .start("reserve_stock", args, GRANTS, Fuel::new(0))
        .unwrap();
    assert!(empty.poll().is_err());
    assert!(app.borrow().snapshot().1.is_empty());
}

#[test]
fn revoke_before_dispatch_and_cancel_before_accept_never_replay() {
    let app = RefCell::new(Stock::new());
    let host = TaskHost::bind(&app).unwrap();
    let start = || {
        host.start(
            "reserve_stock",
            &[("item", "Spare parts")],
            GRANTS,
            Fuel::new(10000),
        )
        .unwrap()
    };
    let mut denied = start();
    let Poll::Request(request) = denied.poll().unwrap() else {
        panic!()
    };
    let permission = denied.authorize(request).unwrap();
    denied.set_grants(&["stock.read"]);
    assert!(matches!(
        denied.dispatch(permission).unwrap_err().error,
        Error::Denied
    ));
    assert!(app.borrow().snapshot().1.is_empty());

    let mut cancelled = start();
    let Poll::Request(request) = cancelled.poll().unwrap() else {
        panic!()
    };
    let permission = cancelled.authorize(request).unwrap();
    let reply = cancelled.dispatch(permission).unwrap();
    assert!(cancelled.cancel());
    assert!(cancelled.accept(reply).is_err());
    let (observed, _) = drive(
        host.start("read_stock", &[], &["stock.read"], Fuel::new(10000))
            .unwrap(),
    );
    assert_eq!(observed, ScalarValue::Integer(INITIAL - 1));
    assert_eq!(app.borrow().snapshot().1.len(), 1);
}

#[derive(Default)]
struct Labels(RefCell<Vec<(String, String)>>);

#[lese_host(labels)]
#[lese_task(format_label, "Format a shelf label.", format)]
impl Labels {
    #[lese(read, "labels.read")]
    pub fn format(&self, zone: String, code: String) -> String {
        let label = format!("{zone} / {code}");
        self.0.borrow_mut().push((zone, code));
        label
    }
}

#[test]
fn names_preserve_native_positions_with_either_map_order() {
    let app = RefCell::new(Labels::default());
    for reverse in [false, true] {
        run_fixture(&app, "label", &["labels.read"], reverse);
    }
    assert_eq!(
        app.into_inner().0.into_inner(),
        vec![("东区".into(), "A1".into()); 2]
    );
}

struct Reviews(Vec<String>);

#[lese_host(reviews)]
#[lese_task(
    mark_review,
    "Mark a report and check its receipt.",
    find,
    mark,
    confirm
)]
impl Reviews {
    #[lese(read, "reviews.view")]
    pub fn find(&self, title: String) -> Option<String> {
        (title == "First report").then(|| "doc_1".to_owned())
    }
    #[lese(write, "reviews.edit")]
    pub fn mark(&mut self, target: Option<String>) -> u64 {
        self.0.push(target.unwrap());
        FIRST_TICKET
    }
    #[lese(read, "reviews.view")]
    pub fn confirm(&self, receipt: u64) -> bool {
        receipt == FIRST_TICKET && self.0 == ["doc_1"]
    }
}

#[test]
fn middle_write_forwards_optional_and_integer_receipts_once() {
    let app = RefCell::new(Reviews(Vec::new()));
    let effects = run_fixture(&app, "review", &["reviews.view", "reviews.edit"], false);
    assert_eq!(effects[1].1, ScalarValue::Integer(FIRST_TICKET));
    assert_eq!(app.borrow().0, ["doc_1"]);
}

struct Archive(Vec<String>);

#[lese_host(archive)]
#[lese_task(copy_names, "Copy selected names.", selected, copy)]
impl Archive {
    #[lese(read, "archive.read")]
    pub fn selected(&self) -> Vec<String> {
        vec!["甲".into(), "乙".into()]
    }
    #[lese(write, "archive.write")]
    pub fn copy(&mut self, names: Vec<String>) {
        self.0 = names;
    }
}

#[test]
fn list_and_none_use_the_remaining_native_scalar_domains() {
    let app = RefCell::new(Archive(Vec::new()));
    let host = TaskHost::bind(&app).unwrap();
    let (result, _) = drive(
        host.start(
            "copy_names",
            &[],
            &["archive.read", "archive.write"],
            Fuel::new(10000),
        )
        .unwrap(),
    );
    assert_eq!(result, ScalarValue::None);
    assert_eq!(app.borrow().0, ["甲", "乙"]);
}

#[test]
fn charge_one_host_unit_before_each_call_just_like_the_worker() {
    let app = RefCell::new(Stock::new());
    let host = TaskHost::bind(&app).unwrap();
    let start = |fuel| {
        host.start(
            "reserve_stock",
            &[("item", "Spare parts")],
            GRANTS,
            Fuel::new(fuel),
        )
        .unwrap()
    };
    let mut session = start(10000);
    let Poll::Request(request) = session.poll().unwrap() else {
        panic!()
    };
    let mut exact = start(10000 - session.fuel_remaining());
    let Poll::Request(last) = exact.poll().unwrap() else {
        panic!()
    };
    let permission = exact.authorize(last).unwrap();
    assert!(
        matches!(exact.dispatch(permission), Err(e) if matches!(e.error, Error::Host(leselang_interface::embedding::HostFailure::Failed(_))))
    );
    assert!(app.borrow().snapshot().1.is_empty());

    let mut current = request;
    for step in 0..2 {
        let permission = session.authorize(current).unwrap();
        let before = session.fuel_remaining();
        let receipt = session.dispatch(permission).unwrap();
        assert_eq!(session.fuel_remaining(), before - 1);
        session.accept(receipt).unwrap();
        if step == 1 {
            break;
        }
        let Poll::Request(next) = session.poll().unwrap() else {
            panic!()
        };
        current = next;
    }
    assert!(matches!(
        session.poll().unwrap(),
        Poll::Value(ScalarValue::Integer(_))
    ));
    assert_eq!(session.fuel_remaining(), 9988);
    assert_eq!(app.borrow().snapshot().1.len(), 1);
}

struct Export(usize);
#[lese_host(files)]
#[lese_task(export_text, "Export the current text.", save)]
impl Export {
    #[lese(write, "files.write")]
    pub fn save(&mut self) -> String {
        self.0 += 1;
        "中".repeat(1366)
    }
}

#[test]
fn oversized_receipt_after_write_is_uncertain_and_keeps_the_write() {
    let app = RefCell::new(Export(0));
    let host = TaskHost::bind(&app).unwrap();
    let mut session = host
        .start("export_text", &[], &["files.write"], Fuel::new(10000))
        .unwrap();
    let Poll::Request(request) = session.poll().unwrap() else {
        panic!()
    };
    let permission = session.authorize(request).unwrap();
    assert!(
        matches!(session.dispatch(permission), Err(e) if matches!(e.error, Error::Host(leselang_interface::embedding::HostFailure::Uncertain(_))))
    );
    assert_eq!(app.borrow().0, 1);
}

#[test]
fn consumer_rejects_malformed_documents_and_drift_before_binding() {
    use leselang_interface::schema::Interface;
    let cases = vectors();
    for case in cases["invalid"].as_array().unwrap() {
        // Preserve duplicate fields and numeric tokens in the raw cases.
        let raw = case["raw"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| case["descriptor"].to_string());
        assert!(Interface::from_json(&raw).is_err(), "{}", case["id"]);
    }
    let labels = Interface::from_json(Labels::INTERFACE_JSON).unwrap();
    for case in cases["mismatched_bindings"].as_array().unwrap() {
        assert_eq!(case["base"], "label");
        assert!(
            labels
                .validate_bindings(&case["operations"].to_string())
                .is_err(),
            "{}",
            case["id"]
        );
    }

    let limits = &cases["utf8_limits"];
    let fill = |key: &str| {
        let n = limits[key].as_u64().unwrap() as usize;
        "中".repeat(n / 3) + &"a".repeat(n % 3)
    };
    let mut boundary = labels;
    boundary.tasks[0].summary = fill("summary");
    let mut doc = serde_json::to_string(&boundary).unwrap();
    doc.push_str(&" ".repeat(limits["document"].as_u64().unwrap() as usize - doc.len()));
    Interface::from_json(&doc).unwrap();
    assert!(Interface::from_json(&(doc + " ")).is_err());
    boundary.tasks[0].summary.push('a');
    assert!(boundary.catalog().is_err());

    let app = RefCell::new(Labels::default());
    let host = TaskHost::bind(&app).unwrap();
    let start = |zone: &str| {
        host.start(
            "format_label",
            &[("zone", zone), ("code", "A1")],
            &["labels.read"],
            Fuel::new(10000),
        )
    };
    let text = fill("argument");
    assert!(start(&text).is_ok());
    assert!(matches!(
        start(&(text + "a")),
        Err(TaskError::InvalidArguments(_))
    ));
    assert!(app.borrow().0.borrow().is_empty());
}
