use super::*;
use leselang_hir::{
    effect_session::{
        EffectCorrelation, EffectSessionAcceptance, EffectSessionEnd, EffectSessionEnvironment,
        EffectSessionPoll, EffectSessionStatus, HostWorkOutcome,
    },
    effect_stack_session::{
        StackedEffectSession, StackedEffectSessionPollResult, StackedSessionRestoreError,
    },
    local_effect_session::LocalStackedEffectSession,
};
use leselang_runtime_core::{LocalExecutionScope, ScopedLocalExecution};

// This bounded source family has only pure return bodies after its third group.
// A new effect must not silently acquire a fabricated root declaration.
impl<'a: 's, 's, T: Projection> EffectSessionEnvironment<'a, 's, (), Operation, (), usize>
    for Adapter<'a, T>
{
    type Identity = u64;
    type Declaration = Root<'a>;
    type Reply = Rc<Group<'a, T>>;
    type Dispatch = Work<'a, T>;
    fn correlate_request(
        &self,
        _: Self::Request,
        _: &mut Fuel,
    ) -> EffectCorrelation<'s, u64, Root<'a>, Self::Dispatch, &'static str> {
        Err("bounded return fixture has no successor".into())
    }
}
type OwnedSession<'a, 's, T> = LocalStackedEffectSession<
    'a,
    's,
    (),
    Operation,
    (),
    usize,
    View<'a, T>,
    Capture<'a, T>,
    u64,
    Root<'a>,
    Rc<Group<'a, T>>,
>;
type RawSession<'a, 's, T> = StackedEffectSession<
    'a,
    's,
    (),
    Operation,
    (),
    usize,
    View<'a, T>,
    Capture<'a, T>,
    u64,
    Root<'a>,
    Rc<Group<'a, T>>,
