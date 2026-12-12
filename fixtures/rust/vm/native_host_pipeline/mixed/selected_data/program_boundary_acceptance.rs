use super::*;

type CompilerBoundary = (
    &'static str,
    usize,
    fn(&mut CatalogGroupProgramLimits, usize),
);
type RuntimeBoundary = (&'static str, usize, fn(&mut EffectStackLimits, usize));

fn compiler_boundaries() -> [CompilerBoundary; 13] {
    [
        ("source nodes", 11, |p, n| {
            p.program.expression.control.source.max_source_nodes = n
        }),
        ("source depth", 3, |p, n| {
            p.program.expression.control.source.max_source_depth = n
        }),
        ("lowered nodes", 23, |p, n| {
            p.program.expression.control.source.max_lowered_nodes = n
        }),
        ("lowered depth", 7, |p, n| {
            p.program.expression.control.source.max_lowered_depth = n
        }),
        // Standalone helper checks cost 1 + 5 + 23; main and expansions cost 31.
        ("compilation work", 60, |p, n| {
            p.program.max_compilation_nodes = n
        }),
        ("expansion depth", 3, |p, n| {
            p.program.max_expansion_depth = n
        }),
        ("bindings", 3, |p, n| {
            p.program.expression.control.max_bindings = n
        }),
        ("groups", 1, |p, n| p.max_groups = n),
        ("cold calls", 3, |p, n| p.program.expression.max_calls = n),
        ("functions", 4, |p, n| p.program.max_functions = n),
        ("parameters", 1, |p, n| p.program.max_parameters = n),
        ("branches", 2, |p, n| p.max_branches = n),
        ("source arguments", 2, |p, n| {
            p.program.expression.control.source.max_arguments = n
        }),
    ]
}

fn runtime_boundaries() -> [RuntimeBoundary; 6] {
    [
        ("nodes", 23, |p, n| p.effects.pure.max_nodes = n),
        ("depth", 7, |p, n| p.effects.pure.max_depth = n),
        // Prepared operands have their own host policy; the VM owns two locals.
        ("bindings", 2, |p, n| p.effects.pure.max_bindings = n),
        ("frames", 2, |p, n| p.max_frames = n),
        ("arguments", 1, |p, n| p.effects.max_arguments = n),
        ("branches", 2, |p, n| p.effects.max_branches = n),
    ]
}

fn source_shape(source: &str) -> (usize, usize) {
    let tree = parse(source);
    assert!(tree.diagnostics.is_empty());
    let (mut largest, mut deepest) = (0, 0);
    for function in tree.function.iter().chain(&tree.helpers) {
        let mut nodes = 0;
        let mut pending = vec![(&function.body, 0)];
        while let Some((node, depth)) = pending.pop() {
            nodes += 1;
            deepest = deepest.max(depth);
            if let leselang_vm::native::syntax::Expression::Call { arguments, .. } = node {
                pending.extend(arguments.iter().map(|a| (&a.value, depth + 1)));
            }
        }
        largest = largest.max(nodes);
    }
    (largest, deepest)
}

fn pipeline<P: Profile>(kind: &str) -> Case {
    let counter = P::ARGUMENT == ScalarType::Integer;
    let (ty, literal, field) = if counter {
        ("integer", "1", "value")
    } else {
        ("string", "\"x\"", "text")
    };
    let call = |argument| format!("{}({}: {argument})", P::OPERATION, P::PARAMETER);
    let tail = call("answer");
    let source = format!(
        "fn identity(value: {ty}) = value\nfn step(value: {ty}) = {}\nfn gathered(value: {ty}) = bind(batch: {kind}(left: step(value: value), right: step(value: value)), body: field(value: member(value: batch, name: \"right\"), name: \"{field}\"))\nfn main() = bind(answer: gathered(value: {literal}), body: bind(ack: {tail}, body: answer))",
        call("identity(value: value)")
    );
    Case {
        source,
        selected: 1,
        output: if counter {
            ScalarValue::Integer(2)
        } else {
            ScalarValue::String("x".into())
        },
        inputs: if counter {
            vec![
                ScalarValue::Integer(1),
                ScalarValue::Integer(1),
                ScalarValue::Integer(2),
            ]
        } else {
            vec![ScalarValue::String("x".into()); 3]
        },
        tail,
    }
}

fn cold_refusal<P: Profile>(case: &Case, policy: CatalogGroupProgramLimits, label: &str) {
    fixture::<P>(|host, _| {
        assert!(
            compile_with_policy(&case.source, &host, policy).is_err(),
            "{label}"
        );
        assert_eq!(host.serial.get(), 0);
        assert!(host.invoked.borrow().is_empty());
    });
}

fn runtime_refusal<P: Profile>(case: &Case, policy: EffectStackLimits, label: &str) {
    fixture::<P>(|host, scope| {
        let node = compile(&case.source, &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), policy);
        assert!(vm.poll(&runtime).is_err(), "{label}");
        assert_eq!(host.serial.get(), 0, "{label}");
        assert!(host.invoked.borrow().is_empty());
        assert!(
            plans
                .iter()
                .all(|p| p.identity.borrow().is_none() && p.members.borrow().is_empty())
        );
        assert!(!vm.lease().is_open());
        let fuel = vm.fuel_remaining();
        assert!(matches!(
            vm.poll(&runtime).unwrap(),
            EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
        ));
        assert_eq!(vm.fuel_remaining(), fuel);
    });
}

