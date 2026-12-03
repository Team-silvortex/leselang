use super::{Connection, Error, Scope, Transport};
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
fn request_size_counts_encoded_bytes_before_dispatch() {
    let args = |size, id| {
        payload_at(size, |value| {
            json!({"transport_version":1,"window":"main","epoch":"boot","session":"task",
            "request_id":id,"budget_ms":5000,"operation":"write","arguments":value})
        })
    };
    let mut host = Host::default();
    let mut connection = Connection::new(&mut host, scope());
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
        let mut connection = Connection::new(&mut host, scope());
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
    let mut connection = Connection::new(&mut host, scope());
    assert!(matches!(
        connection.request("write", json!("once")),
        Err(Error::Native("JavaScript authority revoked before reply"))
    ));
    assert!(!connection.is_live());
    assert_eq!(host.writes.len(), 1);
}
