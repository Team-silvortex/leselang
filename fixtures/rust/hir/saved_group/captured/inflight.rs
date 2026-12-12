use super::*;
use leselang_hir::{
    call_evaluation::{
        CallEvaluationLimits, PreparedArgument, PreparedCall, evaluate_call_arguments_in_scope,
    },
    ir::ComputedArgument,
    native_group_preparation::prepare_native_group_members,
    parallel_evaluation::{ParallelEnd, ParallelRequest, PreparedParallelMember},
};
use leselang_runtime_core::{NamedParameter, OperationSchema, ScalarTypeSet};

type Schema<'a, T> =
    OperationSchema<'a, Operation, &'a str, ScalarTypeSet, &'a NativeDomain<T>, ()>;
type Call<'a, T> = PreparedCall<'a, Operation, ScalarTypeSet, &'a NativeDomain<T>, ()>;
type Queue<'a, T> = PreparedSequenceSession<'a, Node, usize, u64, NativeDomain<T>, usize>;
type QueueState<'a, T> = (Queue<'a, T>, Vec<Row<'a, T>>, Option<Input<T>>);
type Barrier<'a, T> = PreparedParallelSession<'a, Node, usize, u64, NativeDomain<T>, Input<T>>;
enum Work<'a, T> {
    Sequence(Queue<'a, T>),
    Parallel(Barrier<'a, T>, Vec<ParallelRequest<usize>>),
}
const QUEUE_LIMITS: SequenceEvaluationLimits = SequenceEvaluationLimits {
    max_nodes: 64,
    max_depth: 8,
    max_branches: 3,
};
struct Adapter<'a, T> {
    captured: Runtime<'a, T>,
    active: &'a Host,
    schemas: &'a [Schema<'a, T>],
    inventory: RefCell<Vec<Option<Call<'a, T>>>>,
    restored_calls: Cell<usize>,
}
impl<'a, T: Projection> PureEvaluationEnvironment<(), Operation> for Adapter<'a, T> {
    type Result = View<'a, T>;
    type Error = &'static str;
    fn field(&self, v: &Self::Result, f: &()) -> Result<ScalarValue, Self::Error> {
        self.captured.field(v, f)
    }
    fn member(
        &self,
        v: &Self::Result,
        n: &str,
        op: &Operation,
    ) -> Result<Self::Result, Self::Error> {
        self.captured.member(v, n, op)
    }
}
impl<'a, T: Projection> EffectEvaluationEnvironment<'a, (), Operation, (), usize>
    for Adapter<'a, T>
{
    type Request = Work<'a, T>;
    type Capture = Capture<'a, T>;
    fn preflight_effect(&self, node: &'a Node) -> Result<(), &'static str> {
        self.active.authorize(&self.active.key(90))?;
        match node {
            Node::Group { branches, .. } if branches.len() == 3 => Ok(()),
            Node::Call {
                operation,
                arguments,
            } if operation.index < 3 && arguments.len() == 1 => Ok(()),
            _ => self.captured.preflight_effect(node),
        }
    }
    fn prepare_effect(
        &self,
        node: &'a Node,
        scope: &mut ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Request, CalculationFailure<&'static str>> {
        self.preflight_effect(node)?;
        let Node::Group { group_kind, .. } = node else {
            return Err("group required".into());
        };
        let prepared = prepare_native_group_members(
            *group_kind,
            branches(node),
            3,
            fuel,
            |row| Ok::<_, &'static str>(&row.name),
            |_| Ok(()),
            |index, row, fuel| {
                let Node::Call {
                    operation,
                    arguments,
                } = &row.value
                else {
                    return Err("call");
                };
                if *operation != self.schemas[index].key {
                    return Err("operation schema");
                }
                self.active
                    .preparations
                    .set(self.active.preparations.get() + 1);
                evaluate_call_arguments_in_scope(
                    arguments,
                    &self.schemas[index],
                    scope,
                    self,
                    fuel,
                    CallEvaluationLimits {
                        pure: STACK.effects.pure,
                        max_arguments: 1,
                    },
                )
                .map_err(|_| "operands")
            },
        )
        .map_err(|_| "preparation")?;
        if *group_kind == GroupKind::Parallel {
            return Barrier::start(
                node,
                prepared,
                fuel,
                QUEUE_LIMITS,
                |_, _, _| Ok::<_, &'static str>(()),
                |index, _, call, _| {
                    self.inventory.borrow_mut().push(Some(call));
                    Ok(PreparedParallelMember {
                        identity: self.active.key(index),
                        declaration: &self.active.domains[index],
                        request: index,
                    })
                },
            )
            .map(|(barrier, requests)| Work::Parallel(barrier, requests))
            .map_err(|_| "parallel correlation".into());
        }
        Queue::start(
            node,
            prepared,
            fuel,
            QUEUE_LIMITS,
            |_, _, _| Ok::<_, &'static str>(()),
            |index, _, call, _| {
                self.inventory.borrow_mut().push(Some(call));
                Ok(PreparedSequenceMember {
                    identity: self.active.key(index),
                    declaration: &self.active.domains[index],
                    request: index,
                })
            },
        )
        .map(Work::Sequence)
        .map_err(|_| "correlation".into())
    }
    fn capture(
        &self,
        name: &'a str,
        body: &'a Node,
        scope: &ScopeFrame<'_, 'a, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Capture, &'static str> {
        self.captured.capture(name, body, scope, fuel)
    }
}
struct Root<'a> {
    host: &'a Host,
    node: &'a Node,
}
impl<'a, T: Projection> HostResultDomain<Group<'a, T>> for Root<'a> {
    type Error = &'static str;
    fn matches_type(&self, group: &Group<'a, T>) -> bool {
        std::ptr::eq(group.group(), self.node)
    }
    fn validate_value(&self, group: &Group<'a, T>) -> Result<(), Self::Error> {
        admit(group, self.host)
    }
}
impl<'a, T: Projection>
    EffectReentryEnvironment<'a, (), Operation, (), usize, u64, Root<'a>, Rc<Group<'a, T>>>
    for Adapter<'a, T>
{
    fn restore_capture(
        &self,
        id: &u64,
        _: &Root<'a>,
        capture: Self::Capture,
        fuel: &mut Fuel,
        limits: EffectEvaluationLimits,
    ) -> Result<RestoredEffectBindings<'a, Self::Result>, CalculationFailure<&'static str>> {
        self.active.authorize(id)?;
        self.captured.restore_capture(
            &PENDING,
            &self.captured.host.domains[0],
            capture,
            fuel,
            limits,
        )
    }
    fn bind_reply(
        &self,
        id: &u64,
        domain: &Root<'a>,
        reply: Rc<Group<'a, T>>,
        _: &mut Fuel,
    ) -> Result<PureValue<Self::Result>, CalculationFailure<&'static str>> {
        self.active.authorize(id)?;
        domain.validate_value(&reply)?;
        self.captured
            .projected
            .set(self.captured.projected.get() + 1);
        Ok(PureValue::Result(View::Group(reply)))
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Operand {
    operation: Operation,
    name: String,
    parameter: usize,
    argument: usize,
    value: ScalarValue,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "state", content = "value", deny_unknown_fields)]
