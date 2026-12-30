#![forbid(unsafe_code)]

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};

mod formatter;
pub use formatter::format_source;

pub const MAX_SOURCE_BYTES: usize = 256 * 1024;
pub const MAX_CALL_DEPTH: usize = 16;
pub const MAX_FUNCTIONS: usize = 32;
pub const MAX_FUNCTION_PARAMETERS: usize = 8;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenKind {
    Fn,
    Ident,
    String,
    Integer,
    Boolean,
    None,
    LeftParen,
    RightParen,
    Dot,
    Colon,
    Comma,
    Equal,
    Whitespace,
    Comment,
    Unknown,
    Eof,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Token {
    pub kind: TokenKind,
    pub span: Span,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Diagnostic {
    pub code: String,
    pub message: String,
    pub span: Span,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct SyntaxTree {
    source: String,
    pub tokens: Vec<Token>,
    pub function: Option<Function>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub helpers: Vec<Function>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Function {
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parameters: Vec<Parameter>,
    pub body: Expression,
    pub span: Span,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Parameter {
    pub name: String,
    pub type_name: String,
    pub span: Span,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Expression {
    Call {
        callee: String,
        arguments: Vec<NamedArgument>,
        span: Span,
    },
    String {
        value: String,
        span: Span,
    },
    Integer {
        value: u64,
        span: Span,
    },
    Boolean {
        value: bool,
        span: Span,
    },
    Reference {
        name: String,
        span: Span,
    },
    None {
        span: Span,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct NamedArgument {
    pub name: String,
    pub value: Expression,
    pub span: Span,
}

impl SyntaxTree {
    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn token_text(&self, token: &Token) -> Option<&str> {
        self.source.get(token.span.start..token.span.end)
    }

    pub fn reconstruct(&self) -> Option<String> {
        self.tokens
            .iter()
            .filter(|token| token.kind != TokenKind::Eof)
            .map(|token| self.token_text(token))
            .collect::<Option<String>>()
    }
}

#[derive(Deserialize)]
struct SyntaxTreeWire {
    source: String,
    tokens: Vec<Token>,
    function: Option<Function>,
    #[serde(default)]
    helpers: Vec<Function>,
    diagnostics: Vec<Diagnostic>,
}

impl<'de> Deserialize<'de> for SyntaxTree {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let wire = SyntaxTreeWire::deserialize(deserializer)?;
        let tree = Self {
            source: wire.source,
            tokens: wire.tokens,
            function: wire.function,
            helpers: wire.helpers,
            diagnostics: wire.diagnostics,
        };
        tree.validate_serialized_shape().map_err(D::Error::custom)?;
        Ok(tree)
    }
}

impl SyntaxTree {
    fn validate_serialized_shape(&self) -> Result<(), &'static str> {
        if self.source.len() > MAX_SOURCE_BYTES {
            let rejected_shape = self.function.is_none()
                && self.helpers.is_empty()
                && self.tokens.as_slice()
                    == [Token {
                        kind: TokenKind::Eof,
                        span: Span { start: 0, end: 0 },
                    }]
                && self.diagnostics.len() == 1
                && self.diagnostics[0].code == "LSE0001"
                && self.diagnostics[0].span
                    == (Span {
                        start: 0,
                        end: self.source.len(),
                    });
            return rejected_shape
                .then_some(())
                .ok_or("invalid oversized syntax tree rejection shape");
        }
        if self.tokens.is_empty() {
            return Err("invalid syntax tree token count");
        }
        let mut cursor = 0;
        for (index, token) in self.tokens.iter().enumerate() {
            validate_span(&self.source, token.span)?;
            if token.kind == TokenKind::Eof {
                if index + 1 != self.tokens.len()
                    || token.span.start != self.source.len()
                    || token.span.end != self.source.len()
                {
                    return Err("invalid syntax tree EOF token");
                }
            } else {
                if token.span.start != cursor || token.span.end <= token.span.start {
                    return Err("syntax tree tokens do not losslessly cover source");
                }
                cursor = token.span.end;
            }
        }
        if cursor != self.source.len()
            || self
                .tokens
                .last()
                .is_none_or(|token| token.kind != TokenKind::Eof)
        {
            return Err("syntax tree token stream is incomplete");
        }
        for diagnostic in &self.diagnostics {
            validate_span(&self.source, diagnostic.span)?;
        }
        if self.helpers.len() >= MAX_FUNCTIONS
            || (self.function.is_none() && !self.helpers.is_empty())
        {
            return Err("invalid syntax tree function count");
        }
        for function in self.function.iter().chain(&self.helpers) {
            validate_span(&self.source, function.span)?;
            if function.parameters.len() > MAX_FUNCTION_PARAMETERS {
                return Err("syntax tree parameter count exceeds limit");
            }
            for parameter in &function.parameters {
                validate_span(&self.source, parameter.span)?;
            }
            validate_expression_spans(&self.source, &function.body, 0)?;
        }
        Ok(())
    }
}

fn validate_span(source: &str, span: Span) -> Result<(), &'static str> {
    if span.start > span.end
        || span.end > source.len()
        || !source.is_char_boundary(span.start)
        || !source.is_char_boundary(span.end)
    {
        return Err("syntax tree span is outside UTF-8 source boundaries");
    }
    Ok(())
}

fn validate_expression_spans(
    source: &str,
    expression: &Expression,
    depth: usize,
) -> Result<(), &'static str> {
    validate_span(source, expression_span(expression))?;
    if let Expression::Call { arguments, .. } = expression {
        if depth >= MAX_CALL_DEPTH {
            return Err("syntax tree expression depth exceeds limit");
        }
        for argument in arguments {
            validate_span(source, argument.span)?;
            validate_expression_spans(source, &argument.value, depth + 1)?;
        }
    }
    Ok(())
}

pub fn format(tree: &SyntaxTree) -> Result<String, Vec<Diagnostic>> {
    if !tree.diagnostics.is_empty() {
        return Err(tree.diagnostics.clone());
    }
    let Some(function) = &tree.function else {
        return Err(vec![Diagnostic {
            code: "LSE2001".to_string(),
            message: "cannot format a syntax tree without a function".to_string(),
            span: Span { start: 0, end: 0 },
        }]);
    };
    if tree.helpers.len() >= MAX_FUNCTIONS {
        return Err(vec![Diagnostic {
            code: "LSE1201".into(),
            message: "function count exceeds limit".into(),
            span: function.span,
        }]);
    }
    let mut output = String::new();
    let mut declarations = std::iter::once(function)
        .chain(&tree.helpers)
        .collect::<Vec<_>>();
    declarations.sort_by_key(|declaration| declaration.span.start);
    for (index, declaration) in declarations.into_iter().enumerate() {
        if declaration.parameters.len() > MAX_FUNCTION_PARAMETERS {
            return Err(vec![Diagnostic {
                code: "LSE1202".into(),
                message: "function parameter count exceeds limit".into(),
                span: declaration.span,
            }]);
        }
        if index > 0 {
            output.push('\n');
        }
        output.push_str("fn ");
        output.push_str(&declaration.name);
        output.push('(');
        for (position, parameter) in declaration.parameters.iter().enumerate() {
            if position > 0 {
                output.push_str(", ");
            }
            output.push_str(&parameter.name);
            output.push_str(": ");
            output.push_str(&parameter.type_name);
        }
        output.push_str(") = ");
        format_expression(&declaration.body, 0, &mut output);
        output.push('\n');
    }
    if output.len() > MAX_SOURCE_BYTES {
        return Err(vec![Diagnostic {
            code: "LSE2002".to_string(),
            message: format!("formatted source exceeds {MAX_SOURCE_BYTES} bytes"),
            span: function.span,
        }]);
    }
    Ok(output)
}

fn format_expression(expression: &Expression, indent: usize, output: &mut String) {
    match expression {
        Expression::Call {
            callee, arguments, ..
        } if arguments.is_empty() => {
            output.push_str(callee);
            output.push_str("()");
        }
        Expression::Call {
            callee, arguments, ..
        } if expression_is_inline(expression) => {
            output.push_str(callee);
            output.push('(');
            let argument = &arguments[0];
            output.push_str(&argument.name);
            output.push_str(": ");
            format_expression(&argument.value, indent, output);
            output.push(')');
        }
        Expression::Call {
            callee, arguments, ..
        } => {
            output.push_str(callee);
            output.push_str("(\n");
            let child_indent = indent + 2;
            for argument in arguments {
                output.push_str(&" ".repeat(child_indent));
                output.push_str(&argument.name);
                output.push_str(": ");
                format_expression(&argument.value, child_indent, output);
                output.push_str(",\n");
            }
            output.push_str(&" ".repeat(indent));
            output.push(')');
        }
        Expression::String { value, .. } => format_string(value, output),
        Expression::Integer { value, .. } => output.push_str(&value.to_string()),
        Expression::Boolean { value, .. } => output.push_str(if *value { "true" } else { "false" }),
        Expression::Reference { name, .. } => output.push_str(name),
        Expression::None { .. } => output.push_str("none"),
    }
}

fn expression_is_inline(expression: &Expression) -> bool {
    match expression {
        Expression::Call { arguments, .. } => {
            arguments.len() <= 1
                && arguments
                    .first()
                    .is_none_or(|argument| expression_is_inline(&argument.value))
        }
        Expression::String { .. }
        | Expression::Integer { .. }
        | Expression::Boolean { .. }
        | Expression::Reference { .. }
        | Expression::None { .. } => true,
    }
}

fn format_string(value: &str, output: &mut String) {
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character => output.push(character),
        }
    }
    output.push('"');
}

pub fn parse(source: &str) -> SyntaxTree {
    if source.len() > MAX_SOURCE_BYTES {
        return SyntaxTree {
            source: source.to_string(),
            tokens: vec![Token {
                kind: TokenKind::Eof,
                span: Span { start: 0, end: 0 },
            }],
            function: None,
            helpers: Vec::new(),
            diagnostics: vec![Diagnostic {
                code: "LSE0001".to_string(),
                message: format!("source exceeds {MAX_SOURCE_BYTES} bytes"),
                span: Span {
                    start: 0,
                    end: source.len(),
                },
            }],
        };
    }

    let (tokens, mut diagnostics, unterminated_string) = lex(source);
    let mut parser = Parser::new(source, &tokens, unterminated_string);
    let mut function = parser.parse_function();
    let mut helpers = Vec::new();
    if function.is_some() {
        while parser.peek().kind == TokenKind::Fn {
            if helpers.len() + 1 >= MAX_FUNCTIONS {
                let span = parser.peek().span;
                parser.error("LSE1201", "function count exceeds limit", span);
                break;
            }
            let Some(helper) = parser.parse_function() else {
                break;
            };
            helpers.push(helper);
        }
        if parser.peek().kind != TokenKind::Eof && parser.diagnostics.is_empty() {
            let span = parser.peek().span;
            parser.error("LSE1006", "unexpected token after function body", span);
        }
    }
    if function
        .as_ref()
        .is_some_and(|function| function.name != "main")
        && let Some(index) = helpers.iter().position(|function| function.name == "main")
    {
        let main = helpers.remove(index);
        if let Some(first) = function.replace(main) {
            helpers.push(first);
            helpers.sort_by_key(|function| function.span.start);
        }
    }
    diagnostics.extend(parser.diagnostics);
    SyntaxTree {
        source: source.to_string(),
        tokens,
        function,
        helpers,
        diagnostics,
    }
}

fn lex(source: &str) -> (Vec<Token>, Vec<Diagnostic>, Option<usize>) {
    let bytes = source.as_bytes();
    let mut tokens = Vec::new();
    let mut diagnostics = Vec::new();
    let mut unterminated_string = None;
    let mut cursor = 0;
    while cursor < bytes.len() {
        let start = cursor;
        let kind = match bytes[cursor] {
            byte if byte.is_ascii_digit() => {
                cursor += 1;
                while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                    cursor += 1;
                }
                TokenKind::Integer
            }
            byte if byte.is_ascii_whitespace() => {
                cursor += 1;
                while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
                TokenKind::Whitespace
            }
            b'/' if bytes.get(cursor + 1) == Some(&b'/') => {
                cursor += 2;
                while cursor < bytes.len() && bytes[cursor] != b'\n' {
                    cursor += 1;
                }
                TokenKind::Comment
            }
            b'"' => {
                cursor += 1;
                let mut terminated = false;
                while cursor < bytes.len() {
                    match bytes[cursor] {
                        b'\\' if cursor + 1 < bytes.len() => {
                            cursor += 1;
                            cursor += char_len_at(source, cursor);
                        }
                        b'"' => {
                            cursor += 1;
                            terminated = true;
                            break;
                        }
                        _ => cursor += char_len_at(source, cursor),
                    }
                }
                if !terminated {
                    unterminated_string = Some(start);
                    diagnostics.push(Diagnostic {
                        code: "LSE0003".to_string(),
                        message: "unterminated string literal".to_string(),
                        span: Span { start, end: cursor },
                    });
                }
                TokenKind::String
            }
            byte if byte.is_ascii_alphabetic() || byte == b'_' => {
                cursor += 1;
                while cursor < bytes.len()
                    && (bytes[cursor].is_ascii_alphanumeric() || bytes[cursor] == b'_')
                {
                    cursor += 1;
                }
                match &source[start..cursor] {
                    "fn" => TokenKind::Fn,
                    "none" => TokenKind::None,
                    "true" | "false" => TokenKind::Boolean,
                    _ => TokenKind::Ident,
                }
            }
            b'(' => single(&mut cursor, TokenKind::LeftParen),
            b')' => single(&mut cursor, TokenKind::RightParen),
            b'.' => single(&mut cursor, TokenKind::Dot),
            b':' => single(&mut cursor, TokenKind::Colon),
            b',' => single(&mut cursor, TokenKind::Comma),
            b'=' => single(&mut cursor, TokenKind::Equal),
            _ => {
                cursor += char_len_at(source, cursor);
                diagnostics.push(Diagnostic {
                    code: "LSE0002".to_string(),
                    message: "unknown token".to_string(),
                    span: Span { start, end: cursor },
                });
                TokenKind::Unknown
            }
        };
        tokens.push(Token {
            kind,
            span: Span { start, end: cursor },
        });
    }
    tokens.push(Token {
        kind: TokenKind::Eof,
        span: Span {
            start: source.len(),
            end: source.len(),
        },
    });
    (tokens, diagnostics, unterminated_string)
}

fn single(cursor: &mut usize, kind: TokenKind) -> TokenKind {
    *cursor += 1;
    kind
}

fn char_len_at(source: &str, cursor: usize) -> usize {
    source[cursor..].chars().next().map_or(1, char::len_utf8)
}

struct Parser<'a> {
    source: &'a str,
    tokens: &'a [Token],
    unterminated_string: Option<usize>,
    cursor: usize,
    diagnostics: Vec<Diagnostic>,
}