#[test]
fn whole_program_compile_budgets_are_inclusive_and_independent() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            let case = pipeline::<P>(kind);
            assert_eq!(source_shape(&case.source), (11, 3));
            fixture::<P>(|host, _| {
                let node = compile(&case.source, &host).unwrap();
                let mut pending = vec![(&node, 0)];
                let (mut nodes, mut depth) = (0, 0);
                while let Some((node, level)) = pending.pop() {
                    nodes += 1;
                    depth = depth.max(level);
                    pending.extend(node.children().map(|child| (child, level + 1)));
                }
                assert_eq!((nodes, depth), (23, 7));
            });
            let baseline = run::<P>(&case, 10_000);
            assert!(baseline.complete);
            for (label, required, set) in compiler_boundaries() {
                let mut policy = group_program_limits();
                set(&mut policy, required - 1);
                cold_refusal::<P>(&case, policy, label);
                for extra in 0..=1 {
                    set(&mut policy, required + extra);
                    assert_eq!(
                        run_with_policy::<P>(&case, 10_000, 2, policy, STACK),
                        baseline,
                        "{label}/{extra}"
                    );
                }
                count += 1;
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 52);
}

#[test]
fn runtime_budgets_do_not_borrow_compiler_allowances_or_dispatch_partial_work() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            let case = pipeline::<P>(kind);
            let baseline = run::<P>(&case, 10_000);
            for (label, required, set) in runtime_boundaries() {
                let mut policy = STACK;
                set(&mut policy, required - 1);
                runtime_refusal::<P>(&case, policy, label);
                for extra in 0..=1 {
                    set(&mut policy, required + extra);
                    assert_eq!(
                        run_with_policy::<P>(&case, 10_000, 2, group_program_limits(), policy),
                        baseline,
                        "{label}/{extra}"
                    );
                }
                count += 1;
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 24);
}

fn balanced_sum(leaves: usize) -> String {
    if leaves == 1 {
        return "1".into();
    }
    format!(
        "add(left: {}, right: {})",
        balanced_sum(leaves / 2),
        balanced_sum(leaves - leaves / 2)
    )
}

