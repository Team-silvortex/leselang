use super::*;

const PARAMETERS: &str = "number: integer, flag: boolean, text: string, absent: none, option: optional_string, entries: string_list, unused: integer, caller: string";
const ARGUMENTS: [&str; 8] = [
    "number: parse_integer(value: text)",
    "flag: eq(left: text, right: \"7\")",
    "text: text",
    "absent: none",
    "option: optional_string(value: text)",
    "entries: strings(first: text, second: \"tail\")",
    "unused: 1",
    "caller: \"inner\"",
];

fn extend(mut case: Case, helper: &str, before: bool, body: impl FnOnce(&str) -> String) -> Case {
    let original = case
        .source
        .lines()
        .find(|line| line.starts_with("fn convert(text: string) = "))
        .unwrap()
        .to_owned();
    let value = original
        .strip_prefix("fn convert(text: string) = ")
        .unwrap();
    assert_eq!(case.source.matches(&original).count(), 1);
    case.source = case.source.replace(
        &original,
        &format!("fn convert(text: string) = {}", body(value)),
    );
    case.source = if before {
        format!("{helper}\n{}", case.source)
    } else {
        format!("{}\n{helper}\n", case.source)
    };
    case
}

fn mixed_case<P: Profile>(
    kind: &str,
    selected: usize,
    ty: ScalarType,
    order: usize,
    before: bool,
) -> Case {
    let value = match ty {
        ScalarType::Integer => "number",
        ScalarType::Boolean => "flag",
        ScalarType::String => "concat(left: text, right: \"!\")",
        ScalarType::None => "absent",
        ScalarType::OptionalString => "option",
        ScalarType::StringList => "entries",
    };
    let helper = format!(
        "fn combine({PARAMETERS}) = choose(when: eq(left: caller, right: \"inner\"), then: {value}, otherwise: bind(fault: div(left: 1, right: 0), body: {value}))"
    );
    let mut arguments = ARGUMENTS;
    match order {
        0 => (),
        1 => arguments.reverse(),
        2 => arguments.rotate_left(3),
        _ => panic!("unknown named argument order"),
    }
    extend(case::<P>(kind, selected, ty), &helper, before, |_| {
        format!("combine({})", arguments.join(", "))
    })
}

#[test]
fn eight_mixed_parameters_preserve_values_hygiene_and_named_order_fuel() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let baseline = run::<P>(&mixed_case::<P>(kind, selected, ty, 0, false), 10_000);
                    assert!(baseline.complete);
                    for order in 0..3 {
                        for before in [false, true] {
                            let case = mixed_case::<P>(kind, selected, ty, order, before);
                            assert_eq!(
                                run::<P>(&case, 10_000),
                                baseline,
                                "{kind}/{selected}/{ty:?}/{order}/{before}"
                            );
                            count += 1;
                        }
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 432);
}

