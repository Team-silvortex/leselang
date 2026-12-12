use super::*;

const BINARY: [BinaryOperator; 23] = [
    BinaryOperator::Add,
    BinaryOperator::Sub,
    BinaryOperator::Mul,
    BinaryOperator::Div,
    BinaryOperator::Rem,
    BinaryOperator::Eq,
    BinaryOperator::Ne,
    BinaryOperator::Lt,
    BinaryOperator::Le,
    BinaryOperator::Gt,
    BinaryOperator::Ge,
    BinaryOperator::And,
    BinaryOperator::Or,
    BinaryOperator::Concat,
    BinaryOperator::ValueOr,
    BinaryOperator::Contains,
    BinaryOperator::StartsWith,
    BinaryOperator::EndsWith,
    BinaryOperator::CharAt,
    BinaryOperator::Split,
    BinaryOperator::Join,
    BinaryOperator::Append,
    BinaryOperator::ItemAt,
];
const UNARY: [UnaryOperator; 7] = [
    UnaryOperator::Not,
    UnaryOperator::Len,
    UnaryOperator::ToString,
    UnaryOperator::ParseInteger,
    UnaryOperator::ParseBoolean,
    UnaryOperator::OptionalString,
    UnaryOperator::HasValue,
];
const INTEGER: &str = "parse_integer(value: text)";
const BOOLEAN: &str = "eq(left: text, right: \"7\")";
const NONE: &str = "choose(when: eq(left: text, right: \"7\"), then: none, otherwise: none)";
const OPTIONAL: &str = "optional_string(value: text)";
const LIST: &str = "strings(item: text)";

fn optional(value: &str) -> ScalarValue {
    ScalarValue::OptionalString(OptionalStringValue(Some(value.into())))
}
fn list(values: &[&str]) -> ScalarValue {
    ScalarValue::StringList(StringListValue(
        values.iter().map(|s| (*s).into()).collect(),
    ))
}

// Expected values are fixed acceptance data, not results from apply_*.
fn signatures() -> Vec<(String, ScalarValue)> {
    use BinaryOperator::*;
    let mut probes = Vec::new();
    for operator in BINARY {
        if matches!(operator, Eq | Ne) {
            for value in [INTEGER, BOOLEAN, "text", NONE, OPTIONAL, LIST] {
                probes.push((
                    format!("{}(left: {value}, right: {value})", operator.name()),
                    ScalarValue::Boolean(operator == Eq),
                ));
            }
            continue;
        }
        if operator == Contains {
            probes.push((
                format!("contains(left: {LIST}, right: text)"),
                ScalarValue::Boolean(true),
            ));
        }
        let (left, right, expected) = match operator {
            Add => (INTEGER, "3", ScalarValue::Integer(10)),
            Sub => (INTEGER, "3", ScalarValue::Integer(4)),
            Mul => (INTEGER, "3", ScalarValue::Integer(21)),
            Div => (INTEGER, "3", ScalarValue::Integer(2)),
            Rem => (INTEGER, "3", ScalarValue::Integer(1)),
            Lt | Le => (INTEGER, "3", ScalarValue::Boolean(false)),
            Gt | Ge => (INTEGER, "3", ScalarValue::Boolean(true)),
            And => (BOOLEAN, "false", ScalarValue::Boolean(false)),
            Or => (BOOLEAN, "false", ScalarValue::Boolean(true)),
            Concat => ("text", "\"!\"", ScalarValue::String("7!".into())),
            ValueOr => (OPTIONAL, "\"fallback\"", ScalarValue::String("7".into())),
            Contains | StartsWith | EndsWith => ("text", "\"7\"", ScalarValue::Boolean(true)),
            CharAt => ("text", "0", optional("7")),
            Split => (
                "concat(left: text, right: \",x\")",
                "\",\"",
                list(&["7", "x"]),
            ),
            Join => (
                "strings(a: text, b: \"x\")",
                "\"/\"",
                ScalarValue::String("7/x".into()),
            ),
            Append => (LIST, "\"x\"", list(&["7", "x"])),
            ItemAt => (LIST, "0", optional("7")),
            Eq | Ne => unreachable!("overloaded signatures handled above"),
        };
        probes.push((
            format!("{}(left: {left}, right: {right})", operator.name()),
            expected,
        ));
    }
    assert_eq!(probes.len(), 34);
    for operator in UNARY {
        let values = match operator {
            UnaryOperator::Not => vec![(BOOLEAN, ScalarValue::Boolean(false))],
            UnaryOperator::Len => vec![
                ("text", ScalarValue::Integer(1)),
                (LIST, ScalarValue::Integer(1)),
            ],
            UnaryOperator::ToString => vec![
                (INTEGER, ScalarValue::String("7".into())),
                (BOOLEAN, ScalarValue::String("true".into())),
                ("text", ScalarValue::String("7".into())),
            ],
            UnaryOperator::ParseInteger => vec![("text", ScalarValue::Integer(7))],
            UnaryOperator::ParseBoolean => vec![(
                "choose(when: eq(left: text, right: \"7\"), then: \"true\", otherwise: \"false\")",
                ScalarValue::Boolean(true),
            )],
            UnaryOperator::OptionalString => vec![
                ("text", optional("7")),
                (NONE, ScalarValue::OptionalString(OptionalStringValue(None))),
            ],
            UnaryOperator::HasValue => vec![(OPTIONAL, ScalarValue::Boolean(true))],
        };
        for (value, expected) in values {
            probes.push((format!("{}(value: {value})", operator.name()), expected));
        }
    }
    assert_eq!(probes.len(), 45);
    probes
}