impl<'a> Parser<'a> {
    fn new(source: &'a str, tokens: &'a [Token], unterminated_string: Option<usize>) -> Self {
        Self {
            source,
            tokens,
            unterminated_string,
            cursor: 0,
            diagnostics: Vec::new(),
        }
    }

    fn parse_function(&mut self) -> Option<Function> {
        let start = self
            .expect(TokenKind::Fn, "LSE1001", "expected 'fn'")?
            .span
            .start;
        let name = self.expect_ident("LSE1002", "expected function name")?;
        self.expect(TokenKind::LeftParen, "LSE1003", "expected '('")?;
        let mut parameters = Vec::new();
        while self.peek().kind != TokenKind::RightParen && self.peek().kind != TokenKind::Eof {
            if parameters.len() >= MAX_FUNCTION_PARAMETERS {
                let span = self.peek().span;
                self.error("LSE1202", "function parameter count exceeds limit", span);
                return None;
            }
            let (name, name_span) =
                self.expect_ident("LSE1004", "expected parameter name or ')'")?;
            self.expect(
                TokenKind::Colon,
                "LSE1203",
                "expected ':' after parameter name",
            )?;
            let (type_name, type_span) = if self.peek().kind == TokenKind::None {
                let token = self.peek().clone();
                self.bump();
                ("none".to_string(), token.span)
            } else {
                self.expect_ident("LSE1204", "expected parameter type")?
            };
            parameters.push(Parameter {
                name,
                type_name,
                span: Span {
                    start: name_span.start,
                    end: type_span.end,
                },
            });
            if self.peek().kind != TokenKind::Comma {
                break;
            }
            self.bump();
        }
        self.expect_list_end("LSE1004", "expected ',' before the next parameter")?;
        self.expect(TokenKind::Equal, "LSE1005", "expected '='")?;
        let body = self.parse_value(0)?;
        let end = expression_span(&body).end;
        Some(Function {
            name: name.0,
            parameters,
            body,
            span: Span { start, end },
        })
    }

