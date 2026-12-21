use super::{
    MappedHost,
    embedding::{
        self, Fuel, Host, HostBuilder, HostFailure, Program, ScalarType, ScalarValue, Session,
    },
    logging::SessionLog,
    schema::{Catalog, Interface, Scalar},
};
use std::{cell::RefCell, fmt};

/// Setup and preflight errors. Once started, the original session errors apply.
#[derive(Debug)]
pub enum TaskError {
    Interface(String),
    Registration(embedding::RegistrationError),
    Compile(Box<embedding::CompileError>),
    UnknownTask,
    InvalidArguments(String),
    Denied,
    Start(embedding::StartError),
}

impl fmt::Display for TaskError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Interface(msg) | Self::InvalidArguments(msg) => f.write_str(msg),
            Self::Registration(err) => err.fmt(f),
            Self::Compile(err) => err.fmt(f),
            Self::UnknownTask => f.write_str("unknown task"),
            Self::Denied => f.write_str("invalid or insufficient task grants"),
            Self::Start(err) => err.fmt(f),
        }
    }
}
impl std::error::Error for TaskError {}

fn scalar(ty: Scalar) -> ScalarType {
    match ty {
        Scalar::String => ScalarType::String,
        Scalar::Integer => ScalarType::Integer,
        Scalar::Boolean => ScalarType::Boolean,
        Scalar::None => ScalarType::None,
        Scalar::OptionalString => ScalarType::OptionalString,
        Scalar::StringList => ScalarType::StringList,
    }
}

/// One application's immutable operation registry and compiled task programs.
/// The application owns its state, grants, verification and result delivery.
pub struct TaskHost<'a> {
    host: Host<'a>,
    catalog: Catalog,
    programs: Vec<Program>,
    capabilities: Vec<String>,
}

impl<'a> TaskHost<'a> {
    /// Register only generated operations and compile once, without running callbacks.
    pub fn bind<T: MappedHost>(app: &'a RefCell<T>) -> Result<Self, TaskError> {
        let interface = Interface::from_json(T::INTERFACE_JSON).map_err(TaskError::Interface)?;
        let catalog = interface.catalog().map_err(TaskError::Interface)?;
        let mut builder = HostBuilder::new();
        let mut capabilities = Vec::new();
        for op in &interface.operations {
            if !capabilities.contains(&op.capability) {
                capabilities.push(op.capability.clone());
            }
            let name = op.name.clone();
            let inputs = op
                .parameters
                .iter()
                .map(|(key, ty)| embedding::parameter(key, scalar(*ty)))
                .collect();
            builder
                .register(
                    &op.name,
                    inputs,
                    scalar(op.result),
                    &op.capability,
                    move |args, fuel| {
                        // Same callback budget and scalar bounds as the operations worker.
                        fuel.charge(1)
                            .map_err(|_| HostFailure::Failed("host fuel exhausted".into()))?;
                        let result = app
                            .try_borrow_mut()
                            .map_err(|_| {
                                HostFailure::Failed("application is already borrowed".into())
                            })?
                            .dispatch(&name, args)?;
                        if !result.is_bounded() {
                            return Err(HostFailure::Uncertain("invalid operation result".into()));
                        }
                        Ok(result)
                    },
                )
                .map_err(TaskError::Registration)?;
        }
        let host = builder.build();
        let programs = host.with_compiler(|compiler| {
            catalog
                .tasks
                .iter()
                .map(|task| {
                    let source = interface.source(&task.id).map_err(TaskError::Interface)?;
                    let required: Vec<_> = task.capabilities.iter().map(String::as_str).collect();
                    compiler
                        .compile_task(&source, "main", &required)
                        .map_err(|error| TaskError::Compile(Box::new(error)))
                })
                .collect::<Result<Vec<_>, _>>()
        })?;
        Ok(Self {
            host,
            catalog,
            programs,
            capabilities,
        })
    }

    /// No handlers, receipts or grants are exposed.
    pub fn discover(&self) -> &Catalog {
        &self.catalog
    }

    /// Preflight the entire task before its first Effect. The application supplies
    /// current grants and can update them via [Session::set_grants] at each boundary.
    pub fn start<'h>(
        &'h self,
        task_id: &str,
        arguments: &[(&str, &str)],
        grants: &[&str],
        fuel: Fuel,
    ) -> Result<Session<'h, 'h, 'a>, TaskError> {
        self.start_task(task_id, arguments, grants, fuel, None)
    }

    /// Like [Self::start], with a VM subscription for this execution only.
    /// An invalid request or insufficient grants produce no session records.
    pub fn start_logged<'h>(
        &'h self,
        task_id: &str,
        arguments: &[(&str, &str)],
        grants: &[&str],
        fuel: Fuel,
        log: SessionLog<'h>,
    ) -> Result<Session<'h, 'h, 'a>, TaskError> {
        self.start_task(task_id, arguments, grants, fuel, Some(log))
    }

    fn start_task<'h>(
        &'h self,
        task_id: &str,
        arguments: &[(&str, &str)],
        grants: &[&str],
        fuel: Fuel,
        log: Option<SessionLog<'h>>,
    ) -> Result<Session<'h, 'h, 'a>, TaskError> {
        let index = self
            .catalog
            .tasks
            .iter()
            .position(|task| task.id == task_id)
            .ok_or(TaskError::UnknownTask)?;
        let task = &self.catalog.tasks[index];
        task.validate_arguments(arguments)
            .map_err(TaskError::InvalidArguments)?;
        if grants.len() > self.capabilities.len()
            || grants.iter().enumerate().any(|(i, cap)| {
                grants[..i].contains(cap) || !self.capabilities.iter().any(|known| known == cap)
            })
            || !task
                .capabilities
                .iter()
                .all(|cap| grants.contains(&cap.as_str()))
        {
            return Err(TaskError::Denied);
        }
        let inputs = arguments
            .iter()
            .map(|&(name, text)| (name.to_owned(), ScalarValue::String(text.to_owned())))
            .collect();
        let program = &self.programs[index];
        match log {
            Some(log) => self
                .host
                .start_with_arguments_logged(program, inputs, grants, fuel, log),
            None => self
                .host
                .start_with_arguments(program, inputs, grants, fuel),
        }
        .map_err(TaskError::Start)
    }
}
