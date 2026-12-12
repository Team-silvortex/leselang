//! The host runs a second flat group for the first operation of its parent.
//! Only the complete child receipt can satisfy that operation.
use super::*;
use leselang_hir::{
    native_group_preparation::prepare_native_group_members,
    parallel_evaluation::{ParallelEnd, ParallelRestoreError, ParallelStatus},
};
use leselang_runtime_core::LocalExecutionScope;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Cut {
    Live,
    Saved,
    ReplacementScope,
    Restoring,
    BeforeDelivery,
    DuringValidation,
    Complete,
}

enum Receipt<'a> {
    Child(Rc<Group<'a, u64>>),
    Peer(u64),
}

struct Run {
    cut: Cut,
    scope: LocalExecutionScope,
    parent: Host,
    child: Host,
    child_node: Node,
    validations: Cell<usize>,
    admissions: Cell<usize>,
    balances: Cell<[u64; 3]>,
}

enum Slot<'a> {
    Child(&'a Run),
    Peer,
}

impl HostResultDomain<Receipt<'_>> for Slot<'_> {
    type Error = &'static str;
    fn matches_type(&self, reply: &Receipt<'_>) -> bool {
        matches!(
            (self, reply),
            (Self::Child(_), Receipt::Child(_)) | (Self::Peer, Receipt::Peer(_))
        )
    }
    fn validate_value(&self, reply: &Receipt<'_>) -> Result<(), Self::Error> {
        match (self, reply) {
            (Self::Child(run), Receipt::Child(group))
                if std::ptr::eq(group.group(), &run.child_node) =>
            {
                run.validations.set(run.validations.get() + 1);
                admit(group, &run.child)?;
                if run.cut == Cut::DuringValidation {
                    run.scope.close();
                }
                Ok(())
            }
            (Self::Peer, Receipt::Peer(42)) => Ok(()),
            _ => Err("wrong operation result"),
        }
    }
}

impl Run {
    fn write(&self, index: usize) -> u64 {
        assert!(self.scope.is_open());
        let mut balances = self.balances.get();
        balances[index] += 40 + index as u64;
        self.balances.set(balances);
        balances[index]
    }

    fn peer(&self, index: usize) -> Receipt<'_> {
        assert_eq!(index, 1);
        self.parent.authorize(&self.parent.key(index)).unwrap();
        Receipt::Peer(self.write(2))
    }

    fn finish_child(
        &self,
        request: usize,
        fuel: Fuel,
        drops: &Rc<Cell<usize>>,
    ) -> (Group<'_, u64>, Fuel) {
        assert_eq!(request, 0);
        self.parent.authorize(&self.parent.key(request)).unwrap();
        let (rows, mut fuel) = complete_on_meter(&self.child_node, &self.child, fuel, |index| {
            self.child.authorize(&self.child.key(index)).unwrap();
            Input {
                data: Box::new(self.write(index)),
                drops: drops.clone(),
            }
        });
        let child = assemble_group_reply(&self.child_node, rows, LIMITS, &mut fuel, |group, _| {
            admit(group, &self.child)
        })
        .unwrap();
        (child, fuel)
    }

    fn admit_parent(&self, ids: [&u64; 2]) -> Result<(), &'static str> {
        self.admissions.set(self.admissions.get() + 1);
        // A new scope cannot stand in for the host's original execution lease.
        for (index, id) in ids.into_iter().enumerate() {
            assert_eq!(*id, self.parent.key(index));
            self.parent.authorize(id)?;
        }
        if self.cut == Cut::Restoring {
            self.scope.close();
        }
        Ok(())
    }
}

type Seq<'a> = PreparedSequenceSession<'a, Node, usize, u64, Slot<'a>, usize>;
type All<'a> = PreparedParallelSession<'a, Node, usize, u64, Slot<'a>, Receipt<'a>>;

