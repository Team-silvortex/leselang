//! Bounded task admission and typed reports for the application-owned agent entry.
use crate::{
    Error, ExecutionFailure, Scope, Transport, drive, failure::SyntaxCapture, gateway, host,
    worker_profile::PhaseTimings,
};
use leselang_vm::{
    embedding::bind_entry_arguments,
    native::{
        core::ScalarValue,
        hir::{catalog_program::CompiledCatalogProgram, pure_typing::PureType},
    },
};
use serde_json::{Value, json};

/// Owned compilation and already-bound data, without a VM, lease or object
/// authority. It may move to the worker that will own the execution session.
pub struct PreparedTask {
    program: CompiledCatalogProgram<host::Node, host::NativeType>,
    arguments: Vec<(String, ScalarValue)>,
}

pub(crate) const MAX_SOURCE_BYTES: usize = 16 * 1024;
pub(crate) const MAX_NAMED_ARGUMENTS: usize = 8;
pub(crate) const MAX_ARGUMENT_BYTES: usize = 4096;
pub(crate) const MAX_TOTAL_ARGUMENT_BYTES: usize = 16 * 1024;
pub(crate) const MAX_IDENTIFIER_BYTES: usize = 64;

pub(crate) fn input_name(name: &str) -> bool {
    (1..=MAX_IDENTIFIER_BYTES).contains(&name.len())
        && name.bytes().enumerate().all(|(index, byte)| {
            byte == b'_' || byte.is_ascii_alphabetic() || (index > 0 && byte.is_ascii_digit())
        })
        && !matches!(name, "fn" | "true" | "false" | "none" | "body")
        && !name.starts_with("_lese_")
}

/// Admit the semantics-v1 carrier shape: no input or one named string. Complete
/// compilation, input names/types/bounds and scalar results are checked before
/// a transport, JavaScript registration, or execution session is contacted.
pub fn prepare_task(
    source: &str,
    arguments: Vec<(String, String)>,
) -> Result<PreparedTask, String> {
    prepare_inputs(source, arguments, false, None)
}

/// Explicit multi-input entry. Each string is at most 4096 UTF-8 bytes and
/// the complete map at most 16 KiB; input data never becomes source code.
pub fn prepare_named_task(
    source: &str,
    arguments: Vec<(String, String)>,
) -> Result<PreparedTask, String> {
    prepare_inputs(source, arguments, true, None)
}

pub(crate) fn prepare_inputs(
    source: &str,
    arguments: Vec<(String, String)>,
    named_inputs: bool,
    syntax: Option<&mut SyntaxCapture>,
) -> Result<PreparedTask, String> {
    let max_inputs = if named_inputs { MAX_NAMED_ARGUMENTS } else { 1 };
    validate_inputs(source, &arguments, max_inputs)?;
    // The existing compiler uses only catalog/type metadata. An empty backend
    // supplies no native objects and refuses every operation if this changes.
    let program = host::with_host(&DeclarationsOnly, |host, _| {
        host.compile_task_with_syntax(source, "main", syntax)
    })
    .map_err(|error| error.to_string())??;
    if !matches!(program.result_type, PureType::Scalar(_)) {
        return Err("task result must be scalar; native identities cannot leave the worker".into());
    }
    if program.entry_parameters.len() > max_inputs
        || program.entry_parameters.iter().any(|parameter| {
            !input_name(&parameter.name)
                || parameter.domain != leselang_vm::native::core::ScalarType::String
        })
    {
        return Err(if max_inputs == 1 {
            "task entry requires zero or one named string parameter"
        } else {
            "task entry requires at most eight named string parameters"
        }
        .into());
    }
    let arguments = bind_entry_arguments(
        &program.entry_parameters,
        arguments
            .into_iter()
            .map(|(name, value)| (name, ScalarValue::String(value)))
            .collect(),
        host::STACK.effects.pure.max_bindings,
    )
    .map_err(|error| error.to_string())?;
    Ok(PreparedTask { program, arguments })
}

