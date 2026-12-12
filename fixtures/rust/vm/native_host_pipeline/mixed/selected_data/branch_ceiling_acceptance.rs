use super::*;

const SHAPES: [&str; 4] = ["seq", "all", "repeat", "nested-seq"];
const LIMIT: usize = group_exports::MAX_GROUP_EXPORT_MEMBERS;

fn pipeline<P: Profile>(
    shape: &str,
    members: usize,
    alternate: bool,
    successor: bool,
    fault: Option<usize>,
) -> Case {
    let counter = P::ARGUMENT == ScalarType::Integer;
    let (ty, value, bad) = if counter {
        ("integer", "1", "div(left: 1, right: 0)")
    } else {
        (
            "string",
            "\"x\"",
            "to_string(value: div(left: 1, right: 0))",
        )
    };
    let member = |index| {
        format!(
            "step(value: {})",
            if fault == Some(index) { bad } else { value }
        )
    };
    let rows = |range: std::ops::Range<usize>| {
        range
            .map(|i| format!("m{}: {}", i + 1, member(i)))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let (group, selected) = match shape {
        "seq" | "all" => (
            format!("{shape}({})", rows(0..members)),
            format!("m{members}"),
        ),
        "repeat" => (
            format!("repeat(times: {members}, body: {})", member(0)),
            format!("iteration_{members}"),
        ),
        "nested-seq" => (
            format!(
                "seq(head: seq({}), tail: seq({}))",
                rows(0..members / 2),
                rows(members / 2..members)
            ),
            format!("tail__m{members}"),
        ),
        _ => unreachable!(),
    };
    let operation = |value| format!("{}({}: {value})", P::OPERATION, P::PARAMETER);
    let (left, right) = if alternate {
        ("value", bad)
    } else {
        (bad, "value")
    };
    let helper = format!(
        "fn step(value: {ty}) = choose(when: {alternate}, then: {}, otherwise: {})",
        operation(left),
        operation(right)
    );
    let projection = format!(
        "field(value: member(value: batch, name: \"{selected}\"), name: \"{}\")",
        if counter { "value" } else { "text" }
    );
    let expected = if counter {
        members.to_string()
    } else {
        "\"x\"".into()
    };
    let next = if counter { "1" } else { "\"done\"" };
    let tail = operation(&format!(
        "choose(when: eq(left: answer, right: {expected}), then: {next}, otherwise: {bad})"
    ));
    let body = if successor {
        format!("bind(ack: {tail}, body: answer)")
    } else {
        "answer".into()
    };
    let source = format!(
        "{helper}\nfn main() = bind(batch: {group}, body: bind(answer: {projection}, body: {body}))"
    );
    let mut inputs = vec![
        if counter {
            ScalarValue::Integer(1)
        } else {
            ScalarValue::String("x".into())
        };
        members
    ];
    if successor {
        inputs.push(if counter {
            ScalarValue::Integer(1)
        } else {
            ScalarValue::String("done".into())
        });
    }
    Case {
        source,
        selected: 1,
        output: if counter {
            ScalarValue::Integer(members as u64)
        } else {
            ScalarValue::String("x".into())
        },
        inputs,
        tail,
    }
}

fn unpublished_failure<P: Profile>(case: &Case, budget: u64, preparing: bool) -> u64 {
    let mut remaining = None;
    fixture::<P>(|host, scope| {
        let node = compile(&case.source, &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(budget), STACK);
        assert!(vm.poll(&runtime).is_err());
        let fuel = vm.fuel_remaining();
        assert!(fuel < budget);
        let serial = host.serial.get();
        assert_eq!(
            vm.status(),
            EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
        );
        assert!(!vm.lease().is_open());
        assert!(matches!(
            vm.poll(&runtime).unwrap(),
            EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
        ));
        assert_eq!(vm.fuel_remaining(), fuel);
        assert_eq!(host.serial.get(), serial);
        assert!(host.invoked.borrow().is_empty());
        if preparing {
            assert_eq!(host.serial.get(), 0);
            assert!(
                plans
                    .iter()
                    .all(|p| p.identity.borrow().is_none() && p.members.borrow().is_empty())
            );
        }
        remaining = Some(fuel);
    });
    remaining.unwrap()
}

#[test]
fn full_groups_and_captured_successors_reach_the_public_branch_ceiling() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for shape in SHAPES {
            for alternate in [false, true] {
                for successor in [false, true] {
                    let case = pipeline::<P>(
                        shape,
                        LIMIT - usize::from(successor),
                        alternate,
                        successor,
                        None,
                    );
                    assert_eq!(case.inputs.len(), LIMIT);
                    let outcome =
                        run_with_requests::<P>(&case, 100_000, 1 + usize::from(successor));
                    assert!(outcome.complete, "{shape}/{alternate}/{successor}");
                    assert_eq!(outcome.invoked, LIMIT);
                    count += 1;
                }
            }
        }
        count
    }
    assert_eq!(LIMIT, 64);
    assert_eq!(check::<Counter>() + check::<Panel>(), 32);
}