fn pipeline<P: Profile>(
    kind: &str,
    selected: usize,
    expression: &str,
    expected: ScalarValue,
) -> Case {
    let mut case = case::<P>(kind, selected, ScalarType::String);
    let original = "fn convert(text: string) = concat(left: text, right: \"!\")";
    assert_eq!(case.source.matches(original).count(), 1);
    case.source = case.source.replace(
        original,
        &format!("fn convert(text: string) = {expression}"),
    );
    let (tail, input) = if P::ARGUMENT == ScalarType::Integer {
        ("counter.add(amount: 1)", ScalarValue::Integer(1))
    } else {
        (
            "panel.set_text(text: \"ok\")",
            ScalarValue::String("ok".into()),
        )
    };
    let old_tail = format!("ack: {},", case.tail);
    assert_eq!(case.source.matches(&old_tail).count(), 1);
    case.source = case.source.replace(&old_tail, &format!("ack: {tail},"));
    case.tail = tail.into();
    *case.inputs.last_mut().unwrap() = input;
    case.output = expected;
    case
}

#[test]
fn all_declared_scalar_signatures_cross_two_hosts_and_three_return_routes() {
    fn check<P: Profile>() -> usize {
        let mut cases = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for (expression, expected) in signatures() {
                    let case = pipeline::<P>(kind, selected, &expression, expected);
                    assert!(
                        run::<P>(&case, 10_000).complete,
                        "{kind}/{selected}/{expression}"
                    );
                    cases += 1;
                }
            }
        }
        cases
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 540);
}

#[test]
fn all_scalar_signatures_preserve_the_exact_completion_fuel_threshold() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for (expression, expected) in signatures() {
                    let case = pipeline::<P>(kind, selected, &expression, expected);
                    let ample = run::<P>(&case, 10_000);
                    assert!(ample.complete, "{expression}");
                    let used = 10_000 - ample.remaining;
                    assert!(!run::<P>(&case, used - 1).complete, "{expression}");
                    for extra in 0..=1 {
                        assert_eq!(
                            run::<P>(&case, used + extra),
                            Outcome {
                                complete: true,
                                remaining: extra,
                                invoked: case.inputs.len(),
                            },
                            "{kind}/{selected}/{expression}"
                        );
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn scalar_shape_and_type_errors_are_cold_for_every_operator_and_host_route() {
    let mut valid = Vec::new();
    let mut invalid = Vec::new();
    for operator in BINARY {
        use BinaryOperator::*;
        let (left, right) = match operator {
            And | Or => (BOOLEAN, "false"),
            ValueOr => (OPTIONAL, "text"),
            Concat | Contains | StartsWith | EndsWith | Split => ("text", "\"7\""),
            CharAt => ("text", "0"),
            Join | Append => (LIST, "text"),
            ItemAt => (LIST, "0"),
            Add | Sub | Mul | Div | Rem | Eq | Ne | Lt | Le | Gt | Ge => (INTEGER, "3"),
        };
        valid.push(format!("{}(left: {left}, right: {right})", operator.name()));
        for arguments in [
            format!("left: {left}"),
            format!("left: {left}, left: {left}, right: {right}"),
            format!("left: {left}, right: {right}, extra: 0"),
            "left: true, right: 7".into(),
        ] {
            invalid.push(format!("{}({arguments})", operator.name()));
        }
    }
    for operator in UNARY {
        let value = match operator {
            UnaryOperator::Not => BOOLEAN,
            UnaryOperator::HasValue => OPTIONAL,
            UnaryOperator::ParseBoolean => "\"true\"",
            UnaryOperator::ToString
            | UnaryOperator::Len
            | UnaryOperator::ParseInteger
            | UnaryOperator::OptionalString => "text",
        };
        valid.push(format!("{}(value: {value})", operator.name()));
        let wrong_type = match operator {
            UnaryOperator::Not | UnaryOperator::HasValue => "7",
            UnaryOperator::ToString => "none",
            UnaryOperator::Len
            | UnaryOperator::ParseInteger
            | UnaryOperator::ParseBoolean
            | UnaryOperator::OptionalString => "true",
        };
        for arguments in [
            String::new(),
            format!("value: {value}, value: {value}"),
            format!("value: {value}, extra: 0"),
            format!("value: {wrong_type}"),
        ] {
            invalid.push(format!("{}({arguments})", operator.name()));
        }
    }
    assert_eq!(valid.len(), 30);
    assert_eq!(invalid.len(), 120);
    fn check<P: Profile>(valid: &[String], invalid: &[String]) -> usize {
        let mut cases = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                // Prove the operands compile before mutating only the call shape.
                for expression in valid {
                    let case = pipeline::<P>(kind, selected, expression, ScalarValue::None);
                    fixture::<P>(|host, _| {
                        assert!(compile(&case.source, &host).is_ok(), "{expression}");
                        assert!(host.invoked.borrow().is_empty());
                        assert_eq!(host.serial.get(), 0);
                    });
                }
                for expression in invalid {
                    let case = pipeline::<P>(kind, selected, expression, ScalarValue::None);
                    fixture::<P>(|host, _| {
                        assert!(compile(&case.source, &host).is_err(), "{expression}");
                        assert!(host.invoked.borrow().is_empty());
                        assert_eq!(host.serial.get(), 0);
                    });
                    cases += 1;
                }
            }
        }
        cases
    }
    assert_eq!(
        check::<Counter>(&valid, &invalid) + check::<Panel>(&valid, &invalid),
        1440
    );
}

