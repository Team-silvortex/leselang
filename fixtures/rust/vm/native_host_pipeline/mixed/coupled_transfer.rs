use super::*;
use effect_stack::SavedEffectReturnFrame;
use std::panic::{AssertUnwindSafe, catch_unwind};

type Vm<'r, 'ir, P> = leselang_vm::native::Vm<
    'ir,
    'r,
    Node,
    View<'ir, P>,
    RestoredEffectBindings<'ir, View<'ir, P>>,
    Identity,
    Plan<'ir, P>,
    Receipt<'ir, P>,
>;
type Frame<'ir, P> = SavedEffectReturnFrame<'ir, Node, RestoredEffectBindings<'ir, View<'ir, P>>>;

#[derive(Clone, Copy, Debug)]
enum Fault {
    None,
    Closed,
    Revoked,
    Stale,
    WrongRoot,
    Capture,
    Shape,
    Unwind,
    ChildRefused,
    ChildRevoked,
    ChildUnwind,
}
impl Fault {
    fn is_child(self) -> bool {
        matches!(
            self,
            Self::ChildRefused | Self::ChildRevoked | Self::ChildUnwind
        )
    }
}
#[derive(Default)]
struct Cuts {
    parent: usize,
    child: usize,
}

// Pointer fingerprints observe moves, not a portable codec or authenticator.
// Real admission below also checks live policy and retained native results.
fn fingerprint<P: Profile>(frames: &[Frame<'_, P>]) -> Vec<usize> {
    let mut pointers = Vec::new();
    for frame in frames {
        pointers.extend([
            frame.name.as_ptr() as usize,
            frame.body as *const Node as usize,
            frame.capture.as_ptr() as usize,
            frame.capture.len(),
        ]);
        for (name, value) in &frame.capture {
            pointers.push(name.as_ptr() as usize);
            if let PureValue::Result(View::Group(_, group)) = value {
                pointers.push(Rc::as_ptr(group) as usize);
                for row in group.members() {
                    pointers.push(&*row.as_parts().4.buffer as *const u8 as usize);
                }
            }
        }
    }
    pointers
}

fn handoff<'r, 'ir: 'r, P: Profile>(
    slot: &mut Option<Vm<'r, 'ir, P>>,
    scope: &LocalExecutionScope,
    runtime: &Runtime<'r, 'ir, '_, '_, P>,
    plan: &'r Plan<'ir, P>,
    fault: Fault,
) -> Result<(), Refusal> {
    let vm = slot.take().unwrap();
    let remaining = vm.fuel_remaining();
    let serial = runtime.host.serial.get();
    let invoked = runtime.host.invoked.borrow().len();
    let (mut identity, mut declaration, mut frames, fuel, limits, final_request) =
        match vm.try_into_pending_binding() {
            Ok(pending) => {
                let frames = pending
                    .continuation
                    .into_frames()
                    .into_iter()
                    .map(|frame| {
                        let (name, body, capture) = frame.into_parts();
                        SavedEffectReturnFrame {
                            name,
                            body,
                            capture,
                        }
                    })
                    .collect();
                (
                    pending.identity,
                    pending.declaration,
                    frames,
                    pending.fuel,
                    pending.limits,
                    false,
                )
            }
            Err(vm) => {
                let pending = vm.try_into_pending_final().unwrap();
                (
                    pending.identity,
                    pending.declaration,
                    Vec::new(),
                    pending.fuel,
                    pending.limits,
                    true,
                )
            }
        };
    assert_eq!(limits, STACK);
    assert!(identity == plan.id());
    assert!(std::ptr::eq(declaration, plan));
    let original = fingerprint(&frames);
    match fault {
        Fault::Closed => {
            scope.close();
        }
        Fault::Revoked => runtime.host.granted.set(false),
        Fault::Stale => identity.revision += 1,
        Fault::WrongRoot => {
            declaration = runtime
                .plans
                .iter()
                .find(|candidate| !std::ptr::eq(*candidate, plan))
                .unwrap();
        }
        Fault::Capture => {
            frames[0].name = "foreign-capture-site";
        }
        Fault::Shape => frames[0].name = "",
        Fault::None | Fault::Unwind => {}
        Fault::ChildRefused | Fault::ChildRevoked | Fault::ChildUnwind => {
            panic!("child fault must run inside collector admission");
        }
    }
    let admissions = Cell::new(0);
    let admit =
        |identity: &Identity, declaration: &Plan<'ir, P>, frames: &[Frame<'ir, P>], fuel: &Fuel| {
            admissions.set(admissions.get() + 1);
            let admitted = (|| {
                runtime.authorize(identity)?;
                if *identity != plan.id()
                    || !std::ptr::eq(declaration, plan)
                    || fuel.remaining() != remaining
                    || fingerprint(frames) != original
                {
                    return Err(Refusal);
                }
                for frame in frames {
                    for (_, value) in &frame.capture {
                        match value {
                            PureValue::Result(View::Atom(id, value)) => {
                                runtime.authorize(id)?;
                                P::validate(value)?;
                            }
                            PureValue::Result(View::Group(id, group)) => {
                                runtime.authorize(id)?;
                                let source = runtime
                                    .plans
                                    .iter()
                                    .find(|p| p.identity.borrow().as_ref() == Some(id))
                                    .ok_or(Refusal)?;
                                source.validate_rows(group.members())?;
                                for row in group.members() {
                                    runtime.authorize(row.as_parts().2)?;
                                }
                            }
                            PureValue::Scalar(_) => {}
                        }
                    }
                }
                Ok(())
            })();
            assert!(
                !matches!(fault, Fault::Unwind),
                "injected native admission unwind"
            );
            admitted
        };
    let restored = if final_request {
        assert!(frames.is_empty());
        Vm::restore_pending_final_in_scope(
            identity,
            declaration,
            fuel,
            limits,
            |identity, declaration, fuel| admit(identity, declaration, &[], fuel),
            scope,
        )
    } else {
        Vm::restore_pending_in_scope(identity, declaration, frames, fuel, limits, admit, scope)
    };
    assert_eq!(
        admissions.get(),
        usize::from(!matches!(fault, Fault::Closed | Fault::Shape))
    );
    let mut restored = match restored {
        Ok(vm) => vm,
        Err(_) => {
            assert!(!scope.is_open());
            return Err(Refusal);
        }
    };
    assert!(matches!(
        restored.poll_in_scope(runtime, scope).unwrap(),
        EffectSessionPoll::Awaiting
    ));
    assert_eq!(restored.fuel_remaining(), remaining);
    assert_eq!(runtime.host.serial.get(), serial);
    assert_eq!(runtime.host.invoked.borrow().len(), invoked);
    *slot = Some(restored);
    Ok(())
}