    fn parse_call(&mut self, depth: usize) -> Option<Expression> {
        const NAMED_ARGUMENT: &str = "expected a named argument of the form 'name: value'";

        if depth >= MAX_CALL_DEPTH {
            let span = self.peek().span;
            self.error("LSE1110", "call nesting exceeds parser limit", span);
            return None;
        }
        let first = self.expect_ident("LSE1101", "expected function or effect namespace")?;
        let mut callee = first.0;
        while self.peek().kind == TokenKind::Dot {
            self.bump();
            let segment = self.expect_ident("LSE1103", "expected effect operation")?;
            callee.push('.');
            callee.push_str(&segment.0);
        }
        self.expect(TokenKind::LeftParen, "LSE1104", "expected '('")?;
        let mut arguments = Vec::new();
        loop {
            let expected = match self.peek().kind {
                TokenKind::RightParen | TokenKind::Eof => break,
                TokenKind::String | TokenKind::Integer | TokenKind::None => NAMED_ARGUMENT,
                _ => "expected argument name",
            };
            let (name, name_span) = self.expect_ident("LSE1105", expected)?;
            let separator = self.peek();
            if separator.kind != TokenKind::Colon {
                let message = match separator.kind {
                    TokenKind::Comma
                    | TokenKind::RightParen
                    | TokenKind::LeftParen
                    | TokenKind::Dot => NAMED_ARGUMENT,
                    _ => "expected ':'",
                };
                let span = separator.span;
                self.error("LSE1106", message, span);
                return None;
            }
            self.bump();
            let value = self.parse_value(depth + 1)?;
            let span = Span {
                start: name_span.start,
                end: expression_span(&value).end,
            };
            arguments.push(NamedArgument { name, value, span });
            if self.peek().kind != TokenKind::Comma {
                break;
            }
            self.bump();
        }
        let close = self.expect_list_end("LSE1107", "expected ',' before the next argument")?;
        Some(Expression::Call {
            callee,
            arguments,
            span: Span {
                start: first.1.start,
                end: close.span.end,
            },
        })
    }