enum SavedRow<T> {
    Accepted(T),
    Awaiting(T),
    Prepared(Operand),
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved<T> {
    captured: Image<T>,
    additional: Vec<Image<T>>,
    frames: Vec<Frame<T>>,
    tree: Node,
    rows: Vec<SavedRow<T>>,
    remaining: u64,
}
fn tree<T: Projection>(kind: GroupKind) -> Node {
    let mut tree = program::<T>();
    let Node::Bind { value, .. } = &mut tree else {
        panic!()
    };
    let Node::Bind { value, body, .. } = &mut **value else {
        panic!()
    };
    let mut node = group(kind, 3);
    let Node::Group { branches, .. } = &mut node else {
        panic!()
    };
    for (index, branch) in branches.iter_mut().enumerate() {
        let Node::Call { arguments, .. } = &mut branch.value else {
            panic!()
        };
        arguments.push(ComputedArgument {
            name: "value".into(),
            value: field(Node::Member {
                group: "alias".into(),
                name: format!("m{index}"),
                operation: op(index),
            }),
        });
    }
    **value = node;
    **body = choose(
        local("keep"),
        choose(
            Node::Binary {
                operator: BinaryOperator::Eq,
                left: Box::new(field(local("seed"))),
                right: Box::new(literal(T::sample(0).scalar())),
            },
            field(Node::Member {
                group: "reply".into(),
                name: "m2".into(),
                operation: op(2),
            }),
            literal(ScalarValue::None),
        ),
        literal(ScalarValue::None),
    );
    tree
}
fn active_node(tree: &Node) -> &Node {
    if matches!(tree, Node::Group { .. }) {
        return tree;
    }
    let Node::Bind { value, .. } = tree else {
        panic!()
    };
    let Node::Bind { value, .. } = &**value else {
        panic!()
    };
    value
}
fn schemas<'a, T: Projection>(
    host: &'a Host,
    parameters: &'a [NamedParameter<&'a str, ScalarTypeSet>],
    node: &Node,
) -> Vec<Schema<'a, T>> {
    branches(node)
        .iter()
        .enumerate()
        .map(|(index, branch)| OperationSchema {
            key: branch_operation(branch).clone(),
            parameters,
            result: &host.domains[index] as &NativeDomain<T>,
            required_capability: (),
        })
        .collect()
}
fn adapter<'a, T: Projection>(
    host: &'a Host,
    active: &'a Host,
    schemas: &'a [Schema<'a, T>],
    saved: Option<&'a Image<T>>,
) -> Adapter<'a, T> {
    let mut captured = Runtime::new(host, saved, Rc::new(Cell::new(0)));
    captured.active_host = Some(active);
    captured.saved_group_limits = QUEUE_LIMITS;
    Adapter {
        captured,
        active,
        schemas,
        inventory: RefCell::new(Vec::new()),
        restored_calls: Cell::new(0),
    }
}
impl<'a, T: Projection> Adapter<'a, T> {
    fn invoke(&self, index: usize) -> Input<T> {
        self.active
            .authorize(&self.active.key(index))
            .expect("live dispatch");
        let call = self.inventory.borrow_mut()[index].take().unwrap();
        assert_eq!(call.schema().key, self.schemas[index].key);
        assert_eq!(
            call.arguments()[0].value,
            T::sample(call.schema().key.index).scalar()
        );
        self.active.dispatches.set(self.active.dispatches.get() + 1);
        input(index, &self.captured.drops)
    }
    fn poll(&self, queue: &mut Queue<'a, T>) -> Result<SequencePoll<usize>, &'static str> {
        queue
            .poll(|index, _, id, domain, request| {
                self.active.authorize(id)?;
                let inventory = self.inventory.borrow();
                let call = inventory[*request].as_ref().ok_or("missing request")?;
                if index != *request
                    || call.schema().key != self.schemas[index].key
                    || !std::ptr::addr_eq(domain, call.schema().result)
                {
                    return Err("queued correspondence");
                }
                Ok(())
            })
            .map_err(|_| "publication")
    }
}
fn finish<'a, T: Projection>(
    env: &Adapter<'a, T>,
    node: &'a Node,
    queue: Queue<'a, T>,
    rows: Vec<Row<'a, T>>,
    inbox: Option<Input<T>>,
    continuation: EffectReturnStack<'a, Node, Capture<'a, T>>,
    fuel: &mut Fuel,
) -> Result<Report, &'static str> {
    let rows = collect_sequence(env, queue, rows, inbox)?;
    assemble_and_resume(env, node, rows, continuation, fuel)
}
fn collect_sequence<'a, T: Projection>(
    env: &Adapter<'a, T>,
    mut queue: Queue<'a, T>,
    mut rows: Vec<Row<'a, T>>,
    mut inbox: Option<Input<T>>,
) -> Result<Vec<Row<'a, T>>, &'static str> {
    for index in rows.len()..3 {
        let reply = match env.poll(&mut queue)? {
            SequencePoll::Awaiting { index: actual } => {
                assert_eq!(actual, index);
                inbox.take().ok_or("inbox")?
            }
            SequencePoll::Request {
                index: actual,
                request,
            } => {
                assert_eq!((actual, request), (index, index));
                env.invoke(index)
            }
            _ => return Err("frontier"),
        };
        rows.push(
            queue
                .try_accept::<_, T, _>(&env.active.key(index), reply, env.active)
                .map_err(|_| "receipt")?,
        );
    }
    assert!(matches!(
        env.poll(&mut queue)?,
        SequencePoll::Terminal(SequenceEnd::Completed)
    ));
    assert!(env.inventory.borrow().iter().all(Option::is_none));
    Ok(rows)
}
struct Flight<'a, T> {
    assembled: Rc<Group<'a, T>>,
    assembly_remaining: u64,
    additional: Vec<(Rc<Group<'a, T>>, u64)>,
    tree: &'a Node,
    work: Work<'a, T>,
    continuation: EffectReturnStack<'a, Node, Capture<'a, T>>,
    fuel: Fuel,
}
fn group_image<T: Projection>(group: &Group<'_, T>, remaining: u64) -> Image<T> {
    Image {
        node: group.group().clone(),
        rows: group
            .members()
            .iter()
            .map(|r| (*r.as_parts().2, (*r.as_parts().4.data).clone()))
            .collect(),
        remaining,
        assembled: true,
    }
}
fn assemble_and_resume<'a, T: Projection>(
    env: &Adapter<'a, T>,
    node: &'a Node,
    rows: Vec<Row<'a, T>>,
    continuation: EffectReturnStack<'a, Node, Capture<'a, T>>,
    fuel: &mut Fuel,
) -> Result<Report, &'static str> {
    let group =
        match assemble_group_reply(node, rows, QUEUE_LIMITS, fuel, |g, _| admit(g, env.active)) {
            Ok(group) => Rc::new(group),
            Err(GroupReplyError::Fuel) => {
                return Ok(Report {
                    value: Err(Failure::Fuel),
                    remaining: fuel.remaining(),
                    restored: 0,
                    projected: 0,
                });
            }
            Err(GroupReplyError::Native(error)) => return Err(error),
            Err(error) => panic!("unexpected group assembly: {error:?}"),
        };
    let domain = Root {
        host: env.active,
        node,
    };
    let root = env.active.key(90);
    let mut pending = PendingReply::new(root, continuation, &domain);
    let pointer = Rc::as_ptr(&group);
    let rejected = pending
        .try_accept::<_, Group<'_, T>, _>(&999, group, env.active)
        .unwrap_err();
    assert_eq!(Rc::as_ptr(&rejected.reply), pointer);
    assert_eq!(env.captured.restored.get(), 0);
    let accepted = pending
        .try_accept::<_, Group<'_, T>, _>(&root, rejected.reply, env.active)
        .unwrap();
    Ok(report::<T, Adapter<'_, T>>(
        resume_accepted_stacked_effects(accepted, env, fuel, STACK),
        &env.captured,
        fuel,
    ))
}
fn initial<T: Projection>(
    kind: GroupKind,
    cut: usize,
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    initial_with_tree::<T>(kind, cut, allowance, save, tree::<T>(GroupKind::Sequence))
}
fn initial_with_tree<T: Projection>(
    kind: GroupKind,
    cut: usize,
    allowance: Option<u64>,
    save: bool,
    tree: Node,
) -> Initial {
    let node = group(kind, 3);
    let host = Host::new(3);
    let active = Host::new(3);
    active.generation.set(2);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<T>(&active, &parameters, active_node(&tree));
    let env = adapter(&host, &active, &schemas, None);
    let (rows, mut fuel) = complete::<T>(&node, &host, &env.captured.drops, 1000);
    let assembled = Rc::new(
        assemble_group_reply(&node, rows, LIMITS, &mut fuel, |g, _| admit(g, &host)).unwrap(),
    );
    let assembly_remaining = fuel.remaining();
    let mut bindings = vec![
        ("keep", PureValue::Scalar(ScalarValue::Boolean(true))),
        (
            "seed",
            PureValue::Result(View::Atom(SEED, Rc::new(T::sample(0)))),
        ),
        ("batch", PureValue::Result(View::Group(assembled.clone()))),
        ("alias", PureValue::Result(View::Group(assembled.clone()))),
    ];
    let StackedEffectOutcome::Suspended {
        request: work,
        continuation,
    } = evaluate_stacked_effects_in_scope(
        &tree,
        &mut ScopeFrame::new(&mut bindings),
        &env,
        &mut fuel,
        STACK,
    )
    .unwrap()
    else {
        panic!()
    };
    drop(bindings);
    checkpoint(
        &env,
        Flight {
            assembled,
            assembly_remaining,
            additional: Vec::new(),
            tree: &tree,
            work,
            continuation,
            fuel,
        },
        cut,
        allowance,
        save,
    )
}
fn checkpoint<'a, T: Projection>(
    env: &Adapter<'a, T>,
    flight: Flight<'a, T>,
    cut: usize,
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    let Flight {
        assembled,
        assembly_remaining,
        additional,
        tree,
        work,
        continuation,
        mut fuel,
    } = flight;
    let Work::Sequence(mut queue) = work else {
        panic!("wrong group mode")
    };
    assert_eq!(continuation.frame_count(), 2);
    let mut rows = Vec::new();
    let mut inbox = None;
    for index in 0..cut.div_ceil(2) {
        assert!(
            matches!(env.poll(&mut queue).unwrap(), SequencePoll::Request { index: actual, .. } if actual == index)
        );
        let reply = env.invoke(index);
        if index < cut / 2 {
            rows.push(
                queue
                    .try_accept::<_, T, _>(&env.active.key(index), reply, env.active)
                    .unwrap(),
            );
        } else {
            inbox = Some(reply);
        }
    }
    if let Some(allowance) = allowance {
        fuel.charge(fuel.remaining() - allowance).unwrap();
    }
    assert_eq!(
        (
            env.captured.host.preparations.get(),
            env.active.preparations.get()
        ),
        (3, 3)
    );
    if !save {
        let result = finish(
            env,
            active_node(tree),
            queue,
            rows,
            inbox,
            continuation,
            &mut fuel,
        )
        .unwrap();
        assert_eq!(
            (
                env.captured.host.dispatches.get(),
                env.active.dispatches.get()
            ),
            (3, 3)
        );
        return Initial::Finished(result);
    }
    let captured_count = 1 + additional.len();
    let frames = snapshots_for_groups(
        continuation,
        &std::iter::once(&assembled)
            .chain(additional.iter().map(|(group, _)| group))
            .collect::<Vec<_>>(),
    );
    let mut saved_rows: Vec<_> = rows
        .into_iter()
        .map(|row| SavedRow::Accepted((*row.into_parts().4.data).clone()))
        .collect();
    if let Some(reply) = inbox {
        saved_rows.push(SavedRow::Awaiting((*reply.data).clone()));
    }
    for call in env.inventory.borrow_mut().iter_mut().skip(saved_rows.len()) {
        let call = call.take().unwrap();
        let (schema, mut args) = call.into_parts();
        let arg = args.pop().unwrap();
        assert!(args.is_empty());
        saved_rows.push(SavedRow::Prepared(Operand {
            operation: schema.key.clone(),
            name: arg.name.into(),
            parameter: arg.parameter_index,
            argument: arg.argument_index,
            value: arg.value,
        }));
    }
    drop(queue);
    let image = Saved {
        additional: additional
            .iter()
            .map(|(group, remaining)| group_image(group, *remaining))
            .collect(),
        captured: Image {
            node: assembled.group().clone(),
            rows: assembled
                .members()
                .iter()
                .map(|r| (*r.as_parts().2, (*r.as_parts().4.data).clone()))
                .collect(),
            remaining: assembly_remaining,
            assembled: true,
        },
        frames,
        tree: tree.clone(),
        rows: saved_rows,
        remaining: fuel.remaining(),
    };
    let bytes = serde_json::to_vec(&image).unwrap();
    drop((assembled, additional));
    assert_eq!(
        env.captured.drops.get(),
        3 * captured_count + cut.div_ceil(2)
    );
    assert!(env.inventory.borrow().iter().all(Option::is_none));
    // No borrowed graph, prepared call, native view, schema, or meter leaves this scope.
    Initial::Saved(bytes)
}
fn saved<T: Projection>(kind: GroupKind, cut: usize, allowance: Option<u64>) -> Vec<u8> {
    let Initial::Saved(bytes) = initial::<T>(kind, cut, allowance, true) else {
        panic!()
    };
    bytes
}
fn decode<T: Projection>(candidate: &[u8], committed: &[u8]) -> Result<Saved<T>, &'static str> {
    decode_with_origin(candidate, committed, Some(992), SEED)
}
fn decode_with_origin<T: Projection>(
    candidate: &[u8],
    committed: &[u8],
    assembly_budget: Option<u64>,
    seed_identity: u64,
) -> Result<Saved<T>, &'static str> {
    if candidate.len() > 64 * 1024 || candidate != committed {
        return Err("store admission");
    }
    let saved: Saved<T> = serde_json::from_slice(candidate).map_err(|_| "decode")?;
    if saved.rows.len() != 3
        || !saved.additional.is_empty()
        || saved.frames.len() != 2
        || saved.captured.rows.len() != 3
        || !saved.captured.assembled
        || saved.captured.remaining > 1000
        || assembly_budget.is_some_and(|remaining| saved.captured.remaining != remaining)
        || saved.remaining > saved.captured.remaining
    {
        return Err("bounds");
    }
    for frame in &saved.frames {
        validate_captured_bindings(
            frame,
            CaptureValidationLimits {
                max_saved_bindings: 4,
                max_name_bytes: 64,
            },
            |v| {
                if v.id == seed_identity && v.value == T::sample(0) {
                    Ok(())
                } else {
                    Err("capture")
                }
            },
            |g| if *g == 0 { Ok(()) } else { Err("group") },
            |_| Ok(()),
        )
        .map_err(|_| "capture bounds")?;
    }
    Ok(saved)
}
fn restored_queue<'a, T: Projection>(
    saved: &'a Saved<T>,
    env: &Adapter<'a, T>,
) -> Result<QueueState<'a, T>, &'static str> {
    let node = active_node(&saved.tree);
    let mut rows = Vec::new();
    let mut inbox = None;
    for (index, state) in saved.rows.iter().enumerate() {
        let identity = env.active.key(index);
        let declaration: &NativeDomain<T> = &env.active.domains[index];
        let reply = match state {
            SavedRow::Prepared(operand) => {
                let call = PreparedCall::restore(
                    &env.schemas[index],
                    vec![PreparedArgument {
                        parameter_index: operand.parameter,
                        argument_index: operand.argument,
                        name: &operand.name,
                        value: operand.value.clone(),
                    }],
                    1,
                    |schema, _| {
                        env.active.authorize(&identity)?;
                        if schema.key != operand.operation {
                            return Err("schema");
                        }
                        env.restored_calls.set(env.restored_calls.get() + 1);
                        Ok(())
                    },
                )
                .map_err(|_| "saved operands")?;
                env.inventory.borrow_mut().push(Some(call));
                SavedSequenceReply::Prepared(PreparedSequenceMember {
                    identity,
                    declaration,
                    request: index,
                })
            }
            SavedRow::Awaiting(value) => {
                env.inventory.borrow_mut().push(None);
                inbox = Some(Input {
                    data: Box::new(value.clone()),
                    drops: env.captured.drops.clone(),
                });
                SavedSequenceReply::Awaiting {
                    identity,
                    declaration,
                }
            }
            SavedRow::Accepted(value) => {
                env.inventory.borrow_mut().push(None);
                SavedSequenceReply::Accepted(
                    PendingReply::new(identity, (), declaration)
                        .try_accept::<_, T, _>(
                            &identity,
                            Input {
                                data: Box::new(value.clone()),
                                drops: env.captured.drops.clone(),
                            },
                            env.active,
                        )
                        .map_err(|_| "accepted row")?,
                )
            }
        };
        rows.push(SavedSequenceMember {
            index,
            name: &branches(node)[index].name,
            reply,
        });
    }
    let (queue, accepted) = Queue::restore(node, rows, QUEUE_LIMITS, |rows| {
        for row in rows {
            env.active.authorize(row.reply.identity())?;
        }
        Ok::<_, &'static str>(())
    })
    .map_err(|_| "saved frontier")?;
    Ok((queue, accepted, inbox))
}
fn restored<T: Projection>(
    saved: &Saved<T>,
    mode: usize,
) -> Result<(Report, usize, usize, usize), &'static str> {
    let host = Host::new(3);
    let active = Host::new(3);
    active.generation.set(2);
    let parameters = [NamedParameter::required(
        "value",
        ScalarTypeSet::only(T::sample(0).scalar().scalar_type()),
    )];
    let schemas = schemas::<T>(&active, &parameters, active_node(&saved.tree));
    let env = adapter(&host, &active, &schemas, Some(&saved.captured));
    if mode == 1 {
        active.granted.set(false);
    }
    env.captured.deny_outer.set(mode == 3);
    env.captured.revoke_outer.set(mode == 4);
    let result = (|| {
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
        let (queue, rows, inbox) = restored_queue(saved, &env)?;
        if mode == 2 {
            active.granted.set(false);
        }
        let mut fuel = Fuel::new(saved.remaining);
        finish(
            &env,
            active_node(&saved.tree),
            queue,
            rows,
            inbox,
            continuation,
            &mut fuel,
        )
    })();
    assert_eq!(
        (
            host.preparations.get(),
            active.preparations.get(),
            host.dispatches.get()
        ),
        (0, 0, 0)
    );
    if mode == 1 || mode == 2 {
        assert_eq!(active.dispatches.get(), 0);
    }
    if mode == 1 {
        assert_eq!(env.restored_calls.get(), 0);
    }
    result.map(|r| {
        (
            r,
            env.restored_calls.get(),
            active.dispatches.get(),
            env.captured.rebuilt.get(),
        )
    })
}
#[test]
fn captured_seq_all_seven_frontiers_rebuild_operands_not_old_requests() {
    fn run<T: Projection>() {
        for kind in KINDS {
            for cut in 0..7 {
                let Initial::Finished(expected) = initial::<T>(kind, cut, None, false) else {
                    panic!()
                };
                let bytes = saved::<T>(kind, cut, None);
                let decoded = decode::<T>(&bytes, &bytes).unwrap();
                let (actual, restored, dispatched, rebuilt) = self::restored(&decoded, 0).unwrap();
                assert_eq!(actual, expected);
                assert_eq!(actual.value, Ok(T::sample(2).scalar()));
                assert_eq!(
                    (restored, dispatched, rebuilt),
                    (3 - cut.div_ceil(2), 3 - cut.div_ceil(2), 1)
                );
                assert_eq!((actual.restored, actual.projected), (2, 1));
            }
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn captured_seq_assembly_and_return_fuel_match_every_cutoff_at_every_frontier() {
    fn run<T: Projection>() {
        for kind in KINDS {
            for cut in 0..7 {
                let bytes = saved::<T>(kind, cut, None);
                let decoded = decode::<T>(&bytes, &bytes).unwrap();
                let needed = decoded.remaining - restored(&decoded, 0).unwrap().0.remaining;
                for allowance in 0..=needed + 1 {
                    let Initial::Finished(expected) =
                        initial::<T>(kind, cut, Some(allowance), false)
                    else {
                        panic!()
                    };
                    let bytes = saved::<T>(kind, cut, Some(allowance));
                    let decoded = decode::<T>(&bytes, &bytes).unwrap();
                    let actual = restored(&decoded, 0).unwrap().0;
                    assert_eq!(actual, expected, "cut={cut} fuel={allowance}");
                    if allowance < needed {
                        assert_eq!(actual.value, Err(Failure::Fuel));
                    } else {
                        assert_eq!(actual.value, Ok(T::sample(2).scalar()));
                    }
                }
            }
        }
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn captured_seq_revocation_blocks_restore_or_publication_and_cold_returns() {
    for kind in KINDS {
        for cut in 0..7 {
            let bytes = saved::<String>(kind, cut, None);
            let decoded = decode::<String>(&bytes, &bytes).unwrap();
            assert!(restored(&decoded, 1).is_err());
            assert!(restored(&decoded, 2).is_err());
            let (cold, _, _, rebuilds) = restored(&decoded, 3).unwrap();
            assert_eq!(cold.value, Err(Failure::Native("cold schema")));
            assert_eq!(
                (cold.remaining, cold.restored, cold.projected, rebuilds),
                (decoded.remaining - 4, 0, 0, 0)
            );
            let (late, _, _, rebuilds) = restored(&decoded, 4).unwrap();
            assert!(late.value.is_err());
            assert_eq!((late.restored, late.projected, rebuilds), (2, 1, 1));
        }
    }
}
#[test]
fn captured_seq_forged_operands_frontier_captures_graph_and_budget_are_not_committed() {
    let bytes = saved::<String>(GroupKind::Parallel, 2, None);
    for case in 0..7 {
        let mut image = decode::<String>(&bytes, &bytes).unwrap();
        match case {
            0 => image.remaining += 1,
            1 => image.rows.swap(0, 2),
            2 => {
                if let SavedRow::Prepared(op) = &mut image.rows[1] {
                    op.value = ScalarValue::Integer(9);
                }
            }
            3 => image.frames[0].groups[0].group = 1,
            4 => image.frames.swap(0, 1),
            5 => image.tree = literal(ScalarValue::None),
            _ => image.captured.rows[0].0 = 200,
        }
        let candidate = serde_json::to_vec(&image).unwrap();
        assert!(decode::<String>(&candidate, &bytes).is_err());
    }
    assert!(decode::<String>(&vec![b' '; 64 * 1024 + 1], &bytes).is_err());
}

mod source;

mod whole_program;

mod parallel;
