use leselang_interface_schema::Interface;
use serde_json::{Value, json};

fn cases() -> Value {
    serde_json::from_str(include_str!(
        "../../../../fixtures/application-operations/interface-v1.json"
    ))
    .unwrap()
}

#[test]
fn shared_declarations_round_trip_and_match_the_three_public_catalogs() {
    let fixtures = cases();
    let cases = fixtures["valid"].as_array().unwrap();
    assert_eq!(cases.len(), 3);
    for case in cases {
        let raw = case["descriptor"].to_string();
        let interface = Interface::from_json(&raw).unwrap();
        assert_eq!(json!(interface), case["descriptor"]);
        let file = case["catalog"].as_str().unwrap();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../fixtures/host-semantics")
            .join(file);
        let expected: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(json!(interface.catalog().unwrap()), expected, "{file}");
    }
}

#[test]
fn duplicate_keys_and_malformed_shared_contracts_are_refused_at_ingress() {
    let fixtures = cases();
    let cases = fixtures["invalid"].as_array().unwrap();
    assert_eq!(cases.len(), 20);
    for case in cases {
        // Parsing raw cases into Value first would erase duplicate keys.
        let raw = case["raw"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| case["descriptor"].to_string());
        assert!(Interface::from_json(&raw).is_err(), "{}", case["id"]);
    }
}

#[test]
fn shared_limits_count_bytes_including_whitespace_and_multibyte_summaries() {
    let fixtures = cases();
    let limits = &fixtures["utf8_limits"];
    let mut descriptor = fixtures["valid"][0]["descriptor"].clone();
    let bytes = limits["summary"].as_u64().unwrap() as usize;
    descriptor["tasks"][0]["summary"] = json!("中".repeat(bytes / 3) + &"a".repeat(bytes % 3));
    let mut raw = descriptor.to_string();
    raw.push_str(&" ".repeat(limits["document"].as_u64().unwrap() as usize - raw.len()));
    let mut interface = Interface::from_json(&raw).unwrap();
    assert!(Interface::from_json(&(raw + " ")).is_err());
    interface.tasks[0].summary.push('a');
    assert!(interface.catalog().is_err());
    assert!(Interface::from_json(&json!(interface).to_string()).is_err());
}

#[test]
fn generated_entries_keep_data_separate_and_bind_receipts_by_input_name() {
    let fixtures = cases();
    let interface =
        |i: usize| Interface::from_json(&fixtures["valid"][i]["descriptor"].to_string()).unwrap();
    let mut stock = interface(0);
    assert_eq!(
        stock.source("read_stock").unwrap(),
        "fn main() = stock.available()"
    );
    assert_eq!(
        stock.source("reserve_stock").unwrap(),
        "fn main(item: string) = bind(_lese_0: stock.reserve(item: item), body: stock.remaining(ticket: _lese_0))"
    );
    assert_eq!(
        interface(1).source("format_label").unwrap(),
        "fn main(code: string, zone: string) = labels.format(code: code, zone: zone)"
    );
    assert_eq!(
        interface(2).source("mark_review").unwrap(),
        "fn main(title: string) = bind(_lese_0: reviews.find(title: title), body: bind(_lese_1: reviews.mark(target: _lese_0), body: reviews.confirm(receipt: _lese_1)))"
    );
    assert!(stock.source("stock.reserve").is_err());
    stock.tasks[1].steps.clear();
    assert!(stock.source("read_stock").is_err());
}