pub(crate) fn validate_inputs(
    source: &str,
    arguments: &[(String, String)],
    max_inputs: usize,
) -> Result<(), String> {
    if source.len() > MAX_SOURCE_BYTES || source.contains('\0') {
        return Err("task source exceeds 16 KiB or contains NUL".into());
    }
    if arguments.len() > max_inputs
        || arguments.iter().any(|(name, value)| {
            !input_name(name) || value.len() > MAX_ARGUMENT_BYTES || value.contains('\0')
        })
        || arguments
            .iter()
            .map(|(_, value)| value.len())
            .sum::<usize>()
            > MAX_TOTAL_ARGUMENT_BYTES
    {
        return Err(if max_inputs == 1 {
            "task arguments require zero or one bounded named string"
        } else {
            "task arguments require at most eight bounded named strings totaling at most 16 KiB"
        }
        .into());
    }
    Ok(())
}

/// Run an admitted task for an independent JavaScript application through the
/// same VM and registered-object gateway. The fixed report identity is chosen
/// by this Rust entry, never by a provider or an untrusted wire field.
pub fn run_prepared_registered_task(
    transport: &mut dyn Transport,
    scope: Scope,
    task: PreparedTask,
) -> Result<Value, String> {
    run_prepared_registered_task_detailed(transport, scope, task).map_err(|error| error.to_string())
}

/// Optional typed failure path through the same driver and successful report.
/// The legacy entry projects only the original error text.
pub fn run_prepared_registered_task_detailed(
    transport: &mut dyn Transport,
    scope: Scope,
    task: PreparedTask,
) -> Result<Value, ExecutionFailure> {
    run_registered_task(transport, scope, task, None, None)
}

pub(crate) fn run_registered_task(
    transport: &mut dyn Transport,
    scope: Scope,
    task: PreparedTask,
    profile: Option<&PhaseTimings>,
    log: Option<&crate::logging::SessionLog<'_>>,
) -> Result<Value, ExecutionFailure> {
    let gui = gateway::RemoteGui::registered(transport, scope).map_err(ExecutionFailure::from)?;
    let before = gui.public_snapshots();
    let (value, effects, fuel_remaining) = host::with_host(&gui, |host, scope| {
        let run = || drive(host, scope, &task.program, task.arguments, log);
        match profile {
            Some(profile) => profile.measure_vm(run),
            None => run(),
        }
    })
    .map_err(ExecutionFailure::from)??;
    let result = typed_result(value)?;
    let after = gui.verify_snapshots().map_err(ExecutionFailure::from)?;
    Ok(json!({
        "schema_version":1, "kind":"javascript_task_run", "profile":"javascript.registered",
        "result":result, "effects":effects, "fuel_remaining":fuel_remaining,
        "objects_before":before, "objects_after":after,
    }))
}

fn typed_result(value: ScalarValue) -> Result<Value, String> {
    if !value.is_bounded() {
        return Err("task result exceeds scalar bounds".into());
    }
    let kind = value.scalar_type();
    let value = match value {
        ScalarValue::Integer(value) => json!(value),
        ScalarValue::Boolean(value) => json!(value),
        ScalarValue::String(value) => json!(value),
        ScalarValue::None => Value::Null,
        ScalarValue::OptionalString(value) => json!(value),
        ScalarValue::StringList(value) => json!(value),
    };
    Ok(json!({"type":kind,"value":value}))
}

struct DeclarationsOnly;
impl gateway::Backend for DeclarationsOnly {
    fn object_count(&self) -> usize {
        0
    }
    fn is_open(&self) -> Result<bool, Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
    fn list(&self) -> Result<Vec<String>, Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
    fn find(&self, _: &str) -> Result<usize, Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
    fn snapshot(&self, _: usize) -> Result<gateway::WidgetSnapshot, Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
    fn observe(&self, _: usize) -> Result<(), Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
    fn click(&self, _: usize, _: usize) -> Result<(), Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
    fn set_text(&self, _: usize, _: usize, _: &str) -> Result<(), Error> {
        Err(Error::Native("declarations have no execution backend"))
    }
}