#[test]
fn scalar_dynamic_failures_after_a_reply_never_dispatch_the_successor() {
    let large = "x".repeat(MAX_SCALAR_STRING_BYTES);
    let failures = [
        format!("div(left: {INTEGER}, right: 0)"),
        format!("rem(left: {INTEGER}, right: 0)"),
        format!("sub(left: 0, right: {INTEGER})"),
        format!("add(left: {INTEGER}, right: {})", u64::MAX),
        format!("mul(left: {INTEGER}, right: {})", u64::MAX),
        "parse_integer(value: concat(left: text, right: \"x\"))".into(),
        "parse_boolean(value: text)".into(),
        format!("concat(left: text, right: \"{large}\")"),
        format!("append(left: strings(item: \"{large}\"), right: text)"),
    ];
    fn check<P: Profile>(failures: &[String]) {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for expression in failures {
                    let case = pipeline::<P>(kind, selected, expression, ScalarValue::None);
                    let outcome = run::<P>(&case, 1_000_000);
                    assert!(!outcome.complete, "{expression}");
                    assert!(outcome.remaining > 0, "dynamic failure, not exhaustion");
                    assert_eq!(outcome.invoked, case.inputs.len() - 1, "{expression}");
                }
            }
        }
    }
    check::<Counter>(&failures);
    check::<Panel>(&failures);
}

#[test]
fn scalar_lazy_and_recovery_paths_survive_capture_without_hiding_cold_errors() {
    let probes = [
        (
            "and(left: false, right: parse_boolean(value: text))",
            ScalarValue::Boolean(false),
        ),
        (
            "or(left: true, right: parse_boolean(value: text))",
            ScalarValue::Boolean(true),
        ),
        (
            "value_or(left: optional_string(value: text), right: to_string(value: div(left: 1, right: 0)))",
            ScalarValue::String("7".into()),
        ),
        (
            "recover(value: div(left: 1, right: 0), fallback: parse_integer(value: text))",
            ScalarValue::Integer(7),
        ),
        (
            "recover(value: parse_integer(value: text), fallback: div(left: 1, right: 0))",
            ScalarValue::Integer(7),
        ),
    ];
    fn check<P: Profile>(probes: &[(&str, ScalarValue)]) {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for (expression, expected) in probes {
                    let case = pipeline::<P>(kind, selected, expression, expected.clone());
                    assert!(run::<P>(&case, 10_000).complete, "{expression}");
                    let invalid = case.source.replace(
                        "fn main() =",
                        "fn unused() = and(left: false, right: missing)\nfn main() =",
                    );
                    fixture::<P>(|host, _| {
                        assert!(compile(&invalid, &host).is_err());
                        assert!(host.invoked.borrow().is_empty());
                        assert_eq!(host.serial.get(), 0);
                    });
                }
            }
        }
    }
    check::<Counter>(&probes);
    check::<Panel>(&probes);
}
