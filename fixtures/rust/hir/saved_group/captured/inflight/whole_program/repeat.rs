use super::*;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Form {
    Sequence,
    Parallel,
    Repeat,
    TailRepeat,
}
const FORMS: [Form; 4] = [
    Form::Sequence,
    Form::Parallel,
    Form::Repeat,
    Form::TailRepeat,
];
impl Form {
    fn kind(self) -> GroupKind {
        if self == Self::Parallel {
            GroupKind::Parallel
        } else {
            GroupKind::Sequence
        }
    }
    fn repeats(self) -> bool {
        matches!(self, Self::Repeat | Self::TailRepeat)
    }
    fn names(self) -> [&'static str; 3] {
        match self {
            Self::Repeat => ["iteration_1", "iteration_2", "iteration_3"],
            Self::TailRepeat => ["head", "tail__iteration_1", "tail__iteration_2"],
            _ => ["m0", "m1", "m2"],
        }
    }
    fn operations(self) -> [usize; 3] {
        match self {
            Self::Repeat => [0, 0, 0],
            Self::TailRepeat => [0, 1, 1],
            _ => [0, 1, 2],
        }
    }
    fn expression(self, argument: impl Fn(usize) -> String) -> String {
        let call = |i| format!("operation{i}(value: {})", argument(i));
        match self {
            Self::Repeat => format!("repeat(times: 3, body: {})", call(0)),
            Self::TailRepeat => format!(
                "seq(head: {}, tail: repeat(times: 2, body: {}))",
                call(0),
                call(1)
            ),
            _ => format!(
                "{}(m0: {}, m1: {}, m2: {})",
                if self == Self::Parallel { "all" } else { "seq" },
                call(0),
                call(1),
                call(2)
            ),
        }
    }
}
fn program<T: Projection>(captured: Form, active: Form) -> String {
    let first = captured.expression(|i| match T::sample(i).scalar() {
        ScalarValue::Integer(v) => v.to_string(),
        ScalarValue::String(v) => serde_json::to_string(&v).unwrap(),
        _ => panic!("fixture payload"),
    });
    let names = captured.names();
    let second = active.expression(|i| {
        format!(
            "field(value: member(value: alias, name: \"{}\"), name: \"value\")",
            names[i]
        )
    });
    let tail = source::program_with_group::<T>(&second, active.names()[2]);
    let tail = tail.strip_prefix("fn main() = ").unwrap();
    format!(
        "fn seed_group() = {first}\nfn main() = bind(batch: seed_group(), body: bind(alias: batch, body: bind(keep: true, body: bind(seed: member(value: batch, name: \"{}\"), body: {tail}))))",
        names[0]
    )
}
fn cases(mut run: impl FnMut(Form, Form, usize, [usize; 3])) {
    for captured in FORMS {
        for active in FORMS {
            if !captured.repeats() && !active.repeats() {
                continue;
            }
            if active == Form::Parallel {
                for mask in 0..8 {
                    for order in parallel::ORDERS {
                        run(captured, active, mask, order);
                    }
                }
            } else {
                for frontier in 0..7 {
                    run(captured, active, frontier, [0, 1, 2]);
                }
            }
        }
    }
}
fn initial<T: Projection>(
    captured: Form,
    active: Form,
    frontier: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    initial_source::<T>(
        &program::<T>(captured, active),
        active.kind(),
        frontier,
        order,
        allowance,
        save,
    )
}
fn check_shape(node: &Node, form: Form) {
    let Node::Group {
        group_kind,
        branches,
    } = node
    else {
        panic!()
    };
    assert_eq!(*group_kind, form.kind());
    assert_eq!(
        branches.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(),
        form.names()
    );
    for (branch, operation) in branches.iter().zip(form.operations()) {
        assert_eq!(branch_operation(branch), &op(operation));
        assert_eq!(branch.result_type, operation);
    }
}
#[test]
fn repeated_source_groups_restore_expanded_names_operations_and_original_returns() {
    fn run<T: Projection>() {
        let mut count = 0;
        cases(|captured, active, frontier, order| {
            let Initial::Finished(expected) =
                initial::<T>(captured, active, frontier, order, None, false)
            else {
                panic!()
            };
            let Initial::Saved(bytes) = initial::<T>(captured, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            check_shape(&saved.captured.node, captured);
            check_shape(&saved.tree, active);
            let actual = source::resume(&saved, active.kind(), frontier, order, 0).unwrap();
            assert_eq!(actual, expected);
            assert_eq!(actual.value, Ok(T::sample(2).scalar()));
            assert_eq!((actual.restored, actual.projected), (2, 1));
            count += 1;
        });
        assert_eq!(count, 166);
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn repeated_source_recovery_preserves_every_assembly_and_return_fuel_cutoff() {
    fn run<T: Projection>() {
        cases(|captured, active, frontier, order| {
            let Initial::Saved(bytes) = initial::<T>(captured, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            let needed = saved.remaining
                - source::resume(&saved, active.kind(), frontier, order, 0)
                    .unwrap()
                    .remaining;
            for allowance in 0..=needed + 1 {
                let Initial::Finished(expected) =
                    initial::<T>(captured, active, frontier, order, Some(allowance), false)
                else {
                    panic!()
                };
                let Initial::Saved(bytes) =
                    initial::<T>(captured, active, frontier, order, Some(allowance), true)
                else {
                    panic!()
                };
                let saved = decode::<T>(&bytes, &bytes).unwrap();
                let actual = source::resume(&saved, active.kind(), frontier, order, 0).unwrap();
                assert_eq!(
                    actual, expected,
                    "{captured:?}/{active:?}/{frontier}/{order:?}/{allowance}"
                );
                assert_eq!(
                    actual.value,
                    if allowance < needed {
                        Err(Failure::Fuel)
                    } else {
                        Ok(T::sample(2).scalar())
                    }
                );
            }
        });
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn repeated_source_bounds_and_cold_authority_fail_before_native_preparation() {
    let mut count = 0;
    for captured in FORMS {
        for active in FORMS {
            if !captured.repeats() && !active.repeats() {
                continue;
            }
            let text = program::<String>(captured, active);
            assert!(source::compile_model::<String>(&text, None, 31, &[7, 8]).is_ok());
            let bounds = |value: &str| {
                text.replace("times: 3", &format!("times: {value}"))
                    .replace("times: 2", &format!("times: {value}"))
            };
            for invalid in [
                bounds("0"),
                bounds("-1"),
                bounds("4"),
                bounds("add(left: 1, right: 2)"),
                text.replace("times:", "count:"),
                format!("{text}\nfn unused() = missing()"),
                text.replace("operation9()", "operation9(value: 0)"),
            ] {
                assert_ne!(invalid, text);
                assert!(
                    source::compile_model::<String>(&invalid, None, 31, &[7, 8]).is_err(),
                    "{invalid}"
                );
                count += 1;
            }
            assert!(source::compile_model::<String>(&text, None, 30, &[7, 8]).is_err());
            assert!(source::compile_model::<String>(&text, None, 31, &[7]).is_err());
            assert!(source::compile_model::<String>(&text, None, 31, &[]).is_err());
            count += 3;
        }
    }
    assert_eq!(count, 120);
}
#[test]
fn repeated_source_recovery_rechecks_current_cold_and_second_return_authority() {
    cases(|captured, active, frontier, order| {
        let Initial::Saved(bytes) =
            initial::<String>(captured, active, frontier, order, None, true)
        else {
            panic!()
        };
        let saved = decode::<String>(&bytes, &bytes).unwrap();
        assert!(source::resume(&saved, active.kind(), frontier, order, 1).is_err());
        assert!(source::resume(&saved, active.kind(), frontier, order, 2).is_err());
        let cold = source::resume(&saved, active.kind(), frontier, order, 3).unwrap();
        assert_eq!(cold.value, Err(Failure::Native("cold schema")));
        assert_eq!(
            (cold.remaining, cold.restored, cold.projected),
            (saved.remaining - 4, 0, 0)
        );
        let late = source::resume(&saved, active.kind(), frontier, order, 4).unwrap();
        assert!(late.value.is_err());
        assert_eq!((late.restored, late.projected), (2, 1));
    });
}
#[test]
fn identical_operations_cannot_exchange_member_receipts_after_restore() {
    fn run<T: Projection>() {
        for (form, current, other) in [(Form::Repeat, 0, 1), (Form::TailRepeat, 1, 2)] {
            let frontier = current * 2 + 1;
            let Initial::Saved(bytes) =
                initial::<T>(Form::Repeat, form, frontier, [0, 1, 2], None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            let host = Host::new(3);
            let active = Host::new(3);
            active.generation.set(2);
            let parameters = [NamedParameter::required(
                "value",
                ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
            )];
            let schemas = schemas::<T>(&active, &parameters, &saved.tree);
            assert_eq!(schemas[current].key, schemas[other].key);
            let env = adapter(&host, &active, &schemas, Some(&saved.captured));
            let (mut queue, mut rows, inbox) = restored_queue(&saved, &env).unwrap();
            let inbox = inbox.unwrap();
            let original = &*inbox.data as *const T;
            let status = queue.status();
            let wrong = queue
                .try_accept::<_, T, _>(&active.key(other), inbox, &active)
                .unwrap_err();
            assert_eq!(&*wrong.reply.data as *const T, original);
            assert_eq!(queue.status(), status);
            let foreign = input(other, &env.captured.drops);
            let foreign_ptr = &*foreign.data as *const T;
            let denied = queue
                .try_accept::<_, T, _>(&active.key(current), foreign, &active)
                .unwrap_err();
            assert_eq!(&*denied.reply.data as *const T, foreign_ptr);
            assert_eq!(queue.status(), status);
            rows.push(
                queue
                    .try_accept::<_, T, _>(&active.key(current), wrong.reply, &active)
                    .unwrap(),
            );
            let status = queue.status();
            let duplicate = input(current, &env.captured.drops);
            let duplicate_ptr = &*duplicate.data as *const T;
            let rejected = queue
                .try_accept::<_, T, _>(&active.key(current), duplicate, &active)
                .unwrap_err();
            assert_eq!(&*rejected.reply.data as *const T, duplicate_ptr);
            assert_eq!(queue.status(), status);
            assert_eq!(
                (
                    host.dispatches.get(),
                    active.dispatches.get(),
                    env.captured.restored.get()
                ),
                (0, 0, 0)
            );
            let continuation = restore_effect_return_stack(
                saved
                    .frames
                    .iter()
                    .map(|frame| SavedEffectReturnFrame {
                        name: &frame.name,
                        body: &frame.body,
                        capture: Capture::Saved(frame),
                    })
                    .collect(),
                STACK,
            )
            .unwrap();
            let actual = finish(
                &env,
                &saved.tree,
                queue,
                rows,
                None,
                continuation,
                &mut Fuel::new(saved.remaining),
            )
            .unwrap();
            assert_eq!(actual.value, Ok(T::sample(2).scalar()));
            assert_eq!(
                (
                    host.preparations.get(),
                    active.preparations.get(),
                    host.dispatches.get(),
                    active.dispatches.get()
                ),
                (0, 0, 0, 2 - current)
            );
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn repeated_source_forged_expansion_operands_and_graphs_do_not_enter_recovery() {
    for form in [Form::Repeat, Form::TailRepeat] {
        let Initial::Saved(bytes) = initial::<String>(Form::Repeat, form, 0, [0, 1, 2], None, true)
        else {
            panic!()
        };
        for case in 0..8 {
            let mut saved = decode::<String>(&bytes, &bytes).unwrap();
            match case {
                0 => {
                    let Node::Group { branches, .. } = &mut saved.tree else {
                        panic!()
                    };
                    branches[2].name = "iteration_9".into();
                }
                1 => {
                    let Node::Group { branches, .. } = &mut saved.tree else {
                        panic!()
                    };
                    branches[2].result_type = 9;
                }
                2 => {
                    let SavedRow::Prepared(operand) = &mut saved.rows[2] else {
                        panic!()
                    };
                    operand.operation = op(9);
                }
                3 => {
                    let SavedRow::Prepared(operand) = &mut saved.rows[2] else {
                        panic!()
                    };
                    operand.value = ScalarValue::Integer(99);
                }
                4 => saved.frames[0].groups[0].group = 1,
                5 => saved.captured.node = group(GroupKind::Sequence, 3),
                6 => saved.captured.rows.swap(0, 2),
                _ => saved.remaining += 1,
            }
            let candidate = serde_json::to_vec(&saved).unwrap();
            assert_ne!(candidate, bytes);
            assert!(decode::<String>(&candidate, &bytes).is_err());
        }
    }
}