fn run<P: MixedProfile>(
    first: &str,
    last: &str,
    budget: u64,
    fault: Option<(usize, Fault)>,
) -> (TransferOutcome, Cuts, bool) {
    run_pipeline::<P>(
        &Pipeline {
            source: P::program(first, last),
            output: P::result(first),
            inputs: P::inputs(first),
            groups: vec![false, true, false, true],
        },
        budget,
        true,
        fault,
    )
}

struct Pipeline {
    source: String,
    output: ScalarValue,
    inputs: Vec<ScalarValue>,
    groups: Vec<bool>,
}
impl From<ConditionalCase> for Pipeline {
    fn from(case: ConditionalCase) -> Self {
        let mut groups = vec![false, true];
        if case.inputs.len() == 4 {
            groups.push(false);
        }
        Self {
            source: case.source,
            output: case.output,
            inputs: case.inputs,
            groups,
        }
    }
}

fn run_pipeline<P: Profile>(
    case: &Pipeline,
    budget: u64,
    transfer: bool,
    fault: Option<(usize, Fault)>,
) -> (TransferOutcome, Cuts, bool) {
    let mut output = None;
    fixture::<P>(|host, scope| {
        let sibling = LocalExecutionScope::new();
        let node =
            compile(&case.source, &host).unwrap_or_else(|error| panic!("{error}\n{}", case.source));
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut owner = scope.bind(Some(Vm::new(&node, Vec::new(), Fuel::new(budget), STACK)));
        let mut checkpoints = Cuts::default();
        let mut refused = false;
        let mut remaining = budget;
        let mut result = None;
        for phase in 0..=case.groups.len() {
            let (scope, slot) = owner.as_parts_mut();
            let polled = slot.as_mut().unwrap().poll_in_scope(&runtime, scope);
            remaining = owner.value().as_ref().unwrap().fuel_remaining();
            match polled {
                Ok(EffectSessionPoll::Request(active)) => {
                    assert!(phase < case.groups.len());
                    assert_eq!(
                        matches!(active.work, Work::Sequence(_) | Work::Parallel { .. }),
                        case.groups[phase]
                    );
                    let plan = active.plan;
                    let mut child_failed = false;
                    let mut failure_counts = None;
                    let (scope, slot) = owner.as_parts_mut();
                    let collected = catch_unwind(AssertUnwindSafe(|| {
                        runtime.collect_with_checkpoint(active, transfer, Some(scope), |phase| {
                            if !transfer {
                                assert!(fault.is_none());
                                return Ok(());
                            }
                            if phase == TransferPhase::ChildAdmission {
                                let injected = fault
                                    .filter(|(cut, fault)| {
                                        fault.is_child() && *cut == checkpoints.child
                                    })
                                    .map_or(Fault::None, |(_, fault)| fault);
                                checkpoints.child += 1;
                                assert!(scope.is_open());
                                assert_eq!(
                                    slot.as_ref().unwrap().status(),
                                    EffectSessionStatus::Awaiting
                                );
                                child_failed = injected.is_child();
                                if child_failed {
                                    failure_counts =
                                        Some((host.invoked.borrow().len(), host.serial.get()));
                                }
                                match injected {
                                    Fault::ChildRefused => return Err(Refusal),
                                    Fault::ChildRevoked => {
                                        scope.close();
                                    }
                                    Fault::ChildUnwind => {
                                        panic!("injected child admission unwind");
                                    }
                                    Fault::None => {}
                                    _ => unreachable!(),
                                }
                                return Ok(());
                            }
                            let injected = fault
                                .filter(|(cut, fault)| {
                                    !fault.is_child() && *cut == checkpoints.parent
                                })
                                .map_or(Fault::None, |(_, fault)| fault);
                            checkpoints.parent += 1;
                            if !matches!(injected, Fault::None) {
                                failure_counts =
                                    Some((host.invoked.borrow().len(), host.serial.get()));
                            }
                            // Repeated replacement while the child collector's
                            // original saved rows are parked on the same stack.
                            handoff(slot, scope, &runtime, plan, injected)?;
                            handoff(slot, scope, &runtime, plan, Fault::None)
                        })
                    }));
                    let reply = match collected {
                        Ok(Ok(reply)) => reply,
                        Ok(Err(_)) | Err(_) => {
                            assert!(!owner.is_open());
                            assert_eq!(owner.value().is_some(), child_failed);
                            assert!(runtime.authorize(&plan.id()).is_err());
                            if let Some((invocations, requests)) = failure_counts {
                                assert_eq!(host.invoked.borrow().len(), invocations);
                                assert_eq!(host.serial.get(), requests);
                            }
                            let (scope, slot) = owner.as_parts_mut();
                            if let Some(vm) = slot.as_mut() {
                                // Revocation does not pretend to cancel or destroy
                                // the restored parent. Reconcile it explicitly.
                                assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                                assert_eq!(vm.fuel_remaining(), remaining);
                                assert!(vm.cancel_in_scope(scope));
                            }
                            refused = true;
                            break;
                        }
                    };
                    let pointer = &*reply.buffer as *const u8;
                    let identity = reply.identity.clone();
                    let mut stale = identity.clone();
                    stale.serial = 0;
                    let (scope, slot) = owner.as_parts_mut();
                    let vm = slot.as_mut().unwrap();
                    let reply = vm
                        .try_accept_in_scope(&stale, reply, &runtime, scope)
                        .unwrap_err()
                        .reply;
                    assert_eq!(&*reply.buffer as *const u8, pointer);
                    assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                    assert_eq!(vm.fuel_remaining(), remaining);
                    assert!(scope.is_open());
                    let reply = if let Some(cold) = plans.iter().find(|candidate| {
                        matches!(plan.node, Node::Group { .. })
                            && matches!(candidate.node, Node::Group { .. })
                            && candidate.identity.borrow().is_none()
                    }) {
                        let mut reply = reply;
                        let original = reply.node;
                        reply.node = cold.node;
                        let mut reply = vm
                            .try_accept_in_scope(&identity, reply, &runtime, scope)
                            .unwrap_err()
                            .reply;
                        assert_eq!(&*reply.buffer as *const u8, pointer);
                        assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                        assert_eq!(vm.fuel_remaining(), remaining);
                        assert!(scope.is_open());
                        assert!(cold.members.borrow().is_empty());
                        reply.node = original;
                        reply
                    } else {
                        reply
                    };
                    vm.try_accept_in_scope(&identity, reply, &runtime, scope)
                        .unwrap();
                }
                Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => {
                    assert_eq!(phase, case.groups.len());
                    assert_eq!(value, case.output);
                    assert_eq!(*host.invoked.borrow(), case.inputs);
                    result = Some(value);
                    assert_eq!(
                        owner.value().as_ref().unwrap().status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Completed)
                    );
                    break;
                }
                Err(_) => {
                    assert_eq!(
                        owner.value().as_ref().unwrap().status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                    break;
                }
                _ => panic!("unexpected coupled pipeline state"),
            }
        }
        assert!(!owner.is_open());
        let invocations = host.invoked.borrow().clone();
        assert_eq!(invocations, case.inputs[..invocations.len()]);
        let active_groups = plans
            .iter()
            .filter(|plan| matches!(plan.node, Node::Group { .. }))
            .filter(|plan| {
                if plan.identity.borrow().is_none() {
                    assert!(plan.members.borrow().is_empty());
                    false
                } else {
                    true
                }
            })
            .count();
        if result.is_some() {
            assert_eq!(
                active_groups,
                case.groups.iter().filter(|group| **group).count()
            );
            assert_eq!(
                host.serial.get(),
                (case.inputs.len() + active_groups) as u64
            );
        }
        let requests = host.serial.get();
        let (scope, slot) = owner.as_parts_mut();
        if let Some(vm) = slot.as_mut() {
            let status = vm.status();
            assert!(!vm.cancel_in_scope(scope));
            assert!(matches!(
                vm.poll_in_scope(&runtime, scope).unwrap(),
                EffectSessionPoll::Terminal(_)
            ));
            assert_eq!(vm.status(), status);
            assert_eq!(vm.fuel_remaining(), remaining);
        }
        assert!(!host.lease.is_open());
        assert!(sibling.is_open());
        assert_eq!(host.serial.get(), requests);
        assert_eq!(*host.invoked.borrow(), invocations);
        output = Some((
            TransferOutcome {
                value: result,
                remaining,
                invocations,
                requests,
            },
            checkpoints,
            refused,
        ));
    });
    output.unwrap()
}

