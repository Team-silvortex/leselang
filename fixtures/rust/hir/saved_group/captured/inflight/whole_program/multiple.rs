use super::*;

fn program<T: Projection>(first: GroupKind, second: GroupKind, active: GroupKind) -> String {
    let scalar = |i| match T::sample(i).scalar() {
        ScalarValue::Integer(v) => v.to_string(),
        ScalarValue::String(v) => serde_json::to_string(&v).unwrap(),
        _ => panic!("fixture payload"),
    };
    let group = |kind| {
        format!(
            "{}({})",
            if kind == GroupKind::Sequence {
                "seq"
            } else {
                "all"
            },
            (0..3)
                .map(|i| format!("m{i}: operation{i}(value: {})", scalar(i)))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    let tail = source::program::<T>(active)
                        .replace("member(value: alias, name: \"m1\")", "member(value: second_alias, name: \"m1\")")
                        .replace("when: keep", &format!("when: eq(left: field(value: member(value: second_alias, name: \"m0\"), name: \"value\"), right: {})", scalar(0)));
    let tail = tail.strip_prefix("fn main() = ").unwrap();
    format!(
        "fn seed_first() = {}\nfn seed_second() = {}\nfn main() = bind(batch: seed_first(), body: bind(alias: batch, body: bind(second: seed_second(), body: bind(second_alias: second, body: bind(keep: true, body: bind(seed: member(value: batch, name: \"m0\"), body: {tail}))))))",
        group(first),
        group(second)
    )
}
fn compile<T: Projection>(text: &str) -> Result<Node, String> {
    source::compile_model_with_budget::<T>(text, None, 31, &[7, 8], 10, 3)
}
fn initial<T: Projection>(
    first_kind: GroupKind,
    second_kind: GroupKind,
    active_kind: GroupKind,
    frontier: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    let tree = compile::<T>(&program::<T>(first_kind, second_kind, active_kind)).unwrap();
    initial_tree::<T>(tree, 3, active_kind, frontier, order, allowance, save)
}
fn initial_tree<T: Projection>(
    tree: Node,
    groups: usize,
    active_kind: GroupKind,
    frontier: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    let nodes = group_sites_with_count(&tree, groups);
    let hosts = [Host::new(3), Host::new(3), Host::new(3)];
    for (i, host) in hosts.iter().enumerate() {
        host.generation.set(i as u64 + 1);
    }
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas: Vec<_> = hosts
        .iter()
        .zip(&nodes)
        .map(|(host, node)| schemas::<T>(host, &parameters, node))
        .collect();
    let drops = Rc::new(Cell::new(0));
    let envs: Vec<_> = hosts
        .iter()
        .zip(&schemas)
        .map(|(host, schemas)| {
            let mut env = adapter(&hosts[0], host, schemas, None);
            env.captured.drops = drops.clone();
            env.captured.captured_hosts.push(&hosts[1]);
            env.captured.expected_groups = 2;
            env
        })
        .collect();
    let mut bindings = Vec::new();
    let mut fuel = Fuel::new(1000);
    let mut outcome = evaluate_stacked_effects_in_scope(
        &tree,
        &mut ScopeFrame::new(&mut bindings),
        &envs[0],
        &mut fuel,
        STACK,
    )
    .unwrap();
    assert!(bindings.is_empty());
    let mut completed = Vec::new();
    for i in 0..2 {
        let StackedEffectOutcome::Suspended {
            request,
            continuation,
        } = outcome
        else {
            panic!("bootstrap group")
        };
        assert_eq!(continuation.frame_count(), 1);
        let rows = collect_group(&envs[i], request);
        let group = Rc::new(
            assemble_group_reply(nodes[i], rows, QUEUE_LIMITS, &mut fuel, |g, _| {
                admit(g, &hosts[i])
            })
            .unwrap(),
        );
        let remaining = fuel.remaining();
        let domain = Root {
            host: &hosts[i],
            node: nodes[i],
        };
        let bootstrap = Bootstrap {
            next: &envs[i + 1],
            owner: &hosts[i],
            bindings: 2 * i,
            restored: Cell::new(0),
            projected: Cell::new(0),
        };
        let mut pending = PendingReply::new(hosts[i].key(90), continuation, &domain);
        let wrong = pending
            .try_accept::<_, Group<'_, T>, _>(&hosts[i + 1].key(90), group.clone(), &hosts[i])
            .unwrap_err();
        assert!(Rc::ptr_eq(&wrong.reply, &group));
        assert_eq!(
            (
                bootstrap.restored.get(),
                bootstrap.projected.get(),
                hosts[i + 1].preparations.get()
            ),
            (0, 0, 0)
        );
        let accepted = pending
            .try_accept::<_, Group<'_, T>, _>(&hosts[i].key(90), wrong.reply, &hosts[i])
            .unwrap();
        outcome = resume_accepted_stacked_effects(accepted, &bootstrap, &mut fuel, STACK).unwrap();
        assert_eq!(
            (bootstrap.restored.get(), bootstrap.projected.get()),
            (1, 1)
        );
        assert_eq!(
            (hosts[i].preparations.get(), hosts[i].dispatches.get()),
            (3, 3)
        );
        assert!(envs[i].inventory.borrow().iter().all(Option::is_none));
        completed.push((group, remaining));
    }
    let StackedEffectOutcome::Suspended {
        request: work,
        continuation,
    } = outcome
    else {
        panic!("pending third group")
    };
    let (assembled, assembly_remaining) = completed.remove(0);
    assert!(!Rc::ptr_eq(&assembled, &completed[0].0));
    let flight = Flight {
        assembled,
        assembly_remaining,
        additional: completed,
        tree: nodes[2],
        work,
        continuation,
        fuel,
    };
    match active_kind {
        GroupKind::Sequence => checkpoint(&envs[2], flight, frontier, allowance, save),
        GroupKind::Parallel => {
            parallel::checkpoint(&envs[2], flight, frontier, order, allowance, save)
        }
    }
}
fn decode<T: Projection>(bytes: &[u8], committed: &[u8]) -> Result<Saved<T>, &'static str> {
    if bytes.len() > 64 * 1024 || bytes != committed {
        return Err("store admission");
    }
    let saved: Saved<T> = serde_json::from_slice(bytes).map_err(|_| "decode")?;
    if saved.additional.len() != 1 || saved.frames.len() != 2 || saved.rows.len() != 3 {
        return Err("table bounds");
    }
    let mut previous = 1000;
    for (index, image) in std::iter::once(&saved.captured)
        .chain(&saved.additional)
        .enumerate()
    {
        if !image.assembled || image.rows.len() != 3 || image.remaining > previous {
            return Err("group bounds");
        }
        for (position, (id, _)) in image.rows.iter().enumerate() {
            if *id != (index as u64 + 1) * 100 + position as u64 {
                return Err("group identity");
            }
        }
        previous = image.remaining;
    }
    if saved.remaining > previous {
        return Err("budget");
    }
    for frame in &saved.frames {
        if frame.locals.len() != 1 || frame.results.len() != 1 || frame.groups.len() != 4 {
            return Err("capture shape");
        }
        validate_captured_bindings(
            frame,
            CaptureValidationLimits {
                max_saved_bindings: 6,
                max_name_bytes: 64,
            },
            |v| {
                if v.id == 100 && v.value == T::sample(0) {
                    Ok(())
                } else {
                    Err("atom")
                }
            },
            |g| if *g < 2 { Ok(()) } else { Err("group ref") },
            |_| Ok(()),
        )
        .map_err(|_| "capture bounds")?;
        for (group, (name, index)) in frame.groups.iter().zip([
            ("batch", 0),
            ("alias", 0),
            ("second", 1),
            ("second_alias", 1),
        ]) {
            if group.name != name || group.group != index {
                return Err("group alias");
            }
        }
    }
    Ok(saved)
}
fn configure<'a, T: Projection>(
    env: &mut Adapter<'a, T>,
    second: &'a Host,
    saved: Option<&'a Image<T>>,
) {
    env.captured.captured_hosts.push(second);
    env.captured.expected_groups = 2;
    if let Some(saved) = saved {
        env.captured.saved.push((second, saved));
        env.captured.groups.borrow_mut().push(None);
    }
}
fn restored<T: Projection>(
    saved: &Saved<T>,
    order: [usize; 3],
    mode: usize,
) -> Result<Report, &'static str> {
    let first = Host::new(3);
    let second = Host::new(3);
    second.generation.set(2);
    let active = Host::new(3);
    active.generation.set(3);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<T>(&active, &parameters, &saved.tree);
    let mut env = adapter(&first, &active, &schemas, Some(&saved.captured));
    configure(&mut env, &second, Some(&saved.additional[0]));
    active.granted.set(mode != 1);
    env.captured.deny_outer.set(mode == 3);
    env.captured.revoke_outer.set(mode == 4 || mode == 5);
    env.captured.revoke_group = usize::from(mode == 5);
    if mode == 6 {
        first.domains[2].denied.set(true);
    }
    if mode == 7 {
        second.domains[2].denied.set(true);
    }
    let Node::Group { group_kind, .. } = &saved.tree else {
        return Err("pending group");
    };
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
    let mut fuel = Fuel::new(saved.remaining);
    let result = match group_kind {
        GroupKind::Sequence => restored_queue(saved, &env).and_then(|(queue, rows, inbox)| {
            if mode == 2 {
                active.granted.set(false);
            }
            finish(
                &env,
                &saved.tree,
                queue,
                rows,
                inbox,
                continuation,
                &mut fuel,
            )
        }),
        GroupKind::Parallel => {
            parallel::restore_barrier(saved, &env).and_then(|(mut barrier, mut inbox)| {
                if mode == 2 {
                    active.granted.set(false);
                }
                let rows = parallel::complete(&env, &mut barrier, &mut inbox, order)?;
                assemble_and_resume(&env, &saved.tree, rows, continuation, &mut fuel)
            })
        }
    };
    assert_eq!(
        (
            first.preparations.get(),
            second.preparations.get(),
            active.preparations.get(),
            first.dispatches.get(),
            second.dispatches.get()
        ),
        (0, 0, 0, 0, 0)
    );
    if [1, 2].contains(&mode) {
        assert_eq!(
            (active.dispatches.get(), env.captured.rebuilt.get()),
            (0, 0)
        );
    }
    if let Ok(report) = &result
        && report.value.is_ok()
    {
        assert_eq!(env.captured.rebuilt.get(), 2);
        let unpublished = saved
            .rows
            .iter()
            .filter(|row| matches!(row, SavedRow::Prepared(_)))
            .count();
        assert_eq!(
            (env.restored_calls.get(), active.dispatches.get()),
            (unpublished, unpublished)
        );
    }
    result
}
mod owned;

