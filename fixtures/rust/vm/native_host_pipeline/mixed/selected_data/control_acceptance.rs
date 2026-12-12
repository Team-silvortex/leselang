use super::*;

const FORMS: [&str; 8] = [
    "helper",
    "loop",
    "zero-loop",
    "fold",
    "empty-fold",
    "nested",
    "recover-loop",
    "recover-fold",
];

pub(super) fn scalar_source(ty: ScalarType) -> (&'static str, &'static str) {
    match ty {
        ScalarType::Integer => ("integer", "0"),
        ScalarType::Boolean => ("boolean", "false"),
        ScalarType::String => ("string", "\"\""),
        ScalarType::None => ("none", "none"),
        ScalarType::OptionalString => ("optional_string", "optional_string(value: none)"),
        ScalarType::StringList => ("string_list", "strings()"),
    }
}

fn expression(ty: ScalarType, value: &str, form: &str) -> String {
    let (_, initial) = scalar_source(ty);
    let fault = "bind(fault: div(left: 1, right: 0), body: state)";
    let items = "strings(last: \"left\", first: \"right\")";
    let step = format!(
        "choose(when: eq(left: piece, right: \"right\"), then: {value}, otherwise: {initial})"
    );
    match form {
        "helper" => format!("typed(value: {value})"),
        "loop" => format!(
            "loop(state: {initial}, while: ne(left: state, right: {value}), next: typed(value: {value}), limit: 1)"
        ),
        "zero-loop" => {
            format!("loop(state: {value}, while: false, next: {fault}, limit: 0)")
        }
        "fold" => format!(
            "fold(state: {initial}, items: {items}, item: \"piece\", next: typed(value: {step}), limit: 2)"
        ),
        "empty-fold" => format!(
            "fold(state: {value}, items: strings(), item: \"piece\", next: {fault}, limit: 0)"
        ),
        "nested" => format!(
            "fold(state: {initial}, items: {items}, item: \"piece\", next: loop(cursor: state, while: ne(left: cursor, right: {step}), next: typed(value: {step}), limit: 1), limit: 2)"
        ),
        "recover-loop" => format!(
            "recover(value: loop(state: {initial}, while: true, next: {fault}, limit: 1), fallback: typed(value: {value}))"
        ),
        "recover-fold" => format!(
            "recover(value: fold(state: {initial}, items: {items}, item: \"piece\", next: {fault}, limit: 2), fallback: typed(value: {value}))"
        ),
        _ => panic!("unknown control acceptance form"),
    }
}

fn pipeline<P: Profile>(
    kind: &str,
    selected: usize,
    ty: ScalarType,
    make: impl FnOnce(&str) -> String,
) -> Case {
    let mut case = case::<P>(kind, selected, ty);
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
        &format!("fn convert(text: string) = {}", make(value)),
    );
    let (name, _) = scalar_source(ty);
    // The helper's local deliberately collides with the caller's captured local.
    case.source.push_str(&format!(
        "\nfn typed(value: {name}) = bind(caller: value, body: caller)\n"
    ));
    case
}

#[test]
fn all_six_state_types_cross_helpers_iterations_and_successor_capture() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    for form in FORMS {
                        let case =
                            pipeline::<P>(kind, selected, ty, |value| expression(ty, value, form));
                        assert!(
                            run::<P>(&case, 10_000).complete,
                            "{kind}/{selected}/{ty:?}/{form}"
                        );
                        count += 1;
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 576);
}

#[test]
fn control_state_paths_keep_the_exact_shared_fuel_threshold() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    for form in FORMS {
                        let case =
                            pipeline::<P>(kind, selected, ty, |value| expression(ty, value, form));
                        let ample = run::<P>(&case, 10_000);
                        assert!(ample.complete, "{ty:?}/{form}");
                        let used = 10_000 - ample.remaining;
                        assert!(!run::<P>(&case, used - 1).complete, "{ty:?}/{form}");
                        for extra in 0..=1 {
                            assert_eq!(
                                run::<P>(&case, used + extra),
                                Outcome {
                                    complete: true,
                                    remaining: extra,
                                    invoked: case.inputs.len(),
                                },
                                "{kind}/{selected}/{ty:?}/{form}"
                            );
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
fn typed_loop_and_fold_limits_cannot_recover_into_a_successor() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let (_, initial) = scalar_source(ty);
                    for exhausted in [
                        format!(
                            "loop(state: {initial}, while: true, next: typed(value: state), limit: 1)"
                        ),
                        format!(
                            "fold(state: {initial}, items: strings(a: \"a\", b: \"b\"), item: \"piece\", next: typed(value: state), limit: 1)"
                        ),
                    ] {
                        for recover in [false, true] {
                            let case = pipeline::<P>(kind, selected, ty, |value| {
                                if recover {
                                    format!("recover(value: {exhausted}, fallback: {value})")
                                } else {
                                    exhausted.clone()
                                }
                            });
                            let outcome = run::<P>(&case, 10_000);
                            assert!(!outcome.complete, "{ty:?}/{exhausted}/{recover}");
                            assert!(outcome.remaining > 0 && outcome.remaining < 10_000);
                            assert_eq!(outcome.invoked, case.inputs.len() - 1);
                            count += 1;
                        }
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 288);
}

#[test]
fn cold_control_types_purity_and_lexical_scope_fail_before_host_work() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let (_, initial) = scalar_source(ty);
                    let wrong = if ty == ScalarType::Boolean {
                        "0"
                    } else {
                        "true"
                    };
                    let effect = if P::ARGUMENT == ScalarType::Integer {
                        "counter.add(amount: 1)"
                    } else {
                        "panel.set_text(text: \"forbidden\")"
                    };
                    for invalid in [
                        format!("loop(state: {initial}, while: 0, next: state, limit: 0)"),
                        format!("loop(state: {initial}, while: false, next: {wrong}, limit: 0)"),
                        format!(
                            "fold(state: {initial}, items: strings(), item: \"piece\", next: {wrong}, limit: 0)"
                        ),
                        format!(
                            "fold(state: {initial}, items: false, item: \"piece\", next: state, limit: 0)"
                        ),
                        format!(
                            "loop(state: {initial}, while: false, next: bind(blocked: {effect}, body: state), limit: 0)"
                        ),
                        format!(
                            "fold(state: {initial}, items: strings(), item: \"piece\", next: bind(blocked: {effect}, body: state), limit: 0)"
                        ),
                        format!(
                            "bind(done: loop(state: {initial}, while: false, next: state, limit: 0), body: state)"
                        ),
                        format!(
                            "bind(done: fold(state: {initial}, items: strings(), item: \"piece\", next: state, limit: 0), body: piece)"
                        ),
                        format!("typed(value: {wrong})"),
                    ] {
                        let case = pipeline::<P>(kind, selected, ty, |_| invalid.clone());
                        fixture::<P>(|host, _| {
                            assert!(compile(&case.source, &host).is_err(), "{invalid}");
                            assert!(host.invoked.borrow().is_empty());
                            assert_eq!(host.serial.get(), 0);
                        });
                        count += 1;
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 648);
}
