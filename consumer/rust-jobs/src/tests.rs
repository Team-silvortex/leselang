use super::*;
use serde_json::Value;

const FIXTURE: &str = include_str!("../../../fixtures/discovery/delegation-v1.json");

fn frame(line: &str) -> bool {
    let mut input = line.as_bytes();
    let mut sink = io::sink();
    let mut pipe = Pipe {
        input: &mut input,
        output: &mut sink,
        pause: "",
        line: vec![],
    };
    matches!(pipe.next(), Ok(Some(_)))
}

#[test]
fn named_fields_only_in_a_delegation() {
    let sample: Value = serde_json::from_str(FIXTURE).unwrap();
    let original = &sample["contract"];
    let bind =
        |declaration: &Value| format!("{}\n", json!({"type":"bind","id":1,"request":declaration}));
    assert!(frame(&bind(original)));
    let mut positional = original.clone();
    positional["recovery"] = json!(["instance-D", "query_only", "recover"]);
    assert!(!frame(&bind(&positional)));
    let positional = json!([
        "lese.delegation",
        1,
        "instance-A",
        original["authority"],
        "submit",
        original["recovery"]
    ]);
    assert!(!frame(&bind(&positional)));
}

#[test]
fn a_call_requires_distinct_named_arguments() {
    let sample: Value = serde_json::from_str(FIXTURE).unwrap();
    let submit = json!({"type":"call","id":1,"caller":"instance-A", "request":{
        "reference":sample["contract"]["authority"], "task":"submit", "arguments":{"value":"first"}}});
    let line = format!("{submit}\n");
    assert!(frame(&line));
    assert!(!frame(&line.replace(
        r#""value":"first""#,
        r#""value":"first","value":"second""#
    )));
    assert!(!frame(
        &line.replace(r#"{"value":"first"}"#, r#"["first"]"#)
    ));
}

#[test]
fn frame_budget_includes_the_line_terminator() {
    let command = r#"{"type":"snapshot","id":1}"#;
    let exact = format!("{command}{}\n", " ".repeat(32768 - command.len() - 1));
    assert!(frame(&exact));
    assert!(!frame(&format!(" {exact}")));
    assert!(!frame(command));
}

#[test]
fn recovery_proof_is_versioned_and_keeps_its_identity() {
    use crate::contract::Reservation;
    let sample: Value = serde_json::from_str(include_str!(
        "../../../fixtures/discovery/delegation-v2.json"
    ))
    .unwrap();
    let original = &sample["contract"];
    let wrap = |origin: &Value| {
        json!({"profile":"lese.restart","schema_version":2,
        "origin":origin, "reader_subject":sample["reader_subject"]})
    };
    let round_trip = |input: &Value| -> Option<Value> {
        let (_, encoded, _) = serde_json::from_value::<Reservation>(input.clone())
            .ok()?
            .unpack()?;
        serde_json::from_str(&encoded).ok()
    };
    let goal = &original["recovery"]["proof"]["goal"];
    for proof in [
        original["recovery"]["proof"].clone(),
        json!({"basis":"per_request","goal":goal}),
        json!({"basis":"per_request"}),
    ] {
        let mut contract = original.clone();
        contract["recovery"]["proof"] = proof;
        for record in [contract.clone(), wrap(&contract)] {
            assert_eq!(round_trip(&record).as_ref(), Some(&record));
        }
    }
    for proof in [
        Value::Null,
        json!({"basis":"goal_state"}),
        json!({"basis":"per_request","goal":null}),
        json!({"basis":"auto","goal":goal}),
        json!({"basis":{"per_request":null}}),
        json!({"basis":{"goal_state":null},"goal":goal}),
        json!({"basis":"goal_state","goal":goal,"permit":true}),
        json!({"basis":"goal_state","goal":["manual","staging","edition-2"]}),
        json!({"basis":"goal_state","goal":{"target":"manual","environment":"staging","postcondition":""}}),
    ] {
        let mut altered = original.clone();
        altered["recovery"]["proof"] = proof;
        assert!(
            round_trip(&altered).is_none(),
            "accepted {}",
            altered["recovery"]["proof"]
        );
    }
    let mut downgraded = original.clone();
    downgraded["schema_version"] = json!(1);
    assert!(round_trip(&downgraded).is_none());
    downgraded["recovery"]["proof"] = Value::Null;
    assert!(round_trip(&downgraded).is_none());
    let mut wrapper = wrap(original);
    wrapper["schema_version"] = json!(1);
    assert!(round_trip(&wrapper).is_none());
    let mut no_proof = original.clone();
    no_proof["recovery"]
        .as_object_mut()
        .unwrap()
        .remove("proof");
    assert!(round_trip(&no_proof).is_none());
}

#[test]
fn recovery_proof_uses_only_the_reserved_basis_for_each_shared_case() {
    use crate::contract::Proof;
    let sample: Value = serde_json::from_str(include_str!(
        "../../../fixtures/discovery/delegation-v2.json"
    ))
    .unwrap();
    let contract = &sample["contract"];
    let intent = contract["authority"]["object"].as_str().unwrap();
    let goal = &contract["recovery"]["proof"]["goal"];
    for (name, case) in sample["cases"].as_object().unwrap() {
        let mut snapshot = goal.clone();
        snapshot["state"] = case["goal"].clone();
        snapshot["revision"] = if case["goal"] == "unknown" {
            Value::Null
        } else {
            json!(case["documents"].to_string())
        };
        for (basis, conclusion) in case["conclusions"].as_object().unwrap() {
            let rule: Proof = serde_json::from_value(json!({"basis":basis, "goal":goal})).unwrap();
            let report = rule.report(intent, case["request"].as_str().unwrap(), snapshot.clone());
            assert_eq!(
                report,
                json!({"intent":intent, "basis":basis, "conclusion":conclusion, "goal":snapshot}),
                "{name} / {basis}"
            );
        }
    }
}

#[test]
fn account_restart_requires_the_independently_paired_issuer_and_subject() {
    use crate::contract::{Reservation, Restore};
    let sample: Value = serde_json::from_str(include_str!(
        "../../../fixtures/discovery/delegation-account-v1.json"
    ))
    .unwrap();
    let principal = &sample["example_principal"];
    let origin: Value = serde_json::from_str(include_str!(
        "../../../fixtures/discovery/delegation-v2.json"
    ))
    .unwrap();
    let old: Value = serde_json::from_str(FIXTURE).unwrap();
    for declaration in [&old["contract"], &origin["contract"]] {
        let record = json!({"profile":sample["profile"],"schema_version":sample["schema_version"],
                            "origin":declaration,"reader_subject":principal});
        let admission = |candidate: &Value| {
            let (_, contents, _) = serde_json::from_value::<Reservation>(candidate.clone())
                .ok()?
                .unpack()?;
            serde_json::from_str::<Value>(&contents).ok()
        };
        assert_eq!(admission(&record), Some(record.clone()));
        let restore = |subject: Value| {
            let request = json!({"record":record,"reference":declaration["authority"],"reader":"new-reader","subject":subject});
            serde_json::from_value::<Restore>(request).ok()?.route()
        };
        assert!(restore(principal.clone()).is_some());
        for invalid in [
            json!({"issuer":"another","subject":principal["subject"]}),
            json!({"issuer":principal["issuer"],"subject":"other"}),
            principal["subject"].clone(),
        ] {
            assert!(restore(invalid).is_none());
        }
        for invalid in [
            principal["subject"].clone(),
            json!([principal["issuer"], principal["subject"]]),
            json!({"issuer":"","subject":"x"}),
            json!({"issuer":"x","subject":"y","grant":"old"}),
        ] {
            let mut bad = record.clone();
            bad["reader_subject"] = invalid;
            assert!(admission(&bad).is_none());
        }
        let mut bad = record.clone();
        bad["schema_version"] = declaration["schema_version"].clone();
        assert!(admission(&bad).is_none());
    }
}
