use super::*;

const TYPES: [ScalarType; 6] = [
    ScalarType::Integer,
    ScalarType::Boolean,
    ScalarType::String,
    ScalarType::None,
    ScalarType::OptionalString,
    ScalarType::StringList,
];

struct Case {
    source: String,
    selected: usize,
    output: ScalarValue,
    inputs: Vec<ScalarValue>,
    tail: String,
}

fn case<P: Profile>(kind: &str, selected: usize, ty: ScalarType) -> Case {
    let (conversion, output, integer_tail, text_tail, integer, text) = match ty {
        ScalarType::Integer => (
            "parse_integer(value: text)",
            ScalarValue::Integer(7),
            "answer",
            "to_string(value: answer)",
            7,
            "7",
        ),
        ScalarType::Boolean => (
            "eq(left: text, right: \"7\")",
            ScalarValue::Boolean(true),
            "choose(when: answer, then: 7, otherwise: 0)",
            "to_string(value: answer)",
            7,
            "true",
        ),
        ScalarType::String => (
            "concat(left: text, right: \"!\")",
            ScalarValue::String("7!".into()),
            "len(value: answer)",
            "answer",
            2,
            "7!",
        ),
        ScalarType::None => (
            "choose(when: eq(left: text, right: \"7\"), then: none, otherwise: none)",
            ScalarValue::None,
            "choose(when: eq(left: answer, right: none), then: 7, otherwise: 0)",
            "choose(when: eq(left: answer, right: none), then: \"none\", otherwise: \"wrong\")",
            7,
            "none",
        ),
        ScalarType::OptionalString => (
            "char_at(left: text, right: 0)",
            ScalarValue::OptionalString(OptionalStringValue(Some("7".into()))),
            "len(value: value_or(left: answer, right: \"missing\"))",
            "value_or(left: answer, right: \"missing\")",
            1,
            "7",
        ),
        ScalarType::StringList => (
            "strings(first: text, second: \"tail\")",
            ScalarValue::StringList(StringListValue(vec!["7".into(), "tail".into()])),
            "len(value: answer)",
            "join(left: answer, right: \"/\")",
            2,
            "7/tail",
        ),
    };
    let counter = P::ARGUMENT == ScalarType::Integer;
    let (single, group, projection, tail) = if counter {
        (
            "counter.add(amount: 7)",
            format!("{kind}(left: counter.add(amount: 3), right: counter.add(amount: 4))"),
            "to_string(value: field(value: member(value: batch, name: \"right\"), name: \"value\"))",
            format!("counter.add(amount: {integer_tail})"),
        )
    } else {
        (
            "panel.set_text(text: \"7\")",
            format!(
                "{kind}(left: panel.set_text(text: \"3\"), right: panel.set_text(text: \"7\"))"
            ),
            "field(value: member(value: batch, name: \"right\"), name: \"text\")",
            format!("panel.set_text(text: {text_tail})"),
        )
    };
    let atomic_text = if counter {
        "to_string(value: caller)"
    } else {
        "field(value: caller, name: \"text\")"
    };
    let source = format!(
        r#"
fn convert(text: string) = {conversion}
fn single(unused: integer) = bind(caller: {single}, body: convert(text: {atomic_text}))
fn gathered(unused: integer) = bind(batch: {group}, body: convert(text: {projection}))
fn main() = bind(caller: "outer", body: bind(answer:
 choose(when: eq(left: {selected}, right: 0), then: single(unused: 7),
 otherwise: choose(when: eq(left: {selected}, right: 1), then: gathered(unused: 7),
 otherwise: bind(local_text: "7", body: convert(text: local_text)))),
 body: bind(ack: {tail}, body: choose(when: eq(left: caller, right: "outer"),
 then: answer, otherwise: convert(text: "wrong")))))
"#
    );
    let mut inputs = match (counter, selected) {
        (true, 0) => vec![ScalarValue::Integer(7)],
        (true, 1) => vec![ScalarValue::Integer(3), ScalarValue::Integer(4)],
        (false, 0) => vec![ScalarValue::String("7".into())],
        (false, 1) => vec![
            ScalarValue::String("3".into()),
            ScalarValue::String("7".into()),
        ],
        (_, 2) => Vec::new(),
        _ => panic!("unknown selected data path"),
    };
    inputs.push(if counter {
        ScalarValue::Integer(integer)
    } else {
        ScalarValue::String(text.into())
    });
    Case {
        source,
        selected,
        output,
        inputs,
        tail,
    }
}

