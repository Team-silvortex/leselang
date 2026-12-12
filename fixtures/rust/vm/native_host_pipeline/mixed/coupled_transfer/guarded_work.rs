use super::*;
use leselang_vm::native::HostWorkOutcome;

#[derive(Clone, Copy, Debug)]
enum Program {
    Mixed(&'static str, &'static str),
    Final(&'static str, bool),
}
fn programs() -> Vec<Program> {
    let mut programs = Vec::new();
    for first in ["seq", "all", "repeat"] {
        for last in ["seq", "all"] {
            programs.push(Program::Mixed(first, last));
        }
        for prefix in [false, true] {
            programs.push(Program::Final(first, prefix));
        }
    }
    programs
}
#[derive(Clone, Copy, Debug, PartialEq)]
enum WorkFault {
    Refused,
    Revoked,
    Cancelled,
    Unwind,
}
#[derive(Default, Debug, PartialEq)]
struct WorkTrace {
    boundaries: usize,
    children: usize,
    charges: u64,
    entered: usize,
    stopped: Option<(usize, u64)>,
    injected: Option<WorkFault>,
}

fn baseline<P: MixedProfile>(program: Program, budget: u64) -> FinalOutcome {
    match program {
        Program::Mixed(first, last) => {
            let result = run_with_transfer::<P>(first, last, budget, false);
            FinalOutcome {
                end: EffectSessionStatus::Terminal(if result.value.is_some() {
                    EffectSessionEnd::Completed
                } else {
                    EffectSessionEnd::Failed
                }),
                rows: result.value.map(|value| vec![value]),
                remaining: result.remaining,
                invocations: result.invocations,
                requests: result.requests,
            }
        }
        Program::Final(kind, prefix) => run_final::<P>(kind, prefix, budget, false, None, None).0,
    }
}

// The parent moves only while quiescent. Once native work borrows the
// VM and its meter, only child collectors may checkpoint inside it.
fn run<P: MixedProfile>(
    program: Program,
    budget: u64,
    restore_parent: bool,
    meter_work: bool,
    fault: Option<(usize, WorkFault)>,
) -> (FinalOutcome, WorkTrace) {
    let mut output = None;
    fixture::<P>(|host, scope| {
        let sibling = LocalExecutionScope::new();
        let source = match program {
            Program::Mixed(first, last) => P::program(first, last),
            Program::Final(kind, prefix) => final_program::<P>(kind, prefix),
        };
        let node = compile(&source, &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut owner = scope.bind(Some(Vm::new(&node, Vec::new(), Fuel::new(budget), STACK)));
        let mut trace = WorkTrace::default();
        let mut values = None;
        for _ in 0..=4 {
            let (scope, slot) = owner.as_parts_mut();
            let polled = slot.as_mut().unwrap().poll_in_scope(&runtime, scope);
            match polled {
                Ok(EffectSessionPoll::Request(active)) => {
                    let identity = active.plan.id();
                    if restore_parent {
                        handoff(slot, scope, &runtime, active.plan, Fault::None).unwrap();
                    }
                    let vm = slot.as_mut().unwrap();
                    let collected = catch_unwind(AssertUnwindSafe(|| {
                        vm.with_metered_host_outcome_in_scope(
                            active,
                            |active, fuel| {
                                trace.entered += 1;
                                let result = runtime.collect_with_checkpoint(
                                    active,
                                    true,
                                    Some(scope),
                                    |phase| {
                                        let cut = trace.boundaries;
                                        trace.boundaries += 1;
                                        trace.children +=
                                            usize::from(phase == TransferPhase::ChildAdmission);
                                        let stopped =
                                            (host.invoked.borrow().len(), host.serial.get());
                                        if meter_work {
                                            if fuel.charge(1).is_err() {
                                                trace.stopped = Some(stopped);
                                                return Err(Refusal);
                                            }
                                            trace.charges += 1;
                                        }
                                        if let Some((at, injected)) = fault
                                            && at == cut
                                        {
                                            trace.stopped = Some(stopped);
                                            trace.injected = Some(injected);
                                            match injected {
                                                WorkFault::Revoked => {
                                                    scope.close();
                                                }
                                                WorkFault::Unwind => {
                                                    panic!("native collection unwind")
                                                }
                                                WorkFault::Refused | WorkFault::Cancelled => {}
                                            }
                                            return Err(Refusal);
                                        }
                                        Ok(())
                                    },
                                );
                                match result {
                                    Ok(reply) => HostWorkOutcome::Pending(Ok(reply)),
                                    Err(error) => {
                                        if trace.injected == Some(WorkFault::Cancelled) {
                                            HostWorkOutcome::Cancelled(Err(error))
                                        } else {
                                            HostWorkOutcome::Failed(Err(error))
                                        }
                                    }
                                }
                            },
                            scope,
                        )
                    }));
                    let reply = match collected {
                        Ok(Ok(Ok(reply))) => reply,
                        Ok(Ok(Err(_))) | Err(_) => {
                            let end = match trace.injected {
                                Some(WorkFault::Unwind) => EffectSessionEnd::HostUncertain,
                                Some(WorkFault::Cancelled) => EffectSessionEnd::Cancelled,
                                _ => EffectSessionEnd::Failed,
                            };
                            assert_eq!(vm.status(), EffectSessionStatus::Terminal(end));
                            assert!(!scope.is_open());
                            assert!(runtime.authorize(&identity).is_err());
                            assert_eq!(
                                trace.stopped,
                                Some((host.invoked.borrow().len(), host.serial.get()))
                            );
                            break;
                        }
                        Ok(Err(_)) => panic!("pending work was not entered"),
                    };
                    assert!(scope.is_open());
                    assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                    let remaining = vm.fuel_remaining();
                    let address = &*reply.buffer as *const u8;
                    let mut stale = identity.clone();
                    stale.serial = 0;
                    let reply = vm
                        .try_accept_in_scope(&stale, reply, &runtime, scope)
                        .unwrap_err()
                        .reply;
                    assert_eq!(&*reply.buffer as *const u8, address);
                    assert_eq!(vm.fuel_remaining(), remaining);
                    assert!(scope.is_open());
                    vm.try_accept_in_scope(&identity, reply, &runtime, scope)
                        .unwrap();
                    assert_eq!(vm.status(), EffectSessionStatus::Ready);
                    assert_eq!(vm.fuel_remaining(), remaining);
                }
                Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => {
                    assert!(matches!(program, Program::Mixed(_, _)));
                    values = Some(vec![value]);
                    break;
                }
                Ok(EffectSessionPoll::Value(PureValue::Result(View::Group(_, group)))) => {
                    assert!(matches!(program, Program::Final(_, _)));
                    values = Some(
                        group
                            .members()
                            .iter()
                            .map(|row| match P::bind(row.as_parts().4.value.clone()) {
                                PureValue::Scalar(value) => value,
                                PureValue::Result(value) => P::field(&value, "text").unwrap(),
                            })
                            .collect(),
                    );
                    break;
                }
                Err(_) => {
                    assert_eq!(
                        slot.as_ref().unwrap().status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                    break;
                }
                _ => panic!("unexpected guarded pipeline state"),
            }
        }
        assert!(!owner.is_open());
        assert!(sibling.is_open());
        let invocations = host.invoked.borrow().clone();
        let requests = host.serial.get();
        let (scope, slot) = owner.as_parts_mut();
        let vm = slot.as_mut().unwrap();
        let end = vm.status();
        let remaining = vm.fuel_remaining();
        // Verify the retained parent is already sealed, without a
        // coordinator close/cancel call repairing its lifecycle.
        let input = Box::new(19);
        let address = &*input as *const i32;
        let input = vm
            .with_host_work_in_scope::<_, ()>(
                input,
                |_| panic!("terminal work must not replay"),
                scope,
            )
            .unwrap_err();
        assert_eq!(&*input as *const i32, address);
        assert!(matches!(
            vm.poll_in_scope(&runtime, scope).unwrap(),
            EffectSessionPoll::Terminal(_)
        ));
        assert_eq!(vm.status(), end);
        assert_eq!(vm.fuel_remaining(), remaining);
        assert_eq!(*host.invoked.borrow(), invocations);
        assert_eq!(host.serial.get(), requests);
        output = Some((
            FinalOutcome {
                rows: values,
                remaining,
                invocations,
                requests,
                end,
            },
            trace,
        ));
    });
    output.unwrap()
}

#[test]
fn restored_guarded_work_matches_original_source_pipelines_at_every_fuel_cutoff() {
    fn check<P: MixedProfile>() {
        for program in programs() {
            let expected = baseline::<P>(program, 10_000);
            let (actual, trace) = run::<P>(program, 10_000, true, false, None);
            assert_eq!(actual, expected);
            assert!(trace.children > 0);
            assert!(trace.entered > 0);
            assert_eq!(trace.charges, 0);
            for budget in 0..=10_001 - expected.remaining {
                assert_eq!(
                    run::<P>(program, budget, true, false, None).0,
                    baseline::<P>(program, budget),
                    "{program:?} fuel={budget}",
                );
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn restored_guarded_native_work_and_reentry_share_every_meter_cutoff() {
    fn check<P: MixedProfile>() {
        for program in programs() {
            let unmetered = baseline::<P>(program, 10_000);
            let (baseline, trace) = run::<P>(program, 10_000, false, true, None);
            assert_eq!(baseline.rows, unmetered.rows);
            assert_eq!(baseline.invocations, unmetered.invocations);
            assert_eq!(baseline.requests, unmetered.requests);
            assert_eq!(baseline.remaining + trace.charges, unmetered.remaining);
            assert_eq!(trace.charges, trace.boundaries as u64);
            let needed = 10_000 - baseline.remaining;
            assert_eq!(
                run::<P>(program, 10_000, true, true, None),
                (baseline, trace)
            );
            for budget in 0..=needed + 1 {
                assert_eq!(
                    run::<P>(program, budget, true, true, None),
                    run::<P>(program, budget, false, true, None),
                    "{program:?} fuel={budget}",
                );
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn every_native_work_fault_seals_restored_parents_without_manual_cancellation() {
    fn check<P: MixedProfile>() {
        for program in programs() {
            for metered in [false, true] {
                let (_, trace) = run::<P>(program, 10_000, true, metered, None);
                for cut in 0..trace.boundaries {
                    for fault in [
                        WorkFault::Refused,
                        WorkFault::Revoked,
                        WorkFault::Cancelled,
                        WorkFault::Unwind,
                    ] {
                        let (result, observed) =
                            run::<P>(program, 10_000, true, metered, Some((cut, fault)));
                        assert!(result.rows.is_none());
                        assert_eq!(observed.boundaries, cut + 1);
                        assert_eq!(observed.injected, Some(fault));
                        assert_eq!(
                            (result, observed),
                            run::<P>(program, 10_000, false, metered, Some((cut, fault)),),
                            "{program:?} cut={cut} {fault:?} metered={metered}",
                        );
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}
