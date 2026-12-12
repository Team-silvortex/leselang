use super::*;

const SHAPES: [&str; 4] = ["seq", "all", "repeat", "nested-seq"];
#[derive(Clone, Copy, Debug)]
enum Fault {
    Arithmetic,
    Parse,
    IterationLimit,
    HelperBody,
    OperandOverflow,
}
const FAULTS: [Fault; 5] = [
    Fault::Arithmetic,
    Fault::Parse,
    Fault::IterationLimit,
    Fault::HelperBody,
    Fault::OperandOverflow,
];
struct Program {
    case: Case,
    signature: String,
    helper: String,
}

fn sites(shape: &str) -> usize {
    match shape {
        "seq" | "all" => 2,
        "repeat" => 1,
        "nested-seq" => 3,
        _ => panic!("unknown prepared group shape"),
    }
}

fn pipeline<P: Profile>(
    shape: &str,
    alternate: bool,
    reversed: bool,
    ty: ScalarType,
    fault: Option<(usize, Fault)>,
) -> Program {
    let counter = P::ARGUMENT == ScalarType::Integer;
    let mode = if shape == "all" { "all" } else { "seq" };
    let mut case = case::<P>(mode, 1, ty);
    let original = if counter {
        format!("{mode}(left: counter.add(amount: 3), right: counter.add(amount: 4))")
    } else {
        format!("{mode}(left: panel.set_text(text: \"3\"), right: panel.set_text(text: \"7\"))")
    };
    let literal = |site: usize| {
        if counter {
            match shape {
                "seq" | "all" => (site + 3).to_string(),
                _ => "1".into(),
            }
        } else if shape != "repeat" && site == 0 {
            "\"3\"".into()
        } else {
            "\"7\"".into()
        }
    };
    let member = |site: usize| {
        let mut value = literal(site);
        let mut check = "0";
        if let Some((_, fault)) = fault.filter(|(target, _)| *target == site) {
            match fault {
                Fault::Arithmetic => check = "div(left: 1, right: 0)",
                Fault::Parse => check = "parse_integer(value: \"invalid\")",
                Fault::IterationLimit => {
                    check = "loop(state: 0, while: true, next: state, limit: 0)"
                }
                Fault::HelperBody => check = "1",
                Fault::OperandOverflow => {
                    value = if counter {
                        format!("add(left: {}, right: 1)", u64::MAX)
                    } else {
                        format!(
                            "concat(left: \"{}\", right: \"x\")",
                            "x".repeat(MAX_SCALAR_STRING_BYTES)
                        )
                    };
                }
            }
        }
        let mut arguments = [
            format!("value: {value}"),
            format!("alternate: {alternate}"),
            format!("check: {check}"),
        ];
        if reversed {
            arguments.reverse();
        }
        format!("prepared({})", arguments.join(", "))
    };
    let (group, selected, expanded) = match shape {
        "seq" | "all" => (
            format!("{shape}(left: {}, right: {})", member(0), member(1)),
            "right",
            vec![0, 1],
        ),
        "repeat" => (
            format!("repeat(times: 7, body: {})", member(0)),
            "iteration_7",
            vec![0; 7],
        ),
        "nested-seq" => (
            format!(
                "seq(head: {}, tail: repeat(times: 3, body: seq(left: {}, right: {})))",
                member(0),
                member(1),
                member(2)
            ),
            "tail__iteration_3__right",
            vec![0, 1, 2, 1, 2, 1, 2],
        ),
        _ => panic!("unknown prepared group shape"),
    };
    assert_eq!(case.source.matches(&original).count(), 1);
    case.source = case.source.replace(&original, &group).replace(
        "member(value: batch, name: \"right\")",
        &format!("member(value: batch, name: \"{selected}\")"),
    );
    let tail = case.inputs.pop().unwrap();
    case.inputs = expanded
        .into_iter()
        .map(|site| {
            if counter {
                ScalarValue::Integer(literal(site).parse().unwrap())
            } else {
                ScalarValue::String(literal(site).trim_matches('"').into())
            }
        })
        .collect();
    case.inputs.push(tail);
    let type_name = if counter { "integer" } else { "string" };
    let signature = format!("fn prepared(value: {type_name}, alternate: boolean, check: integer)");
    let bad = if counter {
        "div(left: 1, right: 0)"
    } else {
        "to_string(value: div(left: 1, right: 0))"
    };
    let operation = |value: &str| format!("{}({}: {value})", P::OPERATION, P::PARAMETER);
    let (left, right) = if alternate {
        ("caller", bad)
    } else {
        (bad, "caller")
    };
    let helper = format!(
        "{signature} = bind(caller: value, body: bind(checked: choose(when: eq(left: check, right: 0), then: 0, otherwise: div(left: 1, right: 0)), body: choose(when: alternate, then: {}, otherwise: {})))",
        operation(left),
        operation(right)
    );
    case.source.push_str(&format!("\n{helper}\n"));
    Program {
        case,
        signature,
        helper,
    }
}

