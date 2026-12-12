use super::*;
use leselang_runtime_core::LocalExecutionScope;

pub(super) const ORDERS: [[usize; 3]; 6] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
];
type Inbox<T> = Vec<Option<Input<T>>>;
type BarrierState<'a, T> = (Barrier<'a, T>, Inbox<T>);

pub(super) fn complete<'a, T: Projection>(
    env: &Adapter<'a, T>,
    barrier: &mut Barrier<'a, T>,
    inbox: &mut Inbox<T>,
    order: [usize; 3],
) -> Result<Vec<Row<'a, T>>, &'static str> {
    for index in order {
        let Some(reply) = inbox[index].take() else {
            continue;
        };
        let remaining = 1 + inbox.iter().filter(|r| r.is_some()).count();
        assert!(
            matches!(barrier.poll().unwrap(), ParallelPoll::Awaiting { remaining: n } if n == remaining)
        );
        let status = barrier.status();
        let pointer = &*reply.data as *const T;
        let wrong = barrier
            .try_accept::<T, _>(index, &999, reply, env.active)
            .unwrap_err();
        assert_eq!(&*wrong.reply.data as *const T, pointer);
        assert_eq!(barrier.status(), status);
        let wrong = barrier
            .try_accept::<T, _>(
                (index + 1) % 3,
                &env.active.key(index),
                wrong.reply,
                env.active,
            )
            .unwrap_err();
        assert_eq!(&*wrong.reply.data as *const T, pointer);
        assert_eq!(barrier.status(), status);
        barrier
            .try_accept::<T, _>(index, &env.active.key(index), wrong.reply, env.active)
            .map_err(|_| "receipt")?;
        let status = barrier.status();
        let duplicate = input::<T>(index, &env.captured.drops);
        let pointer = &*duplicate.data as *const T;
        let duplicate = barrier
            .try_accept::<T, _>(index, &env.active.key(index), duplicate, env.active)
            .unwrap_err();
        assert_eq!(&*duplicate.reply.data as *const T, pointer);
        assert_eq!(barrier.status(), status);
        assert_eq!(
            (env.captured.restored.get(), env.captured.projected.get()),
            (0, 0)
        );
    }
    let ParallelPoll::Results(rows) = barrier.poll().unwrap() else {
        return Err("barrier");
    };
    for (index, row) in rows.iter().enumerate() {
        assert_eq!(
            (row.as_parts().0, *row.as_parts().2),
            (index, env.active.key(index))
        );
        assert_eq!(*row.as_parts().4.data, T::sample(index));
    }
    assert!(matches!(
        barrier.poll().unwrap(),
        ParallelPoll::Terminal(ParallelEnd::Completed)
    ));
    assert!(!barrier.cancel());
    Ok(rows)
}
fn initial<T: Projection>(
    kind: GroupKind,
    mask: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    initial_with_tree::<T>(
        kind,
        mask,
        order,
        allowance,
        save,
        tree::<T>(GroupKind::Parallel),
    )
}
pub(super) fn initial_with_tree<T: Projection>(
    kind: GroupKind,
    mask: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
    tree: Node,
) -> Initial {
    let node = group(kind, 3);
    let host = Host::new(3);
    let active = Host::new(3);
    active.generation.set(2);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<T>(&active, &parameters, active_node(&tree));
    let env = adapter(&host, &active, &schemas, None);
    let (rows, mut fuel) =
        super::super::super::complete::<T>(&node, &host, &env.captured.drops, 1000);
    let assembled = Rc::new(
        assemble_group_reply(&node, rows, LIMITS, &mut fuel, |g, _| admit(g, &host)).unwrap(),
    );
    let assembly_remaining = fuel.remaining();
    let mut bindings = vec![
        ("keep", PureValue::Scalar(ScalarValue::Boolean(true))),
        (
            "seed",
            PureValue::Result(View::Atom(SEED, Rc::new(T::sample(0)))),
        ),
        ("batch", PureValue::Result(View::Group(assembled.clone()))),
        ("alias", PureValue::Result(View::Group(assembled.clone()))),
    ];
    let StackedEffectOutcome::Suspended {
        request: work,
        continuation,
    } = evaluate_stacked_effects_in_scope(
        &tree,
        &mut ScopeFrame::new(&mut bindings),
        &env,
        &mut fuel,
        STACK,
    )
    .unwrap()
    else {
        panic!()
    };
    drop(bindings);
    checkpoint(
        &env,
        Flight {
            assembled,
            assembly_remaining,
            additional: Vec::new(),
            tree: &tree,
            work,
            continuation,
            fuel,
        },
        mask,
        order,
        allowance,
        save,
    )
}
pub(super) fn checkpoint<'a, T: Projection>(
    env: &Adapter<'a, T>,
    flight: Flight<'a, T>,
    mask: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    let Flight {
        assembled,
        assembly_remaining,
        additional,
        tree,
        work,
        continuation,
        mut fuel,
    } = flight;
    let Work::Parallel(mut barrier, requests) = work else {
        panic!("wrong group mode")
    };
    assert_eq!(continuation.frame_count(), 2);
    let mut inbox: Inbox<T> = (0..3).map(|_| None).collect();
    for request in requests.into_iter().rev() {
        assert_eq!(request.index, request.request);
        env.active
            .authorize(&env.active.key(request.index))
            .unwrap();
        inbox[request.index] = Some(env.invoke(request.request));
    }
    let values: Vec<_> = inbox
        .iter()
        .map(|r| (*r.as_ref().unwrap().data).clone())
        .collect();
    for index in order.into_iter().rev().filter(|i| mask & (1 << i) != 0) {
        barrier
            .try_accept::<T, _>(
                index,
                &env.active.key(index),
                inbox[index].take().unwrap(),
                env.active,
            )
            .unwrap();
    }
    if let Some(allowance) = allowance {
        fuel.charge(fuel.remaining() - allowance).unwrap();
    }
    assert_eq!(
        (
            env.captured.host.preparations.get(),
            env.active.preparations.get(),
            env.captured.host.dispatches.get(),
            env.active.dispatches.get()
        ),
        (3, 3, 3, 3)
    );
    assert!(env.inventory.borrow().iter().all(Option::is_none));
    if !save {
        let rows = complete(env, &mut barrier, &mut inbox, order).unwrap();
        return Initial::Finished(
            assemble_and_resume(env, active_node(tree), rows, continuation, &mut fuel).unwrap(),
        );
    }
    let captured_count = 1 + additional.len();
    let image = Saved {
        additional: additional
            .iter()
            .map(|(group, remaining)| group_image(group, *remaining))
            .collect(),
        captured: Image {
            node: assembled.group().clone(),
            rows: assembled
                .members()
                .iter()
                .map(|r| (*r.as_parts().2, (*r.as_parts().4.data).clone()))
                .collect(),
            remaining: assembly_remaining,
            assembled: true,
        },
        frames: snapshots_for_groups(
            continuation,
            &std::iter::once(&assembled)
                .chain(additional.iter().map(|(group, _)| group))
                .collect::<Vec<_>>(),
        ),
        tree: tree.clone(),
        rows: values
            .into_iter()
            .enumerate()
            .map(|(i, v)| {
                if mask & (1 << i) == 0 {
                    SavedRow::Awaiting(v)
                } else {
                    SavedRow::Accepted(v)
                }
            })
            .collect(),
        remaining: fuel.remaining(),
    };
    let bytes = serde_json::to_vec(&image).unwrap();
    drop((barrier, inbox, assembled, additional));
    assert_eq!(env.captured.drops.get(), 3 * (captured_count + 1));
    Initial::Saved(bytes)
}
fn saved<T: Projection>(
    kind: GroupKind,
    mask: usize,
    order: [usize; 3],
    allowance: Option<u64>,
) -> Vec<u8> {
    let Initial::Saved(bytes) = initial::<T>(kind, mask, order, allowance, true) else {
        panic!()
    };
    bytes
}
pub(super) fn restore_barrier<'a, T: Projection>(
    saved: &'a Saved<T>,
    env: &Adapter<'a, T>,
) -> Result<BarrierState<'a, T>, &'static str> {
    let node = active_node(&saved.tree);
    // All publication happened before this checkpoint; no Prepared row may rearm it.
    if saved
        .rows
        .iter()
        .any(|row| matches!(row, SavedRow::Prepared(_)))
    {
        return Err("unpublished All row");
    }
    let mut rows = Vec::new();
    let mut inbox = Vec::new();
    for (index, state) in saved.rows.iter().enumerate() {
        let identity = env.active.key(index);
        let declaration: &NativeDomain<T> = &env.active.domains[index];
        let value = match state {
            SavedRow::Accepted(v) | SavedRow::Awaiting(v) => v,
            SavedRow::Prepared(_) => unreachable!(),
        };
        let input = Input {
            data: Box::new(value.clone()),
            drops: env.captured.drops.clone(),
        };
        let reply = match state {
            SavedRow::Accepted(_) => {
                inbox.push(None);
                SavedParallelReply::Accepted(
                    PendingReply::new(identity, (), declaration)
                        .try_accept::<_, T, _>(&identity, input, env.active)
                        .map_err(|_| "accepted row")?,
                )
            }
            SavedRow::Awaiting(_) => {
                inbox.push(Some(input));
                SavedParallelReply::Awaiting {
                    identity,
                    declaration,
                }
            }
            SavedRow::Prepared(_) => unreachable!(),
        };
        rows.push(SavedParallelMember {
            index,
            name: &branches(node)[index].name,
            reply,
        });
    }
    let barrier = Barrier::restore(node, rows, QUEUE_LIMITS, |rows| {
        for row in rows {
            env.active.authorize(row.reply.identity())?;
        }
        Ok::<_, &'static str>(())
    })
    .map_err(|_| "saved barrier")?;
    Ok((barrier, inbox))
}
pub(super) fn restored<T: Projection>(
    saved: &Saved<T>,
    order: [usize; 3],
    mode: usize,
) -> Result<(Report, usize), &'static str> {
    let host = Host::new(3);
    let active = Host::new(3);
    active.generation.set(2);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<T>(&active, &parameters, active_node(&saved.tree));
    let env = adapter(&host, &active, &schemas, Some(&saved.captured));
    active.granted.set(mode != 1);
    env.captured.deny_outer.set(mode == 3);
    env.captured.revoke_outer.set(mode == 4);
    let result = (|| {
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
        .map_err(|_| "return stack")?;
        let (mut barrier, mut inbox) = restore_barrier(saved, &env)?;
        assert_eq!(env.captured.rebuilt.get(), 0);
        if mode == 2 {
            active.granted.set(false);
        }
        if mode == 5 {
            active.domains[2].denied.set(true);
        }
        let mut fuel = Fuel::new(saved.remaining);
        let rows = complete(&env, &mut barrier, &mut inbox, order)?;
        assemble_and_resume(
            &env,
            active_node(&saved.tree),
            rows,
            continuation,
            &mut fuel,
        )
    })();
    if [1, 2, 5].contains(&mode) {
        assert!(result.is_err());
        assert_eq!(
            (
                env.captured.restored.get(),
                env.captured.projected.get(),
                env.captured.rebuilt.get()
            ),
            (0, 0, 0)
        );
    }
    assert_eq!(
        (
            host.preparations.get(),
            active.preparations.get(),
            host.dispatches.get(),
            active.dispatches.get(),
            env.restored_calls.get()
        ),
        (0, 0, 0, 0, 0)
    );
    assert!(env.inventory.borrow().is_empty());
    result.map(|report| (report, env.captured.rebuilt.get()))
}
#[test]
fn captured_all_eight_masks_and_six_orders_restore_without_requests_or_replay() {
    fn run<T: Projection>() {
        for kind in KINDS {
            for mask in 0..8 {
                for order in ORDERS {
                    let Initial::Finished(expected) = initial::<T>(kind, mask, order, None, false)
                    else {
                        panic!()
                    };
                    let bytes = saved::<T>(kind, mask, order, None);
                    let image = decode::<T>(&bytes, &bytes).unwrap();
                    let (actual, rebuilt) = restored(&image, order, 0).unwrap();
                    assert_eq!(actual, expected);
                    assert_eq!(actual.value, Ok(T::sample(2).scalar()));
                    assert_eq!((actual.restored, actual.projected, rebuilt), (2, 1, 1));
                }
            }
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn captured_all_every_assembly_return_fuel_cutoff_matches_live_at_every_mask_and_order() {
    fn run<T: Projection>() {
        for kind in KINDS {
            for mask in 0..8 {
                for order in ORDERS {
                    let bytes = saved::<T>(kind, mask, order, None);
                    let image = decode::<T>(&bytes, &bytes).unwrap();
                    let needed = image.remaining - restored(&image, order, 0).unwrap().0.remaining;
                    for cutoff in 0..=needed + 1 {
                        let Initial::Finished(expected) =
                            initial::<T>(kind, mask, order, Some(cutoff), false)
                        else {
                            panic!()
                        };
                        let bytes = saved::<T>(kind, mask, order, Some(cutoff));
                        let image = decode::<T>(&bytes, &bytes).unwrap();
                        let (actual, _) = restored(&image, order, 0).unwrap();
                        assert_eq!(
                            actual, expected,
                            "mask={mask} order={order:?} fuel={cutoff}"
                        );
                        assert_eq!(
                            actual.value,
                            if cutoff < needed {
                                Err(Failure::Fuel)
                            } else {
                                Ok(T::sample(2).scalar())
                            }
                        );
                    }
                }
            }
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn captured_all_authority_domain_and_cold_return_refusals_do_not_restore_captures_early() {
    for kind in KINDS {
        for mask in 0..8 {
            let bytes = saved::<String>(kind, mask, ORDERS[4], None);
            let image = decode::<String>(&bytes, &bytes).unwrap();
            for mode in [1, 2, 5] {
                assert!(restored(&image, ORDERS[4], mode).is_err());
            }
            let (cold, rebuilt) = restored(&image, ORDERS[4], 3).unwrap();
            assert_eq!(cold.value, Err(Failure::Native("cold schema")));
            assert_eq!(
                (cold.remaining, cold.restored, cold.projected, rebuilt),
                (image.remaining - 4, 0, 0, 0)
            );
            let (late, rebuilt) = restored(&image, ORDERS[4], 4).unwrap();
            assert_eq!(late.value, Err(Failure::Native("domain")));
            assert_eq!((late.restored, late.projected, rebuilt), (2, 1, 1));
        }
    }
}
#[test]
fn captured_all_cancelled_partial_or_ready_barriers_drop_results_without_parent_reentry() {
    for mask in 0..8 {
        for scoped in [false, true] {
            let bytes = saved::<String>(GroupKind::Parallel, mask, ORDERS[5], None);
            let image = decode::<String>(&bytes, &bytes).unwrap();
            let host = Host::new(3);
            let active = Host::new(3);
            active.generation.set(2);
            let parameters = [NamedParameter::required(
                "value",
                ScalarTypeSet::only(String::sample(0).scalar().scalar_type()),
            )];
            let schemas = schemas::<String>(&active, &parameters, active_node(&image.tree));
            let env = adapter(&host, &active, &schemas, Some(&image.captured));
            let continuation = restore_effect_return_stack(
                image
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
            let (mut barrier, inbox) = restore_barrier(&image, &env).unwrap();
            let fuel = Fuel::new(image.remaining);
            if scoped {
                let scope = LocalExecutionScope::new();
                scope.close();
                assert!(matches!(
                    barrier.poll_in_scope(&scope).unwrap(),
                    ParallelPoll::Terminal(ParallelEnd::Cancelled)
                ));
            } else {
                assert!(barrier.cancel());
            }
            assert!(!barrier.cancel());
            assert!(matches!(
                barrier.poll().unwrap(),
                ParallelPoll::Terminal(ParallelEnd::Cancelled)
            ));
            assert_eq!(env.captured.drops.get(), mask.count_ones() as usize);
            for (index, reply) in inbox.into_iter().enumerate() {
                if let Some(reply) = reply {
                    let pointer = &*reply.data as *const String;
                    let rejected = barrier
                        .try_accept::<String, _>(index, &active.key(index), reply, &active)
                        .unwrap_err();
                    assert_eq!(&*rejected.reply.data as *const String, pointer);
                }
            }
            drop((barrier, continuation));
            assert_eq!(env.captured.drops.get(), 3);
            assert_eq!(fuel.remaining(), image.remaining);
            assert_eq!(
                (
                    env.captured.restored.get(),
                    env.captured.projected.get(),
                    env.captured.rebuilt.get(),
                    active.dispatches.get()
                ),
                (0, 0, 0, 0)
            );
        }
    }
}
#[test]
fn captured_all_forged_completion_graph_captures_and_budget_never_rearm_a_batch() {
    let bytes = saved::<String>(GroupKind::Sequence, 5, ORDERS[3], None);
    for case in 0..7 {
        let mut image = decode::<String>(&bytes, &bytes).unwrap();
        match case {
            0 => image.rows[0] = SavedRow::Awaiting(String::sample(0)),
            1 => image.rows.swap(0, 2),
            2 => image.rows[1] = SavedRow::Accepted("forged".into()),
            3 => image.frames.swap(0, 1),
            4 => image.frames[0].groups[0].group = 1,
            5 => image.remaining += 1,
            _ => image.tree = tree::<String>(GroupKind::Sequence),
        }
        assert!(decode::<String>(&serde_json::to_vec(&image).unwrap(), &bytes).is_err());
    }
    let mut image = decode::<String>(&bytes, &bytes).unwrap();
    image.rows[1] = SavedRow::Prepared(Operand {
        operation: op(1),
        name: "value".into(),
        parameter: 0,
        argument: 0,
        value: String::sample(1).scalar(),
    });
    assert_eq!(restored(&image, ORDERS[3], 0), Err("unpublished All row"));
}
