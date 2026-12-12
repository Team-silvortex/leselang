use super::*;
use leselang_hir::effect_session::CorrelatedEffectRequest;

// Both adapters use the existing evaluator. The fourth host only
// receives work selected by a restored source frame, never by the codec.
struct Reentry<'r, 'a, T> {
    restored: &'r Adapter<'a, T>,
    next: &'r Adapter<'a, T>,
    domain: &'a Root<'a>,
    correlated: Cell<usize>,
}
impl<'a, T: Projection> PureEvaluationEnvironment<(), Operation> for Reentry<'_, 'a, T> {
    type Result = View<'a, T>;
    type Error = &'static str;
    fn field(&self, value: &Self::Result, field: &()) -> Result<ScalarValue, Self::Error> {
        self.restored.field(value, field)
    }
    fn member(
        &self,
        value: &Self::Result,
        name: &str,
        op: &Operation,
    ) -> Result<Self::Result, Self::Error> {
        self.restored.member(value, name, op)
    }
}
impl<'a, T: Projection> EffectEvaluationEnvironment<'a, (), Operation, (), usize>
    for Reentry<'_, 'a, T>
{
    type Request = (&'a Node, Work<'a, T>);
    type Capture = Capture<'a, T>;
    fn preflight_effect(&self, node: &'a Node) -> Result<(), Self::Error> {
        if std::ptr::eq(node, self.domain.node) {
            self.next.preflight_effect(node)
        } else {
            self.restored.preflight_effect(node)
        }
    }
    fn prepare_effect(
        &self,
        node: &'a Node,
        scope: &mut ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Request, CalculationFailure<Self::Error>> {
        if !std::ptr::eq(node, self.domain.node) {
            return Err("unexpected successor".into());
        }
        self.next
            .prepare_effect(node, scope, fuel)
            .map(|work| (node, work))
    }
    fn capture(
        &self,
        name: &'a str,
        body: &'a Node,
        scope: &ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Capture, Self::Error> {
        self.restored.capture(name, body, scope, fuel)
    }
}
impl<'a, T: Projection>
    EffectReentryEnvironment<'a, (), Operation, (), usize, u64, Root<'a>, Rc<Group<'a, T>>>
    for Reentry<'_, 'a, T>
{
    fn restore_capture(
        &self,
        id: &u64,
        domain: &Root<'a>,
        capture: Self::Capture,
        fuel: &mut Fuel,
        limits: EffectEvaluationLimits,
    ) -> Result<RestoredEffectBindings<'a, Self::Result>, CalculationFailure<Self::Error>> {
        self.restored
            .restore_capture(id, domain, capture, fuel, limits)
    }
    fn bind_reply(
        &self,
        id: &u64,
        domain: &Root<'a>,
        reply: Rc<Group<'a, T>>,
        fuel: &mut Fuel,
    ) -> Result<PureValue<Self::Result>, CalculationFailure<Self::Error>> {
        if std::ptr::eq(domain, self.domain) {
            self.next.bind_reply(id, domain, reply, fuel)
        } else {
            self.restored.bind_reply(id, domain, reply, fuel)
        }
    }
}
impl<'a, T: Projection> EffectSessionEnvironment<'a, 'a, (), Operation, (), usize>
    for Reentry<'_, 'a, T>
{
    type Identity = u64;
    type Declaration = Root<'a>;
    type Reply = Rc<Group<'a, T>>;
    type Dispatch = Work<'a, T>;
    fn correlate_request(
        &self,
        (node, work): Self::Request,
        _: &mut Fuel,
    ) -> EffectCorrelation<'a, u64, Root<'a>, Self::Dispatch, Self::Error> {
        self.next.active.authorize(&self.next.active.key(90))?;
        if !std::ptr::eq(node, self.domain.node)
            || !std::ptr::eq(self.domain.host, self.next.active)
            || self.correlated.get() != 0
        {
            return Err("successor correspondence".into());
        }
        self.correlated.set(1);
        Ok(CorrelatedEffectRequest {
            identity: self.next.active.key(90),
            declaration: self.domain,
            dispatch: work,
        })
    }
}

fn checkpoint<T: Projection>(
    first: GroupKind,
    second: GroupKind,
    active: GroupKind,
    frontier: usize,
    order: [usize; 3],
    next: GroupKind,
) -> Vec<u8> {
    let text = program::<T>(first, second, active);
    let tail = format!(
        "{}(m0: operation0(value: field(value: seed, name: \"value\")), \
                                m1: operation1(value: field(value: member(value: second_alias, name: \"m1\"), name: \"value\")), \
                                m2: operation2(value: output))",
        if next == GroupKind::Sequence {
            "seq"
        } else {
            "all"
        },
    );
    let final_body = "choose(when: false, then: operation9(), otherwise: output)";
    assert_eq!(text.matches(final_body).count(), 1);
    let text = text.replace(final_body, &tail);
    let tree = source::compile_model_with_result::<T>(&text, None, 31, &[7, 8], 12, 4, Some(next))
        .unwrap();
    let Initial::Saved(bytes) = initial_tree::<T>(tree, 4, active, frontier, order, None, true)
    else {
        panic!("source checkpoint")
    };
    bytes
}

#[derive(Clone, Copy, PartialEq)]
enum Stop {
    None,
    BeforeReentry,
    AfterRequest,
    CancelRequest,
}
#[derive(Debug, PartialEq)]
struct Outcome {
    values: Option<Vec<ScalarValue>>,
    remaining: u64,
    resumed: usize,
    dispatched: usize,
    end: EffectSessionEnd,
}
fn run<T: Projection>(saved: &Saved<T>, order: [usize; 3], borrowed: bool, stop: Stop) -> Outcome {
    let hosts: Vec<_> = (1..=4)
        .map(|generation| {
            let host = Host::new(3);
            host.generation.set(generation);
            host
        })
        .collect();
    let scope = LocalExecutionScope::new();
    let lease = scope.lease();
    for host in &hosts {
        host.lease.replace(Some(lease.clone()));
    }
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let next_node = group_sites_with_count(&saved.frames.last().unwrap().body, 1)[0];
    let current_schemas = schemas::<T>(&hosts[2], &parameters, &saved.tree);
    let next_schemas = schemas::<T>(&hosts[3], &parameters, next_node);
    let mut current = adapter(
        &hosts[0],
        &hosts[2],
        &current_schemas,
        Some(&saved.captured),
    );
    configure(&mut current, &hosts[1], Some(&saved.additional[0]));
    let mut next = adapter(&hosts[0], &hosts[3], &next_schemas, None);
    configure(&mut next, &hosts[1], None);
    let current_domain = Root {
        host: &hosts[2],
        node: &saved.tree,
    };
    let next_domain = Root {
        host: &hosts[3],
        node: next_node,
    };
    let env = Reentry {
        restored: &current,
        next: &next,
        domain: &next_domain,
        correlated: Cell::new(0),
    };
    let mut session = Session::restore_pending(
                                scope, hosts[2].key(90), &current_domain,
                                saved.frames.iter().map(|frame| SavedEffectReturnFrame {
                                    name: &frame.name, body: &frame.body, capture: Capture::Saved(frame),
                                }).collect(),
                                Fuel::new(saved.remaining),
                                |id, domain, frames, fuel| {
                                    hosts[2].authorize(id)?;
                                    if *id != hosts[2].key(90) || !std::ptr::eq(domain, &current_domain)
                                        || fuel.remaining() != saved.remaining || frames.len() != saved.frames.len()
                                        || !frames.iter().zip(&saved.frames).all(|(frame, original)| {
                                            frame.name == original.name && std::ptr::eq(frame.body, &original.body)
                                                && matches!(frame.capture, Capture::Saved(value) if std::ptr::eq(value, original))
                                        })
                                    { return Err("checkpoint correspondence"); }
                                    Ok(())
                                }, borrowed,
                            ).unwrap();
    let mut values = None;
    let mut execute = || {
        assert!(matches!(
            session.poll(&env).unwrap(),
            EffectSessionPoll::Awaiting
        ));
        let Ok(reply) = session.with_metered_host_outcome((), |(), fuel| {
            let result = Collector::restore(saved, &current)
                .and_then(|collector| collector.complete(&current, order))
                .and_then(|rows| {
                    assemble_group_reply(&saved.tree, rows, QUEUE_LIMITS, fuel, |group, _| {
                        admit(group, &hosts[2])
                    })
                    .map(Rc::new)
                    .map_err(|_| "assembly")
                });
            if result.is_ok() {
                HostWorkOutcome::Pending(result)
            } else {
                HostWorkOutcome::Failed(result)
            }
        }) else {
            panic!("restored meter")
        };
        let Ok(reply) = reply else { return };
        let stale = reply.clone();
        session
            .try_accept(&hosts[2].key(90), reply, &hosts[2])
            .unwrap();
        if stop == Stop::BeforeReentry {
            hosts[3].granted.set(false);
        }
        let work = match session.poll(&env) {
            Ok(EffectSessionPoll::Request(work)) => work,
            Err(_) => return,
            _ => panic!("restored source must select its fourth group"),
        };
        assert_eq!(
            (
                env.correlated.get(),
                hosts[3].preparations.get(),
                hosts[3].dispatches.get()
            ),
            (1, 3, 0)
        );
        assert_eq!(
            (
                current.captured.restored.get(),
                current.captured.rebuilt.get()
            ),
            (2, 2)
        );
        let fuel = session.fuel_remaining();
        let pointer = Rc::as_ptr(&stale);
        let refused = session
            .try_accept(&hosts[2].key(90), stale, &hosts[3])
            .unwrap_err();
        assert_eq!(Rc::as_ptr(&refused.reply), pointer);
        // Even with the current identity, an old group's domain is not a new receipt.
        let refused = session
            .try_accept(&hosts[3].key(90), refused.reply, &hosts[3])
            .unwrap_err();
        assert_eq!(Rc::as_ptr(&refused.reply), pointer);
        assert_eq!(session.fuel_remaining(), fuel);
        assert!(matches!(
            session.poll(&env).unwrap(),
            EffectSessionPoll::Awaiting
        ));
        if stop == Stop::CancelRequest {
            let Ok(work) = session.with_host_outcome(work, HostWorkOutcome::Cancelled) else {
                panic!()
            };
            assert!(!lease.is_open());
            drop(work);
            return;
        }
        if stop == Stop::AfterRequest {
            hosts[3].granted.set(false);
        }
        let Ok(reply) = session.with_metered_host_outcome(work, |work, fuel| {
            let result = hosts[3].authorize(&hosts[3].key(90)).and_then(|()| {
                let rows = collect_group(&next, work);
                assemble_group_reply(next_node, rows, QUEUE_LIMITS, fuel, |group, _| {
                    admit(group, &hosts[3])
                })
                .map(Rc::new)
                .map_err(|_| "successor assembly")
            });
            if result.is_ok() {
                HostWorkOutcome::Pending(result)
            } else {
                HostWorkOutcome::Failed(result)
            }
        }) else {
            panic!("successor meter")
        };
        let Ok(reply) = reply else { return };
        session
            .try_accept(&hosts[3].key(90), reply, &hosts[3])
            .unwrap();
        match session.poll(&env) {
            Ok(EffectSessionPoll::Value(PureValue::Result(View::Group(group)))) => {
                assert!(std::ptr::eq(group.group(), next_node));
                values = Some(
                    group
                        .members()
                        .iter()
                        .map(|row| row.as_parts().4.data.scalar())
                        .collect(),
                );
            }
            Err(_) => (),
            _ => panic!("native final reply"),
        }
    };
    execute();
    assert!(!lease.is_open());
    let EffectSessionStatus::Terminal(end) = session.status() else {
        panic!("terminal owner")
    };
    let remaining = session.fuel_remaining();
    let counts: Vec<_> = hosts
        .iter()
        .map(|host| (host.preparations.get(), host.dispatches.get()))
        .collect();
    assert_eq!(&counts[..2], &[(0, 0), (0, 0)]);
    assert_eq!(counts[2].0, 0);
    assert_eq!(
        counts[2].1,
        saved
            .rows
            .iter()
            .filter(|row| matches!(row, SavedRow::Prepared(_)))
            .count()
    );
    assert!(
        matches!(session.poll(&env).unwrap(), EffectSessionPoll::Terminal(value) if value == end)
    );
    assert!(
        session
            .with_host_outcome((), |()| -> HostWorkOutcome<()> { panic!("sealed work") })
            .is_err()
    );
    assert_eq!(session.fuel_remaining(), remaining);
    assert_eq!(
        counts,
        hosts
            .iter()
            .map(|host| (host.preparations.get(), host.dispatches.get()))
            .collect::<Vec<_>>()
    );
    Outcome {
        values,
        remaining,
        resumed: env.correlated.get(),
        dispatched: hosts[3].dispatches.get(),
        end,
    }
}

#[test]
fn decoded_source_frames_continue_to_a_distinct_host_without_replaying_settled_groups() {
    fn check<T: Projection>() {
        let mut count = 0;
        cases(|first, second, active, frontier, order| {
            for next in KINDS {
                let bytes = checkpoint::<T>(first, second, active, frontier, order, next);
                let saved = decode::<T>(&bytes, &bytes).unwrap();
                let owned = run(&saved, order, false, Stop::None);
                assert_eq!(owned, run(&saved, order, true, Stop::None));
                assert_eq!(
                    owned.values,
                    Some((0..3).map(|i| T::sample(i).scalar()).collect())
                );
                assert_eq!(
                    (owned.resumed, owned.dispatched, owned.end),
                    (1, 3, EffectSessionEnd::Completed)
                );
                count += 1;
            }
        });
        assert_eq!(count, 440);
    }
    check::<u64>();
    check::<String>();
}
#[test]
fn decoded_successors_share_the_checkpoint_meter_at_every_cutoff() {
    fn check<T: Projection>() {
        for active in KINDS {
            for next in KINDS {
                let bytes = checkpoint::<T>(
                    GroupKind::Sequence,
                    GroupKind::Parallel,
                    active,
                    1,
                    [2, 0, 1],
                    next,
                );
                let mut saved = decode::<T>(&bytes, &bytes).unwrap();
                let used = saved.remaining - run(&saved, [2, 0, 1], false, Stop::None).remaining;
                for budget in 0..=used + 1 {
                    assert!(budget <= saved.captured.remaining);
                    saved.remaining = budget; // Test-only reduced grant, never a refill.
                    let result = run(&saved, [2, 0, 1], false, Stop::None);
                    assert_eq!(result, run(&saved, [2, 0, 1], true, Stop::None));
                    assert_eq!(result.values.is_some(), budget >= used);
                    assert_eq!(
                        result.end,
                        if budget >= used {
                            EffectSessionEnd::Completed
                        } else {
                            EffectSessionEnd::Failed
                        }
                    );
                }
            }
        }
    }
    check::<u64>();
    check::<String>();
}
#[test]
fn decoded_successor_revocation_and_cancellation_stop_before_new_dispatch() {
    fn check<T: Projection>() {
        for active in KINDS {
            for next in KINDS {
                let bytes = checkpoint::<T>(
                    GroupKind::Parallel,
                    GroupKind::Sequence,
                    active,
                    1,
                    [1, 2, 0],
                    next,
                );
                let saved = decode::<T>(&bytes, &bytes).unwrap();
                for stop in [Stop::BeforeReentry, Stop::AfterRequest, Stop::CancelRequest] {
                    for borrowed in [false, true] {
                        let result = run(&saved, [1, 2, 0], borrowed, stop);
                        assert!(result.values.is_none());
                        assert_eq!(result.dispatched, 0);
                        assert_eq!(result.resumed, usize::from(stop != Stop::BeforeReentry));
                        assert_eq!(
                            result.end,
                            if stop == Stop::CancelRequest {
                                EffectSessionEnd::Cancelled
                            } else {
                                EffectSessionEnd::Failed
                            }
                        );
                    }
                }
            }
        }
    }
    check::<u64>();
    check::<String>();
}
