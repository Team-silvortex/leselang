use std::{
    borrow::Borrow,
    cell::{Cell, RefCell},
    fmt::Debug,
    panic::{AssertUnwindSafe, catch_unwind},
    rc::Rc,
};

use leselang_hir::{
    group_reply::{GroupReply, GroupReplyError, assemble_group_reply, restore_group_reply},
    ir::{Computation, ComputedBranch, GroupKind},
    parallel_evaluation::{
        ParallelEvaluation, ParallelPoll, SavedParallelMember, SavedParallelReply,
    },
    prepared_parallel::PreparedParallelSession,
    prepared_sequence::PreparedSequenceSession,
    sequence_evaluation::*,
};
use leselang_runtime_core::{
    Fuel, HostResultDomain, LocalExecutionLease, PendingReply, ReplyAuthority,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Operation {
    index: usize,
    name: String,
}
impl Borrow<str> for Operation {
    fn borrow(&self) -> &str {
        &self.name
    }
}
fn op(index: usize) -> Operation {
    Operation {
        index,
        name: format!("operation{index}"),
    }
}
type Node = Computation<(), Operation, (), usize>;
type NativeDomain<T> = dyn HostResultDomain<T, Error = &'static str>;
type Row<'a, T> = SequenceAccepted<'a, Node, usize, u64, NativeDomain<T>, Input<T>>;
type Group<'a, T> = GroupReply<'a, Node, usize, u64, NativeDomain<T>, Input<T>>;
const LIMITS: SequenceEvaluationLimits = SequenceEvaluationLimits {
    max_nodes: 65,
    max_depth: 1,
    max_branches: 64,
};
const KINDS: [GroupKind; 2] = [GroupKind::Sequence, GroupKind::Parallel];

trait Data: Serialize + DeserializeOwned + Eq + Debug {
    fn sample(index: usize) -> Self;
}
impl Data for u64 {
    fn sample(index: usize) -> Self {
        40 + index as u64
    }
}
impl Data for String {
    fn sample(index: usize) -> Self {
        format!("panel-{index}")
    }
}
struct Input<T> {
    data: Box<T>,
    drops: Rc<Cell<usize>>,
}
impl<T> Borrow<T> for Input<T> {
    fn borrow(&self) -> &T {
        &self.data
    }
}
impl<T> Drop for Input<T> {
    fn drop(&mut self) {
        self.drops.set(self.drops.get() + 1);
    }
}
struct Domain {
    index: usize,
    denied: Cell<bool>,
}
impl<T: Data> HostResultDomain<T> for Domain {
    type Error = &'static str;
    fn matches_type(&self, _: &T) -> bool {
        true
    }
    fn validate_value(&self, value: &T) -> Result<(), Self::Error> {
        (!self.denied.get() && *value == T::sample(self.index))
            .then_some(())
            .ok_or("domain")
    }
}
struct Host {
    domains: Vec<Domain>,
    generation: Cell<u64>,
    granted: Cell<bool>,
    preparations: Cell<usize>,
    dispatches: Cell<usize>,
    lease: RefCell<Option<LocalExecutionLease>>,
}
impl Host {
    fn new(count: usize) -> Self {
        Self {
            domains: (0..count)
                .map(|index| Domain {
                    index,
                    denied: Cell::new(false),
                })
                .collect(),
            generation: Cell::new(1),
            granted: Cell::new(true),
            preparations: Cell::new(0),
            dispatches: Cell::new(0),
            lease: RefCell::new(None),
        }
    }
    fn key(&self, index: usize) -> u64 {
        self.generation.get() * 100 + index as u64
    }
}
impl ReplyAuthority<u64> for Host {
    type Error = &'static str;
    fn authorize(&self, id: &u64) -> Result<(), Self::Error> {
        (self.granted.get()
            && self
                .lease
                .borrow()
                .as_ref()
                .is_none_or(LocalExecutionLease::is_open)
            && *id / 100 == self.generation.get())
        .then_some(())
        .ok_or("authority")
    }
}
struct Environment<'a, T>(&'a Host, std::marker::PhantomData<T>);
impl<'a, T: Data + 'static> SequenceEvaluationEnvironment<'a, (), Operation, (), usize>
    for Environment<'a, T>
{
    type Identity = u64;
    type Declaration = NativeDomain<T>;
    type Request = usize;
    type Error = &'static str;
    fn preflight_member(
        &self,
        _: usize,
        _: &'a ComputedBranch<Node, usize>,
    ) -> Result<(), Self::Error> {
        Ok(())
    }
    fn prepare_member(
        &self,
        index: usize,
        _: &'a ComputedBranch<Node, usize>,
        _: &mut Fuel,
    ) -> SequencePreparation<'a, u64, Self::Declaration, usize, Self::Error> {
        self.0.preparations.set(self.0.preparations.get() + 1);
        Ok(PreparedSequenceMember {
            identity: self.0.key(index),
            declaration: &self.0.domains[index],
            request: index,
        })
    }
}
fn group(kind: GroupKind, count: usize) -> Node {
    Node::Group {
        group_kind: kind,
        branches: (0..count)
            .map(|index| ComputedBranch {
                name: format!("m{index}"),
                result_type: index,
                value: Node::Call {
                    operation: op(index),
                    arguments: Vec::new(),
                },
            })
            .collect(),
    }
}
fn branches(node: &Node) -> &[ComputedBranch<Node, usize>] {
    let Node::Group { branches, .. } = node else {
        panic!()
    };
    branches
}
fn input<T: Data>(index: usize, drops: &Rc<Cell<usize>>) -> Input<T> {
    Input {
        data: Box::new(T::sample(index)),
        drops: drops.clone(),
    }
}
fn complete<'a, T: Data + 'static>(
    node: &'a Node,
    host: &'a Host,
    drops: &Rc<Cell<usize>>,
    budget: u64,
) -> (Vec<Row<'a, T>>, Fuel) {
    complete_on_meter(node, host, Fuel::new(budget), |index| input(index, drops))
}