    fn parse_value(&mut self, call_depth: usize) -> Option<Expression> {
        let token = self.peek().clone();
        match token.kind {
            TokenKind::Boolean => {
                self.bump();
                Some(Expression::Boolean {
                    value: &self.source[token.span.start..token.span.end] == "true",
                    span: token.span,
                })
            }
            TokenKind::Integer => {
                self.bump();
                let text = &self.source[token.span.start..token.span.end];
                match text.parse::<u64>() {
                    Ok(value) if text == value.to_string() => Some(Expression::Integer {
                        value,
                        span: token.span,
                    }),
                    _ => {
                        self.error(
                            "LSE1111",
                            "expected a canonical unsigned 64-bit integer",
                            token.span,
                        );
                        None
                    }
                }
            }
            TokenKind::String => {
                self.bump();
                // The lexer already reported this token. A final escaped quote
                // belongs to the text and cannot serve as a closing delimiter.
                if self.unterminated_string == Some(token.span.start) {
                    return None;
                }
                match decode_string(self.source, token.span) {
                    Ok(value) => Some(Expression::String {
                        value,
                        span: token.span,
                    }),
                    Err((message, span)) => {
                        self.error("LSE1108", message, span);
                        None
                    }
                }
            }
            TokenKind::None => {
                self.bump();
                Some(Expression::None { span: token.span })
            }
            TokenKind::Ident => {
                if matches!(
                    self.next_kind(),
                    Some(TokenKind::LeftParen | TokenKind::Dot)
                ) {
                    self.parse_call(call_depth)
                } else {
                    self.bump();
                    Some(Expression::Reference {
                        name: self.source[token.span.start..token.span.end].to_string(),
                        span: token.span,
                    })
                }
            }
            _ => {
                self.error(
                    "LSE1109",
                    "expected a literal, local reference, or named call",
                    token.span,
                );
                None
            }
        }
    }