#[test]
fn full_group_completion_keeps_the_exact_fuel_threshold() {
    fn check<P: Profile>() {
        for shape in SHAPES {
            for alternate in [false, true] {
                for successor in [false, true] {
                    let case = pipeline::<P>(
                        shape,
                        LIMIT - usize::from(successor),
                        alternate,
                        successor,
                        None,
                    );
                    let requests = 1 + usize::from(successor);
                    let mut first_request_cost = None;
                    fixture::<P>(|host, scope| {
                        let node = compile(&case.source, &host).unwrap();
                        let plans = plans(&node, &host);
                        let runtime = Runtime {
                            host: &host,
                            plans: &plans,
                        };
                        let mut vm =
                            LocalVm::new(scope, &node, Vec::new(), Fuel::new(100_000), STACK);
                        assert!(matches!(
                            vm.poll(&runtime).unwrap(),
                            EffectSessionPoll::Request(_)
                        ));
                        assert!(host.invoked.borrow().is_empty());
                        first_request_cost = Some(100_000 - vm.fuel_remaining());
                    });
                    // Correlation can consume identities after preparation; no request
                    // escapes and the closed scope does not roll those identities back.
                    unpublished_failure::<P>(&case, first_request_cost.unwrap() - 1, false);
                    let ample = run_with_requests::<P>(&case, 100_000, requests);
                    assert!(ample.complete);
                    let used = 100_000 - ample.remaining;
                    assert!(!run_with_requests::<P>(&case, used - 1, requests).complete);
                    for extra in 0..=1 {
                        assert_eq!(
                            run_with_requests::<P>(&case, used + extra, requests),
                            Outcome {
                                complete: true,
                                remaining: extra,
                                invoked: LIMIT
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
fn oversized_groups_and_stricter_host_limits_refuse_before_dispatch() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for shape in SHAPES {
            for alternate in [false, true] {
                let full = pipeline::<P>(shape, LIMIT, alternate, false, None);
                let oversized = pipeline::<P>(shape, LIMIT + 1, alternate, false, None);
                let hidden = |source: &str| {
                    source.replace("fn main() = ", "fn hidden() = ")
                        + &format!(
                            "\nfn main() = choose(when: true, then: {}, otherwise: hidden())",
                            if P::ARGUMENT == ScalarType::Integer {
                                "0"
                            } else {
                                "\"unused\""
                            }
                        )
                };
                fixture::<P>(|host, _| {
                    compile_with_limits(&hidden(&full.source), &host, LIMIT, 2 * LIMIT).unwrap();
                    assert_eq!(host.serial.get(), 0);
                    assert!(host.invoked.borrow().is_empty());
                });
                let hidden = hidden(&oversized.source);
                for (source, branches, calls) in [
                    (&oversized.source, LIMIT, 2 * (LIMIT + 1)),
                    (&hidden, LIMIT, 2 * (LIMIT + 1)),
                    (&full.source, LIMIT - 1, 2 * LIMIT),
                    (&full.source, LIMIT, 2 * LIMIT - 1),
                ] {
                    fixture::<P>(|host, _| {
                        assert!(
                            compile_with_limits(source, &host, branches, calls).is_err(),
                            "{shape}/{branches}/{calls}"
                        );
                        assert!(host.invoked.borrow().is_empty());
                        assert_eq!(host.serial.get(), 0);
                    });
                    count += 1;
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 64);
}

#[test]
fn preparation_failure_at_the_full_group_boundary_never_publishes_partial_work() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for shape in SHAPES {
            let sites = if shape == "repeat" {
                vec![0]
            } else {
                vec![0, LIMIT / 2 - 1, LIMIT - 1]
            };
            for alternate in [false, true] {
                for site in &sites {
                    let case = pipeline::<P>(shape, LIMIT, alternate, false, Some(*site));
                    assert!(unpublished_failure::<P>(&case, 100_000, true) > 0);
                    count += 1;
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 40);
}