fn complete_on_meter<'a, T: Data + 'static>(
    node: &'a Node,
    host: &'a Host,
    fuel: Fuel,
    mut dispatch: impl FnMut(usize) -> Input<T>,
) -> (Vec<Row<'a, T>>, Fuel) {
    let env = Environment::<T>(host, std::marker::PhantomData);
    let Node::Group { group_kind, .. } = node else {
        panic!()
    };
    match group_kind {
        GroupKind::Sequence => {
            let mut session = SequenceEvaluation::start(node, &env, fuel, LIMITS).unwrap();
            let mut rows = Vec::new();
            loop {
                match session.poll(&env).unwrap() {
                    SequencePoll::Request { index, .. } => {
                        host.dispatches.set(host.dispatches.get() + 1);
                        rows.push(
                            session
                                .try_accept::<_, T, _>(&host.key(index), dispatch(index), host)
                                .unwrap(),
                        );
                    }
                    SequencePoll::Terminal(SequenceEnd::Completed) => break,
                    _ => panic!(),
                }
            }
            (rows, session.into_completed_fuel().unwrap())
        }
        GroupKind::Parallel => {
            let mut session = ParallelEvaluation::start(node, &env, fuel, LIMITS).unwrap();
            let ParallelPoll::Requests(requests) = session.poll(&env).unwrap() else {
                panic!()
            };
            for request in requests.into_iter().rev() {
                host.dispatches.set(host.dispatches.get() + 1);
                session
                    .try_accept::<T, _>(
                        request.index,
                        &host.key(request.index),
                        dispatch(request.index),
                        host,
                    )
                    .unwrap();
            }
            let ParallelPoll::Results(rows) = session.poll(&env).unwrap() else {
                panic!()
            };
            (rows, session.into_completed_fuel().unwrap())
        }
    }
}
fn admit<T: Data + 'static>(reply: &Group<'_, T>, host: &Host) -> Result<(), &'static str> {
    for (index, member) in reply.members().iter().enumerate() {
        let (position, branch, id, domain, value) = member.as_parts();
        host.authorize(id)?;
        let expected: &NativeDomain<T> = &host.domains[index];
        if position != index
            || branch.result_type != branch_operation(branch).index
            || *id != host.key(index)
            // Every domain in this fixture is Domain; vtable addresses may differ
            // across coercion sites even for the very same host-owned instance.
            || !std::ptr::addr_eq(domain, expected)
        {
            return Err("original row");
        }
        domain.validate_value(&value.data)?;
    }
    Ok(())
}
fn branch_operation(branch: &ComputedBranch<Node, usize>) -> &Operation {
    let Node::Call { operation, .. } = &branch.value else {
        panic!("fixture member call")
    };
    operation
}