#[test]
fn entry_arguments_require_the_exact_input_names_and_byte_limits() {
    let fixtures = cases();
    let mut host = Interface::from_json(&fixtures["valid"][1]["descriptor"].to_string()).unwrap();
    let limit = fixtures["utf8_limits"]["argument"].as_u64().unwrap() as usize;
    let text = "中".repeat(limit / 3) + &"a".repeat(limit % 3);
    let extra = format!("{text}x");
    for key in ["a", "b", "c"] {
        host.operations[0]
            .parameters
            .insert(key.to_owned(), leselang_interface_schema::Scalar::String);
    }
    let task = &host.catalog().unwrap().tasks[0];
    let mut args = [
        ("zone", text.as_str()),
        ("code", &text),
        ("a", &text),
        ("b", &text),
        ("c", ""),
    ];
    task.validate_arguments(&args).unwrap();
    assert!(task.validate_arguments(&args[..4]).is_err());
    args[0].1 = "";
    for bad in [
        ("zone", ""),
        ("extra", ""),
        ("c", "private\0text"),
        ("c", extra.as_str()),
    ] {
        args[4] = bad;
        let message = task.validate_arguments(&args).unwrap_err();
        assert!(!message.contains("private") && !message.contains("中"));
    }
    args[0].1 = &text;
    args[4] = ("c", "x");
    assert!(task.validate_arguments(&args).is_err());
}

#[test]
fn raw_input_requires_objects_for_records_and_strings_for_enums() {
    let valid = cases()["valid"][1]["descriptor"].clone();
    let op = &valid["operations"][0];
    let task = &valid["tasks"][0];
    let mut slipped = Vec::new();
    for (path, replacement) in [
        (
            "",
            json!([1, "lese.interface", valid["operations"], valid["tasks"]]),
        ),
        (
            "/operations/0",
            json!([
                op["name"],
                op["parameters"],
                op["result"],
                op["capability"],
                op["effect"]
            ]),
        ),
        (
            "/tasks/0",
            json!([task["id"], task["summary"], task["steps"]]),
        ),
        ("/operations/0/result", json!({"string":null})),
        ("/operations/0/effect", json!({"read":null})),
        ("/operations/0/parameters/code", json!({"string":null})),
    ] {
        let mut input = valid.clone();
        *input.pointer_mut(path).unwrap() = replacement;
        if Interface::from_json(&input.to_string()).is_ok() {
            slipped.push(path);
        }
    }
    assert!(slipped.is_empty(), "accepted {slipped:?}");
}

#[test]
fn summary_whitespace_matches_the_portable_catalog() {
    let mut descriptor = cases()["valid"][1]["descriptor"].clone();
    descriptor["tasks"][0]["summary"] = json!(" \u{feff} ");
    assert!(Interface::from_json(&descriptor.to_string()).is_err());
    descriptor["tasks"][0]["summary"] = json!("\u{85}");
    assert!(Interface::from_json(&descriptor.to_string()).is_ok());
}

#[test]
fn registry_signatures_match_by_name_and_require_every_declared_field() {
    let fixtures = cases();
    let valid = fixtures["valid"].as_array().unwrap();
    for case in valid {
        let api = Interface::from_json(&case["descriptor"].to_string()).unwrap();
        let mut operations = case["descriptor"]["operations"].as_array().unwrap().clone();
        assert!(
            api.validate_bindings(&json!(operations).to_string())
                .is_err()
        );
        for op in &mut operations {
            op.as_object_mut().unwrap().remove("effect");
        }
        operations.reverse();
        api.validate_bindings(&json!(operations).to_string())
            .unwrap();
        if operations.len() > 1 {
            operations[1] = operations[0].clone();
            assert!(
                api.validate_bindings(&json!(operations).to_string())
                    .is_err()
            );
        }
        operations.pop();
        assert!(
            api.validate_bindings(&json!(operations).to_string())
                .is_err()
        );
    }
    let mismatches = fixtures["mismatched_bindings"].as_array().unwrap();
    assert_eq!(mismatches.len(), 4);
    for case in mismatches {
        let base = valid.iter().find(|row| row["id"] == case["base"]).unwrap();
        let api = Interface::from_json(&base["descriptor"].to_string()).unwrap();
        assert!(
            api.validate_bindings(&case["operations"].to_string())
                .is_err(),
            "{}",
            case["id"]
        );
    }
}
