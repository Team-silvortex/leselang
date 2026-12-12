use super::*;
use effect_stack::{
    SavedEffectReturnFrame, StackedEffectOutcome, evaluate_stacked_effects_in_scope,
    restore_effect_return_stack, resume_accepted_stacked_effects,
};
use parallel_evaluation::SavedParallelReply;
use sequence_evaluation::{SavedSequenceReply, SequenceEnd};

type Queued<'ir, P> = PreparedSequenceSession<'ir, Node, (), Identity, Domain<P>, usize>;

#[derive(Clone, Copy, Default)]
enum Fault {
    #[default]
    None,
    Stale,
    Revoked,
    Closed,
    QueuedHandle,
}

// This bounded host inventory survives controller replacement. Handles are
// not requests or authority; dispatch consumes each original operand once.
struct Inventory<'s, P> {
    requests: Vec<Option<Dispatch<'s, P>>>,
}
impl<'s, P: Profile> Inventory<'s, P> {
    fn correlate<'ir>(
        &mut self,
        runtime: &Runtime<'_, 'ir, '_, 's, P>,
        plan: &Plan<'ir, P>,
        index: usize,
        request: Request<'s, P>,
    ) -> Result<PreparedSequenceMember<'ir, Identity, Domain<P>, usize>, Refusal> {
        let row = runtime.correlate_member(plan, index, request)?;
        assert_eq!(index, self.requests.len());
        self.requests.push(Some(row.request));
        Ok(PreparedSequenceMember {
            identity: row.identity,
            declaration: row.declaration,
            request: index,
        })
    }
    fn admit(
        &self,
        runtime: &Runtime<'_, '_, '_, 's, P>,
        index: usize,
        identity: &Identity,
        domain: &Domain<P>,
        handle: usize,
    ) -> Result<(), Refusal> {
        runtime.authorize(identity)?;
        let request = self
            .requests
            .get(handle)
            .and_then(Option::as_ref)
            .ok_or(Refusal)?;
        if handle != index
            || request.identity != *identity
            || !std::ptr::eq(domain, &request.request.schema().result)
        {
            return Err(Refusal);
        }
        runtime.admit(&request.request)
    }
    fn publish(
        &self,
        runtime: &Runtime<'_, '_, '_, 's, P>,
        queue: &mut Queued<'_, P>,
    ) -> Result<SequencePoll<usize>, Refusal> {
        queue
            .poll(|index, _, identity, domain, handle| {
                self.admit(runtime, index, identity, domain, *handle)
            })
            .map_err(|_| Refusal)
    }
    fn invoke(
        &mut self,
        runtime: &Runtime<'_, '_, '_, 's, P>,
        handle: usize,
    ) -> Result<Reply<P::Value>, Refusal> {
        runtime.host.dispatch(
            self.requests
                .get_mut(handle)
                .and_then(Option::take)
                .ok_or(Refusal)?,
        )
    }
}

fn invalidate<P: Profile>(
    runtime: &Runtime<'_, '_, '_, '_, P>,
    scope: &LocalExecutionScope,
    fault: Fault,
) {
    match fault {
        Fault::Stale => runtime.host.revision.set(runtime.host.revision.get() + 1),
        Fault::Revoked => runtime.host.granted.set(false),
        Fault::Closed => {
            scope.close();
        }
        Fault::None | Fault::QueuedHandle => (),
    }
}