#[test]
fn restored_groups_move_unsized_domain_rows_without_charging_assembly_again() {
    fn restore_without_native_traits<'a, Identity, Declaration: ?Sized, Reply>(
        node: &'a Node,
        rows: Vec<SequenceAccepted<'a, Node, usize, Identity, Declaration, Reply>>,
        admit: impl FnOnce(
            &GroupReply<'a, Node, usize, Identity, Declaration, Reply>,
        ) -> Result<(), &'static str>,
    ) -> GroupReply<'a, Node, usize, Identity, Declaration, Reply> {
        restore_group_reply(node, rows, LIMITS, admit).unwrap()
    }
    for kind in KINDS {
        let node = group(kind, 3);
        let host = Host::new(3);
        let drops = Rc::new(Cell::new(0));
        let (rows, mut fuel) = complete::<String>(&node, &host, &drops, 8);
        let assembled =
            assemble_group_reply(&node, rows, LIMITS, &mut fuel, |g, _| admit(g, &host)).unwrap();
        assert_eq!(fuel.remaining(), 0);
        let pointers: Vec<_> = assembled
            .members()
            .iter()
            .map(|r| r.as_parts().4.data.as_ptr())
            .collect();
        let restored =
            restore_without_native_traits(&node, assembled.into_members(), |g| admit(g, &host));
        assert!(std::ptr::eq(restored.group(), &node));
        assert_eq!(restored.kind(), kind);
        for (row, pointer) in restored.members().iter().zip(pointers) {
            assert_eq!(row.as_parts().4.data.as_ptr(), pointer);
        }
        assert_eq!(fuel.remaining(), 0);
        assert_eq!(host.preparations.get(), 3);
        assert_eq!(host.dispatches.get(), 3);
        assert_eq!(drops.get(), 0);
        drop(restored);
        assert_eq!(drops.get(), 3);
    }
}

#[test]
fn complete_cold_membership_checks_precede_restore_admission() {
    for kind in KINDS {
        for case in 0..4 {
            let node = group(kind, 3);
            let foreign = group(kind, 3);
            let host = Host::new(3);
            let drops = Rc::new(Cell::new(0));
            let (mut rows, fuel) = complete::<u64>(&node, &host, &drops, 100);
            match case {
                0 => {
                    rows.pop();
                }
                1 => rows.swap(1, 2),
                2 => {}
                _ => {
                    let (mut duplicate, _) = complete::<u64>(&node, &host, &drops, 100);
                    rows[2] = duplicate.remove(0);
                }
            }
            let called = Cell::new(false);
            let result = restore_group_reply(
                if case == 2 { &foreign } else { &node },
                rows,
                LIMITS,
                |_| {
                    called.set(true);
                    Ok::<_, ()>(())
                },
            );
            assert!(matches!(
                result,
                Err(GroupReplyError::Count | GroupReplyError::Row { .. })
            ));
            assert!(!called.get());
            assert_eq!(fuel.remaining(), 96);
            assert_eq!(drops.get(), if case == 3 { 6 } else { 3 });
        }
    }
}