#[test]
fn mixed_parameter_calls_keep_the_exact_completion_threshold() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    for order in 0..3 {
                        for before in [false, true] {
                            let case = mixed_case::<P>(kind, selected, ty, order, before);
                            let ample = run::<P>(&case, 10_000);
                            assert!(ample.complete);
                            let used = 10_000 - ample.remaining;
                            assert!(!run::<P>(&case, used - 1).complete);
                            for extra in 0..=1 {
                                assert_eq!(
                                    run::<P>(&case, used + extra),
                                    Outcome {
                                        complete: true,
                                        remaining: extra,
                                        invoked: case.inputs.len(),
                                    }
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn unused_arguments_follow_declaration_order_not_written_order_or_body_usage() {
    fn ordered_case<P: Profile>(
        kind: &str,
        selected: usize,
        ty: ScalarType,
        recoverable_first: bool,
        reverse: bool,
        unselected: bool,
    ) -> Case {
        let (type_name, _) = super::control_acceptance::scalar_source(ty);
        let parameters = if recoverable_first {
            "arithmetic: integer, limited: integer"
        } else {
            "limited: integer, arithmetic: integer"
        };
        let helper = format!("fn ordered({parameters}, value: {type_name}) = value");
        extend(case::<P>(kind, selected, ty), &helper, false, |value| {
            let mut arguments = [
                "arithmetic: div(left: 1, right: 0)".to_owned(),
                "limited: loop(state: 0, while: true, next: state, limit: 0)".to_owned(),
                format!("value: {value}"),
            ];
            if reverse {
                arguments.reverse();
            }
            let call = format!("ordered({})", arguments.join(", "));
            if unselected {
                format!("choose(when: false, then: {call}, otherwise: {value})")
            } else {
                format!("recover(value: {call}, fallback: {value})")
            }
        })
    }
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    for recoverable_first in [false, true] {
                        for reverse in [false, true] {
                            for unselected in [false, true] {
                                let case = ordered_case::<P>(
                                    kind,
                                    selected,
                                    ty,
                                    recoverable_first,
                                    reverse,
                                    unselected,
                                );
                                let outcome = run::<P>(&case, 10_000);
                                // Arithmetic can recover; an iteration limit cannot.
                                let complete = unselected || recoverable_first;
                                assert_eq!(
                                    outcome.complete, complete,
                                    "{ty:?}/{recoverable_first}/{reverse}/{unselected}"
                                );
                                assert_eq!(
                                    outcome.invoked,
                                    case.inputs.len() - usize::from(!complete)
                                );
                                assert!(outcome.remaining > 0 && outcome.remaining < 10_000);
                                count += 1;
                            }
                        }
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 576);
}

#[test]
fn full_declaration_ceiling_and_cold_helpers_are_checked_before_host_work() {
    assert_eq!(PROGRAM.max_functions, 32);
    assert_eq!(PROGRAM.max_parameters, ARGUMENTS.len());
    fn check<P: Profile>() -> (usize, usize) {
        let mut admitted = 0;
        let mut refused = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let mut case = mixed_case::<P>(kind, selected, ty, 0, false);
                    let original = case.source.clone();
                    let tree = parse(&case.source);
                    let count = usize::from(tree.function.is_some()) + tree.helpers.len();
                    for index in count..PROGRAM.max_functions {
                        case.source.push_str(&format!(
                            "\nfn padding_{index}() = div(left: 1, right: 0)\n"
                        ));
                    }
                    assert!(run::<P>(&case, 10_000).complete);
                    admitted += 1;
                    let ninth_parameter = original
                        .replace(PARAMETERS, &format!("{PARAMETERS}, extra: integer"))
                        .replace(ARGUMENTS[7], &format!("{}, extra: 0", ARGUMENTS[7]));
                    let invalid = [
                        format!("{}\nfn overflow() = 0\n", case.source),
                        ninth_parameter,
                        original.replace(&format!(", {}", ARGUMENTS[6]), ""),
                        original.replace(ARGUMENTS[1], "number: 7"),
                        original.replace(ARGUMENTS[6], "unknown: 1"),
                        original.replace(ARGUMENTS[0], "number: true"),
                        original.replace("unused: integer", "number: integer"),
                        format!("{original}\nfn unbound() = caller\n"),
                        format!("{original}\nfn recurse() = recurse()\n"),
                        format!("{original}\nfn recurse() = another()\nfn another() = recurse()\n"),
                        format!(
                            "{original}\nfn recurse() = choose(when: false, then: recurse(), otherwise: 0)\n"
                        ),
                        format!("{original}\nfn back() = main()\n"),
                        format!("{original}\nfn add() = 0\n"),
                    ];
                    for source in invalid {
                        assert_ne!(source, original);
                        fixture::<P>(|host, _| {
                            assert!(compile(&source, &host).is_err(), "{source}");
                            assert!(host.invoked.borrow().is_empty());
                            assert_eq!(host.serial.get(), 0);
                        });
                        refused += 1;
                    }
                }
            }
        }
        (admitted, refused)
    }
    let counter = check::<Counter>();
    let panel = check::<Panel>();
    assert_eq!((counter.0 + panel.0, counter.1 + panel.1), (72, 936));
}
