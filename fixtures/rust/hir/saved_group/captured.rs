use super::*;
use std::cell::RefCell;

use leselang_hir::{
    effect_evaluation::{
        EffectEvaluationEnvironment, EffectEvaluationFault, EffectEvaluationLimits,
    },
    effect_reentry::{EffectReentryEnvironment, RestoredEffectBindings},
    effect_stack::{
        EffectReturnStack, EffectStackFault, EffectStackLimits, SavedEffectReturnFrame,
        StackedControlResult, StackedEffectOutcome, evaluate_stacked_effects_in_scope,
        restore_effect_return_stack, resume_accepted_stacked_effects,
    },
    pure_evaluation::{
        PureEvaluationEnvironment, PureEvaluationFault, PureEvaluationLimits, PureValue,
        scalar_copy_cost,
    },
};
use leselang_runtime_core::{
    BinaryOperator, CalculationFailure, CaptureSnapshotHooks, CaptureSnapshotLimits,
    CaptureValidationLimits, CapturedBindings, CapturedValue, ScalarValue, ScopeFrame,
    snapshot_captured_scope_state, validate_captured_bindings,
};

const STACK: EffectStackLimits = EffectStackLimits {
    effects: EffectEvaluationLimits {
        pure: PureEvaluationLimits {
            max_nodes: 256,
            max_depth: 32,
            max_bindings: 8,
        },
        max_arguments: 1,
        max_branches: 3,
    },
    max_frames: 2,
};
const PENDING: u64 = 190;
const SEED: u64 = 180;
trait Projection: Data + Clone + 'static {
    fn scalar(&self) -> ScalarValue;
}
impl Projection for u64 {
    fn scalar(&self) -> ScalarValue {
        ScalarValue::Integer(*self)
    }
}
impl Projection for String {
    fn scalar(&self) -> ScalarValue {
        ScalarValue::String(self.clone())
    }
}
enum View<'a, T> {
    Atom(u64, Rc<T>),
    Group(Rc<Group<'a, T>>),
}
impl<T> Clone for View<'_, T> {
    fn clone(&self) -> Self {
        match self {
            Self::Atom(id, data) => Self::Atom(*id, data.clone()),
            Self::Group(group) => Self::Group(group.clone()),
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Atom<T> {
    id: u64,
    value: T,
}
type Frame<T> = CapturedBindings<Node, Atom<T>, usize>;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint<T> {
    group: Image<T>,
    frames: Vec<Frame<T>>,
    pending: Atom<T>,
    remaining: u64,
}
enum Capture<'a, T> {
    Live(RestoredEffectBindings<'a, View<'a, T>>),
    Saved(&'a Frame<T>),
}
struct Runtime<'a, T> {
    host: &'a Host,
    active_host: Option<&'a Host>,
    saved: Vec<(&'a Host, &'a Image<T>)>,
    captured_hosts: Vec<&'a Host>,
    expected_groups: usize,
    saved_group_limits: SequenceEvaluationLimits,
    groups: RefCell<Vec<Option<Rc<Group<'a, T>>>>>,
    drops: Rc<Cell<usize>>,
    restored: Cell<usize>,
    rebuilt: Cell<usize>,
    projected: Cell<usize>,
    deny_outer: Cell<bool>,
    deny_capture: Cell<bool>,
    revoke_outer: Cell<bool>,
    revoke_group: usize,
}
impl<'a, T: Projection> Runtime<'a, T> {
    fn new(host: &'a Host, saved: Option<&'a Image<T>>, drops: Rc<Cell<usize>>) -> Self {
        Self {
            host,
            active_host: None,
            saved: saved.into_iter().map(|image| (host, image)).collect(),
            captured_hosts: vec![host],
            expected_groups: 1,
            saved_group_limits: LIMITS,
            groups: RefCell::new(vec![None]),
            drops,
            restored: Cell::new(0),
            rebuilt: Cell::new(0),
            projected: Cell::new(0),
            deny_outer: Cell::new(false),
            deny_capture: Cell::new(false),
            revoke_outer: Cell::new(false),
            revoke_group: 0,
        }
    }
    fn view_host(&self, identity: u64) -> &Host {
        self.active_host
            .filter(|host| identity / 100 == host.generation.get())
            .or_else(|| {
                self.captured_hosts
                    .iter()
                    .copied()
                    .find(|host| identity / 100 == host.generation.get())
            })
            .unwrap_or(self.host)
    }
    fn admit_view(&self, view: &View<'_, T>) -> Result<(), &'static str> {
        if self.deny_capture.get() {
            return Err("captured authority");
        }
        match view {
            View::Atom(id, value) => {
                let host = self.view_host(*id);
                host.authorize(id)?;
                if ![PENDING, SEED].contains(id) && *id % 100 > 2 {
                    return Err("captured identity");
                }
                let index = if [PENDING, SEED].contains(id) {
                    0
                } else {
                    (*id % 100) as usize
                };
                host.domains[index].validate_value(&**value)
            }
            View::Group(group) => admit(group, self.view_host(*group.members()[0].as_parts().2)),
        }
    }
    fn saved_group(&self, index: usize) -> Result<Rc<Group<'a, T>>, &'static str> {
        if self.deny_capture.get() {
            return Err("captured authority");
        }
        let (host, saved) = *self.saved.get(index).ok_or("missing snapshot")?;
        if let Some(group) = self.groups.borrow().get(index).and_then(Option::as_ref) {
            self.admit_view(&View::Group(group.clone()))?;
            return Ok(group.clone());
        }
        for (index, (id, value)) in saved.rows.iter().enumerate() {
            if *id != host.key(index) {
                return Err("original group receipt");
            }
            host.authorize(id)?;
            host.domains[index].validate_value(value)?;
        }
        // Byte ingress and each three-row rebuild are separate bounded host work.
        // This does not pay language preparation or completed assembly a second time.
        let rows = rebind_with_limits(
            &saved.node,
            host,
            saved.rows.clone(),
            &self.drops,
            self.saved_group_limits,
        );
        let group = restore_group_reply(&saved.node, rows, self.saved_group_limits, |g| {
            if !saved.assembled {
                return Err("assembly incomplete");
            }
            admit(g, host)
        });
        let group = Rc::new(group.map_err(|_| "group restore")?);
        self.rebuilt.set(self.rebuilt.get() + 1);
        self.groups.borrow_mut()[index] = Some(group.clone());
        Ok(group)
    }
}
impl<'a, T: Projection> PureEvaluationEnvironment<(), Operation> for Runtime<'a, T> {
    type Result = View<'a, T>;
    type Error = &'static str;
    fn field(&self, value: &Self::Result, _: &()) -> Result<ScalarValue, Self::Error> {
        self.admit_view(value)?;
        let View::Atom(_, value) = value else {
            return Err("atom required");
        };
        Ok(value.scalar())
    }
    fn member(
        &self,
        value: &Self::Result,
        name: &str,
        operation: &Operation,
    ) -> Result<Self::Result, Self::Error> {
        self.admit_view(value)?;
        let View::Group(group) = value else {
            return Err("group required");
        };
        let row = group
            .lookup(3, name, |row| {
                let (_, branch, id, domain, value) = row.as_parts();
                if branch_operation(branch) != operation {
                    return Err("member operation");
                }
                self.view_host(*id).authorize(id)?;
                domain.validate_value(&value.data)?;
                Ok(true)
            })
            .map_err(|_| "member")?
            .ok_or("missing member")?;
        Ok(View::Atom(
            *row.as_parts().2,
            Rc::new((*row.as_parts().4.data).clone()),
        ))
    }
}
impl<'a, T: Projection> EffectEvaluationEnvironment<'a, (), Operation, (), usize>
    for Runtime<'a, T>
{
    type Request = usize;
    type Capture = Capture<'a, T>;
    fn preflight_effect(&self, node: &'a Node) -> Result<(), &'static str> {
        self.host.authorize(&PENDING)?;
        match node {
            Node::Call {
                operation: Operation { index: 0, .. },
                arguments,
            } if arguments.is_empty() => Ok(()),
            Node::Call {
                operation: Operation { index: 9, .. },
                arguments,
            } if arguments.is_empty() && !self.deny_outer.get() => Ok(()),
            _ => Err("cold schema"),
        }
    }
    fn prepare_effect(
        &self,
        node: &'a Node,
        _: &mut ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        _: &mut Fuel,
    ) -> Result<usize, CalculationFailure<&'static str>> {
        self.preflight_effect(node)?;
        let Node::Call { operation, .. } = node else {
            unreachable!()
        };
        self.host.preparations.set(self.host.preparations.get() + 1);
        Ok(operation.index)
    }
    fn capture(
        &self,
        _: &'a str,
        _: &'a Node,
        scope: &ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Capture, &'static str> {
        let mut rows = Vec::new();
        for (name, value) in scope.bindings() {
            let copy = match value {
                PureValue::Scalar(s) => scalar_copy_cost(s),
                _ => 0,
            };
            fuel.charge(1 + copy).map_err(|_| "capture fuel")?;
            rows.push((*name, value.clone()));
        }
        Ok(Capture::Live(rows))
    }
}
impl<'a, T: Projection>
    EffectReentryEnvironment<'a, (), Operation, (), usize, u64, Domain, Input<T>>
    for Runtime<'a, T>
{
    fn restore_capture(
        &self,
        id: &u64,
        _: &Domain,
        capture: Self::Capture,
        _: &mut Fuel,
        _: EffectEvaluationLimits,
    ) -> Result<RestoredEffectBindings<'a, Self::Result>, CalculationFailure<&'static str>> {
        self.host.authorize(id)?;
        self.restored.set(self.restored.get() + 1);
        if self.restored.get() == 2 && self.revoke_outer.get() {
            self.captured_hosts[self.revoke_group].domains[2]
                .denied
                .set(true);
        }
        let rows = match capture {
            Capture::Live(rows) => rows,
            Capture::Saved(frame) => {
                let mut rows = Vec::new();
                for local in &frame.locals {
                    rows.push((local.name.as_str(), PureValue::Scalar(local.value.clone())));
                }
                for saved in &frame.results {
                    rows.push((
                        saved.name.as_str(),
                        PureValue::Result(View::Atom(
                            saved.result.id,
                            Rc::new(saved.result.value.clone()),
                        )),
                    ));
                }
                for saved in &frame.groups {
                    rows.push((
                        saved.name.as_str(),
                        PureValue::Result(View::Group(self.saved_group(saved.group)?)),
                    ));
                }
                rows
            }
        };
        for (_, value) in &rows {
            if let PureValue::Result(value) = value {
                self.admit_view(value)?;
            }
        }
        let groups: Vec<_> = rows
            .iter()
            .filter_map(|(_, v)| match v {
                PureValue::Result(View::Group(g)) => Some(g),
                _ => None,
            })
            .collect();
        assert_eq!(groups.len(), self.expected_groups * 2);
        let mut distinct = Vec::new();
        for group in &groups {
            assert_eq!(
                groups
                    .iter()
                    .filter(|other| Rc::ptr_eq(group, other))
                    .count(),
                2
            );
            if !distinct.iter().any(|other| Rc::ptr_eq(group, other)) {
                distinct.push((*group).clone());
            }
        }
        assert_eq!(distinct.len(), self.expected_groups);
        Ok(rows)
    }
    fn bind_reply(
        &self,
        id: &u64,
        domain: &Domain,
        reply: Input<T>,
        _: &mut Fuel,
    ) -> Result<PureValue<Self::Result>, CalculationFailure<&'static str>> {
        self.host.authorize(id)?;
        domain.validate_value(&*reply.data)?;
        self.projected.set(self.projected.get() + 1);
        Ok(PureValue::Result(View::Atom(
            *id,
            Rc::new((*reply.data).clone()),
        )))
    }
}
fn local(name: &str) -> Node {
    Node::Local { name: name.into() }
}
fn field(value: Node) -> Node {
    Node::Field {
        value: Box::new(value),
        field: (),
    }
}
fn literal(value: ScalarValue) -> Node {
    Node::Literal { value }
}
fn choose(when: Node, then: Node, otherwise: Node) -> Node {
    Node::Choose {
        when: Box::new(when),
        then: Box::new(then),
        otherwise: Box::new(otherwise),
    }
}
fn program<T: Projection>() -> Node {
    let equal = |name| Node::Binary {
        operator: BinaryOperator::Eq,
        left: Box::new(field(local(name))),
        right: Box::new(literal(T::sample(0).scalar())),
    };
    let selected = field(Node::Member {
        group: "alias".into(),
        name: "m2".into(),
        operation: op(2),
    });
    let body = choose(
        local("keep"),
        choose(
            equal("seed"),
            choose(equal("reply"), selected, literal(ScalarValue::None)),
            literal(ScalarValue::None),
        ),
        literal(ScalarValue::None),
    );
    Node::Bind {
        name: "output".into(),
        value: Box::new(Node::Bind {
            name: "reply".into(),
            value: Box::new(Node::Call {
                operation: op(0),
                arguments: vec![],
            }),
            body: Box::new(body),
        }),
        body: Box::new(choose(
            literal(ScalarValue::Boolean(false)),
            Node::Call {
                operation: op(9),
                arguments: vec![],
            },
            local("output"),
        )),
    }
}
#[derive(Debug, Eq, PartialEq)]
enum Failure {
    Fuel,
    Native(&'static str),
}
#[derive(Debug, Eq, PartialEq)]
struct Report {
    value: Result<ScalarValue, Failure>,
    remaining: u64,
    restored: usize,
    projected: usize,
}
fn report<'a, T: Projection, E>(
    result: StackedControlResult<'a, (), Operation, (), usize, E>,
    runtime: &Runtime<'a, T>,
    fuel: &Fuel,
) -> Report
where
    E: EffectEvaluationEnvironment<
            'a,
            (),
            Operation,
            (),
            usize,
            Result = View<'a, T>,
            Error = &'static str,
        >,
{
    let value = match result {
        Ok(StackedEffectOutcome::Value(PureValue::Scalar(value))) => Ok(value),
        Ok(_) => panic!("unexpected work"),
        Err(CalculationFailure::External(EffectStackFault::Control(
            EffectEvaluationFault::Pure(PureEvaluationFault::FuelExhausted),
        ))) => Err(Failure::Fuel),
        Err(CalculationFailure::External(EffectStackFault::Control(
            EffectEvaluationFault::Native(error),
        ))) => Err(Failure::Native(error)),
        Err(error) => panic!("unexpected re-entry failure: {error:?}"),
    };
    Report {
        value,
        remaining: fuel.remaining(),
        restored: runtime.restored.get(),
        projected: runtime.projected.get(),
    }
}
enum Initial {
    Saved(Vec<u8>),
    Finished(Report),
}
fn snapshots<T: Projection>(
    continuation: EffectReturnStack<'_, Node, Capture<'_, T>>,
    assembled: &Rc<Group<'_, T>>,
) -> Vec<Frame<T>> {
    snapshots_for_groups(continuation, &[assembled])
}
fn snapshots_for_groups<T: Projection>(
    continuation: EffectReturnStack<'_, Node, Capture<'_, T>>,
    groups: &[&Rc<Group<'_, T>>],
) -> Vec<Frame<T>> {
    assert!((1..=2).contains(&groups.len()));
    let mut frames = Vec::new();
    for frame in continuation.into_frames() {
        let (name, body, capture) = frame.into_parts();
        let Capture::Live(mut rows) = capture else {
            panic!()
        };
        let saved = snapshot_captured_scope_state(
            name,
            body,
            &ScopeFrame::new(&mut rows),
            &mut (),
            CaptureSnapshotLimits {
                max_bindings: 2 + 2 * groups.len(),
                max_name_bytes: 64,
            },
            CaptureSnapshotHooks {
                row: |_: &str, value: &PureValue<View<'_, T>>, _: &mut ()| {
                    Ok::<_, &'static str>(match value {
                        PureValue::Scalar(s) => CapturedValue::Scalar(s.clone()),
                        PureValue::Result(View::Atom(id, v)) => CapturedValue::Result(Atom {
                            id: *id,
                            value: (**v).clone(),
                        }),
                        PureValue::Result(View::Group(g)) => CapturedValue::Group(
                            groups
                                .iter()
                                .position(|original| Rc::ptr_eq(g, original))
                                .ok_or("unregistered capture")?,
                        ),
                    })
                },
                body: |body: &Node, _: &mut ()| Ok(body.clone()),
            },
        )
        .unwrap();
        frames.push(saved);
    }
    frames
}
fn initial<T: Projection>(kind: GroupKind, allowance: Option<u64>, save: bool) -> Initial {
    let node = group(kind, 3);
    let host = Host::new(3);
    let drops = Rc::new(Cell::new(0));
    let (rows, mut fuel) = complete::<T>(&node, &host, &drops, 1000);
    let assembled = Rc::new(
        assemble_group_reply(&node, rows, LIMITS, &mut fuel, |g, _| admit(g, &host)).unwrap(),
    );
    let assembly_remaining = fuel.remaining();
    let runtime = Runtime::<T>::new(&host, None, drops.clone());
    let tree = program::<T>();
    let mut bindings = vec![
        ("keep", PureValue::Scalar(ScalarValue::Boolean(true))),
        (
            "seed",
            PureValue::Result(View::Atom(SEED, Rc::new(T::sample(0)))),
        ),
        ("batch", PureValue::Result(View::Group(assembled.clone()))),
        ("alias", PureValue::Result(View::Group(assembled.clone()))),
    ];
    let outcome = evaluate_stacked_effects_in_scope(
        &tree,
        &mut ScopeFrame::new(&mut bindings),
        &runtime,
        &mut fuel,
        STACK,
    )
    .unwrap();
    let StackedEffectOutcome::Suspended {
        request,
        continuation,
    } = outcome
    else {
        panic!()
    };
    assert_eq!(request, 0);
    assert_eq!(continuation.frame_count(), 2);
    host.dispatches.set(host.dispatches.get() + 1);
    let incoming = input::<T>(0, &drops);
    if let Some(allowance) = allowance {
        fuel.charge(fuel.remaining() - allowance).unwrap();
    }
    assert_eq!(host.preparations.get(), 4);
    assert_eq!(host.dispatches.get(), 4);
    if !save {
        let accepted = PendingReply::new(PENDING, continuation, &host.domains[0])
            .try_accept::<_, T, _>(&PENDING, incoming, &host)
            .unwrap();
        let result = resume_accepted_stacked_effects(accepted, &runtime, &mut fuel, STACK);
        return Initial::Finished(report::<T, Runtime<'_, T>>(result, &runtime, &fuel));
    }
    let frames = snapshots(continuation, &assembled);
    let image = Checkpoint {
        group: Image {
            node: node.clone(),
            rows: assembled
                .members()
                .iter()
                .map(|r| (*r.as_parts().2, (*r.as_parts().4.data).clone()))
                .collect(),
            remaining: assembly_remaining,
            assembled: true,
        },
        frames,
        pending: Atom {
            id: PENDING,
            value: (*incoming.data).clone(),
        },
        remaining: fuel.remaining(),
    };
    let bytes = serde_json::to_vec(&image).unwrap();
    drop((bindings, assembled, incoming));
    assert_eq!(drops.get(), 4);
    // Only host-defined bytes escape. All original runtime/schema/IR/view objects end here.
    Initial::Saved(bytes)
}
fn bytes<T: Projection>(kind: GroupKind, allowance: Option<u64>) -> Vec<u8> {
    let Initial::Saved(bytes) = initial::<T>(kind, allowance, true) else {
        panic!()
    };
    bytes
}
fn decode<T: Projection>(
    candidate: &[u8],
    committed: &[u8],
) -> Result<Checkpoint<T>, &'static str> {
    if candidate.len() > 64 * 1024 || candidate != committed {
        return Err("store admission");
    }
    let image: Checkpoint<T> = serde_json::from_slice(candidate).map_err(|_| "decode")?;
    if image.frames.len() != 2
        || image.group.rows.len() != 3
        || !image.group.assembled
        || image.group.remaining != 992
        || image.remaining > image.group.remaining
        || image.pending.id != PENDING
    {
        return Err("checkpoint bounds");
    }
    for (i, frame) in image.frames.iter().enumerate() {
        validate_captured_bindings(
            frame,
            CaptureValidationLimits {
                max_saved_bindings: 4,
                max_name_bytes: 64,
            },
            |r| {
                if r.id == SEED && r.value == T::sample(0) {
                    Ok(())
                } else {
                    Err("saved result")
                }
            },
            |g| if *g == 0 { Ok(()) } else { Err("saved group") },
            |_| Ok(()),
        )
        .map_err(|_| "capture structure")?;
        if frame.name != ["reply", "output"][i]
            || frame.locals.len() != 1
            || frame.locals[0].name != "keep"
            || frame.results.len() != 1
            || frame.results[0].name != "seed"
            || frame.groups.len() != 2
            || frame.groups[0].name != "batch"
            || frame.groups[1].name != "alias"
        {
            return Err("original lexical capture");
        }
    }
    Ok(image)
}
fn stack<T: Projection>(image: &Checkpoint<T>) -> EffectReturnStack<'_, Node, Capture<'_, T>> {
    restore_effect_return_stack(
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
    .unwrap()
}
fn restore<'a, T: Projection>(
    image: &'a Checkpoint<T>,
    runtime: &Runtime<'a, T>,
    retry: bool,
) -> Report {
    let mut pending = PendingReply::new(image.pending.id, stack(image), &runtime.host.domains[0]);
    let incoming = Input {
        data: Box::new(image.pending.value.clone()),
        drops: runtime.drops.clone(),
    };
    let incoming = if retry {
        let pointer = &*incoming.data as *const T;
        let rejected = pending
            .try_accept::<_, T, _>(&999, incoming, runtime.host)
            .unwrap_err();
        assert_eq!(&*rejected.reply.data as *const T, pointer);
        assert_eq!(runtime.restored.get(), 0);
        assert_eq!(runtime.projected.get(), 0);
        rejected.reply
    } else {
        incoming
    };
    let accepted = pending
        .try_accept::<_, T, _>(&image.pending.id, incoming, runtime.host)
        .unwrap();
    let mut fuel = Fuel::new(image.remaining);
    let result = resume_accepted_stacked_effects(accepted, runtime, &mut fuel, STACK);
    let result = report::<T, Runtime<'_, T>>(result, runtime, &fuel);
    assert!(
        pending
            .try_accept::<_, T, _>(&image.pending.id, input(0, &runtime.drops), runtime.host)
            .is_err()
    );
    assert_eq!(runtime.host.preparations.get(), 0);
    assert_eq!(runtime.host.dispatches.get(), 0);
    result
}