#[test]
fn maximum_arity_and_all_shape_limits_match_live_assembly() {
    for kind in KINDS {
        let node = group(kind, 64);
        let host = Host::new(64);
        let drops = Rc::new(Cell::new(0));
        let (rows, _) = complete::<u64>(&node, &host, &drops, 200);
        assert_eq!(
            restore_group_reply(&node, rows, LIMITS, |g| admit(g, &host))
                .unwrap()
                .members()
                .len(),
            64
        );
        for case in 0..10 {
            let mut invalid = group(kind, if case == 0 { 65 } else { 3 });
            let mut limits = LIMITS;
            match case {
                1 => limits.max_branches = 65,
                2 => limits.max_nodes = 2,
                3 => limits.max_depth = 0,
                4 => limits.max_nodes = usize::MAX,
                5 => limits.max_depth = usize::MAX,
                6 => {
                    invalid = Node::Call {
                        operation: op(0),
                        arguments: vec![],
                    }
                }
                7..=9 => {
                    let Node::Group { branches, .. } = &mut invalid else {
                        panic!()
                    };
                    match case {
                        7 => branches[2].name = "bad name".into(),
                        8 => branches[2].name = "m0".into(),
                        _ => {
                            branches[2].value = Node::Local {
                                name: "notAtomic".into(),
                            }
                        }
                    }
                }
                _ => {}
            }
            let rows: Vec<Row<'_, u64>> = Vec::new();
            let result = restore_group_reply(&invalid, rows, limits, |_| -> Result<(), ()> {
                panic!("cold gate")
            });
            assert!(matches!(
                result,
                Err(GroupReplyError::InvalidLimits
                    | GroupReplyError::NotGroup
                    | GroupReplyError::Shape(_)
                    | GroupReplyError::Candidate { .. })
            ));
        }
    }
}

#[test]
fn accepted_receipts_are_not_saved_assembly_or_fresh_native_authority() {
    for kind in KINDS {
        for case in 0..4 {
            let node = group(kind, 3);
            let host = Host::new(3);
            let drops = Rc::new(Cell::new(0));
            let (rows, _) = complete::<u64>(&node, &host, &drops, 100);
            match case {
                1 => host.granted.set(false),
                2 => host.generation.set(2),
                3 => host.domains[2].denied.set(true),
                _ => {}
            }
            let result = restore_group_reply(&node, rows, LIMITS, |g| {
                if case == 0 {
                    return Err("assembly not committed");
                }
                admit(g, &host)
            });
            assert!(matches!(result, Err(GroupReplyError::Native(_))));
            assert_eq!(drops.get(), 3);
            assert_eq!(host.dispatches.get(), 3);
        }
    }
}

#[test]
fn restored_lookup_rechecks_live_policy_after_whole_group_admission() {
    for kind in KINDS {
        let node = group(kind, 3);
        let host = Host::new(3);
        let drops = Rc::new(Cell::new(0));
        let (rows, _) = complete::<String>(&node, &host, &drops, 100);
        let restored = restore_group_reply(&node, rows, LIMITS, |g| admit(g, &host)).unwrap();
        let lookup = || {
            restored.lookup(64, "m2", |r| {
                let (_, _, id, domain, value) = r.as_parts();
                host.authorize(id)?;
                domain.validate_value(&value.data)?;
                Ok::<_, &'static str>(true)
            })
        };
        assert_eq!(*lookup().unwrap().unwrap().as_parts().4.data, "panel-2");
        host.granted.set(false);
        assert!(lookup().is_err());
        host.granted.set(true);
        host.domains[2].denied.set(true);
        assert!(lookup().is_err());
        assert_eq!(host.dispatches.get(), 3);
    }
}