>;
// Fixture-only routing: both owners execute the same saved graphs,
// collectors and meter. There is no interpreter in this adapter.
enum Session<'a, 's, T> {
    Owned(OwnedSession<'a, 's, T>),
    Borrowed(ScopedLocalExecution<RawSession<'a, 's, T>>),
}
impl<'a: 's, 's, T: Projection> Session<'a, 's, T> {
    fn restore_pending(
        scope: LocalExecutionScope,
        identity: u64,
        declaration: &'s Root<'a>,
        frames: Vec<SavedEffectReturnFrame<'a, Node, Capture<'a, T>>>,
        fuel: Fuel,
        admit: impl FnOnce(
            &u64,
            &'s Root<'a>,
            &[SavedEffectReturnFrame<'a, Node, Capture<'a, T>>],
            &Fuel,
        ) -> Result<(), &'static str>,
        borrowed: bool,
    ) -> Result<Self, StackedSessionRestoreError<&'static str>> {
        if borrowed {
            let vm = RawSession::restore_pending_in_scope(
                identity,
                declaration,
                frames,
                fuel,
                STACK,
                admit,
                &scope,
            )?;
            Ok(Self::Borrowed(scope.bind(vm)))
        } else {
            OwnedSession::restore_pending(scope, identity, declaration, frames, fuel, STACK, admit)
                .map(Self::Owned)
        }
    }
    fn status(&self) -> EffectSessionStatus {
        match self {
            Self::Owned(vm) => vm.status(),
            Self::Borrowed(owner) => owner.value().status(),
        }
    }
    fn fuel_remaining(&self) -> u64 {
        match self {
            Self::Owned(vm) => vm.fuel_remaining(),
            Self::Borrowed(owner) => owner.value().fuel_remaining(),
        }
    }
    fn cancel(&mut self) -> bool {
        match self {
            Self::Owned(vm) => vm.cancel(),
            Self::Borrowed(owner) => {
                let (scope, vm) = owner.as_parts_mut();
                vm.cancel_in_scope(scope)
            }
        }
    }
    fn poll<E>(
        &mut self,
        env: &E,
    ) -> StackedEffectSessionPollResult<View<'a, T>, Work<'a, T>, &'static str>
    where
        E: EffectSessionEnvironment<
                'a,
                's,
                (),
                Operation,
                (),
                usize,
                Identity = u64,
                Declaration = Root<'a>,
                Reply = Rc<Group<'a, T>>,
                Dispatch = Work<'a, T>,
            > + EffectEvaluationEnvironment<'a, (), Operation, (), usize, Capture = Capture<'a, T>>
            + PureEvaluationEnvironment<(), Operation, Result = View<'a, T>, Error = &'static str>,
    {
        match self {
            Self::Owned(vm) => vm.poll(env),
            Self::Borrowed(owner) => {
                let (scope, vm) = owner.as_parts_mut();
                vm.poll_in_scope(env, scope)
            }
        }
    }
    fn try_accept(
        &mut self,
        identity: &u64,
        reply: Rc<Group<'a, T>>,
        authority: &Host,
    ) -> EffectSessionAcceptance<Rc<Group<'a, T>>, &'static str, &'static str> {
        match self {
            Self::Owned(vm) => vm.try_accept(identity, reply, authority),
            Self::Borrowed(owner) => {
                let (scope, vm) = owner.as_parts_mut();
                vm.try_accept_in_scope(identity, reply, authority, scope)
            }
        }
    }
    fn with_host_outcome<Input, Output>(
        &mut self,
        input: Input,
        work: impl FnOnce(Input) -> HostWorkOutcome<Output>,
    ) -> Result<Output, Input> {
        match self {
            Self::Owned(vm) => vm.with_host_outcome(input, work),
            Self::Borrowed(owner) => {
                let (scope, vm) = owner.as_parts_mut();
                vm.with_host_outcome_in_scope(input, work, scope)
            }
        }
    }
    fn with_metered_host_outcome<Input, Output>(
        &mut self,
        input: Input,
        work: impl FnOnce(Input, &mut Fuel) -> HostWorkOutcome<Output>,
    ) -> Result<Output, Input> {
        match self {
            Self::Owned(vm) => vm.with_metered_host_outcome(input, work),
            Self::Borrowed(owner) => {
                let (scope, vm) = owner.as_parts_mut();
                vm.with_metered_host_outcome_in_scope(input, work, scope)
            }
        }
    }
}
enum Collector<'a, T> {
    Sequence(QueueState<'a, T>),
    Parallel(Barrier<'a, T>, Vec<Option<Input<T>>>),
}
impl<'a, T: Projection> Collector<'a, T> {
    fn restore(saved: &'a Saved<T>, env: &Adapter<'a, T>) -> Result<Self, &'static str> {
        match &saved.tree {
            Node::Group {
                group_kind: GroupKind::Sequence,
                ..
            } => restored_queue(saved, env).map(Self::Sequence),
            Node::Group {
                group_kind: GroupKind::Parallel,
                ..
            } => parallel::restore_barrier(saved, env)
                .map(|(queue, inbox)| Self::Parallel(queue, inbox)),
            _ => Err("pending group"),
        }
    }
    fn complete(
        self,
        env: &Adapter<'a, T>,
        order: [usize; 3],
    ) -> Result<Vec<Row<'a, T>>, &'static str> {
        match self {
            Self::Sequence((queue, rows, inbox)) => collect_sequence(env, queue, rows, inbox),
            Self::Parallel(mut queue, mut inbox) => {
                parallel::complete(env, &mut queue, &mut inbox, order)
            }
        }
    }
    fn cancel(mut self, env: &Adapter<'a, T>, lease: &LocalExecutionLease) {
        assert!(!lease.is_open());
        assert!(env.active.authorize(&env.active.key(0)).is_err());
        let input = input::<T>(0, &env.captured.drops);
        let address = &*input.data as *const T;
        match &mut self {
            Self::Sequence((queue, _, _)) => {
                queue.cancel();
                let rejected = queue
                    .try_accept::<_, T, _>(&env.active.key(0), input, env.active)
                    .unwrap_err();
                assert_eq!(&*rejected.reply.data as *const T, address);
                assert!(matches!(
                    env.poll(queue).unwrap(),
                    SequencePoll::Terminal(_)
                ));
            }
            Self::Parallel(queue, _) => {
                queue.cancel();
                let rejected = queue
                    .try_accept::<T, _>(0, &env.active.key(0), input, env.active)
                    .unwrap_err();
                assert_eq!(&*rejected.reply.data as *const T, address);
                assert!(matches!(queue.poll().unwrap(), ParallelPoll::Terminal(_)));
            }
        }
        drop(self);
        env.inventory.borrow_mut().clear();
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Stop {
    None,
    BeforeCollection,
    AfterAssembly,
    AfterAcceptance,
    DropOwner,
    DenyCollector,
    DenyCapture,
    DenyOuter,
}

fn run<T: Projection>(
    saved: &Saved<T>,
    order: [usize; 3],
    stop: Stop,
    borrowed: bool,
) -> Option<Report> {
    let first = Host::new(3);
    let second = Host::new(3);
    second.generation.set(2);
    let active = Host::new(3);
    active.generation.set(3);
    let scope = LocalExecutionScope::new();
    let lease = scope.lease();
    for host in [&first, &second, &active] {
        host.lease.replace(Some(lease.clone()));
    }
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<T>(&active, &parameters, &saved.tree);
    let mut env = adapter(&first, &active, &schemas, Some(&saved.captured));
    configure(&mut env, &second, Some(&saved.additional[0]));
    let domain = Root {
        host: &active,
        node: &saved.tree,
    };
    let mut session = Session::restore_pending(
                            scope, active.key(90), &domain,
                            saved.frames.iter().map(|frame| SavedEffectReturnFrame {
                                name: &frame.name, body: &frame.body, capture: Capture::Saved(frame),
                            }).collect(), Fuel::new(saved.remaining),
                            |id, declaration, frames, fuel| {
                                active.authorize(id)?;
                                if *id != active.key(90) || !std::ptr::eq(declaration, &domain)
                                    || fuel.remaining() != saved.remaining || frames.len() != saved.frames.len()
                                { return Err("pending correspondence"); }
                                for (frame, original) in frames.iter().zip(&saved.frames) {
                                    if frame.name != original.name || !std::ptr::eq(frame.body, &original.body)
                                        || !matches!(frame.capture, Capture::Saved(value) if std::ptr::eq(value, original))
                                    { return Err("return correspondence"); }
                                }
                                Ok(())
                            }, borrowed,
                        ).unwrap();
    assert!(matches!(
        session.poll(&env).unwrap(),
        EffectSessionPoll::Awaiting
    ));
    let Ok(collector) = session.with_host_outcome((), |()| match Collector::restore(saved, &env) {
        Ok(collector) => HostWorkOutcome::Pending(Ok(collector)),
        Err(error) => HostWorkOutcome::Failed(Err(error)),
    }) else {
        panic!("pending owner")
    };
    let collector = collector.unwrap();
    assert_eq!(session.fuel_remaining(), saved.remaining);
    if stop == Stop::DenyCollector {
        active.granted.set(false);
    }
    if stop == Stop::DenyCapture {
        first.domains[2].denied.set(true);
    }
    if stop == Stop::DenyOuter {
        env.captured.deny_outer.set(true);
    }
    if matches!(stop, Stop::BeforeCollection | Stop::DropOwner) {
        if stop == Stop::DropOwner {
            drop(session);
        } else {
            let Ok(collector) = session.with_host_outcome(collector, HostWorkOutcome::Cancelled)
            else {
                panic!()
            };
            assert_eq!(
                session.status(),
                EffectSessionStatus::Terminal(EffectSessionEnd::Cancelled)
            );
            assert_eq!(session.fuel_remaining(), saved.remaining);
            collector.cancel(&env, &lease);
            assert!(!session.cancel());
            assert_eq!(
                (
                    active.dispatches.get(),
                    env.captured.restored.get(),
                    env.captured.rebuilt.get()
                ),
                (0, 0, 0)
            );
            return None;
        }
        collector.cancel(&env, &lease);
        assert_eq!(
            (
                active.dispatches.get(),
                env.captured.restored.get(),
                env.captured.rebuilt.get()
            ),
            (0, 0, 0)
        );
        return None;
    }
    let Ok(assembled) = session.with_metered_host_outcome(collector, |collector, fuel| {
        let result = collector
            .complete(&env, order)
            .map_err(Failure::Native)
            .and_then(|rows| {
                assemble_group_reply(&saved.tree, rows, QUEUE_LIMITS, fuel, |group, _| {
                    admit(group, &active)
                })
                .map(Rc::new)
                .map_err(|error| match error {
                    GroupReplyError::Fuel => Failure::Fuel,
                    GroupReplyError::Native(error) => Failure::Native(error),
                    _ => panic!("assembly structure"),
                })
            });
        if result.is_ok() {
            HostWorkOutcome::Pending(result)
        } else {
            HostWorkOutcome::Failed(result)
        }
    }) else {
        panic!("meter owner")
    };
    let value = match assembled {
        Err(error) => {
            assert_eq!(
                session.status(),
                EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
            );
            assert!(!lease.is_open());
            env.inventory.borrow_mut().clear();
            Err(error)
        }
        Ok(reply) => {
            let remaining = session.fuel_remaining();
            assert_eq!(remaining, saved.remaining - 4);
            let pointer = Rc::as_ptr(&reply);
            let wrong = session.try_accept(&999, reply, &active).unwrap_err();
            assert_eq!(Rc::as_ptr(&wrong.reply), pointer);
            assert!(lease.is_open());
            if stop == Stop::AfterAssembly {
                assert!(session.cancel());
                drop(wrong);
            } else {
                session
                    .try_accept(&active.key(90), wrong.reply, &active)
                    .unwrap();
                assert_eq!(session.fuel_remaining(), remaining);
                if stop == Stop::AfterAcceptance {
                    assert!(session.cancel());
                }
            }
            if matches!(stop, Stop::AfterAssembly | Stop::AfterAcceptance) {
                assert!(!lease.is_open());
                assert!(matches!(
                    session.poll(&env).unwrap(),
                    EffectSessionPoll::Terminal(EffectSessionEnd::Cancelled)
                ));
                assert_eq!(session.fuel_remaining(), remaining);
                assert_eq!(
                    (
                        env.captured.restored.get(),
                        env.captured.projected.get(),
                        env.captured.rebuilt.get()
                    ),
                    (0, 0, 0)
                );
                assert_eq!(
                    active.dispatches.get(),
                    saved
                        .rows
                        .iter()
                        .filter(|r| matches!(r, SavedRow::Prepared(_)))
                        .count()
                );
                return None;
            }
            match session.poll(&env) {
                Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => Ok(value),
                Err(CalculationFailure::External(EffectStackFault::Control(
                    EffectEvaluationFault::Pure(PureEvaluationFault::FuelExhausted),
                ))) => Err(Failure::Fuel),
                Err(CalculationFailure::External(EffectStackFault::Control(
                    EffectEvaluationFault::Native(error),
                ))) => Err(Failure::Native(error)),
                _ => panic!("bounded return"),
            }
        }
    };
    assert!(!lease.is_open());
    assert!(!session.cancel());
    assert!(env.inventory.borrow().iter().all(Option::is_none));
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
    let unpublished = saved
        .rows
        .iter()
        .filter(|r| matches!(r, SavedRow::Prepared(_)))
        .count();
    if stop == Stop::DenyCollector {
        assert_eq!(active.dispatches.get(), 0);
    } else {
        assert_eq!(active.dispatches.get(), unpublished);
    }
    Some(Report {
        value,
        remaining: session.fuel_remaining(),
        restored: env.captured.restored.get(),
        projected: env.captured.projected.get(),
    })
}

#[test]
fn owned_checkpoint_uses_one_meter_from_collectors_through_both_capture_returns() {
    fn check<T: Projection>() {
        let mut count = 0;
        cases(|first, second, active, frontier, order| {
            let Initial::Saved(bytes) =
                initial::<T>(first, second, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            for borrowed in [false, true] {
                assert_eq!(
                    run(&saved, order, Stop::None, borrowed).unwrap(),
                    restored(&saved, order, 0).unwrap()
                );
            }
            count += 1;
        });
        assert_eq!(count, 220);
    }
    check::<u64>();
    check::<String>();
}
#[test]
fn owned_checkpoint_all_fuel_cutoffs_match_the_original_manual_reentry() {
    fn check<T: Projection>() {
        cases(|first, second, active, frontier, order| {
            let Initial::Saved(bytes) =
                initial::<T>(first, second, active, frontier, order, None, true)
            else {
                panic!()
            };
            let mut saved = decode::<T>(&bytes, &bytes).unwrap();
            let needed = saved.remaining - restored(&saved, order, 0).unwrap().remaining;
            for allowance in 0..=needed + 1 {
                // Explicit test-only reduced grants; never increase the committed budget.
                assert!(allowance <= saved.captured.remaining);
                saved.remaining = allowance;
                for borrowed in [false, true] {
                    assert_eq!(
                        run(&saved, order, Stop::None, borrowed).unwrap(),
                        restored(&saved, order, 0).unwrap(),
                        "fuel={allowance}, borrowed={borrowed}"
                    );
                }
            }
        });
    }
    check::<u64>();
    check::<String>();
}
#[test]
fn owned_checkpoint_cancellation_hands_back_collectors_after_revocation() {
    fn check<T: Projection>() {
        cases(|first, second, active, frontier, order| {
            let Initial::Saved(bytes) =
                initial::<T>(first, second, active, frontier, order, None, true)
            else {
                panic!()
            };
            let saved = decode::<T>(&bytes, &bytes).unwrap();
            for stop in [
                Stop::BeforeCollection,
                Stop::AfterAssembly,
                Stop::AfterAcceptance,
                Stop::DropOwner,
            ] {
                for borrowed in [false, true] {
                    assert!(run(&saved, order, stop, borrowed).is_none());
                }
            }
        });
    }
    check::<u64>();
    check::<String>();
}
#[test]
fn owned_checkpoint_live_collector_capture_and_cold_return_denials_close_parent() {
    cases(|first, second, active, frontier, order| {
        let Initial::Saved(bytes) =
            initial::<String>(first, second, active, frontier, order, None, true)
        else {
            panic!()
        };
        let saved = decode::<String>(&bytes, &bytes).unwrap();
        for stop in [Stop::DenyCollector, Stop::DenyCapture, Stop::DenyOuter] {
            for borrowed in [false, true] {
                let report = run(&saved, order, stop, borrowed).unwrap();
                assert!(matches!(report.value, Err(Failure::Native(_))));
                assert_eq!(report.projected, 0);
                assert!(report.remaining <= saved.remaining);
                if stop != Stop::DenyCapture {
                    assert_eq!(report.restored, 0);
                }
            }
        }
    });
}

mod successor;
