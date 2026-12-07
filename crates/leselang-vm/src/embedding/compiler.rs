//! Compile scalar programs against a frozen host catalog.

use super::{Catalog, CompileError, Host, Operation, Program, environment::SourceCompiler};
use crate::native::{
    core::OperationCatalog,
    hir::{
        catalog_program::{compile_catalog_program, compile_catalog_typed_program},
        source_call::SourceCallHost,
    },
    syntax::{SyntaxTree, parse},
};

/// A borrowed compiler provided by [`Host::with_compiler`]. Only the operation
/// catalog is shared. Each compilation owns its diagnostics and admitted program.
pub struct HostCompiler<'scope, 'callback> {
    host: &'scope Host<'callback>,
    catalog: &'scope Catalog<'scope>,
}

enum EntryMode {
    Parameterless,
    Typed,
}

impl Host<'_> {
    /// Share this host's validated operation schemas across multiple compilations.
    /// Each call on the compiler supplies its own source, entry and grants. Programs
    /// returned from the closure are owned and can later run on this host.
    pub fn with_compiler<T>(&self, compile: impl FnOnce(&HostCompiler<'_, '_>) -> T) -> T {
        let parameters: Vec<_> = self
            .operations
            .iter()
            .map(Operation::borrowed_parameters)
            .collect();
        let schemas: Vec<_> = self
            .operations
            .iter()
            .zip(&parameters)
            .enumerate()
            .map(|(slot, (op, params))| op.schema(slot, params))
            .collect();
        let catalog = OperationCatalog::new(1, &schemas, self.limits.catalog)
            .expect("builder validated immutable catalog");
        compile(&HostCompiler {
            host: self,
            catalog: &catalog,
        })
    }

    /// Compile `main` and cold-check all declarations using explicit compile-time grants.
    /// This calls the native parser/compiler without invoking any registered callback.
    /// See [`Self::compile_entry`] to select another parameterless declaration.
    pub fn compile(&self, source: &str, grants: &[&str]) -> Result<Program, CompileError> {
        self.compile_entry(source, "main", grants)
    }

    /// Compile the named, parameterless entry using explicit compile-time grants.
    ///
    /// Every declaration and cold branch is checked, including unused helpers.
    /// The selected entry cannot be called by any declaration; an unselected
    /// `main` is an ordinary helper. Entry selection does not add entry arguments,
    /// invoke registered callbacks or grant permission to a later session.
    ///
    /// The returned program owns its entry name and inferred scalar result type,
    /// so it does not borrow either input string. It remains tied to this host.
    pub fn compile_entry(
        &self,
        source: &str,
        entry: &str,
        grants: &[&str],
    ) -> Result<Program, CompileError> {
        let parsed = self.parse_source(source)?;
        self.with_compiler(|compiler| {
            compiler.lower(&parsed, entry, grants, EntryMode::Parameterless)
        })
    }

    /// Compile a task with required, named scalar entry parameters.
    ///
    /// Unlike [`Self::compile_entry`], this explicitly admits parameterized
    /// entries. All six scalar types are supported without coercion or defaults.
    /// All declarations and cold branches are checked before producing a program;
    /// input values are supplied later through [`Self::start_with_arguments`].
    /// Compilation invokes no registered callback and grants no live authority.
    pub fn compile_task(
        &self,
        source: &str,
        entry: &str,
        grants: &[&str],
    ) -> Result<Program, CompileError> {
        let parsed = self.parse_source(source)?;
        self.with_compiler(|compiler| compiler.lower(&parsed, entry, grants, EntryMode::Typed))
    }

    fn parse_source(&self, source: &str) -> Result<SyntaxTree, CompileError> {
        if source.len() > self.limits.max_source_bytes {
            return Err(CompileError::SourceLimit);
        }
        let parsed = parse(source);
        if parsed.diagnostics.is_empty() {
            Ok(parsed)
        } else {
            Err(CompileError::Syntax(parsed.diagnostics))
        }
    }
}

impl HostCompiler<'_, '_> {
    /// Compile a parameterless `main` with the grants for this call.
    pub fn compile(&self, source: &str, grants: &[&str]) -> Result<Program, CompileError> {
        self.compile_entry(source, "main", grants)
    }

    /// Compile a named parameterless entry. See [`Host::compile_entry`].
    pub fn compile_entry(
        &self,
        source: &str,
        entry: &str,
        grants: &[&str],
    ) -> Result<Program, CompileError> {
        self.lower(
            &self.host.parse_source(source)?,
            entry,
            grants,
            EntryMode::Parameterless,
        )
    }

    /// Compile a task with named scalar inputs. See [`Host::compile_task`].
    pub fn compile_task(
        &self,
        source: &str,
        entry: &str,
        grants: &[&str],
    ) -> Result<Program, CompileError> {
        self.lower(
            &self.host.parse_source(source)?,
            entry,
            grants,
            EntryMode::Typed,
        )
    }

    fn lower(
        &self,
        parsed: &SyntaxTree,
        entry: &str,
        grants: &[&str],
        mode: EntryMode,
    ) -> Result<Program, CompileError> {
        let declarations: Vec<_> = parsed.function.iter().chain(&parsed.helpers).collect();
        let host = SourceCallHost {
            catalog: self.catalog,
            version: 1,
            granted: grants,
        };
        let limits = self.host.limits.compilation;
        let environment = SourceCompiler(self.host);
        let (node, result_type, parameters) = match mode {
            EntryMode::Parameterless => {
                let (node, ty) =
                    compile_catalog_program(&declarations, entry, limits, &host, &environment)
                        .map_err(CompileError::Source)?;
                (node, ty, Vec::new())
            }
            EntryMode::Typed => {
                let task = compile_catalog_typed_program(
                    &declarations,
                    entry,
                    limits,
                    &host,
                    &environment,
                )
                .map_err(CompileError::Source)?;
                (task.node, task.result_type, task.entry_parameters)
            }
        };
        Ok(Program {
            node,
            host: self.host.identity.clone(),
            entry_name: entry.into(),
            result_type: result_type
                .scalar_type()
                .expect("scalar embedding compiler returned a non-scalar result type"),
            parameters,
        })
    }
}