struct PrivateError(Box<str>);
struct OnDrop(Rc<Cell<usize>>);
impl Drop for OnDrop {
    fn drop(&mut self) {
        self.0.set(self.0.get() + 1);
    }
}
#[test]
fn owned_native_error_and_callback_cleanup_survive_refusal_cold_failure_and_unwind() {
    for case in 0..3 {
        let node = group(GroupKind::Parallel, 3);
        let host = Host::new(3);
        let drops = Rc::new(Cell::new(0));
        let (mut rows, _) = complete::<u64>(&node, &host, &drops, 100);
        if case == 1 {
            rows.pop();
        }
        let hook_drops = Rc::new(Cell::new(0));
        let owner = OnDrop(hook_drops.clone());
        let secret: Box<str> = "private-native-detail".into();
        let pointer = secret.as_ptr();
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            restore_group_reply(&node, rows, LIMITS, move |_| {
                let _owned = owner;
                assert_ne!(case, 1, "cold callback");
                assert_ne!(case, 2, "native unwind");
                Err(PrivateError(secret))
            })
        }));
        if case == 2 {
            assert!(outcome.is_err());
        } else {
            let error = outcome.unwrap().unwrap_err();
            assert!(!format!("{error:?}: {error}").contains("private-native-detail"));
            if case == 0 {
                let GroupReplyError::Native(error) = error else {
                    panic!()
                };
                assert_eq!(error.0.as_ptr(), pointer);
            } else {
                assert!(matches!(error, GroupReplyError::Count));
            }
        }
        assert_eq!(hook_drops.get(), 1);
        assert_eq!(drops.get(), 3);
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Image<T> {
    node: Node,
    rows: Vec<(u64, T)>,
    remaining: u64,
    assembled: bool,
}
fn save<T: Data + 'static>(kind: GroupKind, budget: u64) -> Vec<u8> {
    let node = group(kind, 3);
    let host = Host::new(3);
    let drops = Rc::new(Cell::new(0));
    let (rows, mut fuel) = complete::<T>(&node, &host, &drops, budget);
    let reply =
        assemble_group_reply(&node, rows, LIMITS, &mut fuel, |g, _| admit(g, &host)).unwrap();
    let saved_rows: Vec<_> = reply
        .members()
        .iter()
        .map(|r| {
            let (_, _, id, _, value) = r.as_parts();
            (*id, &*value.data)
        })
        .collect();
    let bytes = serde_json::to_vec(&serde_json::json!({
        "node": node, "rows": saved_rows, "remaining": fuel.remaining(), "assembled": true,
    }))
    .unwrap();
    assert_eq!(host.preparations.get(), 3);
    assert_eq!(host.dispatches.get(), 3);
    drop(reply);
    assert_eq!(drops.get(), 3);
    bytes
}
fn decode<T: Data>(candidate: &[u8], committed: &[u8]) -> Result<Image<T>, &'static str> {
    if candidate.len() > 64 * 1024 || candidate != committed {
        return Err("store admission");
    }
    let image: Image<T> = serde_json::from_slice(candidate).map_err(|_| "decode")?;
    if !image.assembled || image.remaining > 92 || image.rows.len() != 3 {
        return Err("saved assembly");
    }
    Ok(image)
}
fn rebind<'a, T: Data + 'static>(
    node: &'a Node,
    host: &'a Host,
    values: Vec<(u64, T)>,
    drops: &Rc<Cell<usize>>,
) -> Vec<Row<'a, T>> {
    rebind_with_limits(node, host, values, drops, LIMITS)
}
fn rebind_with_limits<'a, T: Data + 'static>(
    node: &'a Node,
    host: &'a Host,
    values: Vec<(u64, T)>,
    drops: &Rc<Cell<usize>>,
    limits: SequenceEvaluationLimits,
) -> Vec<Row<'a, T>> {
    let receipts: Vec<_> = values
        .into_iter()
        .enumerate()
        .map(|(index, (id, data))| {
            let domain: &NativeDomain<T> = &host.domains[index];
            PendingReply::new(id, (), domain)
                .try_accept::<_, T, _>(
                    &id,
                    Input {
                        data: Box::new(data),
                        drops: drops.clone(),
                    },
                    host,
                )
                .unwrap()
        })
        .collect();
    let Node::Group {
        group_kind,
        branches,
    } = node
    else {
        panic!()
    };
    match group_kind {
        GroupKind::Sequence => {
            let saved = receipts
                .into_iter()
                .enumerate()
                .map(|(index, reply)| SavedSequenceMember {
                    index,
                    name: &branches[index].name,
                    reply: SavedSequenceReply::<_, _, (), _>::Accepted(reply),
                })
                .collect();
            let (mut session, rows) =
                PreparedSequenceSession::restore(node, saved, limits, |rows| {
                    for row in rows {
                        host.authorize(row.reply.identity())?;
                    }
                    Ok::<_, &'static str>(())
                })
                .unwrap();
            assert!(matches!(
                session
                    .poll(|_, _, _, _, _| -> Result<(), ()> { panic!("restored publication") })
                    .unwrap(),
                SequencePoll::Terminal(SequenceEnd::Completed)
            ));
            rows
        }
        GroupKind::Parallel => {
            let saved = receipts
                .into_iter()
                .enumerate()
                .map(|(index, reply)| SavedParallelMember {
                    index,
                    name: &branches[index].name,
                    reply: SavedParallelReply::Accepted(reply),
                })
                .collect();
            let mut session = PreparedParallelSession::restore(node, saved, limits, |rows| {
                for row in rows {
                    host.authorize(row.reply.identity())?;
                }
                Ok::<_, &'static str>(())
            })
            .unwrap();
            let ParallelPoll::Results(rows) = session.poll().unwrap() else {
                panic!()
            };
            assert!(matches!(session.poll().unwrap(), ParallelPoll::Terminal(_)));
            rows
        }
    }
}

