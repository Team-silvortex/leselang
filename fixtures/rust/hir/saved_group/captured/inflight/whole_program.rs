use super::*;

struct Bootstrap<'r, 'a, T> {
    next: &'r Adapter<'a, T>,
    owner: &'a Host,
    bindings: usize,
    restored: Cell<usize>,
    projected: Cell<usize>,
}
impl<'a, T: Projection> PureEvaluationEnvironment<(), Operation> for Bootstrap<'_, 'a, T> {
    type Result = View<'a, T>;
    type Error = &'static str;
    fn field(&self, value: &Self::Result, field: &()) -> Result<ScalarValue, Self::Error> {
        self.next.field(value, field)
    }
    fn member(
        &self,
        value: &Self::Result,
        name: &str,
        operation: &Operation,
    ) -> Result<Self::Result, Self::Error> {
        self.next.member(value, name, operation)
    }
}
impl<'a, T: Projection> EffectEvaluationEnvironment<'a, (), Operation, (), usize>
    for Bootstrap<'_, 'a, T>
{
    type Request = Work<'a, T>;
    type Capture = Capture<'a, T>;
    fn preflight_effect(&self, node: &'a Node) -> Result<(), Self::Error> {
        self.next.preflight_effect(node)
    }
    fn prepare_effect(
        &self,
        node: &'a Node,
        scope: &mut ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Request, CalculationFailure<Self::Error>> {
        self.next.prepare_effect(node, scope, fuel)
    }
    fn capture(
        &self,
        name: &'a str,
        body: &'a Node,
        scope: &ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Capture, Self::Error> {
        self.next.capture(name, body, scope, fuel)
    }
}
impl<'a, T: Projection>
    EffectReentryEnvironment<'a, (), Operation, (), usize, u64, Root<'a>, Rc<Group<'a, T>>>
    for Bootstrap<'_, 'a, T>
{
    fn restore_capture(
        &self,
        id: &u64,
        domain: &Root<'a>,
        capture: Self::Capture,
        _: &mut Fuel,
        _: EffectEvaluationLimits,
    ) -> Result<RestoredEffectBindings<'a, Self::Result>, CalculationFailure<Self::Error>> {
        self.owner.authorize(id)?;
        if *id != self.owner.key(90) || !std::ptr::eq(domain.host, self.owner) {
            return Err("bootstrap owner".into());
        }
        let Capture::Live(rows) = capture else {
            return Err("bootstrap capture".into());
        };
        if rows.len() != self.bindings {
            return Err("preseeded capture".into());
        }
        for (_, value) in &rows {
            if let PureValue::Result(view) = value {
                self.next.captured.admit_view(view)?;
            }
        }
        self.restored.set(self.restored.get() + 1);
        Ok(rows)
    }
    fn bind_reply(
        &self,
        id: &u64,
        domain: &Root<'a>,
        reply: Rc<Group<'a, T>>,
        _: &mut Fuel,
    ) -> Result<PureValue<Self::Result>, CalculationFailure<Self::Error>> {
        self.owner.authorize(id)?;
        domain.validate_value(&reply)?;
        self.projected.set(self.projected.get() + 1);
        Ok(PureValue::Result(View::Group(reply)))
    }
}
fn program<T: Projection>(captured: GroupKind, active: GroupKind) -> String {
    let kind = if captured == GroupKind::Sequence {
        "seq"
    } else {
        "all"
    };
    let members = (0..3)
        .map(|i| {
            let value = match T::sample(i).scalar() {
                ScalarValue::Integer(v) => v.to_string(),
                ScalarValue::String(v) => serde_json::to_string(&v).unwrap(),
                _ => panic!("fixture payload"),
            };
            format!("m{i}: operation{i}(value: {value})")
        })
        .collect::<Vec<_>>()
        .join(", ");
    let tail = source::program::<T>(active);
    let tail = tail.strip_prefix("fn main() = ").unwrap();
    format!(
        "fn seed_group() = {kind}({members})\n\
                    fn main() = bind(batch: seed_group(), body: bind(alias: batch, body: bind(keep: true, \
                    body: bind(seed: member(value: batch, name: \"m0\"), body: {tail}))))"
    )
}
fn group_sites(tree: &Node) -> Vec<&Node> {
    group_sites_with_count(tree, 2)
}
fn group_sites_with_count(tree: &Node, count: usize) -> Vec<&Node> {
    let mut pending = vec![tree];
    let mut groups = Vec::new();
    let mut seen = 0;
    while let Some(node) = pending.pop() {
        seen += 1;
        assert!(seen <= STACK.effects.pure.max_nodes);
        if matches!(node, Node::Group { .. }) {
            groups.push(node);
        }
        let children: Vec<_> = node.children().collect();
        pending.extend(children.into_iter().rev());
    }
    assert_eq!(groups.len(), count);
    groups
}
fn collect_group<'a, T: Projection>(env: &Adapter<'a, T>, work: Work<'a, T>) -> Vec<Row<'a, T>> {
    match work {
        Work::Sequence(queue) => collect_sequence(env, queue, Vec::new(), None).unwrap(),
        Work::Parallel(mut barrier, requests) => {
            for request in requests.into_iter().rev() {
                let reply = env.invoke(request.request);
                barrier
                    .try_accept::<T, _>(
                        request.index,
                        &env.active.key(request.index),
                        reply,
                        env.active,
                    )
                    .unwrap();
            }
            let ParallelPoll::Results(rows) = barrier.poll().unwrap() else {
                panic!("bootstrap barrier")
            };
            assert!(matches!(
                barrier.poll().unwrap(),
                ParallelPoll::Terminal(ParallelEnd::Completed)
            ));
            rows
        }
    }
}
fn initial<T: Projection>(
    kind: GroupKind,
    active_kind: GroupKind,
    frontier: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    initial_source::<T>(
        &program::<T>(kind, active_kind),
        active_kind,
        frontier,
        order,
        allowance,
        save,
    )
}
fn initial_source<T: Projection>(
    text: &str,
    active_kind: GroupKind,
    frontier: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    let tree = source::compile_model::<T>(text, None, 31, &[7, 8]).unwrap();
    let nodes = group_sites(&tree);
    let host = Host::new(3);
    let active = Host::new(3);
    active.generation.set(2);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let old_schemas = schemas::<T>(&host, &parameters, nodes[0]);
    let new_schemas = schemas::<T>(&active, &parameters, nodes[1]);
    let next = adapter(&host, &active, &new_schemas, None);
    let mut first = adapter(&host, &host, &old_schemas, None);
    first.captured.drops = next.captured.drops.clone();
    let mut fuel = Fuel::new(1000);
    let mut bindings = Vec::new();
    let StackedEffectOutcome::Suspended {
        request,
        continuation,
    } = evaluate_stacked_effects_in_scope(
        &tree,
        &mut ScopeFrame::new(&mut bindings),
        &first,
        &mut fuel,
        STACK,
    )
    .unwrap()
    else {
        panic!("first source group")
    };
    assert!(bindings.is_empty());
    assert_eq!(continuation.frame_count(), 1);
    let rows = collect_group(&first, request);
    let assembled = Rc::new(
        assemble_group_reply(nodes[0], rows, QUEUE_LIMITS, &mut fuel, |g, _| {
            admit(g, &host)
        })
        .unwrap(),
    );
    let assembly_remaining = fuel.remaining();
    let bootstrap = Bootstrap {
        next: &next,
        owner: &host,
        bindings: 0,
        restored: Cell::new(0),
        projected: Cell::new(0),
    };
    let domain = Root {
        host: &host,
        node: nodes[0],
    };
    let mut pending = PendingReply::new(host.key(90), continuation, &domain);
    let wrong = pending
        .try_accept::<_, Group<'_, T>, _>(&active.key(90), assembled.clone(), &host)
        .unwrap_err();
    assert!(Rc::ptr_eq(&wrong.reply, &assembled));
    assert_eq!(
        (
            bootstrap.restored.get(),
            bootstrap.projected.get(),
            active.preparations.get(),
            active.dispatches.get()
        ),
        (0, 0, 0, 0)
    );
    host.granted.set(false);
    let revoked = pending
        .try_accept::<_, Group<'_, T>, _>(&host.key(90), wrong.reply, &host)
        .unwrap_err();
    assert!(Rc::ptr_eq(&revoked.reply, &assembled));
    host.granted.set(true);
    host.domains[2].denied.set(true);
    let denied = pending
        .try_accept::<_, Group<'_, T>, _>(&host.key(90), revoked.reply, &host)
        .unwrap_err();
    assert!(Rc::ptr_eq(&denied.reply, &assembled));
    assert_eq!(
        (
            bootstrap.restored.get(),
            bootstrap.projected.get(),
            active.preparations.get(),
            active.dispatches.get()
        ),
        (0, 0, 0, 0)
    );
    host.domains[2].denied.set(false);
    let accepted = pending
        .try_accept::<_, Group<'_, T>, _>(&host.key(90), denied.reply, &host)
        .unwrap();
    let StackedEffectOutcome::Suspended {
        request: work,
        continuation,
    } = resume_accepted_stacked_effects(accepted, &bootstrap, &mut fuel, STACK).unwrap()
    else {
        panic!("second source group")
    };
    assert_eq!(
        (bootstrap.restored.get(), bootstrap.projected.get()),
        (1, 1)
    );
    assert_eq!((host.preparations.get(), host.dispatches.get()), (3, 3));
    assert!(first.inventory.borrow().iter().all(Option::is_none));
    assert_eq!(
        (next.captured.restored.get(), next.captured.projected.get()),
        (0, 0)
    );
    // Save only the compiled pending group and original return bodies, never recompile on resume.
    let flight = Flight {
        assembled,
        assembly_remaining,
        additional: Vec::new(),
        tree: nodes[1],
        work,
        continuation,
        fuel,
    };
    match active_kind {
        GroupKind::Sequence => checkpoint(&next, flight, frontier, allowance, save),
        GroupKind::Parallel => {
            parallel::checkpoint(&next, flight, frontier, order, allowance, save)
        }
    }
}
fn decode<T: Projection>(bytes: &[u8], committed: &[u8]) -> Result<Saved<T>, &'static str> {
    decode_with_origin(bytes, committed, None, 100)
}
#[test]
fn helper_origin_groups_create_all_captures_before_byte_checkpoint_recovery() {
    fn run<T: Projection>() {
        source::cases(|kind, active, frontier, order| {
            let Initial::Finished(expected) =
                initial::<T>(kind, active, frontier, order, None, false)
            else {
                panic!()
            };
            let Initial::Saved(bytes) = initial::<T>(kind, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            for frame in &saved.frames {
                assert_eq!(
                    (frame.locals.len(), frame.results.len(), frame.groups.len()),
                    (1, 1, 2)
                );
                assert_eq!(frame.results[0].result.id, 100);
            }
            for row in branches(&saved.captured.node) {
                let Node::Call { arguments, .. } = &row.value else {
                    panic!()
                };
                assert_eq!(arguments.len(), 1);
            }
            let actual = source::resume(&saved, active, frontier, order, 0).unwrap();
            assert_eq!(actual, expected);
            assert_eq!(actual.value, Ok(T::sample(2).scalar()));
            assert_eq!((actual.restored, actual.projected), (2, 1));
        });
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn helper_origin_recovery_preserves_every_assembly_and_return_fuel_cutoff() {
    fn run<T: Projection>() {
        source::cases(|kind, active, frontier, order| {
            let Initial::Saved(bytes) = initial::<T>(kind, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            let needed = saved.remaining
                - source::resume(&saved, active, frontier, order, 0)
                    .unwrap()
                    .remaining;
            for allowance in 0..=needed + 1 {
                let Initial::Finished(expected) =
                    initial::<T>(kind, active, frontier, order, Some(allowance), false)
                else {
                    panic!()
                };
                let Initial::Saved(bytes) =
                    initial::<T>(kind, active, frontier, order, Some(allowance), true)
                else {
                    panic!()
                };
                let saved = decode::<T>(&bytes, &bytes).unwrap();
                let actual = source::resume(&saved, active, frontier, order, 0).unwrap();
                assert_eq!(
                    actual, expected,
                    "{kind:?}/{active:?}/{frontier}/{order:?}/{allowance}"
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
fn helper_origin_source_and_cold_helpers_are_checked_without_external_prefix() {
    for kind in KINDS {
        for active in KINDS {
            let text = program::<String>(kind, active);
            assert!(source::compile_model::<String>(&text, None, 31, &[7, 8]).is_ok());
            for bad in [
                text.replace("batch: seed_group()", "batch: absent()"),
                text.replace("batch: seed_group()", "batch: seed_group(value: 1)"),
                text.replace("operation1(value: \"panel-1\")", "operation1(value: 1)"),
                format!("{text}\nfn unused() = missing()"),
                format!("{text}\nfn unused() = unused()"),
                text.replace("when: keep", "when: external"),
                text.replace("operation9()", "operation9(value: 1)"),
            ] {
                assert_ne!(bad, text);
                assert!(
                    source::compile_model::<String>(&bad, None, 31, &[7, 8]).is_err(),
                    "{bad}"
                );
            }
            assert!(source::compile_model::<String>(&text, None, 30, &[7, 8]).is_err());
            assert!(source::compile_model::<String>(&text, None, 31, &[7]).is_err());
            assert!(source::compile_model::<String>(&text, None, 31, &[]).is_err());
        }
    }
}
#[test]
fn helper_origin_checkpoint_rechecks_current_and_cold_return_authority() {
    source::cases(|kind, active, frontier, order| {
        let Initial::Saved(bytes) = initial::<String>(kind, active, frontier, order, None, true)
        else {
            panic!()
        };
        let saved = decode::<String>(&bytes, &bytes).unwrap();
        assert!(source::resume(&saved, active, frontier, order, 1).is_err());
        assert!(source::resume(&saved, active, frontier, order, 2).is_err());
        let cold = source::resume(&saved, active, frontier, order, 3).unwrap();
        assert_eq!(cold.value, Err(Failure::Native("cold schema")));
        assert_eq!(
            (cold.remaining, cold.restored, cold.projected),
            (saved.remaining - 4, 0, 0)
        );
        let late = source::resume(&saved, active, frontier, order, 4).unwrap();
        assert!(late.value.is_err());
        assert_eq!((late.restored, late.projected), (2, 1));
    });
}
#[test]
fn helper_origin_forged_graph_capture_identity_and_budget_do_not_enter_recovery() {
    for active in KINDS {
        let Initial::Saved(bytes) =
            initial::<String>(GroupKind::Parallel, active, 2, [2, 0, 1], None, true)
        else {
            panic!()
        };
        for case in 0..7 {
            let mut saved = decode::<String>(&bytes, &bytes).unwrap();
            match case {
                0 => saved.frames[0].results[0].result.id = SEED,
                1 => saved.captured.node = group(GroupKind::Sequence, 3),
                2 => saved.rows.swap(0, 2),
                3 => saved.frames[0].groups[0].group = 1,
                4 => saved.tree = literal(ScalarValue::None),
                5 => saved.captured.remaining = 1001,
                _ => saved.remaining += 1,
            }
            let candidate = serde_json::to_vec(&saved).unwrap();
            assert!(decode::<String>(&candidate, &bytes).is_err());
        }
        assert!(decode::<String>(&vec![b' '; 64 * 1024 + 1], &bytes).is_err());
    }
}

mod multiple;

mod repeat;