enum Parent<'a> {
    Seq(Seq<'a>),
    All(All<'a>),
}

impl<'a> Parent<'a> {
    fn start(
        run: &'a Run,
        node: &'a Node,
        slots: &'a [Slot<'a>; 2],
        fuel: &mut Fuel,
    ) -> (Self, usize) {
        let Node::Group {
            group_kind,
            branches,
        } = node
        else {
            panic!()
        };
        let prepared = prepare_native_group_members(
            *group_kind,
            branches,
            2,
            fuel,
            |branch| Ok::<_, ()>(&branch.name),
            |_| Ok(()),
            |_, branch, _| Ok(branch_operation(branch).index),
        )
        .unwrap();
        let correlate = |i: usize, _: &ComputedBranch<Node, usize>, request, _: &mut Fuel| {
            Ok::<_, ()>(PreparedSequenceMember {
                identity: run.parent.key(i),
                declaration: &slots[i],
                request,
            })
        };
        match group_kind {
            GroupKind::Sequence => {
                let mut seq =
                    Seq::start(node, prepared, fuel, LIMITS, |_, _, _| Ok(()), correlate).unwrap();
                let SequencePoll::Request { index: 0, request } = seq
                    .poll_in_scope(|_, _, _, _, _| Ok::<_, ()>(()), &run.scope)
                    .unwrap()
                else {
                    panic!()
                };
                (Self::Seq(seq), request)
            }
            GroupKind::Parallel => {
                let (mut all, requests) =
                    All::start(node, prepared, fuel, LIMITS, |_, _, _| Ok(()), correlate).unwrap();
                let [child, peer] = requests.try_into().unwrap();
                all.try_accept_in_scope(
                    peer.index,
                    &run.parent.key(1),
                    run.peer(peer.request),
                    &run.parent,
                    &run.scope,
                )
                .unwrap();
                (Self::All(all), child.request)
            }
        }
    }

    fn transfer(self, run: &'a Run, node: &'a Node) -> Option<Self> {
        let replacement = LocalExecutionScope::new();
        let save_cut = || {
            if matches!(run.cut, Cut::Saved | Cut::ReplacementScope) {
                run.scope.close();
            }
            if run.cut == Cut::ReplacementScope {
                &replacement
            } else {
                &run.scope
            }
        };
        match self {
            Self::Seq(seq) => {
                let saved = seq.try_into_saved::<Receipt<'a>>(vec![]).unwrap();
                let scope = save_cut();
                let outcome = Seq::restore_in_scope(
                    node,
                    saved,
                    LIMITS,
                    |rows| {
                        assert!(matches!(rows[0].reply, SavedSequenceReply::Awaiting { .. }));
                        assert!(matches!(rows[1].reply, SavedSequenceReply::Prepared(_)));
                        run.admit_parent([rows[0].reply.identity(), rows[1].reply.identity()])
                    },
                    scope,
                );
                match run.cut {
                    Cut::Saved | Cut::Restoring => {
                        assert!(matches!(outcome, Err(SequenceRestoreError::ScopeClosed)))
                    }
                    Cut::ReplacementScope => assert!(matches!(
                        outcome,
                        Err(SequenceRestoreError::Native("authority"))
                    )),
                    _ => {
                        let (seq, prefix) = outcome.unwrap();
                        assert!(prefix.is_empty());
                        assert_eq!(seq.status(), SequenceStatus::Awaiting { index: 0 });
                        return Some(Self::Seq(seq));
                    }
                }
                assert!(!scope.is_open());
            }
            Self::All(all) => {
                let saved = all.try_into_saved().unwrap();
                let scope = save_cut();
                let outcome = All::restore_in_scope(
                    node,
                    saved,
                    LIMITS,
                    |rows| {
                        assert!(matches!(rows[0].reply, SavedParallelReply::Awaiting { .. }));
                        assert!(matches!(rows[1].reply, SavedParallelReply::Accepted(_)));
                        run.admit_parent([rows[0].reply.identity(), rows[1].reply.identity()])
                    },
                    scope,
                );
                match run.cut {
                    Cut::Saved | Cut::Restoring => {
                        assert!(matches!(outcome, Err(ParallelRestoreError::ScopeClosed)))
                    }
                    Cut::ReplacementScope => assert!(matches!(
                        outcome,
                        Err(ParallelRestoreError::Native("authority"))
                    )),
                    _ => {
                        let all = outcome.unwrap();
                        assert_eq!(all.status(), ParallelStatus::Awaiting { remaining: 1 });
                        return Some(Self::All(all));
                    }
                }
                assert!(!scope.is_open());
            }
        }
        None
    }

    fn wait(&mut self, scope: &LocalExecutionScope) {
        match self {
            Self::Seq(seq) => assert!(matches!(
                seq.poll_in_scope(
                    |_, _, _, _, _| -> Result<(), ()> { panic!("published twice") },
                    scope
                )
                .unwrap(),
                SequencePoll::Awaiting { index: 0 }
            )),
            Self::All(all) => assert!(matches!(
                all.poll_in_scope(scope).unwrap(),
                ParallelPoll::Awaiting { remaining: 1 }
            )),
        }
    }

    fn reject_previous(&mut self, run: &Run, previous_id: u64, old: &Rc<Group<'a, u64>>) {
        let host = &run.parent;
        // A stale envelope fails correlation. Even if a host routes its payload
        // under today's key, the original child identities must pass admission.
        for (id, validations) in [(previous_id, 0), (host.key(0), 1)] {
            let receipt = Receipt::Child(old.clone());
            let rejected = match self {
                Self::Seq(seq) => {
                    seq.try_accept_in_scope(&id, receipt, host, &run.scope)
                        .unwrap_err()
                        .reply
                }
                Self::All(all) => {
                    all.try_accept_in_scope(0, &id, receipt, host, &run.scope)
                        .unwrap_err()
                        .reply
                }
            };
            assert!(matches!(rejected, Receipt::Child(g) if Rc::ptr_eq(&g, old)));
            assert_eq!(run.validations.get(), validations);
            self.wait(&run.scope);
        }
    }

    fn deliver(self, run: &'a Run, child: Group<'a, u64>) {
        let scope = &run.scope;
        let host = &run.parent;
        let id = host.key(0);
        let child = Rc::new(child);
        let send = || Receipt::Child(child.clone());
        let check = |receipt: &Receipt<'a>| {
            assert!(matches!(receipt, Receipt::Child(g) if Rc::ptr_eq(g, &child)));
        };
        let success = run.cut == Cut::Complete;
        if matches!(run.cut, Cut::Live | Cut::BeforeDelivery) {
            scope.close();
        }
        match self {
            Self::Seq(mut seq) => {
                if run.cut == Cut::Live {
                    assert!(seq.cancel());
                }
                let result = seq.try_accept_in_scope(&id, send(), host, scope);
                let end = if success {
                    check(result.unwrap().as_parts().4);
                    let SequencePoll::Request { index: 1, request } = seq
                        .poll_in_scope(|_, _, _, _, _| Ok::<_, ()>(()), scope)
                        .unwrap()
                    else {
                        panic!("missing peer")
                    };
                    let peer = seq
                        .try_accept_in_scope(&host.key(1), run.peer(request), host, scope)
                        .unwrap();
                    assert!(matches!(peer.as_parts().4, Receipt::Peer(42)));
                    SequenceEnd::Completed
                } else {
                    check(&result.unwrap_err().reply);
                    SequenceEnd::Cancelled
                };
                check(
                    &seq.try_accept_in_scope(&id, send(), host, scope)
                        .unwrap_err()
                        .reply,
                );
                assert!(matches!(
                    seq.poll_in_scope(|_, _, _, _, _| -> Result<(), ()> { panic!("republished") }, scope).unwrap(),
                    SequencePoll::Terminal(reason) if reason == end
                ));
                if !success {
                    assert!(seq.try_into_saved::<Receipt<'a>>(vec![]).is_err());
                }
            }
            Self::All(mut all) => {
                if run.cut == Cut::Live {
                    assert!(all.cancel());
                }
                let result = all.try_accept_in_scope(0, &id, send(), host, scope);
                let end = if success {
                    result.unwrap();
                    let ParallelPoll::Results(rows) = all.poll_in_scope(scope).unwrap() else {
                        panic!("missing group")
                    };
                    check(rows[0].as_parts().4);
                    assert!(matches!(rows[1].as_parts().4, Receipt::Peer(42)));
                    ParallelEnd::Completed
                } else {
                    check(&result.unwrap_err().reply);
                    ParallelEnd::Cancelled
                };
                check(
                    &all.try_accept_in_scope(0, &id, send(), host, scope)
                        .unwrap_err()
                        .reply,
                );
                assert!(
                    matches!(all.poll_in_scope(scope).unwrap(), ParallelPoll::Terminal(reason) if reason == end)
                );
                assert!(all.try_into_saved().is_err());
            }
        }
    }
}