#[test]
fn two_byte_codec_hosts_restore_assembled_seq_and_all_after_old_objects_are_dropped() {
    fn run<T: Data + 'static>() {
        for kind in KINDS {
            for budget in [8, 9, 100] {
                let committed = save::<T>(kind, budget);
                // No old IR, schema, receipt, collector or meter survives save().
                let image = decode::<T>(&committed, &committed).unwrap();
                let host = Host::new(3);
                let drops = Rc::new(Cell::new(0));
                let rows = rebind(&image.node, &host, image.rows, &drops);
                let fuel = Fuel::new(image.remaining);
                let reply = restore_group_reply(&image.node, rows, LIMITS, |g| {
                    assert!(image.assembled);
                    assert_eq!(fuel.remaining(), budget - 8);
                    admit(g, &host)
                })
                .unwrap();
                for index in 0..3 {
                    let row = reply
                        .lookup(64, &format!("m{index}"), |r| {
                            host.authorize(r.as_parts().2)?;
                            Ok::<_, &'static str>(true)
                        })
                        .unwrap()
                        .unwrap();
                    assert!(std::ptr::eq(
                        row.as_parts().1,
                        &branches(&image.node)[index]
                    ));
                    assert_eq!(*row.as_parts().4.data, T::sample(index));
                }
                assert_eq!(fuel.remaining(), budget - 8);
                assert_eq!(host.preparations.get(), 0);
                assert_eq!(host.dispatches.get(), 0);
                drop(reply);
                assert_eq!(drops.get(), 3);
            }
        }
    }
    run::<u64>();
    run::<String>();
}

#[test]
fn forged_saved_assembly_graph_payload_or_fuel_never_reaches_rebinding() {
    fn run<T: Data + 'static>() {
        for kind in KINDS {
            let committed = save::<T>(kind, 100);
            for case in 0..5 {
                let mut image = decode::<T>(&committed, &committed).unwrap();
                match case {
                    0 => image.assembled = false,
                    1 => image.remaining += 1,
                    2 => image.rows[2].0 += 1,
                    3 => image.rows[2].1 = T::sample(9),
                    _ => {
                        let Node::Group { branches, .. } = &mut image.node else {
                            panic!()
                        };
                        branches[2].name = "redirected".into();
                    }
                }
                let forged = serde_json::to_vec(&image).unwrap();
                assert!(decode::<T>(&forged, &committed).is_err());
                if case == 0 {
                    assert!(decode::<T>(&forged, &forged).is_err());
                }
            }
            assert!(decode::<T>(&vec![b' '; 64 * 1024 + 1], &committed).is_err());
        }
    }
    run::<u64>();
    run::<String>();
}

mod captured;