    fn next_kind(&self) -> Option<TokenKind> {
        self.tokens[self.cursor + 1..]
            .iter()
            .find(|token| !matches!(token.kind, TokenKind::Whitespace | TokenKind::Comment))
            .map(|token| token.kind)
    }

    fn expect_list_end(&mut self, code: &str, missing_comma: &str) -> Option<Token> {
        let message = if matches!(self.peek().kind, TokenKind::Ident | TokenKind::Boolean)
            && self.next_kind() == Some(TokenKind::Colon)
        {
            missing_comma
        } else {
            "expected ')'"
        };
        self.expect(TokenKind::RightParen, code, message)
    }

    fn expect_ident(&mut self, code: &str, message: &str) -> Option<(String, Span)> {
        // Boolean values do not reserve existing function or named-step labels.
        let token = if self.peek().kind == TokenKind::Boolean {
            let token = self.peek().clone();
            self.bump();
            token
        } else {
            self.expect(TokenKind::Ident, code, message)?
        };
        Some((
            self.source[token.span.start..token.span.end].to_string(),
            token.span,
        ))
    }

    fn expect(&mut self, kind: TokenKind, code: &str, message: &str) -> Option<Token> {
        let token = self.peek().clone();
        if token.kind == kind {
            self.bump();
            Some(token)
        } else {
            self.error(code, message, token.span);
            None
        }
    }

    fn peek(&mut self) -> &Token {
        while matches!(
            self.tokens[self.cursor].kind,
            TokenKind::Whitespace | TokenKind::Comment
        ) {
            self.cursor += 1;
        }
        &self.tokens[self.cursor]
    }

    fn bump(&mut self) {
        self.cursor += 1;
    }

