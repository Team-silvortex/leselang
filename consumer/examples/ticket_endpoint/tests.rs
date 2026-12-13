use super::*;

fn fixture() -> Value {
    serde_json::from_str::<Value>(include_str!("../../../fixtures/handoff/v1.json")).unwrap()["envelope"].clone()
}

#[test]
fn the_generated_task_advances_once_and_reads_back_the_display() {
    let queue = RefCell::new(Queue::new());
    let host = TaskHost::bind(&queue).unwrap();
    let expected = fixture();
    let catalog = json!(host.discover());
    assert_eq!(catalog["tasks"][0]["id"], expected["source_task"]);
    assert_eq!(
        catalog["tasks"][0]["steps"],
        json!(["queue.advance", "queue.display"])
    );
    assert_eq!(
        execute(&queue, &host).unwrap(),
        (expected["value"].as_str().unwrap().to_owned(), 2)
    );
    let live = queue.borrow();
    assert_eq!((live.calls, live.ticket.as_str()), (1, "A001"));
}

fn conversation(granted: bool, commands: &[Value]) -> Vec<Value> {
    let mut input = Vec::new();
    for cmd in commands {
        serde_json::to_writer(&mut input, cmd).unwrap();
        input.push(b'\n');
    }
    let mut replies = Vec::new();
    serve(input.as_slice(), &mut replies, granted).unwrap();
    let frames = serde_json::Deserializer::from_slice(&replies)
        .into_iter::<Value>()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(
        frames.len(),
        commands.len(),
        "expected one response per command"
    );
    frames
}

fn pair() -> Value {
    let data = fixture();
    json!({"op": "pair", "instance": data["source"]["instance"], "visit": data["source"]["visit"], "target": data["target"]})
}

fn call() -> Value {
    let data = fixture();
    json!({"op":"call_ticket", "id":data["id"], "target":data["target"]})
}

fn claim() -> Value {
    json!({"op":"claim", "id":fixture()["id"]})
}

#[test]
fn the_receiver_gets_matching_evidence_once_without_replaying_the_call() {
    let frames = conversation(
        true,
        &[
            pair(),
            call(),
            claim(),
            claim(),
            call(),
            json!({"op":"inspect"}),
        ],
    );
    assert_eq!(frames[0]["catalog"]["tasks"][0]["id"], "call_ticket");
    assert_eq!(
        frames[1],
        json!({"ok":true,"handoff":fixture(),"effects":2})
    );
    assert_eq!(frames[2], json!({"ok":true,"handoff":fixture()}));
    for frame in &frames[3..=4] {
        assert_eq!(*frame, json!({"ok":false, "error":"handoff_spent"}));
    }
    assert_eq!(frames[5], json!({"ok":true,"calls":1,"ticket":"A001"}));
}

#[test]
fn approval_is_local_and_the_target_cannot_be_rebound() {
    let refused = conversation(false, &[pair(), call()]);
    assert!(refused.iter().all(|r| r["error"] == "handoff_denied"));
    let mut wrong = call();
    wrong["target"]["visit"] = json!("next");
    let mut invalid = call();
    invalid["id"] = json!("");
    let frames = conversation(
        true,
        &[pair(), pair(), wrong, invalid, json!({"op":"inspect"})],
    );
    assert!(frames[1..=3].iter().all(|r| r["ok"] == false));
    assert_eq!(frames[4], json!({"ok":true,"calls":0,"ticket":"A000"}));
}

#[test]
fn a_changed_display_or_lost_grant_prevents_confirmation_and_keeps_the_write() {
    for (action, error, calls, current) in [
        (json!({"op":"advance"}), "handoff_stale", 2, "A002"),
        (json!({"op":"revoke"}), "handoff_denied", 1, "A001"),
        (
            json!({"op":"discard","id":fixture()["id"]}),
            "handoff_spent",
            1,
            "A001",
        ),
    ] {
        let frames = conversation(
            true,
            &[
                pair(),
                call(),
                action,
                claim(),
                pair(),
                call(),
                json!({"op":"inspect"}),
            ],
        );
        assert_eq!(frames[1]["handoff"], fixture());
        assert_eq!(frames[2], json!({"ok":true}));
        assert_eq!(frames[3], json!({"ok":false,"error":error}));
        assert_eq!(frames[4]["ok"], false);
        assert_eq!(frames[5]["ok"], false);
        assert_eq!(frames[6], json!({"ok":true,"calls":calls,"ticket":current}));
    }
}

#[test]
fn late_discard_and_claim_cannot_retire_a_new_offer_in_the_same_visit() {
    let mut next = call();
    next["id"] = json!("second");
    next["target"]["revision"] = json!("changed");
    let frames = conversation(
        true,
        &[
            pair(),
            call(),
            next,
            json!({"op":"discard", "id":fixture()["id"]}),
            claim(),
            json!({"op":"claim","id":"second"}),
            json!({"op":"inspect"}),
        ],
    );
    assert_eq!(frames[4]["error"], "handoff_spent");
    assert_eq!(frames[5]["handoff"], frames[2]["handoff"]);
    assert_eq!(frames[5]["handoff"]["target"]["revision"], "changed");
    assert_eq!(frames[5]["handoff"]["value"], "A002");
    assert_eq!(frames[6], json!({"ok":true,"calls":2,"ticket":"A002"}));
}

#[test]
fn malformed_commands_and_incomplete_frames_never_start_a_call() {
    let mut extra = call();
    extra["grant"] = json!(true);
    let mut missing = call();
    missing.as_object_mut().unwrap().remove("target");
    let frames = conversation(
        true,
        &[
            pair(),
            extra,
            missing,
            json!({"op":"advance","grant":true}),
            json!({"op":"inspect"}),
        ],
    );
    for frame in &frames[1..=3] {
        assert_eq!(frame["error"], "invalid_handoff");
    }
    assert_eq!(frames[4]["calls"], 0);
    for end in [String::new(), " ".repeat(32769) + "\n"] {
        let raw = format!("{}\n{}{end}", pair(), call());
        let mut output = Vec::new();
        assert!(serve(raw.as_bytes(), &mut output, true).is_err());
        assert_eq!(output.iter().filter(|&&b| b == b'\n').count(), 1);
    }
}