fn payload_case<P: Profile>(kind: &str, selected: usize, variant: usize, overflow: bool) -> Case {
    let optional = variant < 3;
    let mut case = case::<P>(
        kind,
        selected,
        if optional {
            ScalarType::OptionalString
        } else {
            ScalarType::StringList
        },
    );
    let (conversion, value) = match variant {
        0 => (
            "optional_string(value: none)".into(),
            ScalarValue::OptionalString(OptionalStringValue(None)),
        ),
        1 => (
            "optional_string(value: \"\")".into(),
            ScalarValue::OptionalString(OptionalStringValue(Some(String::new()))),
        ),
        2 => {
            let text = "x".repeat(MAX_SCALAR_STRING_BYTES);
            let conversion = if overflow {
                format!("optional_string(value: concat(left: \"{text}\", right: \"x\"))")
            } else {
                format!("optional_string(value: \"{text}\")")
            };
            (
                conversion,
                ScalarValue::OptionalString(OptionalStringValue(Some(text))),
            )
        }
        3 => (
            "strings()".into(),
            ScalarValue::StringList(StringListValue(Vec::new())),
        ),
        4 => {
            let text = "x".repeat(MAX_SCALAR_STRING_BYTES / MAX_STRING_LIST_ITEMS);
            let count = MAX_STRING_LIST_ITEMS + usize::from(overflow);
            (
                format!(
                    "loop(parts: strings(), while: lt(left: len(value: parts), right: {count}), next: append(left: parts, right: \"{text}\"), limit: {count})"
                ),
                ScalarValue::StringList(StringListValue(vec![text; MAX_STRING_LIST_ITEMS])),
            )
        }
        _ => panic!("unknown data payload variant"),
    };
    let original = if optional {
        "char_at(left: text, right: 0)"
    } else {
        "strings(first: text, second: \"tail\")"
    };
    assert_eq!(case.source.matches(original).count(), 1);
    case.source = case.source.replace(original, &conversion);
    let (tail, input) = if P::ARGUMENT == ScalarType::Integer {
        ("counter.add(amount: 1)", ScalarValue::Integer(1))
    } else {
        (
            "panel.set_text(text: \"ok\")",
            ScalarValue::String("ok".into()),
        )
    };
    case.source = case
        .source
        .replace(&format!("ack: {},", case.tail), &format!("ack: {tail},"));
    *case.inputs.last_mut().unwrap() = input;
    case.output = value;
    case.tail = tail.into();
    case
}

#[derive(Debug, PartialEq)]
struct Outcome {
    complete: bool,
    remaining: u64,
    invoked: usize,
}

fn run<P: Profile>(case: &Case, budget: u64) -> Outcome {
    run_with_requests::<P>(case, budget, if case.selected == 2 { 1 } else { 2 })
}

fn run_with_requests<P: Profile>(case: &Case, budget: u64, requests: usize) -> Outcome {
    run_with_policy::<P>(case, budget, requests, group_program_limits(), STACK)
}