fn collect<'ir, 's, P: Profile>(
    runtime: &Runtime<'_, 'ir, '_, 's, P>,
    scope: &LocalExecutionScope,
    request: Prepared<'ir, 's, P>,
    fuel: &mut Fuel,
    cut: usize,
    fault: Fault,
) -> Result<Receipt<'ir, P>, Refusal> {
    let plan = runtime.plan(request.node)?;
    let Preparation::Group(prepared) = request.preparation else {
        return runtime.collect(
            runtime
                .correlate_request(request, fuel)
                .map_err(|_| Refusal)?
                .dispatch,
        );
    };
    assert!(plan.identity.borrow().is_none());
    plan.identity.replace(Some(runtime.identity()?));
    let Node::Group {
        group_kind,
        branches,
    } = plan.node
    else {
        return Err(Refusal);
    };
    assert_eq!(branches.len(), 2);
    let mut inventory = Inventory {
        requests: Vec::new(),
    };
    let rows = match group_kind {
        GroupKind::Sequence => {
            assert!(cut <= 4);
            let mut queue = Queued::start(
                plan.node,
                *prepared,
                fuel,
                BATCH,
                |_, _, request| runtime.admit(request),
                |i, _, request, _| inventory.correlate(runtime, plan, i, request),
            )
            .map_err(|_| Refusal)?;
            let prefix = cut / 2;
            let mut accepted = Vec::new();
            for (index, branch) in branches.iter().enumerate().take(prefix) {
                let SequencePoll::Request {
                    index: actual,
                    request,
                } = inventory.publish(runtime, &mut queue)?
                else {
                    return Err(Refusal);
                };
                assert_eq!(actual, index);
                let reply = inventory.invoke(runtime, request)?;
                let identity = plan.members.borrow()[index].clone();
                let row = queue
                    .try_accept(&identity, reply, runtime.host)
                    .map_err(|_| Refusal)?;
                assert!(std::ptr::eq(row.as_parts().1, branch));
                accepted.push(row);
            }
            let mut flying = None;
            if cut % 2 == 1 {
                let SequencePoll::Request { index, request } =
                    inventory.publish(runtime, &mut queue)?
                else {
                    return Err(Refusal);
                };
                assert_eq!(index, prefix);
                flying = Some(inventory.invoke(runtime, request)?);
            }
            let mut saved = queue.try_into_saved(accepted).map_err(|_| Refusal)?;
            if matches!(fault, Fault::QueuedHandle) {
                for row in &mut saved {
                    if let SavedSequenceReply::Prepared(member) = &mut row.reply {
                        member.request = 8;
                    }
                }
            }
            let remaining = fuel.remaining();
            invalidate(runtime, scope, fault);
            let (mut queue, mut rows) = Queued::restore(plan.node, saved, BATCH, |snapshot| {
                runtime.authorize(&plan.id())?;
                for row in snapshot {
                    if *row.reply.identity() != plan.members.borrow()[row.index] {
                        return Err(Refusal);
                    }
                    runtime.authorize(row.reply.identity())?;
                    match &row.reply {
                        SavedSequenceReply::Prepared(p) => inventory.admit(
                            runtime,
                            row.index,
                            &p.identity,
                            p.declaration,
                            p.request,
                        )?,
                        SavedSequenceReply::Awaiting { declaration, .. } => {
                            if !std::ptr::eq(*declaration, plan.domain) || flying.is_none() {
                                return Err(Refusal);
                            }
                        }
                        SavedSequenceReply::Accepted(reply) => {
                            let (_, (), domain, reply) = reply.as_parts();
                            if !std::ptr::eq(domain, plan.domain) {
                                return Err(Refusal);
                            }
                            domain.validate_value(&reply.value)?;
                        }
                    }
                }
                Ok(())
            })
            .map_err(|_| Refusal)?;
            assert_eq!(fuel.remaining(), remaining);
            for index in prefix..branches.len() {
                let reply = if let Some(reply) = flying.take() {
                    assert!(
                        matches!(inventory.publish(runtime, &mut queue)?, SequencePoll::Awaiting { index: i } if i == index)
                    );
                    reply
                } else {
                    let SequencePoll::Request {
                        index: actual,
                        request,
                    } = inventory.publish(runtime, &mut queue)?
                    else {
                        return Err(Refusal);
                    };
                    assert_eq!(actual, index);
                    inventory.invoke(runtime, request)?
                };
                let identity = plan.members.borrow()[index].clone();
                rows.push(
                    queue
                        .try_accept(&identity, reply, runtime.host)
                        .map_err(|_| Refusal)?,
                );
            }
            assert!(matches!(
                inventory.publish(runtime, &mut queue)?,
                SequencePoll::Terminal(SequenceEnd::Completed)
            ));
            rows
        }
        GroupKind::Parallel => {
            assert!(cut < 4);
            let (mut barrier, requests) = Parallel::start(
                plan.node,
                *prepared,
                fuel,
                BATCH,
                |_, _, request| runtime.admit(request),
                |i, _, request, _| inventory.correlate(runtime, plan, i, request),
            )
            .map_err(|_| Refusal)?;
            let mut replies = Vec::new();
            for request in requests {
                replies.push(Some(inventory.invoke(runtime, request.request)?));
            }
            for (index, reply) in replies.iter_mut().enumerate() {
                let identity = plan.members.borrow()[index].clone();
                if cut & (1 << index) != 0 {
                    let reply = reply.take().ok_or(Refusal)?;
                    barrier
                        .try_accept(index, &identity, reply, runtime.host)
                        .map_err(|_| Refusal)?;
                }
            }
            let saved = barrier.try_into_saved().map_err(|_| Refusal)?;
            let remaining = fuel.remaining();
            invalidate(runtime, scope, fault);
            let mut barrier = Parallel::restore(plan.node, saved, BATCH, |snapshot| {
                runtime.authorize(&plan.id())?;
                for row in snapshot {
                    if *row.reply.identity() != plan.members.borrow()[row.index] {
                        return Err(Refusal);
                    }
                    runtime.authorize(row.reply.identity())?;
                    match &row.reply {
                        SavedParallelReply::Awaiting { declaration, .. } => {
                            if !std::ptr::eq(*declaration, plan.domain)
                                || replies[row.index].is_none()
                            {
                                return Err(Refusal);
                            }
                        }
                        SavedParallelReply::Accepted(reply) => {
                            let (_, (), domain, reply) = reply.as_parts();
                            if !std::ptr::eq(domain, plan.domain) {
                                return Err(Refusal);
                            }
                            domain.validate_value(&reply.value)?;
                        }
                    }
                }
                Ok(())
            })
            .map_err(|_| Refusal)?;
            assert_eq!(fuel.remaining(), remaining);
            for (index, reply) in replies.into_iter().enumerate().rev() {
                if let Some(reply) = reply {
                    assert!(matches!(
                        barrier.poll().unwrap(),
                        ParallelPoll::Awaiting { .. }
                    ));
                    barrier
                        .try_accept(index, &plan.members.borrow()[index], reply, runtime.host)
                        .map_err(|_| Refusal)?;
                }
            }
            let ParallelPoll::Results(rows) = barrier.poll().map_err(|_| Refusal)? else {
                return Err(Refusal);
            };
            rows
        }
    };
    assert!(inventory.requests.iter().all(Option::is_none));
    Ok(Receipt {
        node: plan.node,
        identity: plan.id(),
        response: Response::Group(rows),
        buffer: Box::new(57),
    })
}