fn selected_cases<P: Profile>(kind: &str, left: bool, early: bool) -> Vec<ConditionalCase> {
    let mut cases = vec![conditional_case::<P>(kind, left, early)];
    for operand in [false, true] {
        if early && operand {
            continue;
        }
        for form in 0..4 {
            cases.push(computed_projection_case::<P>(
                kind, left, early, form, operand,
            ));
        }
        for form in 0..3 {
            cases.push(iteration_case::<P>(kind, left, early, form, operand));
        }
    }
    cases
}

#[test]
fn selected_result_control_flow_survives_coupled_parent_and_collector_replacement() {
    fn check<P: Profile>() {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for left in [false, true] {
                for early in [false, true] {
                    for case in selected_cases::<P>(kind, left, early) {
                        let local = run_conditional::<P>(&case, 10_000).unwrap();
                        let case = Pipeline::from(case);
                        let (live, _, refused) = run_pipeline::<P>(&case, 10_000, false, None);
                        assert!(!refused);
                        assert_eq!(live.remaining, local);
                        let (restored, cuts, refused) =
                            run_pipeline::<P>(&case, 10_000, true, None);
                        assert!(!refused);
                        assert_eq!(restored, live);
                        assert_eq!(restored.value, Some(case.output));
                        assert_eq!(cuts.child, if kind == "seq" { 7 } else { 5 });
                        assert_eq!(cuts.parent, cuts.child + 5 + if early { 0 } else { 3 });
                        count += 1;
                    }
                }
            }
        }
        assert_eq!(count, 92);
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_result_replacement_preserves_failure_prefixes_at_every_fuel_cutoff() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            let cases = std::iter::once(computed_projection_case::<P>(kind, true, false, 3, true))
                .chain((0..3).map(|form| iteration_case::<P>(kind, true, false, form, true)));
            for (form, case) in cases.enumerate() {
                let case = Pipeline::from(case);
                let (live, _, _) = run_pipeline::<P>(&case, 10_000, false, None);
                assert!(live.value.is_some());
                let used = 10_000 - live.remaining;
                for budget in 0..=used + 1 {
                    let (restored, _, refused) = run_pipeline::<P>(&case, budget, true, None);
                    assert!(!refused);
                    assert_eq!(
                        restored,
                        run_pipeline::<P>(&case, budget, false, None).0,
                        "{kind}/{form}/{budget}"
                    );
                    assert_eq!(restored.value.is_some(), budget >= used);
                    if budget >= used {
                        assert_eq!(restored.remaining, budget - used);
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_result_restore_refusals_block_tail_work_at_every_parent_and_child_cut() {
    fn check<P: Profile>() {
        let mut count = 0;
        for kind in ["seq", "all"] {
            for early in [false, true] {
                let case = Pipeline::from(iteration_case::<P>(kind, false, early, 2, !early));
                let (baseline, cuts, _) = run_pipeline::<P>(&case, 10_000, true, None);
                assert!(baseline.value.is_some());
                for fault in [
                    Fault::Closed,
                    Fault::Revoked,
                    Fault::Stale,
                    Fault::WrongRoot,
                    Fault::Capture,
                    Fault::Shape,
                    Fault::Unwind,
                    Fault::ChildRefused,
                    Fault::ChildRevoked,
                    Fault::ChildUnwind,
                ] {
                    let frontier = if fault.is_child() {
                        cuts.child
                    } else {
                        cuts.parent
                    };
                    for cut in 0..frontier {
                        let (outcome, seen, refused) =
                            run_pipeline::<P>(&case, 10_000, true, Some((cut, fault)));
                        assert!(refused, "{kind}/{early}/{cut}/{fault:?}");
                        assert!(outcome.value.is_none());
                        assert_eq!(
                            if fault.is_child() {
                                seen.child
                            } else {
                                seen.parent
                            },
                            cut + 1
                        );
                        count += 1;
                    }
                }
            }
        }
        assert_eq!(count, 422);
    }
    check::<Counter>();
    check::<Panel>();
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum CancelFinal {
    Pending,
    Collected,
    Accepted,
}
#[derive(Debug, PartialEq)]
struct FinalOutcome {
    rows: Option<Vec<ScalarValue>>,
    remaining: u64,
    invocations: Vec<ScalarValue>,
    requests: u64,
    end: EffectSessionStatus,
}

fn final_program<P: Profile>(kind: &str, prefix: bool) -> String {
    let argument = match P::ARGUMENT {
        ScalarType::Integer => "1",
        ScalarType::String => "\"leaf\"",
        _ => unreachable!(),
    };
    let group = if kind == "repeat" {
        "repeat(times: 3, body: step())".to_string()
    } else {
        format!("{kind}(first: step(), second: step(), third: step())")
    };
    let main = if prefix {
        "bind(seed: step(), body: batch())"
    } else {
        "batch()"
    };
    format!(
        "fn step() = {}({}: {argument})\nfn batch() = {group}\nfn main() = {main}",
        P::OPERATION,
        P::PARAMETER,
    )
}

fn run_final<P: Profile>(
    kind: &str,
    prefix: bool,
    budget: u64,
    transfer: bool,
    fault: Option<(usize, Fault)>,
    cancel: Option<CancelFinal>,
) -> (FinalOutcome, Cuts, bool) {
    let mut output = None;
    fixture::<P>(|host, scope| {
        let sibling = LocalExecutionScope::new();
        let node = compile(&final_program::<P>(kind, prefix), &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut owner = scope.bind(Some(Vm::new(&node, Vec::new(), Fuel::new(budget), STACK)));
        let mut cuts = Cuts::default();
        let mut refused = false;
        let mut rows = None;
        let mut remaining = budget;
        for phase in 0..=usize::from(prefix) + 1 {
            let (scope, slot) = owner.as_parts_mut();
            let polled = slot.as_mut().unwrap().poll_in_scope(&runtime, scope);
            remaining = owner.value().as_ref().unwrap().fuel_remaining();
            match polled {
                Ok(EffectSessionPoll::Request(active)) => {
                    let final_request = matches!(active.plan.node, Node::Group { .. });
                    assert_eq!(final_request, phase == usize::from(prefix));
                    if final_request {
                        let vm = owner.value_mut().take().unwrap();
                        // A final group has no invented binding continuation.
                        *owner.value_mut() = Some(vm.try_into_pending_binding().unwrap_err());
                    }
                    if final_request && cancel == Some(CancelFinal::Pending) {
                        if transfer {
                            let (scope, slot) = owner.as_parts_mut();
                            handoff(slot, scope, &runtime, active.plan, Fault::None).unwrap();
                        }
                        let (scope, slot) = owner.as_parts_mut();
                        assert!(slot.as_mut().unwrap().cancel_in_scope(scope));
                        drop(active);
                        break;
                    }
                    let plan = active.plan;
                    let (scope, slot) = owner.as_parts_mut();
                    let mut child_failed = false;
                    let mut failure_counts = None;
                    let collected = catch_unwind(AssertUnwindSafe(|| {
                        runtime.collect_with_checkpoint(active, transfer, Some(scope), |phase| {
                            if !transfer {
                                return Ok(());
                            }
                            let child = phase == TransferPhase::ChildAdmission;
                            let cut = if child {
                                &mut cuts.child
                            } else {
                                &mut cuts.parent
                            };
                            let injected = fault
                                .filter(|(at, f)| *at == *cut && f.is_child() == child)
                                .map_or(Fault::None, |(_, f)| f);
                            *cut += 1;
                            if !matches!(injected, Fault::None) {
                                failure_counts =
                                    Some((host.invoked.borrow().len(), host.serial.get()));
                            }
                            if child {
                                assert_eq!(
                                    slot.as_ref().unwrap().status(),
                                    EffectSessionStatus::Awaiting
                                );
                                child_failed = injected.is_child();
                                match injected {
                                    Fault::ChildRefused => return Err(Refusal),
                                    Fault::ChildRevoked => {
                                        scope.close();
                                    }
                                    Fault::ChildUnwind => {
                                        panic!("final collector admission unwind")
                                    }
                                    Fault::None => {}
                                    _ => unreachable!(),
                                }
                                return Ok(());
                            }
                            handoff(slot, scope, &runtime, plan, injected)?;
                            handoff(slot, scope, &runtime, plan, Fault::None)
                        })
                    }));
                    let reply = match collected {
                        Ok(Ok(reply)) => reply,
                        Ok(Err(_)) | Err(_) => {
                            assert!(!owner.is_open());
                            assert_eq!(owner.value().is_some(), child_failed);
                            assert!(runtime.authorize(&plan.id()).is_err());
                            let (invocations, requests) = failure_counts.unwrap();
                            assert_eq!(host.invoked.borrow().len(), invocations);
                            assert_eq!(host.serial.get(), requests);
                            let (scope, slot) = owner.as_parts_mut();
                            if let Some(vm) = slot.as_mut() {
                                assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                                assert_eq!(vm.fuel_remaining(), remaining);
                                assert!(vm.cancel_in_scope(scope));
                            }
                            refused = true;
                            break;
                        }
                    };
                    if final_request && cancel == Some(CancelFinal::Collected) {
                        let (scope, slot) = owner.as_parts_mut();
                        assert!(slot.as_mut().unwrap().cancel_in_scope(scope));
                        drop(reply);
                        break;
                    }
                    let identity = reply.identity.clone();
                    let pointer = &*reply.buffer as *const u8;
                    let mut stale = identity.clone();
                    stale.serial = 0;
                    let (scope, slot) = owner.as_parts_mut();
                    let vm = slot.as_mut().unwrap();
                    let reply = vm
                        .try_accept_in_scope(&stale, reply, &runtime, scope)
                        .unwrap_err()
                        .reply;
                    assert_eq!(&*reply.buffer as *const u8, pointer);
                    assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                    assert_eq!(vm.fuel_remaining(), remaining);
                    let reply = if final_request {
                        let mut reply = reply;
                        let Response::Group(rows) = &mut reply.response else {
                            panic!("final group receipt")
                        };
                        rows.swap(0, 1);
                        let mut reply = vm
                            .try_accept_in_scope(&identity, reply, &runtime, scope)
                            .unwrap_err()
                            .reply;
                        assert_eq!(&*reply.buffer as *const u8, pointer);
                        assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                        assert_eq!(vm.fuel_remaining(), remaining);
                        let Response::Group(rows) = &mut reply.response else {
                            unreachable!()
                        };
                        rows.swap(0, 1);
                        reply
                    } else {
                        reply
                    };
                    assert!(scope.is_open());
                    vm.try_accept_in_scope(&identity, reply, &runtime, scope)
                        .unwrap();
                    assert_eq!(vm.status(), EffectSessionStatus::Ready);
                    assert_eq!(vm.fuel_remaining(), remaining);
                    if final_request && cancel == Some(CancelFinal::Accepted) {
                        assert!(vm.cancel_in_scope(scope));
                        break;
                    }
                }
                Ok(EffectSessionPoll::Value(PureValue::Result(View::Group(_, group)))) => {
                    assert_eq!(phase, usize::from(prefix) + 1);
                    assert_eq!(group.members().len(), 3);
                    let mut values = Vec::new();
                    for row in group.members() {
                        values.push(match P::bind(row.as_parts().4.value.clone()) {
                            PureValue::Scalar(value) => value,
                            PureValue::Result(value) => P::field(&value, "text").unwrap(),
                        });
                    }
                    rows = Some(values);
                    break;
                }
                Err(_) => {
                    assert_eq!(
                        owner.value().as_ref().unwrap().status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                    break;
                }
                _ => panic!("unexpected final-group state"),
            }
        }
        assert!(!owner.is_open());
        let (scope, slot) = owner.as_parts_mut();
        let end = if let Some(vm) = slot.as_mut() {
            let status = vm.status();
            assert!(!vm.cancel_in_scope(scope));
            assert!(matches!(
                vm.poll_in_scope(&runtime, scope).unwrap(),
                EffectSessionPoll::Terminal(_)
            ));
            assert_eq!(vm.status(), status);
            assert_eq!(vm.fuel_remaining(), remaining);
            status
        } else {
            assert!(refused);
            EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
        };
        assert!(!host.lease.is_open());
        assert!(sibling.is_open());
        output = Some((
            FinalOutcome {
                rows,
                remaining,
                invocations: host.invoked.borrow().clone(),
                requests: host.serial.get(),
                end,
            },
            cuts,
            refused,
        ));
    });
    output.unwrap()
}

#[test]
fn two_hosts_restore_final_seq_all_repeat_with_original_collectors_at_every_fuel_cutoff() {
    fn check<P: Profile>() {
        for kind in ["seq", "all", "repeat"] {
            for prefix in [false, true] {
                let (baseline, _, _) = run_final::<P>(kind, prefix, 10_000, false, None, None);
                assert!(baseline.rows.is_some());
                assert_eq!(baseline.invocations.len(), 3 + usize::from(prefix));
                assert_eq!(baseline.requests, 4 + u64::from(prefix));
                let (moved, cuts, refused) = run_final::<P>(kind, prefix, 10_000, true, None, None);
                assert_eq!(moved, baseline);
                assert!(!refused);
                assert!(cuts.parent > 5 && cuts.child > 3);
                for budget in 0..=10_001 - baseline.remaining {
                    assert_eq!(
                        run_final::<P>(kind, prefix, budget, true, None, None).0,
                        run_final::<P>(kind, prefix, budget, false, None, None).0,
                        "{kind} prefix={prefix} budget={budget}",
                    );
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn final_parent_and_child_restore_refusal_close_the_same_owner_at_every_frontier() {
    fn check<P: Profile>() {
        for kind in ["seq", "all", "repeat"] {
            for prefix in [false, true] {
                let (_, cuts, _) = run_final::<P>(kind, prefix, 10_000, true, None, None);
                for fault in [
                    Fault::Closed,
                    Fault::Revoked,
                    Fault::Stale,
                    Fault::WrongRoot,
                    Fault::Unwind,
                    Fault::ChildRefused,
                    Fault::ChildRevoked,
                    Fault::ChildUnwind,
                ] {
                    let count = if fault.is_child() {
                        cuts.child
                    } else {
                        cuts.parent
                    };
                    for cut in 0..count {
                        let (outcome, seen, refused) =
                            run_final::<P>(kind, prefix, 10_000, true, Some((cut, fault)), None);
                        assert!(refused, "{kind} prefix={prefix} {cut} {fault:?}");
                        assert!(outcome.rows.is_none());
                        assert_eq!(
                            if fault.is_child() {
                                seen.child
                            } else {
                                seen.parent
                            },
                            cut + 1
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
fn restored_final_groups_cancel_pending_collected_and_accepted_results_without_projection() {
    fn check<P: Profile>() {
        for kind in ["seq", "all", "repeat"] {
            for prefix in [false, true] {
                for point in [
                    CancelFinal::Pending,
                    CancelFinal::Collected,
                    CancelFinal::Accepted,
                ] {
                    let (actual, _, refused) =
                        run_final::<P>(kind, prefix, 10_000, true, None, Some(point));
                    assert_eq!(
                        actual,
                        run_final::<P>(kind, prefix, 10_000, false, None, Some(point)).0
                    );
                    assert!(!refused);
                    assert!(actual.rows.is_none());
                    assert_eq!(
                        actual.end,
                        EffectSessionStatus::Terminal(EffectSessionEnd::Cancelled)
                    );
                    assert_eq!(
                        actual.invocations.len(),
                        usize::from(prefix) + if point == CancelFinal::Pending { 0 } else { 3 }
                    );
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn coupled_vm_and_collectors_keep_original_captures_and_budget_at_every_cutoff() {
    fn check<P: MixedProfile>() {
        for first in ["seq", "all", "repeat"] {
            for last in ["seq", "all"] {
                let baseline = run_with_transfer::<P>(first, last, 10_000, false);
                let (transferred, cuts, refused) = run::<P>(first, last, 10_000, None);
                assert!(!refused);
                assert!(cuts.parent > 10);
                assert!(cuts.child > 0);
                assert_eq!(transferred, baseline);
                for budget in 0..=10_001 - baseline.remaining {
                    let (transferred, _, refused) = run::<P>(first, last, budget, None);
                    assert!(!refused);
                    assert_eq!(
                        transferred,
                        run_with_transfer::<P>(first, last, budget, false),
                        "{first}/{last} budget={budget}"
                    );
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn coupled_vm_and_collector_transfer_refuses_every_revoked_or_corrupt_cut() {
    fn check<P: MixedProfile>() {
        for first in ["seq", "all", "repeat"] {
            for last in ["seq", "all"] {
                let (_, cuts, _) = run::<P>(first, last, 10_000, None);
                for cut in 0..cuts.parent {
                    for fault in [
                        Fault::Closed,
                        Fault::Revoked,
                        Fault::Stale,
                        Fault::WrongRoot,
                        Fault::Capture,
                        Fault::Shape,
                    ] {
                        let (outcome, seen, refused) =
                            run::<P>(first, last, 10_000, Some((cut, fault)));
                        assert!(refused, "{first}/{last} cut={cut} {fault:?}");
                        assert_eq!(seen.parent, cut + 1);
                        assert!(outcome.value.is_none());
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn coupled_native_admission_unwind_closes_owner_without_rearming_root_or_children() {
    fn check<P: MixedProfile>() {
        for (first, last) in [("seq", "all"), ("all", "seq"), ("repeat", "all")] {
            let (_, cuts, _) = run::<P>(first, last, 10_000, None);
            for cut in [0, cuts.parent / 2, cuts.parent - 1] {
                let (outcome, seen, refused) =
                    run::<P>(first, last, 10_000, Some((cut, Fault::Unwind)));
                assert!(refused);
                assert_eq!(seen.parent, cut + 1);
                assert!(outcome.value.is_none());
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn child_restore_failure_revokes_the_already_restored_parent_at_every_frontier() {
    fn check<P: MixedProfile>() {
        for first in ["seq", "all", "repeat"] {
            for last in ["seq", "all"] {
                let (_, cuts, _) = run::<P>(first, last, 10_000, None);
                for cut in 0..cuts.child {
                    for fault in [Fault::ChildRefused, Fault::ChildRevoked, Fault::ChildUnwind] {
                        let (outcome, seen, refused) =
                            run::<P>(first, last, 10_000, Some((cut, fault)));
                        assert!(refused, "{first}/{last} child={cut} {fault:?}");
                        assert_eq!(seen.child, cut + 1);
                        assert!(outcome.value.is_none());
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

mod guarded_work;