fn run_with_policy<P: Profile>(
    case: &Case,
    budget: u64,
    requests: usize,
    compiler: CatalogGroupProgramLimits,
    execution: EffectStackLimits,
) -> Outcome {
    let mut outcome = None;
    fixture::<P>(|host, scope| {
        let node = compile_with_policy(&case.source, &host, compiler).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(budget), execution);
        for phase in 0..=requests {
            match vm.poll(&runtime) {
                Ok(EffectSessionPoll::Request(active)) => {
                    assert_eq!(
                        matches!(active.work, Work::Sequence(_) | Work::Parallel { .. }),
                        phase == 0 && case.selected == 1,
                    );
                    let fuel = vm.fuel_remaining();
                    assert!(matches!(
                        vm.poll(&runtime).unwrap(),
                        EffectSessionPoll::Awaiting
                    ));
                    let reply = runtime.collect(active).unwrap();
                    let identity = reply.identity.clone();
                    let mut foreign = identity.clone();
                    foreign.serial += 100;
                    let buffer = &*reply.buffer as *const u8;
                    let reply = vm.try_accept(&foreign, reply, &runtime).unwrap_err().reply;
                    assert_eq!(&*reply.buffer as *const u8, buffer);
                    assert_eq!(vm.fuel_remaining(), fuel);
                    assert!(vm.lease().is_open());
                    vm.try_accept(&identity, reply, &runtime).unwrap();
                    assert_eq!(vm.fuel_remaining(), fuel);
                }
                Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => {
                    assert_eq!(value, case.output);
                    assert_eq!(*host.invoked.borrow(), case.inputs);
                    let active = plans
                        .iter()
                        .filter(|plan| plan.identity.borrow().is_some())
                        .count();
                    assert_eq!(active, requests);
                    assert!(
                        plans
                            .iter()
                            .filter(|plan| plan.identity.borrow().is_none())
                            .all(|plan| plan.members.borrow().is_empty())
                    );
                    outcome = Some(Outcome {
                        complete: true,
                        remaining: vm.fuel_remaining(),
                        invoked: case.inputs.len(),
                    });
                    assert!(matches!(
                        vm.poll(&runtime).unwrap(),
                        EffectSessionPoll::Terminal(EffectSessionEnd::Completed)
                    ));
                    break;
                }
                Err(_) => {
                    assert_eq!(
                        vm.status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                    outcome = Some(Outcome {
                        complete: false,
                        remaining: vm.fuel_remaining(),
                        invoked: host.invoked.borrow().len(),
                    });
                    assert!(matches!(
                        vm.poll(&runtime).unwrap(),
                        EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                    ));
                    break;
                }
                _ => panic!("unexpected selected data outcome"),
            }
        }
        assert!(!vm.lease().is_open());
        assert_eq!(vm.fuel_remaining(), outcome.as_ref().unwrap().remaining);
        assert_eq!(
            *host.invoked.borrow(),
            case.inputs[..host.invoked.borrow().len()]
        );
    });
    outcome.unwrap()
}

mod program_boundary_acceptance;

mod branch_ceiling_acceptance;

mod prepared_acceptance;

mod declaration_acceptance;

mod control_acceptance;

mod scalar_acceptance;