#[test]
fn unused_bodies_obey_source_output_and_nonrefunding_work_budgets() {
    fn check<P: Profile>() -> usize {
        let mut count = 0;
        for kind in ["seq", "all"] {
            let baseline = pipeline::<P>(kind);
            let expected = run::<P>(&baseline, 10_000);
            for (body, nodes, depth) in [
                ("div(left: 1, right: 0)".into(), 3, 1),
                (format!("to_string(value: {})", balanced_sum(512)), 1024, 10),
                (
                    (0..leselang_vm::native::syntax::MAX_CALL_DEPTH)
                        .fold("true".into(), |body, _| format!("not(value: {body})")),
                    leselang_vm::native::syntax::MAX_CALL_DEPTH + 1,
                    leselang_vm::native::syntax::MAX_CALL_DEPTH,
                ),
            ] {
                let mut case = pipeline::<P>(kind);
                case.source.push_str(&format!("\nfn unused() = {body}"));
                assert_eq!(source_shape(&case.source), (nodes.max(11), depth.max(3)));
                let mut policy = group_program_limits();
                policy.program.max_compilation_nodes = 60 + nodes;
                assert_eq!(
                    run_with_policy::<P>(&case, 10_000, 2, policy, STACK),
                    expected
                );
                policy.program.max_compilation_nodes -= 1;
                cold_refusal::<P>(&case, policy, "unused compilation work");
                policy.program.max_compilation_nodes += 1;
                if nodes >= 17 {
                    for lowered in [false, true] {
                        let mut limited = policy;
                        let source = &mut limited.program.expression.control.source;
                        if depth == leselang_vm::native::syntax::MAX_CALL_DEPTH {
                            if lowered {
                                source.max_lowered_depth = depth - 1;
                            } else {
                                source.max_source_depth = depth - 1;
                            }
                        } else if lowered {
                            source.max_lowered_nodes = nodes - 1;
                        } else {
                            source.max_source_nodes = nodes - 1;
                        }
                        cold_refusal::<P>(&case, limited, "unused physical boundary");
                    }
                    let oversized = if nodes == 1024 {
                        format!("parse_integer(value: {body})")
                    } else {
                        format!("not(value: {body})")
                    };
                    let mut excess = pipeline::<P>(kind);
                    excess
                        .source
                        .push_str(&format!("\nfn unused() = {oversized}"));
                    if depth == leselang_vm::native::syntax::MAX_CALL_DEPTH {
                        assert!(
                            parse(&excess.source)
                                .diagnostics
                                .iter()
                                .any(|d| d.code == "LSE1110")
                        );
                    }
                    cold_refusal::<P>(
                        &excess,
                        group_program_limits(),
                        "unused source exceeds fixture/parser ceiling",
                    );
                }
                count += 1;
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 12);
}

#[test]
fn over_ceiling_configuration_refuses_even_small_valid_programs() {
    fn check<P: Profile>() -> usize {
        use pure_typing::{
            MAX_TYPE_INFERENCE_BINDINGS, MAX_TYPE_INFERENCE_DEPTH, MAX_TYPE_INFERENCE_NODES,
        };
        let mut count = 0;
        for kind in ["seq", "all"] {
            let case = pipeline::<P>(kind);
            let expected = run::<P>(&case, 10_000);
            for (label, _, set) in compiler_boundaries() {
                let ceiling = match label {
                    "source nodes" | "lowered nodes" | "compilation work" | "cold calls"
                    | "groups" => MAX_TYPE_INFERENCE_NODES,
                    "source depth" | "lowered depth" | "expansion depth" => {
                        MAX_TYPE_INFERENCE_DEPTH
                    }
                    "bindings" => MAX_TYPE_INFERENCE_BINDINGS,
                    "functions" => leselang_vm::native::syntax::MAX_FUNCTIONS,
                    "parameters" => leselang_vm::native::syntax::MAX_FUNCTION_PARAMETERS,
                    "branches" => group_exports::MAX_GROUP_EXPORT_MEMBERS,
                    "source arguments" => source_call::MAX_SOURCE_CALL_ARGUMENTS,
                    _ => unreachable!(),
                };
                let mut policy = group_program_limits();
                set(&mut policy, ceiling);
                assert_eq!(
                    run_with_policy::<P>(&case, 10_000, 2, policy, STACK),
                    expected
                );
                for denied in [ceiling + 1, usize::MAX] {
                    set(&mut policy, denied);
                    cold_refusal::<P>(&case, policy, label);
                    count += 1;
                }
            }
            for (label, _, set) in runtime_boundaries() {
                let ceiling = match label {
                    "nodes" => MAX_TYPE_INFERENCE_NODES,
                    "depth" => MAX_TYPE_INFERENCE_DEPTH,
                    "bindings" => MAX_TYPE_INFERENCE_BINDINGS,
                    "frames" => effect_stack::MAX_EFFECT_RETURN_FRAMES,
                    "arguments" => call_typing::MAX_CALL_ARGUMENTS,
                    "branches" => flow_typing::MAX_TYPED_GROUP_BRANCHES,
                    _ => unreachable!(),
                };
                let mut policy = STACK;
                set(&mut policy, ceiling);
                assert_eq!(
                    run_with_policy::<P>(&case, 10_000, 2, group_program_limits(), policy),
                    expected
                );
                for denied in [ceiling + 1, usize::MAX] {
                    set(&mut policy, denied);
                    runtime_refusal::<P>(&case, policy, label);
                    count += 1;
                }
            }
        }
        count
    }
    assert_eq!(check::<Counter>() + check::<Panel>(), 152);
}
