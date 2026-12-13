//! Portable application declarations, public catalog projection and fixed task programs.
//! Decode external documents with [Interface::from_json] before registering handlers.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub mod handoff;
mod wire;

const DOCUMENT_LIMIT: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scalar {
    String,
    Integer,
    Boolean,
    None,
    OptionalString,
    StringList,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effect {
    Read,
    Write,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Operation {
    pub name: String,
    #[serde(deserialize_with = "wire::parameters")]
    pub parameters: BTreeMap<String, Scalar>,
    #[serde(deserialize_with = "wire::token")]
    pub result: Scalar,
    pub capability: String,
    #[serde(deserialize_with = "wire::token")]
    pub effect: Effect,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub summary: String,
    pub steps: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Interface {
    pub schema_version: u32,
    pub profile: String,
    #[serde(deserialize_with = "wire::records")]
    pub operations: Vec<Operation>,
    #[serde(deserialize_with = "wire::records")]
    pub tasks: Vec<Task>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Catalog {
    pub schema_version: u32,
    pub profile: String,
    pub tasks: Vec<TaskInfo>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct TaskInfo {
    pub id: String,
    pub summary: String,
    pub parameters: BTreeMap<String, Scalar>,
    pub steps: Vec<String>,
    pub result: Scalar,
    pub capabilities: Vec<String>,
    pub effect: Effect,
}

// Match ECMAScript's WhiteSpace + LineTerminator used by v1 and its JSON Schema.
fn whitespace(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

fn identifier(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && !name.as_bytes()[0].is_ascii_digit()
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        && !matches!(name, "fn" | "true" | "false" | "none" | "body")
        && !name.starts_with("_lese_")
}

fn qualified(name: &str) -> bool {
    name.len() <= 128 && name.contains('.') && name.split('.').all(identifier)
}

impl Interface {
    pub fn from_json(raw: &str) -> Result<Self, String> {
        if raw.len() > DOCUMENT_LIMIT {
            return Err("interface exceeds 256 KiB".into());
        }
        let wire::Object(interface) =
            serde_json::from_str::<wire::Object<Self>>(raw).map_err(|e| e.to_string())?;
        interface.chains()?;
        Ok(interface)
    }

    /// Compare a separate registry's JSON signatures with the declared operations.
    /// The registry owns the callbacks and has no interface-level effect field.
    pub fn validate_bindings(&self, raw: &str) -> Result<(), String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Signature {
            name: String,
            #[serde(deserialize_with = "wire::parameters")]
            parameters: BTreeMap<String, Scalar>,
            #[serde(deserialize_with = "wire::token")]
            result: Scalar,
            capability: String,
        }
        if raw.len() > DOCUMENT_LIMIT {
            return Err("registry exceeds 256 KiB".into());
        }
        self.chains()?;
        let bindings: Vec<wire::Object<Signature>> =
            serde_json::from_str(raw).map_err(|e| e.to_string())?;
        if bindings.len() != self.operations.len() {
            return Err("registry operation count mismatch".into());
        }
        let mut expected: BTreeMap<_, _> =
            self.operations.iter().map(|op| (&op.name, op)).collect();
        for (index, wire::Object(bound)) in bindings.into_iter().enumerate() {
            let op = expected
                .remove(&bound.name)
                .ok_or_else(|| format!("binding {index}: unknown or duplicate name"))?;
            if op.parameters != bound.parameters
                || op.result != bound.result
                || op.capability != bound.capability
            {
                return Err(format!("{}: signature mismatch", op.name));
            }
        }
        Ok(())
    }

    // Validate the entire interface before exposing any individual plan.
    fn chains(&self) -> Result<Vec<Vec<&Operation>>, String> {
        if self.schema_version != 1 || self.profile != "lese.interface" {
            return Err("expected lese.interface version 1".into());
        }
        if !(1..=32).contains(&self.operations.len()) || !(1..=32).contains(&self.tasks.len()) {
            return Err("expected 1–32 operations and 1–32 tasks".into());
        }
        let mut operations = BTreeMap::new();
        for (i, op) in self.operations.iter().enumerate() {
            if !qualified(&op.name) || operations.insert(&op.name, op).is_some() {
                return Err(format!("operation {i}: invalid or duplicate name"));
            }
            if !qualified(&op.capability) {
                return Err(format!("{}: invalid capability", op.name));
            }
            if op.parameters.len() > 8 || !op.parameters.keys().all(|name| identifier(name)) {
                return Err(format!("{}: invalid parameters", op.name));
            }
        }

        let mut names = BTreeSet::new();
        let mut chains = Vec::with_capacity(self.tasks.len());
        for (i, task) in self.tasks.iter().enumerate() {
            let id = &task.id;
            if !identifier(id) || !names.insert(id) {
                return Err(format!("task {i}: invalid or duplicate ID"));
            }
            if task.summary.len() > 1024
                || task.summary.contains('\0')
                || task.summary.chars().all(whitespace)
            {
                return Err(format!("{id}: invalid summary"));
            }
            if !(1..=8).contains(&task.steps.len()) {
                return Err(format!("{id}: expected 1–8 steps"));
            }
            let mut steps: Vec<&Operation> = Vec::with_capacity(task.steps.len());
            for (index, name) in task.steps.iter().enumerate() {
                let Some(&op) = operations.get(name) else {
                    return Err(format!("{id}: unknown operation at step {index}"));
                };
                if task.steps[..index].contains(name) {
                    return Err(format!("{id}: repeated step {name}"));
                }
                if let Some(previous) = steps.last() {
                    if !op.parameters.values().copied().eq([previous.result]) {
                        return Err(format!("{id}: {name} must take the previous result"));
                    }
                } else if op.parameters.values().any(|ty| *ty != Scalar::String) {
                    return Err(format!("{id}: entry parameters must be strings"));
                }
                steps.push(op);
            }
            chains.push(steps);
        }
        Ok(chains)
    }

    pub fn catalog(&self) -> Result<Catalog, String> {
        let mut tasks = Vec::with_capacity(self.tasks.len().min(32));
        for (task, steps) in self.tasks.iter().zip(self.chains()?) {
            let mut capabilities = Vec::new();
            for op in &steps {
                if !capabilities.contains(&op.capability) {
                    capabilities.push(op.capability.clone());
                }
            }
            tasks.push(TaskInfo {
                id: task.id.clone(),
                summary: task.summary.clone(),
                parameters: steps[0].parameters.clone(),
                steps: task.steps.clone(),
                result: steps[steps.len() - 1].result,
                capabilities,
                effect: if steps.iter().any(|s| s.effect == Effect::Write) {
                    Effect::Write
                } else {
                    Effect::Read
                },
            });
        }
        Ok(Catalog {
            schema_version: 1,
            profile: "lese.tasks".into(),
            tasks,
        })
    }

    /// Emit only validated names. Argument values travel separately at execution.
    pub fn source(&self, task_id: &str) -> Result<String, String> {
        let chains = self.chains()?;
        let index = self
            .tasks
            .iter()
            .position(|task| task.id == task_id)
            .ok_or("unknown task")?;
        let steps = &chains[index];
        let inputs = steps[0].parameters.keys();
        let parameters = inputs
            .clone()
            .map(|key| format!("{key}: string"))
            .collect::<Vec<_>>()
            .join(", ");
        let mut source = format!("fn main({parameters}) = ");
        for (i, step) in steps.iter().enumerate() {
            if i > 0 {
                source.push_str(", body: ");
            }
            if i + 1 < steps.len() {
                source.push_str(&format!("bind(_lese_{i}: "));
            }
            let arguments = if i == 0 {
                inputs
                    .clone()
                    .map(|key| format!("{key}: {key}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            } else {
                let key = step.parameters.keys().next().expect("validated unary step");
                format!("{key}: _lese_{}", i - 1)
            };
            source.push_str(&format!("{}({arguments})", step.name));
        }
        source.push_str(&")".repeat(steps.len() - 1));
        Ok(source)
    }
}

impl TaskInfo {
    /// Validate named entry data before copying it into a session.
    pub fn validate_arguments(&self, args: &[(&str, &str)]) -> Result<(), String> {
        if args.len() != self.parameters.len() || args.len() > 8 {
            return Err(format!("{}: wrong input count", self.id));
        }
        let mut total = 0;
        for (i, &(key, value)) in args.iter().enumerate() {
            if self.parameters.get(key) != Some(&Scalar::String)
                || args[..i].iter().any(|&(other, _)| other == key)
            {
                return Err(format!("{}: unknown or duplicate input {i}", self.id));
            }
            if value.len() > 4096 || value.contains('\0') {
                return Err(format!("{}: invalid input {i}", self.id));
            }
            total += value.len();
        }
        if total > 16 * 1024 {
            return Err(format!("{}: inputs exceed 16 KiB", self.id));
        }
        Ok(())
    }
}