#[test]
fn both_hosts_join_atomic_group_and_pure_returns_for_all_six_data_types() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let case = case::<P>(kind, selected, ty);
                    assert!(run::<P>(&case, 10_000).complete, "{kind}/{selected}/{ty:?}");
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_data_return_and_caller_capture_share_every_fuel_boundary() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let case = case::<P>(kind, selected, ty);
                    let used = 10_000 - run::<P>(&case, 10_000).remaining;
                    for budget in 0..used {
                        assert!(
                            !run::<P>(&case, budget).complete,
                            "{kind}/{selected}/{ty:?}: {budget} < {used}"
                        );
                    }
                    for extra in 0..=1 {
                        assert_eq!(
                            run::<P>(&case, used + extra),
                            Outcome {
                                complete: true,
                                remaining: extra,
                                invoked: case.inputs.len()
                            }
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
fn selected_data_arguments_remain_lazy_but_selected_unused_arguments_still_run() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for ty in TYPES {
                    let mut case = case::<P>(kind, selected, ty);
                    let original = run::<P>(&case, 10_000);
                    case.source = case.source.replace(
                        "single(unused: 7)",
                        "single(unused: div(left: 1, right: 0))",
                    );
                    let result = run::<P>(&case, 10_000);
                    if selected == 0 {
                        assert!(!result.complete);
                        assert_eq!(result.invoked, 0);
                    } else {
                        assert_eq!(result, original);
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_data_captures_distinguish_absent_empty_and_maximum_bounded_payloads() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for variant in 0..5 {
                    let case = payload_case::<P>(kind, selected, variant, false);
                    let ample = run::<P>(&case, 1_000_000);
                    assert!(ample.complete);
                    let used = 1_000_000 - ample.remaining;
                    assert!(!run::<P>(&case, used - 1).complete);
                    assert_eq!(
                        run::<P>(&case, used),
                        Outcome {
                            complete: true,
                            remaining: 0,
                            invoked: case.inputs.len()
                        }
                    );
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_data_payload_overflow_cannot_dispatch_the_caller_tail() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..3 {
                for variant in [2, 4] {
                    let case = payload_case::<P>(kind, selected, variant, true);
                    let outcome = run::<P>(&case, 1_000_000);
                    assert!(!outcome.complete);
                    assert_eq!(outcome.invoked, case.inputs.len() - 1);
                    assert!(outcome.remaining > 0, "overflow is not fuel exhaustion");
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn cold_selected_data_types_names_and_pure_arguments_fail_before_dispatch() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for ty in TYPES {
                let case = case::<P>(kind, 2, ty);
                fixture::<P>(|host, _scope| {
                    let wrong = if ty == ScalarType::Boolean {
                        "0"
                    } else {
                        "false"
                    };
                    for (from, replacement) in [
                        ("body: convert(text: local_text)", format!("body: {wrong}")),
                        ("single(unused: 7)", "single(unused: false)".into()),
                        ("single(unused: 7)", "single(extra: 7)".into()),
                        (
                            "single(unused: 7)",
                            "single(unused: single(unused: 7))".into(),
                        ),
                        (P::OPERATION, "foreign.unknown".into()),
                    ] {
                        let invalid = case.source.replace(from, &replacement);
                        assert_ne!(invalid, case.source);
                        assert!(compile(&invalid, &host).is_err(), "{kind}/{ty:?}: {from}");
                        assert!(host.invoked.borrow().is_empty());
                        assert_eq!(host.serial.get(), 0);
                    }
                    // Cold effects still require the current host's authority.
                    host.granted.set(false);
                    assert!(compile(&case.source, &host).is_err());
                    assert_eq!(host.serial.get(), 0);
                });
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_data_receipt_reentry_cannot_cross_revocation_or_cancellation() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for selected in 0..2 {
                for ty in TYPES {
                    for revoke in 0..4 {
                        let case = case::<P>(kind, selected, ty);
                        fixture::<P>(|host, scope| {
                            let node = compile(&case.source, &host).unwrap();
                            let plans = plans(&node, &host);
                            let runtime = Runtime {
                                host: &host,
                                plans: &plans,
                            };
                            let mut vm =
                                LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
                            let EffectSessionPoll::Request(active) = vm.poll(&runtime).unwrap()
                            else {
                                panic!()
                            };
                            let reply = runtime.collect(active).unwrap();
                            let identity = reply.identity.clone();
                            vm.try_accept(&identity, reply, &runtime).unwrap();
                            match revoke {
                                0 => host.granted.set(false),
                                1 => host.revision.set(2),
                                2 => host.version.set(32),
                                3 => {
                                    assert!(vm.cancel());
                                }
                                _ => unreachable!(),
                            }
                            if revoke == 3 {
                                assert!(matches!(
                                    vm.poll(&runtime).unwrap(),
                                    EffectSessionPoll::Terminal(EffectSessionEnd::Cancelled)
                                ));
                            } else {
                                assert!(vm.poll(&runtime).is_err());
                                assert_eq!(
                                    vm.status(),
                                    EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                                );
                            }
                            assert!(!vm.lease().is_open());
                            assert_eq!(
                                *host.invoked.borrow(),
                                case.inputs[..case.inputs.len() - 1]
                            );
                            assert_eq!(
                                plans
                                    .iter()
                                    .filter(|plan| plan.identity.borrow().is_some())
                                    .count(),
                                1
                            );
                        });
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}