fn exercise(parent_kind: GroupKind, child_kind: GroupKind) {
    for cut in [
        Cut::Live,
        Cut::Saved,
        Cut::ReplacementScope,
        Cut::Restoring,
        Cut::BeforeDelivery,
        Cut::DuringValidation,
        Cut::Complete,
    ] {
        let run = Run {
            cut,
            scope: LocalExecutionScope::new(),
            parent: Host::new(2),
            child: Host::new(2),
            child_node: group(child_kind, 2),
            validations: Cell::new(0),
            admissions: Cell::new(0),
            balances: Cell::new([0; 3]),
        };
        run.child.generation.set(2);
        run.child.lease.replace(Some(run.scope.lease()));
        run.parent.lease.replace(Some(run.scope.lease()));
        let previous = Host::new(2);
        let old = (cut == Cut::Complete).then(|| {
            // Separate completed execution of the same IR and identical values.
            let scope = LocalExecutionScope::new();
            previous.generation.set(3);
            previous.lease.replace(Some(scope.lease()));
            let (rows, mut fuel) = complete::<u64>(&run.child_node, &previous, &Rc::default(), 100);
            let old = assemble_group_reply(&run.child_node, rows, LIMITS, &mut fuel, |group, _| {
                admit(group, &previous)
            })
            .unwrap();
            scope.close();
            Rc::new(old)
        });
        let drops = Rc::new(Cell::new(0));
        let node = group(parent_kind, 2);
        let slots = [Slot::Child(&run), Slot::Peer];
        let mut fuel = Fuel::new(100);
        let (parent, request) = Parent::start(&run, &node, &slots, &mut fuel);
        assert_eq!(fuel.remaining(), 94);
        let (child, fuel) = run.finish_child(request, fuel, &drops);
        assert_eq!(fuel.remaining(), 88);
        assert_eq!(run.validations.get(), 0);
        if cut == Cut::Live {
            parent.deliver(&run, child);
        } else {
            let saved = child.into_members();
            let parent = parent.transfer(&run, &node);
            let child = restore_group_reply(&run.child_node, saved, LIMITS, |group| {
                admit(group, &run.child)
            });
            if let Some(mut parent) = parent {
                parent.wait(&run.scope);
                if let Some(old) = old {
                    parent.reject_previous(&run, previous.key(0), &old);
                    assert_eq!(previous.dispatches.get(), 2);
                }
                parent.deliver(&run, child.unwrap());
            } else {
                assert!(matches!(child, Err(GroupReplyError::Native("authority"))));
            }
        }
        assert_eq!(run.scope.is_open(), cut == Cut::Complete, "{cut:?}");
        assert_eq!(
            run.admissions.get(),
            usize::from(!matches!(cut, Cut::Live | Cut::Saved))
        );
        assert_eq!(
            run.validations.get(),
            match cut {
                Cut::DuringValidation => 1,
                Cut::Complete => 2,
                _ => 0,
            }
        );
        let peer_written = parent_kind == GroupKind::Parallel || cut == Cut::Complete;
        assert_eq!(
            run.balances.get(),
            [40, 41, if peer_written { 42 } else { 0 }],
            "{cut:?}"
        );
        assert_eq!(run.child.preparations.get(), 2);
        assert_eq!(run.child.dispatches.get(), 2);
        assert_eq!(drops.get(), 2);
        assert_eq!(fuel.remaining(), 88);
    }
}

#[test]
fn seq_waiting_for_completed_all_never_repeats_writes_or_releases_a_cancelled_tail() {
    exercise(GroupKind::Sequence, GroupKind::Parallel);
}

#[test]
fn all_waiting_for_completed_seq_never_repeats_writes_or_releases_a_cancelled_result() {
    exercise(GroupKind::Parallel, GroupKind::Sequence);
}
