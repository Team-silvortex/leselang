use super::{DiagnosticKind, catalog};
use crate::{
    embedding::{CompileError, Host, ScalarType},
    native::{
        hir::source_call::MAX_SOURCE_CALL_NAME_BYTES,
        syntax::{Expression, MAX_SOURCE_BYTES, NamedArgument, Span, TokenKind, parse},
    },
};

/// Optional source detail for scalar host calls. Spans are half-open UTF-8
/// byte intervals in the supplied program. No literal value is retained.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum OperationCallDiagnostic {
    UnknownOperation {
        operation: String,
        span: Span,
    },
    ArgumentTypeMismatch {
        operation: String,
        parameter: String,
        expected: ScalarType,
        actual: ScalarType,
        span: Span,
    },
}

/// Resolve the failing call against the same frozen host and original source
/// that produced the error. Unknown names cover the callee, including trivia
/// between its segments. Type mismatches cover the literal operand itself.
/// Only a single expected type and a syntactic scalar literal are reported.
pub fn operation_call(
    host: &Host<'_>,
    source: &str,
    error: &CompileError,
) -> Option<OperationCallDiagnostic> {
    let CompileError::Source(error) = error else {
        return None;
    };
    let note = catalog(error, 0);
    let span = note.span?;
    if (note.kind != DiagnosticKind::UnknownOperation && note.mismatched_argument.is_none())
        || source.len() > host.limits.max_source_bytes.min(MAX_SOURCE_BYTES)
        || source.get(span.start..span.end).is_none()
    {
        return None;
    }
    let tree = parse(source);
    if !tree.diagnostics.is_empty() {
        return None;
    }
    let (name, arguments) = tree
        .function
        .iter()
        .chain(&tree.helpers)
        .find_map(|function| call_at(&function.body, span))?;
    if name.len() > MAX_SOURCE_CALL_NAME_BYTES {
        return None;
    }
    let declaration = host.operations.iter().find(|op| op.name.as_ref() == name);
    if note.kind == DiagnosticKind::UnknownOperation {
        if declaration.is_some() {
            return None;
        }
        let end = tree
            .tokens
            .iter()
            .skip_while(|token| token.span.start < span.start)
            .take_while(|token| token.kind != TokenKind::LeftParen)
            .filter(|token| !matches!(token.kind, TokenKind::Whitespace | TokenKind::Comment))
            .last()?
            .span
            .end;
        return Some(OperationCallDiagnostic::UnknownOperation {
            operation: name.to_owned(),
            span: Span {
                start: span.start,
                end,
            },
        });
    }
    let (parameter_index, argument_index) = note.mismatched_argument?;
    let parameter = declaration?.parameters.get(parameter_index)?;
    let argument = arguments.get(argument_index)?;
    if parameter.name != argument.name {
        return None;
    }
    let mut domain = parameter.domain.iter();
    let expected = domain.next()?;
    let (actual, span) = match &argument.value {
        Expression::String { span, .. } => (ScalarType::String, *span),
        Expression::Integer { span, .. } => (ScalarType::Integer, *span),
        Expression::Boolean { span, .. } => (ScalarType::Boolean, *span),
        Expression::None { span } => (ScalarType::None, *span),
        _ => return None,
    };
    if domain.next().is_some() || expected == actual {
        return None;
    }
    Some(OperationCallDiagnostic::ArgumentTypeMismatch {
        operation: name.to_owned(),
        parameter: parameter.name.clone(),
        expected,
        actual,
        span,
    })
}

// Only parser-produced expressions reach this walk (MAX_CALL_DEPTH).
fn call_at(expression: &Expression, target: Span) -> Option<(&str, &[NamedArgument])> {
    let Expression::Call {
        callee,
        arguments,
        span,
    } = expression
    else {
        return None;
    };
    if *span == target {
        return Some((callee, arguments));
    }
    if span.start <= target.start && target.end <= span.end {
        return arguments.iter().find_map(|arg| call_at(&arg.value, target));
    }
    None
}
