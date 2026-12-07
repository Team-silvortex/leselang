use super::{Backend, Connection, Error, PeerDiagnostics, RemoteGui, Scope, Transport};
use serde_json::{Value, json};

const WIRE_LIMIT: usize = 32_768;

fn scope() -> Scope {
    Scope {
        window: "main".into(),
        epoch: "boot".into(),
        session: "task".into(),
    }
}

fn reply(id: &Value, value: &Value) -> Value {
    json!({"transport_version":1,"window":"main","epoch":"boot","session":"task",
        "request_id":id,"status":"ok","value":value,"error":null})
}

#[derive(Default)]
struct Host {
    writes: Vec<Value>,
    reply_value: Value,
    close_on_write: bool,
}

impl Transport for Host {
    fn is_live(&self) -> bool {
        !self.close_on_write || self.writes.is_empty()
    }

    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        let response = reply(&request["request_id"], &self.reply_value);
        self.writes.push(request);
        Ok(response)
    }
}

// Pad with single-byte ASCII after accounting for UTF-8 and JSON escaping.
fn payload_at(size: usize, envelope: impl Fn(&Value) -> Value) -> Value {
    let text = "号🦀\n\u{0001}\\\"";
    let payload = |text: &str| json!({"data": [text, 17, null, true]});
    let padding = size - serde_json::to_vec(&envelope(&payload(text))).unwrap().len();
    let value = payload(&(text.to_owned() + &"x".repeat(padding)));
    assert_eq!(serde_json::to_vec(&envelope(&value)).unwrap().len(), size);
    value
}

#[test]
fn request_moves_owned_arguments_into_the_transport_frame() {
    let arguments = json!({"items": ["草稿".repeat(600)]});
    let text = arguments["items"][0].as_str().unwrap().as_ptr();
    let mut host = Host::default();
    let mut connection = Connection::new(&mut host, scope(), PeerDiagnostics::HOST);
    connection.request("draft.save", arguments).unwrap();
    assert_eq!(
        host.writes[0]["arguments"]["items"][0]
            .as_str()
            .unwrap()
            .as_ptr(),
        text,
        "framing copied the owned text"
    );
}

#[test]
fn request_size_counts_encoded_bytes_before_dispatch() {
    let args = |size, id| {
        payload_at(size, |value| {
            json!({"transport_version":1,"window":"main","epoch":"boot","session":"task",
            "request_id":id,"budget_ms":5000,"operation":"write","arguments":value})
        })
    };
    let mut host = Host::default();
    let mut connection = Connection::new(&mut host, scope(), PeerDiagnostics::JAVASCRIPT);
    assert!(matches!(
        connection.request("write", args(WIRE_LIMIT + 1, 1)),
        Err(Error::Native("wire request size limit"))
    ));
    assert!(connection.is_live());
    assert_eq!(
        connection.request("write", args(WIRE_LIMIT, 2)).unwrap(),
        Value::Null
    );

    assert_eq!(host.writes.len(), 1);
    assert_eq!(host.writes[0]["request_id"], 2);
    assert_eq!(
        serde_json::to_vec(&host.writes[0]).unwrap().len(),
        WIRE_LIMIT
    );
}

#[test]
fn oversized_reply_retires_the_connection_after_one_host_write() {
    for size in [WIRE_LIMIT, WIRE_LIMIT + 1] {
        let mut host = Host {
            reply_value: payload_at(size, |value| reply(&json!(1), value)),
            ..Host::default()
        };
        let mut connection = Connection::new(&mut host, scope(), PeerDiagnostics::JAVASCRIPT);
        let result = connection.request("write", json!({"title":"first"}));
        if size == WIRE_LIMIT {
            assert!(connection.is_live());
            assert_eq!(result.unwrap(), host.reply_value);
        } else {
            assert!(matches!(
                result,
                Err(Error::Native("wire reply size limit"))
            ));
            assert!(!connection.is_live());
            assert!(
                connection
                    .request("write", json!({"title":"second"}))
                    .is_err()
            );
        }
        assert_eq!(host.writes.len(), 1);
        assert_eq!(host.writes[0]["arguments"], json!({"title":"first"}));
    }
}

#[test]
fn revocation_during_a_write_precedes_the_reply_size_check() {
    let mut host = Host {
        reply_value: json!("x".repeat(WIRE_LIMIT)),
        close_on_write: true,
        ..Host::default()
    };
    let mut connection = Connection::new(&mut host, scope(), PeerDiagnostics::JAVASCRIPT);
    assert!(matches!(
        connection.request("write", json!("once")),
        Err(Error::Native("JavaScript authority revoked before reply"))
    ));
    assert!(!connection.is_live());
    assert_eq!(host.writes.len(), 1);
}

struct ObservationHost {
    reads: std::vec::IntoIter<Value>,
}

impl Transport for ObservationHost {
    fn is_live(&self) -> bool {
        true
    }

    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        let target = json!({"name":"draft","generation":1});
        let value = match request["operation"].as_str() {
            Some("gui.list") => json!(["draft"]),
            Some("gui.find") => target,
            Some("gui.observe") => {
                assert_eq!(request["arguments"]["target"], target);
                self.reads.next().expect("unexpected observation")
            }
            operation => panic!("unexpected operation {operation:?}"),
        };
        Ok(reply(&request["request_id"], &value))
    }
}

fn draft() -> Value {
    json!({"identifier":"draft","generation":1,"revision":7,"role":"text_field",
        "title":"Draft title","value":"original body","enabled":true,"editable":true,"clicks":0})
}

#[test]
fn unchanged_observation_keeps_cached_strings_after_a_fresh_read() {
    let mut updated = draft();
    updated["revision"] = json!(8);
    updated["value"] = json!("updated body");
    let mut host = ObservationHost {
        reads: vec![draft(), draft(), updated].into_iter(),
    };
    let gui = RemoteGui::registered(&mut host, scope()).unwrap();
    let storage = || {
        let rows = gui.snapshots.borrow();
        (rows[0].title.as_ptr(), rows[0].value.as_ptr())
    };
    let before = storage();
    gui.observe(0).unwrap();
    assert_eq!(
        storage(),
        before,
        "unchanged text should retain its storage"
    );
    gui.observe(0).unwrap();
    let snapshot = gui.snapshot(0).unwrap();
    assert_eq!(snapshot.mutation, 8);
    assert_eq!(snapshot.value, "updated body");
    drop(gui);
    assert_eq!(host.reads.len(), 0, "all three reads reached the host");
}

#[test]
fn uncovered_field_changes_and_regressed_revisions_retire_without_publishing() {
    for (field, changed) in [
        ("title", json!("changed title")),
        ("value", json!("changed body")),
        ("role", json!("button")),
        ("enabled", json!(false)),
        ("editable", json!(false)),
        ("clicks", json!(1)),
        ("revision", json!(6)),
    ] {
        let mut next = draft();
        next[field] = changed;
        let mut host = ObservationHost {
            reads: vec![draft(), next].into_iter(),
        };
        let gui = RemoteGui::registered(&mut host, scope()).unwrap();
        let before = gui.public_snapshots();
        assert!(
            matches!(
                gui.observe(0),
                Err(Error::Native(
                    "JavaScript revision did not cover state changes"
                ))
            ),
            "{field}"
        );
        assert!(!gui.is_open().unwrap(), "{field}");
        assert_eq!(gui.public_snapshots(), before, "{field}");
        assert!(gui.observe(0).is_err(), "{field}");
        drop(gui);
        assert_eq!(host.reads.len(), 0, "{field}");
    }
}
