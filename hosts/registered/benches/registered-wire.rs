//! In-process wire exchanges through the public registered GUI adapter.
use leselang_registered_host::{
    Scope, Transport,
    gateway::{Backend, RemoteGui, WidgetSnapshot},
};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const WRITES: u32 = 64;
const OBSERVES: u32 = 64;
const SESSIONS: usize = 32;

#[derive(Default)]
struct Editor {
    text: String,
    revision: u32,
    exchanges: u32,
}

impl Transport for Editor {
    fn is_live(&self) -> bool {
        true
    }

    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        self.exchanges += 1;
        assert_eq!(request["request_id"], self.exchanges);
        let arguments = &request["arguments"];
        let value = match request["operation"].as_str().unwrap() {
            "gui.list" => json!(["draft"]),
            "gui.find" => {
                assert_eq!(arguments["name"], "draft");
                json!({"name":"draft", "generation":1})
            }
            "gui.observe" => {
                assert_eq!(arguments["target"]["name"], "draft");
                json!({"identifier":"draft","generation":1,"revision":self.revision,
                    "role":"text_field","title":"Draft","value":self.text,"enabled":true,
                    "editable":true,"clicks":0})
            }
            "gui.set_text" => {
                assert_eq!(arguments["target"]["generation"], 1);
                assert_eq!(arguments["expected_revision"], self.revision);
                self.text.clear();
                self.text.push_str(arguments["text"].as_str().unwrap());
                self.revision += 1;
                Value::Bool(true)
            }
            other => panic!("unexpected operation {other}"),
        };
        Ok(
            json!({"transport_version":1,"window":"editor","epoch":"open","session":"bench",
            "request_id":self.exchanges,"status":"ok","value":value,"error":null}),
        )
    }
}

fn scope() -> Scope {
    Scope {
        window: "editor".into(),
        epoch: "open".into(),
        session: "bench".into(),
    }
}

fn measure(text: &str, sessions: usize) -> Duration {
    let alternate = format!("{text}!");
    let mut elapsed = Duration::ZERO;
    for _ in 0..sessions {
        let mut editor = Editor::default();
        {
            let gui = RemoteGui::registered(&mut editor, scope()).unwrap();
            let slot = gui.find("draft").unwrap();
            let identity = gui.snapshot(slot).unwrap().identity;
            let start = Instant::now();
            for i in 0..WRITES {
                gui.set_text(slot, identity, if i % 2 == 0 { text } else { &alternate })
                    .unwrap();
                gui.observe(slot).unwrap();
            }
            elapsed += start.elapsed();
            let snapshot = gui.snapshot(slot).unwrap();
            assert_eq!(snapshot.value, alternate);
            assert_eq!(snapshot.mutation, u64::from(WRITES));
        }
        assert_eq!(editor.text, alternate);
        assert_eq!(editor.revision, WRITES);
        // Bootstrap lists, finds and observes once; slot lookup issues one further find.
        assert_eq!(editor.exchanges, 4 + 2 * WRITES);
    }
    elapsed
}

struct ReadOnlyEditor(Editor);

impl Transport for ReadOnlyEditor {
    fn is_live(&self) -> bool {
        true
    }

    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        // Initial discovery and slot lookup account for the first four requests.
        if self.0.exchanges >= 4 {
            assert_eq!(request["operation"], "gui.observe");
            assert_eq!(request["arguments"]["target"]["generation"], 1);
        }
        self.0.exchange(request)
    }
}

fn measure_observations(text: &str, sessions: usize) -> Duration {
    let expected = WidgetSnapshot {
        identity: 1,
        identifier: "draft".into(),
        role: "text_field".into(),
        title: "Draft".into(),
        value: text.into(),
        editable: true,
        enabled: true,
        clicks: 0,
        mutation: 7,
    };
    let mut elapsed = Duration::ZERO;
    for _ in 0..sessions {
        let mut transport = ReadOnlyEditor(Editor {
            text: text.into(),
            revision: 7,
            exchanges: 0,
        });
        {
            let gui = RemoteGui::registered(&mut transport, scope()).unwrap();
            let slot = gui.find("draft").unwrap();
            assert_eq!(gui.snapshot(slot).unwrap(), expected);
            let start = Instant::now();
            for _ in 0..OBSERVES {
                gui.observe(slot).unwrap();
            }
            elapsed += start.elapsed();
            assert_eq!(gui.snapshot(slot).unwrap(), expected);
        }
        assert_eq!(transport.0.text, text);
        assert_eq!(transport.0.revision, 7);
        assert_eq!(transport.0.exchanges, 4 + OBSERVES);
    }
    elapsed
}

fn main() {
    let escaped = "A界\\\"\n\u{1f}😀".repeat(340);
    let mut workloads = [("short_text", "hello"), ("escaped_text", escaped.as_str())];
    if std::env::args().any(|arg| arg == "--escaped-first") {
        workloads.reverse();
    }
    let observe_only = std::env::args().any(|arg| arg == "--observe-only");
    for (name, text) in workloads {
        if observe_only {
            measure_observations(text, 2);
            let elapsed = measure_observations(text, SESSIONS);
            println!(
                "{}",
                json!({"mode":name, "sessions":SESSIONS, "observes_per_session":OBSERVES,
                    "text_bytes":text.len(), "exchanges":SESSIONS * OBSERVES as usize,
                    "elapsed_ns":elapsed.as_nanos() as u64})
            );
            continue;
        }
        measure(text, 2);
        let elapsed = measure(text, SESSIONS);
        println!(
            "{}",
            json!({"mode":name, "sessions":SESSIONS, "writes_per_session":WRITES,
                "text_bytes":text.len(), "exchanges":SESSIONS * WRITES as usize * 2,
                "elapsed_ns":elapsed.as_nanos() as u64})
        );
    }
}