#[test]
fn byte_captured_scalar_atom_group_alias_and_two_returns_use_the_original_walker() {
    fn run<T: Projection>() {
        for kind in KINDS {
            let Initial::Finished(continuous) = initial::<T>(kind, None, false) else {
                panic!()
            };
            let bytes = bytes::<T>(kind, None);
            let image = decode::<T>(&bytes, &bytes).unwrap();
            let host = Host::new(3);
            let runtime = Runtime::new(&host, Some(&image.group), Rc::new(Cell::new(0)));
            let recovered = restore(&image, &runtime, false);
            assert_eq!(recovered.value, Ok(T::sample(2).scalar()));
            assert_eq!(recovered, continuous);
            assert_eq!(recovered.restored, 2);
            assert_eq!(recovered.projected, 1);
            assert_eq!(runtime.rebuilt.get(), 1);
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn captured_byte_reentry_matches_every_original_fuel_cutoff_without_refill() {
    fn run<T: Projection>() {
        for kind in KINDS {
            let bytes = bytes::<T>(kind, None);
            let image = decode::<T>(&bytes, &bytes).unwrap();
            let Initial::Finished(full) = initial::<T>(kind, None, false) else {
                panic!()
            };
            let needed = image.remaining - full.remaining;
            assert!(needed > 8);
            for cutoff in 0..=needed + 1 {
                let Initial::Finished(continuous) = initial::<T>(kind, Some(cutoff), false) else {
                    panic!()
                };
                let bytes = self::bytes::<T>(kind, Some(cutoff));
                let image = decode::<T>(&bytes, &bytes).unwrap();
                let host = Host::new(3);
                let runtime = Runtime::new(&host, Some(&image.group), Rc::new(Cell::new(0)));
                let restored = restore(&image, &runtime, false);
                assert_eq!(restored, continuous, "cutoff={cutoff}");
                assert_eq!(restored.value.is_ok(), cutoff >= needed);
                if cutoff < needed {
                    assert_eq!(restored.value, Err(Failure::Fuel));
                }
            }
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn denied_outer_cold_effect_blocks_all_decoded_capture_materialization() {
    for kind in KINDS {
        let bytes = bytes::<String>(kind, None);
        let image = decode::<String>(&bytes, &bytes).unwrap();
        let host = Host::new(3);
        let runtime = Runtime::new(&host, Some(&image.group), Rc::new(Cell::new(0)));
        runtime.deny_outer.set(true);
        let result = restore(&image, &runtime, false);
        assert!(result.value.is_err());
        assert_eq!(result.remaining, image.remaining);
        assert_eq!(runtime.restored.get(), 0);
        assert_eq!(runtime.rebuilt.get(), 0);
        assert_eq!(runtime.projected.get(), 0);
    }
}
#[test]
fn saved_capture_authority_and_cached_group_policy_are_rechecked_per_return() {
    for kind in KINDS {
        for case in 0..3 {
            let late = case == 2;
            let bytes = bytes::<u64>(kind, None);
            let image = decode::<u64>(&bytes, &bytes).unwrap();
            let host = Host::new(3);
            let runtime = Runtime::new(&host, Some(&image.group), Rc::new(Cell::new(0)));
            runtime.deny_capture.set(case == 0);
            if case == 1 {
                host.domains[2].denied.set(true);
            }
            runtime.revoke_outer.set(late);
            let result = restore(&image, &runtime, false);
            assert!(result.value.is_err());
            assert_eq!(runtime.restored.get(), if late { 2 } else { 1 });
            assert_eq!(runtime.projected.get(), usize::from(late));
            assert_eq!(runtime.rebuilt.get(), usize::from(late));
        }
    }
}
#[test]
fn forged_capture_alias_scalar_frame_order_body_and_budget_fail_before_reentry() {
    let committed = bytes::<String>(GroupKind::Parallel, None);
    let oversized = vec![b' '; 64 * 1024 + 1];
    assert!(decode::<String>(&oversized, &oversized).is_err());
    for case in 0..8 {
        let mut image = decode::<String>(&committed, &committed).unwrap();
        match case {
            0 => image.frames[0].locals[0].value = ScalarValue::Boolean(false),
            1 => image.frames[0].groups[1].group = 1,
            2 => image.frames[0].groups[1].name = "seed".into(),
            3 => image.frames.swap(0, 1),
            4 => image.frames[0].body = literal(ScalarValue::Integer(999)),
            5 => image.remaining += 1,
            6 => image.frames[0].results[0].result.id = 170,
            _ => image.pending.id += 1,
        }
        let forged = serde_json::to_vec(&image).unwrap();
        assert!(decode::<String>(&forged, &committed).is_err());
        if [1, 2, 3, 6, 7].contains(&case) {
            assert!(decode::<String>(&forged, &forged).is_err());
        }
    }
}
#[test]
fn restored_pending_rejects_wrong_identity_without_losing_input_or_replaying_captures() {
    for kind in KINDS {
        let bytes = bytes::<String>(kind, None);
        let image = decode::<String>(&bytes, &bytes).unwrap();
        let host = Host::new(3);
        let runtime = Runtime::new(&host, Some(&image.group), Rc::new(Cell::new(0)));
        let result = restore(&image, &runtime, true);
        assert_eq!(result.value, Ok(ScalarValue::String("panel-2".into())));
        assert_eq!(runtime.restored.get(), 2);
        assert_eq!(runtime.projected.get(), 1);
        assert_eq!(runtime.rebuilt.get(), 1);
    }
}

mod inflight;