fn cases(mut run: impl FnMut(GroupKind, GroupKind, GroupKind, usize, [usize; 3])) {
    for first in KINDS {
        source::cases(|second, active, frontier, order| {
            run(first, second, active, frontier, order)
        });
    }
}
#[test]
fn two_source_captures_restore_distinct_graphs_and_shared_aliases() {
    fn run<T: Projection>() {
        let mut count = 0;
        cases(|first, second, active, frontier, order| {
            let Initial::Finished(expected) =
                initial::<T>(first, second, active, frontier, order, None, false)
            else {
                panic!()
            };
            let Initial::Saved(bytes) =
                initial::<T>(first, second, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            let actual = restored(&saved, order, 0).unwrap();
            assert_eq!(actual, expected);
            assert_eq!(actual.value, Ok(T::sample(2).scalar()));
            assert_eq!((actual.restored, actual.projected), (2, 1));
            count += 1;
        });
        assert_eq!(count, 220);
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn two_source_captures_match_every_pending_assembly_and_return_fuel_cutoff() {
    fn run<T: Projection>() {
        cases(|first, second, active, frontier, order| {
            let Initial::Saved(bytes) =
                initial::<T>(first, second, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            let needed = saved.remaining - restored(&saved, order, 0).unwrap().remaining;
            for allowance in 0..=needed + 1 {
                let Initial::Finished(expected) = initial::<T>(
                    first,
                    second,
                    active,
                    frontier,
                    order,
                    Some(allowance),
                    false,
                ) else {
                    panic!()
                };
                let Initial::Saved(bytes) = initial::<T>(
                    first,
                    second,
                    active,
                    frontier,
                    order,
                    Some(allowance),
                    true,
                ) else {
                    panic!()
                };
                let saved = decode::<T>(&bytes, &bytes).unwrap();
                let actual = restored(&saved, order, 0).unwrap();
                assert_eq!(
                    actual, expected,
                    "{first:?}/{second:?}/{active:?}/{frontier}/{order:?}/{allowance}"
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
fn two_source_captures_recheck_each_group_and_both_return_authorities() {
    cases(|first, second, active, frontier, order| {
        let Initial::Saved(bytes) =
            initial::<String>(first, second, active, frontier, order, None, true)
        else {
            panic!()
        };
        let saved = decode::<String>(&bytes, &bytes).unwrap();
        for mode in [1, 2] {
            assert!(restored(&saved, order, mode).is_err());
        }
        let cold = restored(&saved, order, 3).unwrap();
        assert_eq!(cold.value, Err(Failure::Native("cold schema")));
        assert_eq!(
            (cold.remaining, cold.restored, cold.projected),
            (saved.remaining - 4, 0, 0)
        );
        for mode in [4, 5, 6, 7] {
            let result = restored(&saved, order, mode).unwrap();
            assert_eq!(result.value, Err(Failure::Native("domain")));
            assert_eq!(
                (result.restored, result.projected),
                if mode <= 5 { (2, 1) } else { (1, 0) }
            );
        }
    });
}
#[test]
fn two_cached_groups_remain_separate_and_revalidate_policy_on_every_alias() {
    let Initial::Saved(bytes) = initial::<String>(
        GroupKind::Sequence,
        GroupKind::Sequence,
        GroupKind::Sequence,
        0,
        [0, 1, 2],
        None,
        true,
    ) else {
        panic!()
    };
    let saved = decode::<String>(&bytes, &bytes).unwrap();
    let first = Host::new(3);
    let second = Host::new(3);
    second.generation.set(2);
    let active = Host::new(3);
    active.generation.set(3);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(String::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<String>(&active, &parameters, &saved.tree);
    let mut env = adapter(&first, &active, &schemas, Some(&saved.captured));
    configure(&mut env, &second, Some(&saved.additional[0]));
    let groups = [
        env.captured.saved_group(0).unwrap(),
        env.captured.saved_group(1).unwrap(),
    ];
    assert!(!Rc::ptr_eq(&groups[0], &groups[1]));
    for (index, host) in [&first, &second].into_iter().enumerate() {
        assert!(Rc::ptr_eq(
            &groups[index],
            &env.captured.saved_group(index).unwrap()
        ));
        host.granted.set(false);
        assert!(env.captured.saved_group(index).is_err());
        assert!(env.captured.saved_group(1 - index).is_ok());
        host.granted.set(true);
        host.domains[1].denied.set(true);
        assert!(env.captured.saved_group(index).is_err());
        host.domains[1].denied.set(false);
        assert!(Rc::ptr_eq(
            &groups[index],
            &env.captured.saved_group(index).unwrap()
        ));
    }
    assert!(env.captured.saved_group(2).is_err());
    assert_eq!(
        (
            env.captured.rebuilt.get(),
            first.preparations.get(),
            second.preparations.get(),
            active.dispatches.get()
        ),
        (2, 0, 0, 0)
    );
}
#[test]
fn multi_capture_source_rejects_missing_aliases_and_insufficient_graph_budgets() {
    for first in KINDS {
        for second in KINDS {
            for active in KINDS {
                let text = program::<String>(first, second, active);
                assert!(compile::<String>(&text).is_ok());
                for bad in [
                    text.replace("value: second_alias", "value: absent"),
                    text.replace("second: seed_second()", "second: missing()"),
                    text.replace("operation9()", "operation9(value: 0)"),
                    text.replace("name: \"m1\"", "name: \"missing\""),
                ] {
                    assert_ne!(bad, text);
                    assert!(compile::<String>(&bad).is_err());
                }
                assert!(
                    source::compile_model_with_budget::<String>(&text, None, 31, &[7, 8], 9, 3)
                        .is_err()
                );
                assert!(
                    source::compile_model_with_budget::<String>(&text, None, 31, &[7, 8], 10, 2)
                        .is_err()
                );
                assert!(
                    source::compile_model_with_budget::<String>(&text, None, 31, &[7], 10, 3)
                        .is_err()
                );
            }
        }
    }
}
#[test]
fn multi_capture_checkpoint_rejects_cross_graph_refs_owners_and_budget_changes() {
    for active in KINDS {
        let Initial::Saved(bytes) = initial::<String>(
            GroupKind::Sequence,
            GroupKind::Parallel,
            active,
            0,
            [0, 1, 2],
            None,
            true,
        ) else {
            panic!()
        };
        for case in 0..8 {
            let mut saved = decode::<String>(&bytes, &bytes).unwrap();
            match case {
                0 => saved.frames[0].groups[3].group = 0,
                1 => saved.frames[0].groups[3].group = 2,
                2 => saved.additional[0].rows[0].0 = 100,
                3 => saved.additional.clear(),
                4 => saved.additional[0].assembled = false,
                5 => saved.additional[0].remaining = 1001,
                6 => saved.remaining = saved.additional[0].remaining + 1,
                _ => saved.frames[1].groups.swap(0, 2),
            }
            let candidate = serde_json::to_vec(&saved).unwrap();
            assert_ne!(candidate, bytes);
            assert!(decode::<String>(&candidate, &bytes).is_err());
            assert!(decode::<String>(&candidate, &candidate).is_err());
        }
        assert!(decode::<String>(&vec![b' '; 64 * 1024 + 1], &bytes).is_err());
    }
}