    fn error(&mut self, code: &str, message: impl Into<String>, span: Span) {
        self.diagnostics.push(Diagnostic {
            code: code.to_string(),
            message: message.into(),
            span,
        });
    }
}

fn expression_span(expression: &Expression) -> Span {
    match expression {
        Expression::Call { span, .. }
        | Expression::String { span, .. }
        | Expression::Integer { span, .. }
        | Expression::Boolean { span, .. }
        | Expression::Reference { span, .. }
        | Expression::None { span } => *span,
    }
}

fn decode_string(source: &str, span: Span) -> Result<String, (&'static str, Span)> {
    let literal = &source[span.start..span.end];
    if literal.len() < 2 || !literal.starts_with('"') || !literal.ends_with('"') {
        return Err(("unterminated string literal", span));
    }
    let body = &literal[1..literal.len() - 1];
    if !body.as_bytes().contains(&b'\\') {
        return Ok(body.to_string());
    }
    let mut output = String::with_capacity(body.len());
    let mut chars = body.char_indices();
    while let Some((index, character)) = chars.next() {
        if character != '\\' {
            output.push(character);
            continue;
        }
        let (_, escaped) = chars.next().ok_or(("incomplete string escape", span))?;
        output.push(match escaped {
            '"' => '"',
            '\\' => '\\',
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            _ => {
                // The offsets refer to the raw body, before earlier escapes shrink.
                let start = span.start + 1 + index;
                let end = start + 1 + escaped.len_utf8();
                return Err(("unsupported string escape", Span { start, end }));
            }
        });
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parser_retains_trivia_and_reconstructs_source() {
        let source = "// fleet\nfn main() = runtime.list(environment: \"prod\", role: none)\n";
        let tree = parse(source);
        assert!(tree.diagnostics.is_empty(), "{:?}", tree.diagnostics);
        assert_eq!(tree.reconstruct().as_deref(), Some(source));
        assert!(
            tree.tokens
                .iter()
                .any(|token| token.kind == TokenKind::Comment)
        );
        assert_eq!(tree.function.unwrap().name, "main");
    }

    #[test]
    fn parser_decodes_strings_and_named_arguments() {
        let tree = parse("fn main() = runtime.list(environment: \"pro\\nd\", cluster: none)");
        let Expression::Call { arguments, .. } = tree.function.unwrap().body else {
            panic!("expected call");
        };
        assert_eq!(arguments.len(), 2);
        assert_eq!(arguments[0].name, "environment");
        assert!(matches!(
            &arguments[0].value,
            Expression::String { value, .. } if value == "pro\nd"
        ));
    }

    #[test]
    fn parser_retains_declared_all_branch_order() {
        let source = "fn main() = all(inventory: runtime.list(role: \"edge\"), refresh: runtime.refresh(runtime_id: \"runtime-a\"))";
        let tree = parse(source);
        assert!(tree.diagnostics.is_empty(), "{:?}", tree.diagnostics);
        assert_eq!(tree.reconstruct().as_deref(), Some(source));
        let Expression::Call {
            callee, arguments, ..
        } = tree.function.unwrap().body
        else {
            panic!("expected all call");
        };
        assert_eq!(callee, "all");
        assert_eq!(
            arguments
                .iter()
                .map(|argument| argument.name.as_str())
                .collect::<Vec<_>>(),
            ["inventory", "refresh"]
        );
        assert!(matches!(
            arguments[0].value,
            Expression::Call { ref callee, .. } if callee == "runtime.list"
        ));
    }

    #[test]
    fn parser_rejects_excessive_nested_calls_before_stack_growth() {
        let mut expression = "runtime.list()".to_string();
        for _ in 0..MAX_CALL_DEPTH {
            expression = format!("all(left: {expression}, right: runtime.list())");
        }
        let tree = parse(&format!("fn main() = {expression}"));
        assert!(tree.diagnostics.iter().any(|item| item.code == "LSE1110"));
    }

    #[test]
    fn malformed_source_reports_stable_spanned_diagnostics() {
        let tree = parse("fn main( = runtime.list(environment: @)");
        assert!(tree.function.is_none());
        assert!(tree.diagnostics.iter().any(|item| item.code == "LSE0002"));
        assert!(tree.diagnostics.iter().any(|item| item.code == "LSE1004"));
        assert!(
            tree.diagnostics
                .iter()
                .all(|item| item.span.end <= tree.source().len())
        );
    }

    #[test]
    fn missing_parameter_type_leaves_the_type_domain_to_the_host() {
        let source = "fn input_ready(observed: ) = observed";
        let tree = parse(source);
        let [error] = tree.diagnostics.as_slice() else {
            panic!("{:?}", tree.diagnostics);
        };
        assert_eq!(error.code, "LSE1204");
        assert_eq!(&source[error.span.start..error.span.end], ")");
        assert_eq!(error.message, "expected parameter type");
        for name in ["integer", "none", "object", "snapshot"] {
            let typed = parse(&source.replace(": )", &format!(": {name})")));
            assert!(typed.diagnostics.is_empty());
            assert_eq!(typed.function.unwrap().parameters[0].type_name, name);
        }
    }

    #[test]
    fn bare_arguments_explain_the_named_form_at_the_existing_delimiter() {
        for (source, delimiter) in [
            ("fn main() = to_string(answer)", ")"),
            ("fn main() = add(answer, right: 1)", ","),
            ("fn main() = f(first: 1, true // 值\r\n )", ")"),
        ] {
            let tree = parse(source);
            let [error] = tree.diagnostics.as_slice() else {
                panic!("{:?}", tree.diagnostics)
            };
            assert_eq!(error.code, "LSE1106");
            assert_eq!(&source[error.span.start..error.span.end], delimiter);
            assert!(error.message.contains("name: value"), "{error:?}");
        }
        for source in ["fn main() = f(label 42)", "fn main() = f(label"] {
            let error = &parse(source).diagnostics[0];
            assert_eq!(error.code, "LSE1106");
            assert_eq!(error.message, "expected ':'");
        }
        assert!(parse("fn main() = f(true: false)").diagnostics.is_empty());
    }

    #[test]
    fn literal_arguments_keep_their_token_without_relabeling_a_stray_comma() {
        for literal in [r#""草稿""#, "19", "none"] {
            let source = format!("fn main() = f(first: true, // 值\r\n {literal})");
            let tree = parse(&source);
            let [error] = tree.diagnostics.as_slice() else {
                panic!("{:?}", tree.diagnostics)
            };
            assert_eq!(error.code, "LSE1105");
            assert_eq!(&source[error.span.start..error.span.end], literal);
            assert!(error.message.contains("name: value"), "{error:?}");
        }
        let tree = parse("fn main() = f(first: 1,,)");
        assert_eq!(tree.diagnostics[0].code, "LSE1105");
        assert_eq!(tree.diagnostics[0].message, "expected argument name");
    }

    #[test]
    fn missing_comma_identifies_the_next_named_item_without_changing_its_span() {
        for (source, label, code, kind) in [
            (
                "fn main() = bind(first: std.print(message: \"一\")\n body: none)",
                "body",
                "LSE1107",
                "argument",
            ),
            (
                "fn main(x: integer // 注释\r\n y : integer) = x",
                "y",
                "LSE1004",
                "parameter",
            ),
            (
                "fn main() = run(first: n true // step\n : 2)",
                "true",
                "LSE1107",
                "argument",
            ),
        ] {
            let tree = parse(source);
            let [note] = tree.diagnostics.as_slice() else {
                panic!("{:?}", tree.diagnostics)
            };
            assert_eq!(note.code, code);
            assert_eq!(&source[note.span.start..note.span.end], label);
            assert_eq!(note.message, format!("expected ',' before the next {kind}"));
            let mut corrected = source.to_string();
            corrected.insert(note.span.start, ',');
            assert!(parse(&corrected).diagnostics.is_empty());
        }
        for source in [
            "fn main() = add(left: 1",
            "fn main(x: integer = x",
            "fn main() = f(x: 1 y)",
        ] {
            assert_eq!(parse(source).diagnostics[0].message, "expected ')'");
        }
    }

    #[test]
    fn unterminated_strings_have_one_diagnostic_even_after_an_escaped_quote() {
        for source in [
            r#"fn main() = std.print(message: "他说\"你好\""#,
            r#"fn main() = "draft"#,
            r#"fn main() = ""#,
            r#"fn main() = "text\"#,
            "fn main() = \"first\"\nfn next() = \"second",
        ] {
            let tree = parse(source);
            assert_eq!(tree.reconstruct().as_deref(), Some(source));
            assert_eq!(tree.diagnostics.len(), 1, "{:?}", tree.diagnostics);
            let last_string = tree
                .tokens
                .iter()
                .rfind(|t| t.kind == TokenKind::String)
                .unwrap();
            assert_eq!(tree.diagnostics[0].code, "LSE0003");
            assert_eq!(tree.diagnostics[0].span, last_string.span);
            assert_eq!(last_string.span.end, source.len());
        }
        let closed = parse(r#"fn main() = std.print(message: "他说\"你好\"")"#);
        assert!(closed.diagnostics.is_empty());
        let invalid = parse(r#"fn main() = "draft\q""#);
        assert_eq!(invalid.diagnostics.len(), 1);
        assert_eq!(invalid.diagnostics[0].code, "LSE1108");
    }

    #[test]
    fn invalid_escape_selects_the_first_bad_pair_on_utf8_boundaries() {
        for (prefix, bad) in [
            ("", r"\🙂"),
            ("草稿🦀\r\n今天", r"\q"),
            (r#"汉\\q\t\"换行\n"#, r"\q"),
            (r"\\", r"\é"),
        ] {
            let start = format!("fn main() = runtime.list(environment: \"{prefix}");
            let source = format!("{start}{bad}正文\\z\")");
            let tree = parse(&source);
            assert_eq!(tree.reconstruct().as_deref(), Some(source.as_str()));
            assert!(tree.function.is_none());
            let [note] = tree.diagnostics.as_slice() else {
                panic!("{:?}", tree.diagnostics);
            };
            assert_eq!(note.code, "LSE1108");
            assert_eq!(note.message, "unsupported string escape");
            assert_eq!(&source[note.span.start..note.span.end], bad);
            assert_eq!(note.span.start, start.len());
            let corrected = format!("{start}\\n正文\")");
            assert!(parse(&corrected).diagnostics.is_empty());
        }
    }

    #[test]
    fn oversized_source_is_rejected_before_lexing() {
        let source = "x".repeat(MAX_SOURCE_BYTES + 1);
        let tree = parse(&source);
        assert_eq!(tree.diagnostics[0].code, "LSE0001");
        assert!(tree.function.is_none());
    }

    #[test]
    fn formatter_erases_trivia_into_one_canonical_program() {
        let compact =
            parse("fn main()=runtime.list(environment:\"production\",cluster:none,role:\"edge\")");
        let commented = parse(
            "// inventory\nfn main ( ) = runtime.list( environment: \"production\", // local\n cluster: none, role: \"edge\", )",
        );
        let expected = "fn main() = runtime.list(\n  environment: \"production\",\n  cluster: none,\n  role: \"edge\",\n)\n";
        assert_eq!(format(&compact).unwrap(), expected);
        assert_eq!(format(&commented).unwrap(), expected);
    }

    #[test]
    fn formatter_preserves_branch_order_and_is_idempotent() {
        let tree = parse(
            "fn main() = all(refresh: runtime.refresh(runtime_id: \"runtime-a\"), inventory: runtime.list())",
        );
        let formatted = format(&tree).unwrap();
        assert_eq!(
            formatted,
            "fn main() = all(\n  refresh: runtime.refresh(runtime_id: \"runtime-a\"),\n  inventory: runtime.list(),\n)\n"
        );
        assert_eq!(format(&parse(&formatted)).unwrap(), formatted);
    }

    #[test]
    fn formatter_uses_only_supported_string_escapes() {
        let formatted = format(&parse(
            "fn main() = runtime.list(role: \"line\\n\\\"quoted\\\"\\\\tab\\t\")",
        ))
        .unwrap();
        assert_eq!(
            formatted,
            "fn main() = runtime.list(role: \"line\\n\\\"quoted\\\"\\\\tab\\t\")\n"
        );
        assert!(parse(&formatted).diagnostics.is_empty());
    }

    #[test]
    fn formatter_refuses_invalid_syntax() {
        let tree = parse("fn main() = runtime.list(role: @)");
        let errors = format(&tree).unwrap_err();
        assert!(errors.iter().any(|error| error.code == "LSE0002"));
    }

    #[test]
    fn formatter_rejects_output_expansion_past_source_limit() {
        let source = format!(
            "fn main() = runtime.list(role: \"{}\")",
            "\t".repeat(MAX_SOURCE_BYTES / 2)
        );
        assert!(source.len() <= MAX_SOURCE_BYTES);
        let errors = format(&parse(&source)).unwrap_err();
        assert_eq!(errors[0].code, "LSE2002");
    }

    #[test]
    fn serialized_tree_rejects_invalid_spans_and_mutation_stays_panic_free() {
        let tree = parse("fn main() = runtime.list()");
        let mut encoded = serde_json::to_value(&tree).unwrap();
        encoded["tokens"][0]["span"]["end"] = serde_json::json!(usize::MAX);
        assert!(serde_json::from_value::<SyntaxTree>(encoded).is_err());

        let mut mutated = tree;
        mutated.tokens[0].span.end = usize::MAX;
        assert_eq!(mutated.token_text(&mutated.tokens[0]), None);
        assert_eq!(mutated.reconstruct(), None);
    }
}
