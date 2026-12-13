use serde_json::{Value, json};

fn run(commands: &[Value]) -> Vec<Value> {
    let mut input = Vec::new();
    for command in commands {
        serde_json::to_writer(&mut input, command).unwrap();
        input.push(b'\n');
    }
    let mut output = Vec::new();
    super::serve(input.as_slice(), &mut output).unwrap();
    let replies: Vec<_> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(replies.len(), commands.len());
    replies
}

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../fixtures/application-operations/direct-task-outcomes.json"
    ))
    .unwrap()
}

fn inspect() -> Value {
    json!({"op":"inspect"})
}

fn read() -> Value {
    json!({"op":"invoke","task":"read_stock","arguments":{}})
}

fn reserve() -> Value {
    json!({"op":"invoke","task":"reserve_stock","arguments":fixture()["intents"]["reserve"]["arguments"]})
}

fn setup(fault: &str) -> Value {
    json!({"op":"setup","grants":["stock.write","stock.read"],"fault":fault})
}

fn snapshot(ledger: &str, attempts: Value, events: Value) -> Value {
    let mut state = fixture()["ledgers"][ledger].clone();
    state["attempts"] = attempts;
    state["events"] = events;
    state["grants"] = setup("none")["grants"].clone();
    state
}

#[test]
fn generated_tasks_execute_against_one_observable_ledger() {
    let replies = run(&[
        setup("none"),
        json!({"op":"discover"}),
        read(),
        inspect(),
        reserve(),
        inspect(),
    ]);
    let catalog: Value = serde_json::from_str(include_str!(
        "../../../fixtures/host-semantics/stock-tasks-v1.json"
    ))
    .unwrap();
    let cases = fixture();
    assert_eq!(replies[0], json!({"ready":true}));
    assert_eq!(replies[1], catalog);
    assert_eq!(replies[2], cases["outcomes"]["read"]);
    assert_eq!(
        replies[3],
        snapshot("initial", json!(["stock.available"]), json!([]))
    );
    assert_eq!(replies[4], cases["outcomes"]["reserved"]);
    assert_eq!(
        replies[5],
        snapshot(
            "reserved",
            json!(["stock.available", "stock.reserve", "stock.remaining"]),
            json!([])
        )
    );
}

#[test]
fn invalid_input_and_missing_grants_never_enter_a_handler() {
    let cases = fixture();
    for grant in ["stock.read", "stock.write"] {
        let replies = run(&[
            json!({"op":"setup","fault":"none","grants":[grant]}),
            json!({"op":"invoke","task":"stock.reserve","arguments":{"item":"x"}}),
            json!({"op":"invoke","task":"reserve_stock","arguments":{"item":"x","stale":"yes"}}),
            json!({"op":"invoke","task":"reserve_stock","arguments":{"item":1}}),
            reserve(),
            inspect(),
        ]);
        for outcome in &replies[1..4] {
            assert_eq!(*outcome, cases["outcomes"]["rejected"]);
        }
        assert_eq!(replies[4], cases["outcomes"]["denied"]);
        let mut state = snapshot("initial", json!([]), json!([]));
        state["grants"] = json!([grant]);
        assert_eq!(replies[5], state);
    }
}

fn interrupted(fault: &str) {
    let cases = fixture();
    let row = cases["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["fault"] == fault)
        .unwrap();
    let expected = &row["expected"];
    let outcome = |key: &str| &cases["outcomes"][expected[key].as_str().unwrap()];
    let replies = run(&[
        json!({"op":"setup","fault":fault,"grants":row["grants"]}),
        reserve(),
        inspect(),
        json!({"op":"reauthorize"}),
        read(),
        inspect(),
        reserve(),
        inspect(),
    ]);
    assert_eq!(replies[1], *outcome("outcome"));
    let mut state = snapshot(
        expected["ledger"].as_str().unwrap(),
        expected["attempts"].clone(),
        expected["events"].clone(),
    );
    if let Some(grants) = expected.get("remaining_grants") {
        state["grants"] = grants.clone();
    }
    assert_eq!(replies[2], state);
    assert_eq!(replies[3], json!({"ready":true}));
    assert_eq!(replies[4], *outcome("fresh_read"));
    state["attempts"]
        .as_array_mut()
        .unwrap()
        .push(json!("stock.available"));
    state["grants"] = json!(["stock.read"]);
    assert_eq!(replies[5], state);
    assert_eq!(replies[6], cases["outcomes"]["denied"]);
    assert_eq!(replies[7], state);
}

#[test]
fn revoke_or_cancel_after_authorization_prevents_the_mutation() {
    interrupted("revoke_before_commit");
    interrupted("cancel_before_commit");
}

#[test]
fn revocation_rejects_late_write_reply() {
    interrupted("revoke_after_commit");
}
#[test]
fn cancellation_rejects_late_write_reply() {
    interrupted("cancel_after_commit");
}
#[test]
fn lost_reply_never_replays_the_committed_write() {
    interrupted("lost_reply");
}

#[test]
fn verifier_detects_false_readback() {
    interrupted("wrong_balance");
}
#[test]
fn verifier_rechecks_authority_after_host_revocation() {
    interrupted("revoke_during_verify");
}
#[test]
fn verifier_stops_delivery_on_host_cancellation() {
    interrupted("cancel_during_verify");
}
