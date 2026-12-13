use leselang_interface_schema::handoff::{Handoff, ObjectReference};
use serde_json::{Value, json};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../../fixtures/handoff/v1.json")).unwrap()
}

fn merge(base: &mut Value, change: &Value) {
    if let Some(fields) = change.as_object() {
        for (name, value) in fields {
            merge(&mut base[name], value);
        }
    } else {
        *base = change.clone();
    }
}

#[test]
fn shared_handoffs_distinguish_invalid_wire_data_from_changed_evidence() {
    let fixture = fixture();
    let evidence = Handoff::from_json(&fixture["envelope"].to_string()).unwrap();
    assert_eq!(
        Handoff::from_json(&evidence.to_json().unwrap()).unwrap(),
        evidence
    );
    let mut invalid = 0;
    for case in fixture["cases"].as_array().unwrap() {
        let mut wire = fixture["envelope"].clone();
        merge(&mut wire, &case["change"]);
        let delivered = Handoff::from_json(&wire.to_string());
        invalid += usize::from(delivered.is_err());
        assert_eq!(
            delivered.as_ref().ok() == Some(&evidence),
            case["accepted"].as_bool().unwrap(),
            "{}",
            case["name"]
        );
    }
    assert_eq!(invalid, 5);
}

#[test]
fn references_and_envelopes_require_objects_with_unique_named_fields() {
    let mut wire = fixture()["envelope"].take();
    let reference = ObjectReference::from_json(&wire["source"].to_string()).unwrap();
    assert_eq!(serde_json::to_value(reference).unwrap(), wire["source"]);
    let positional = json!(["queue", "queue-instance", "display", "queue-visit", "1"]);
    let tuple = json!([
        1,
        "lese.handoff",
        "transfer-1",
        wire["source"],
        wire["target"],
        "call_ticket",
        "save_draft",
        "title",
        "A001"
    ]);
    assert!(serde_json::from_value::<ObjectReference>(positional.clone()).is_err());
    assert!(serde_json::from_value::<Handoff>(tuple).is_err());
    let raw = wire.to_string();
    for bad in [
        raw.replacen(r#""id":"#, r#""\u0069d":"transfer-1","id":"#, 1),
        raw.replacen(r#""visit":"#, r#""visit":"queue-visit","visit":"#, 1),
        raw.replace(r#""schema_version":1"#, r#""schema_version":1.0"#),
        raw.replace(r#""schema_version":1"#, r#""schema_version":1e0"#),
        raw.replace("A001", r#"\ud800"#),
    ] {
        assert!(Handoff::from_json(&bad).is_err(), "{bad}");
    }
    wire["target"] = positional;
    assert!(Handoff::from_json(&wire.to_string()).is_err());
}

#[test]
fn byte_and_token_bounds_apply_before_ingress_and_before_emission() {
    let mut envelope = Handoff::from_json(&fixture()["envelope"].to_string()).unwrap();
    envelope.value.clear();
    envelope.source.revision = "9_-".repeat(21) + "Z";
    let raw = envelope.to_json().unwrap();
    let limit = " ".repeat(32768 - raw.len()) + &raw;
    assert_eq!(Handoff::from_json(&limit).unwrap(), envelope);
    assert!(Handoff::from_json(&(limit + " ")).is_err());
    envelope.value = "中".repeat(1365) + "!";
    let valid = envelope.to_json().unwrap();
    assert!(Handoff::from_json(&valid.replace('!', "!!")).is_err());
    envelope.value.push('!');
    assert!(envelope.to_json().is_err());
    envelope.value = "x\0y".into();
    assert!(envelope.to_json().is_err());
    envelope.value.clear();
    for bad in ["", "a.b", "é", "x\n", &"a".repeat(65)] {
        envelope.input = bad.into();
        assert!(envelope.validate().is_err());
        envelope.input = "title".into();
        envelope.target.object = bad.into();
        assert!(envelope.target.validate().is_err());
        assert!(envelope.to_json().is_err());
        envelope.target.object = "title".into();
    }
}