#[test]
fn prepared_helpers_cross_flattened_groups_and_six_typed_successor_returns() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for shape in SHAPES {
            for alternate in [false, true] {
                for ty in TYPES {
                    let baseline = run::<P>(
                        &pipeline::<P>(shape, alternate, false, ty, None).case,
                        100_000,
                    );
                    assert!(baseline.complete, "{shape}/{ty:?}");
                    for reversed in [false, true] {
                        let program = pipeline::<P>(shape, alternate, reversed, ty, None);
                        assert_eq!(run::<P>(&program.case, 100_000), baseline);
                        count += 1;
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 192);
}

#[test]
fn prepared_group_calls_keep_the_exact_completion_threshold() {
    fn check<P: Profile>() {
        for shape in SHAPES {
            for alternate in [false, true] {
                for reversed in [false, true] {
                    for ty in TYPES {
                        let case = pipeline::<P>(shape, alternate, reversed, ty, None).case;
                        let ample = run::<P>(&case, 100_000);
                        assert!(ample.complete);
                        let used = 100_000 - ample.remaining;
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
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn failed_member_preparation_publishes_no_group_identity_or_partial_work() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for shape in SHAPES {
            for site in 0..sites(shape) {
                for alternate in [false, true] {
                    for reversed in [false, true] {
                        for fault in FAULTS {
                            let program = pipeline::<P>(
                                shape,
                                alternate,
                                reversed,
                                ScalarType::String,
                                Some((site, fault)),
                            );
                            fixture::<P>(|host, scope| {
                                let node = compile(&program.case.source, &host).unwrap();
                                let plans = plans(&node, &host);
                                let runtime = Runtime {
                                    host: &host,
                                    plans: &plans,
                                };
                                let mut vm = LocalVm::new(
                                    scope,
                                    &node,
                                    Vec::new(),
                                    Fuel::new(100_000),
                                    STACK,
                                );
                                assert!(vm.poll(&runtime).is_err(), "{shape}/{site}/{fault:?}");
                                let remaining = vm.fuel_remaining();
                                assert!(remaining > 0 && remaining < 100_000);
                                assert_eq!(
                                    vm.status(),
                                    EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                                );
                                assert!(!vm.lease().is_open());
                                assert!(matches!(
                                    vm.poll(&runtime).unwrap(),
                                    EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                                ));
                                assert_eq!(vm.fuel_remaining(), remaining);
                                assert_eq!(host.serial.get(), 0);
                                assert!(host.invoked.borrow().is_empty());
                                assert!(plans.iter().all(|p| p.identity.borrow().is_none()
                                    && p.members.borrow().is_empty()));
                            });
                            count += 1;
                        }
                    }
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 320);
}

#[test]
fn cold_prepared_members_must_return_exactly_one_call_on_every_path() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for shape in SHAPES {
            let program = pipeline::<P>(shape, true, false, ScalarType::String, None);
            let call = format!("{}({}: value)", P::OPERATION, P::PARAMETER);
            for body in [
                "value".to_owned(),
                format!("seq(only: {call})"),
                format!("bind(first: {call}, body: {call})"),
                format!("{}({}: caller)", P::OPERATION, P::PARAMETER),
                format!("choose(when: alternate, then: {call}, otherwise: value)"),
            ] {
                let source = program
                    .case
                    .source
                    .replace(&program.helper, &format!("{} = {body}", program.signature));
                assert_ne!(source, program.case.source);
                fixture::<P>(|host, _| {
                    assert!(compile(&source, &host).is_err(), "{shape}/{body}");
                    assert!(host.invoked.borrow().is_empty());
                    assert_eq!(host.serial.get(), 0);
                });
                count += 1;
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 40);
}