fn program<P: MixedProfile>(first: &str, last: &str) -> String {
    let mut source = P::program(first, last).replace("fn main()", "fn chain()");
    source.push_str("\nfn forward() = bind(inner: chain(), body: inner)\nfn main() = bind(outer: forward(), body: outer)\n");
    source
}

fn run<P: MixedProfile>(
    first: &str,
    last: &str,
    cuts: Option<[usize; 2]>,
    budget: u64,
    fault: Fault,
) -> Result<u64, ()> {
    let result = Cell::new(Err(()));
    fixture::<P>(|host, scope| {
        let node = compile(&program::<P>(first, last), &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut fuel = Fuel::new(budget);
        let mut locals = Vec::new();
        let mut outcome = evaluate_stacked_effects_in_scope(
            &node,
            &mut ScopeFrame::new(&mut locals),
            &runtime,
            &mut fuel,
            STACK,
        );
        for phase in 0..=4 {
            let Ok(current) = outcome else {
                return;
            };
            match current {
                StackedEffectOutcome::Value(PureValue::Scalar(value)) => {
                    assert_eq!(phase, 4);
                    assert_eq!(value, P::result(first));
                    assert_eq!(*host.invoked.borrow(), P::inputs(first));
                    assert_eq!(host.serial.get(), 8);
                    result.set(Ok(fuel.remaining()));
                    return;
                }
                StackedEffectOutcome::Suspended {
                    request,
                    continuation,
                } => {
                    assert!(phase < 4);
                    assert!(continuation.frame_count() >= 3);
                    let (live, saved) = if cuts.is_some() {
                        let saved = continuation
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
                        (None, Some(saved))
                    } else {
                        (Some(continuation), None)
                    };
                    let plan = runtime.plan(request.node).unwrap();
                    let reply = if let Some(cuts) = cuts {
                        collect(
                            &runtime,
                            &scope,
                            request,
                            &mut fuel,
                            cuts[usize::from(phase >= 2)],
                            if phase == 1 { fault } else { Fault::None },
                        )
                    } else {
                        runtime
                            .correlate_request(request, &mut fuel)
                            .map_err(|_| Refusal)
                            .and_then(|active| runtime.collect(active.dispatch))
                    };
                    let Ok(reply) = reply else {
                        if !matches!(fault, Fault::None) && phase == 1 {
                            assert_eq!(
                                host.invoked.borrow().len(),
                                if first == "all" { 3 } else { 2 }
                            );
                            assert_eq!(host.serial.get(), 4);
                        }
                        return;
                    };
                    let stack = match saved {
                        Some(saved) => restore_effect_return_stack(saved, STACK).unwrap(),
                        None => live.unwrap(),
                    };
                    let mut pending = PendingReply::new(plan.id(), stack, plan);
                    let remaining = fuel.remaining();
                    // A wrong root identity cannot consume the saved stack or receipt.
                    let original = &*reply.buffer as *const u8;
                    let mut wrong = plan.id();
                    wrong.serial += 100;
                    let failed = pending.try_accept(&wrong, reply, &runtime).unwrap_err();
                    let reply = failed.reply;
                    assert!(std::ptr::eq(&*reply.buffer, original));
                    assert_eq!(fuel.remaining(), remaining);
                    let accepted = pending.try_accept(&plan.id(), reply, &runtime).unwrap();
                    outcome = resume_accepted_stacked_effects(accepted, &runtime, &mut fuel, STACK);
                }
                _ => panic!("mixed helper chain must retain its return frames"),
            }
        }
        panic!("saved mixed chain did not finish");
    });
    result.get()
}

fn cuts(kind: &str) -> std::ops::Range<usize> {
    0..if kind == "all" { 4 } else { 5 }
}

#[test]
fn every_seq_all_frontier_composes_with_native_helper_return_stacks() {
    fn check<P: MixedProfile>() {
        for first in ["seq", "all", "repeat"] {
            for last in ["seq", "all"] {
                let live = run::<P>(first, last, None, 10_000, Fault::None).unwrap();
                for a in cuts(first) {
                    for b in cuts(last) {
                        assert_eq!(
                            run::<P>(first, last, Some([a, b]), 10_000, Fault::None),
                            Ok(live),
                            "{first}/{last}/{a}/{b}"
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
fn restored_mixed_helpers_keep_exact_original_fuel_at_every_cutoff() {
    fn check<P: MixedProfile>() {
        for (first, last) in [("seq", "all"), ("all", "seq")] {
            let used = 10_000 - run::<P>(first, last, None, 10_000, Fault::None).unwrap();
            for budget in 0..used {
                assert_eq!(
                    run::<P>(first, last, Some([1, 2]), budget, Fault::None),
                    Err(())
                );
            }
            for budget in used..=used + 1 {
                assert_eq!(
                    run::<P>(first, last, Some([1, 2]), budget, Fault::None),
                    Ok(budget - used)
                );
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn mixed_snapshot_admission_rejects_stale_revoked_and_closed_hosts_before_tail_work() {
    fn check<P: MixedProfile>() {
        for kind in ["seq", "all"] {
            for fault in [Fault::Stale, Fault::Revoked, Fault::Closed] {
                assert_eq!(run::<P>(kind, "seq", Some([1, 0]), 10_000, fault), Err(()));
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn saved_sequence_handle_correspondence_cannot_redirect_unpublished_mixed_work() {
    assert_eq!(
        run::<Counter>("seq", "all", Some([1, 0]), 10_000, Fault::QueuedHandle),
        Err(())
    );
    assert_eq!(
        run::<Panel>("seq", "all", Some([1, 0]), 10_000, Fault::QueuedHandle),
        Err(())
    );
}
