use super::*;
mod disk_reopen {
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/support/native_group_checkpoint.rs"
    ));
}
use call_evaluation::CallEvaluationHost;
use catalog_group_source::{
    CatalogGroupProgramLimits, CatalogGroupSourceEnvironment,
    compile_catalog_prepared_group_helper_program,
};
use flow_typing::{GroupFlowEnvironment, GroupMemberType};
use group_reply::{GroupReply, assemble_group_reply};
use ir::{ComputedBranch, GroupKind};
use native_group_lookup::NativeGroupLookupError;
use native_group_preparation::PreparedNativeGroup;
use parallel_evaluation::{ParallelEvaluationLimits, ParallelPoll, ParallelRequest};
use prepared_call_evaluation::{PreparedGroupEvaluationLimits, prepare_atomic_group_in_scope};
use prepared_parallel::PreparedParallelSession;
use prepared_sequence::PreparedSequenceSession;
use sequence_evaluation::{PreparedSequenceMember, SequenceAccepted, SequencePoll};
use std::rc::Rc;

#[derive(Clone, PartialEq)]
enum Meta {
    Atom,
    Group(GroupKind, Vec<(String, String)>),
}
struct Types<'a, 'h, 's, P>(&'a Host<'h, 's, P>);
impl<P: Profile> Types<'_, '_, '_, P> {
    fn atom(&self) -> PureType<Meta> {
        match P::result_type() {
            PureType::Scalar(ty) => PureType::Scalar(ty),
            PureType::Result(()) => PureType::Result(Meta::Atom),
        }
    }
}
impl<P: Profile> PureTypeEnvironment<String, String> for Types<'_, '_, '_, P> {
    type Result = Meta;
    fn field_type(&self, value: &Meta, field: &String) -> Option<ScalarType> {
        if *value != Meta::Atom {
            return None;
        }
        match P::result_type() {
            PureType::Scalar(ty) => (field == "value").then_some(ty),
            PureType::Result(()) => P::field_type(field),
        }
    }
    fn member_result(&self, value: &Meta, name: &str, operation: &String) -> Option<Meta> {
        let Meta::Group(_, rows) = value else {
            return None;
        };
        rows.iter()
            .any(|(n, op)| n == name && op == operation)
            .then_some(Meta::Atom)
    }
}
impl<'s, P: Profile> CallFlowEnvironment<'s, String, String, Domain<P>> for Types<'_, '_, 's, P> {
    fn call_result_type(&self, key: &String, declaration: &'s Domain<P>) -> Option<PureType<Meta>> {
        let source = self.0.source();
        let schema = source
            .catalog
            .authorize(key, source.version, source.granted)
            .ok()?;
        std::ptr::eq(&schema.result, declaration).then(|| self.atom())
    }
}
impl<'source, 's, P: Profile> CatalogSourceEnvironment<'source, 's, String, String, Domain<P>>
    for Types<'_, '_, 's, P>
{
    type Error = Refusal;
    fn source_operation(&self, original: &String) -> Result<String, Refusal> {
        Ok(original.clone())
    }
    fn source_field(
        &self,
        result: &Meta,
        name: &'source str,
    ) -> Result<Option<(String, ScalarType)>, Refusal> {
        Ok(self
            .field_type(result, &name.into())
            .map(|ty| (name.into(), ty)))
    }
    fn source_member(
        &self,
        result: &Meta,
        _: &'source str,
        name: &'source str,
    ) -> Result<Option<(String, Meta)>, Refusal> {
        let Meta::Group(_, rows) = result else {
            return Ok(None);
        };
        Ok(rows
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, op)| (op.clone(), Meta::Atom)))
    }
}
impl<'e, 's, P: Profile> GroupFlowEnvironment<'e, 's, String, String, Domain<P>, ()>
    for Types<'_, '_, 's, P>
{
    fn group_branch_type_matches(&self, _: &(), inferred: &PureType<Meta>) -> bool {
        *inferred == self.atom()
    }
    fn group_result_type(
        &self,
        kind: GroupKind,
        members: &[GroupMemberType<'e, String, Meta>],
    ) -> Option<Meta> {
        let mut rows = Vec::new();
        for row in members {
            if row.operation != P::OPERATION || row.inferred != self.atom() {
                return None;
            }
            rows.push((row.name.into(), row.operation.clone()));
        }
        Some(Meta::Group(kind, rows))
    }
}
impl<'source, 's, P: Profile>
    CatalogGroupSourceEnvironment<'source, 's, String, String, Domain<P>, ()>
    for Types<'_, '_, 's, P>
{
    fn source_group_branch(
        &self,
        _: &'source leselang_vm::native::syntax::NamedArgument,
        _: &String,
        _: &'s Domain<P>,
        _: &PureType<Meta>,
    ) -> Result<(), Refusal> {
        Ok(())
    }
}
fn compile<P: Profile>(source: &str, host: &Host<'_, '_, P>) -> Result<Node, String> {
    compile_with_limits(source, host, BATCH.max_branches, 2 * BATCH.max_branches)
}

fn compile_with_limits<P: Profile>(
    source: &str,
    host: &Host<'_, '_, P>,
    max_branches: usize,
    max_calls: usize,
) -> Result<Node, String> {
    let mut limits = group_program_limits();
    limits.max_branches = max_branches;
    limits.program.expression.max_calls = max_calls;
    compile_with_policy(source, host, limits)
}

fn group_program_limits() -> CatalogGroupProgramLimits {
    CatalogGroupProgramLimits {
        program: CatalogProgramLimits {
            expression: CatalogSourceLimits {
                // Counts both cold helper alternatives, not selected effects.
                max_calls: 2 * BATCH.max_branches,
                control: ControlSourceLimits {
                    source: SourceCallLimits {
                        // Group labels share source syntax, not operation arity.
                        max_arguments: source_call::MAX_SOURCE_CALL_ARGUMENTS,
                        ..PROGRAM.expression.control.source
                    },
                    ..PROGRAM.expression.control
                },
            },
            ..PROGRAM
        },
        max_groups: 4,
        max_branches: BATCH.max_branches,
    }
}

fn compile_with_policy<P: Profile>(
    source: &str,
    host: &Host<'_, '_, P>,
    limits: CatalogGroupProgramLimits,
) -> Result<Node, String> {
    let tree = parse(source);
    if !tree.diagnostics.is_empty() {
        return Err(format!("{:?}", tree.diagnostics));
    }
    let functions: Vec<_> = tree.function.iter().chain(&tree.helpers).collect();
    compile_catalog_prepared_group_helper_program(
        &functions,
        "main",
        limits,
        &host.source(),
        &Types(host),
    )
    .map(|(node, _)| node)
    .map_err(compile_diagnostic)
}

fn compile_diagnostic(error: catalog_source::CatalogSourceError<Refusal>) -> String {
    match error {
        catalog_source::CatalogSourceError::Scalar { span, error } => match *error {
            scalar_source::ScalarSourceError::Native { error, .. } => {
                format!("{span:?}/scalar: {}", compile_diagnostic(error))
            }
            error => format!("{span:?}/scalar: {error:?}"),
        },
        catalog_source::CatalogSourceError::ComputedProjection(error) => match *error {
            projection_source::ProjectionSourceError::Native { error, .. } => {
                compile_diagnostic(error)
            }
            error => format!("computed field: {error:?}"),
        },
        catalog_source::CatalogSourceError::Group(error) => group_diagnostic(*error),
        catalog_source::CatalogSourceError::Control(error) => match *error {
            control_source::ControlSourceError::Native { span, phase, error } => {
                format!("{span:?}/{phase:?}: {}", compile_diagnostic(error))
            }
            error => error.to_string(),
        },
        error => error.to_string(),
    }
}

fn group_diagnostic(error: catalog_group_source::CatalogGroupSourceError<Refusal>) -> String {
    match error {
        catalog_group_source::CatalogGroupSourceError::Source(error) => compile_diagnostic(*error),
        catalog_group_source::CatalogGroupSourceError::Control(error) => match *error {
            control_source::ControlSourceError::Native { span, phase, error } => {
                format!("{span:?}/{phase:?}: {}", group_diagnostic(error))
            }
            error => error.to_string(),
        },
        catalog_group_source::CatalogGroupSourceError::Type(error) => {
            format!("group type: {error:?}")
        }
        error => error.to_string(),
    }
}

type Branch = ComputedBranch<Node, ()>;
type Accepted<'ir, P> =
    SequenceAccepted<'ir, Node, (), Identity, Domain<P>, Reply<<P as Profile>::Value>>;
type Assembled<'ir, P> =
    GroupReply<'ir, Node, (), Identity, Domain<P>, Reply<<P as Profile>::Value>>;
type Sequence<'ir, 's, P> =
    PreparedSequenceSession<'ir, Node, (), Identity, Domain<P>, Dispatch<'s, P>>;
type Parallel<'ir, P> =
    PreparedParallelSession<'ir, Node, (), Identity, Domain<P>, Reply<<P as Profile>::Value>>;
type SavedSequence<'ir, 's, P> = sequence_evaluation::SavedSequenceMember<
    'ir,
    Identity,
    Domain<P>,
    Dispatch<'s, P>,
    Reply<<P as Profile>::Value>,
>;
type SavedParallel<'ir, P> = parallel_evaluation::SavedParallelMember<
    'ir,
    Identity,
    Domain<P>,
    Reply<<P as Profile>::Value>,
>;
const BATCH: ParallelEvaluationLimits = ParallelEvaluationLimits {
    max_nodes: 1024,
    max_depth: 64,
    max_branches: group_exports::MAX_GROUP_EXPORT_MEMBERS,
};

enum View<'ir, P: Profile> {
    Atom(Identity, P::Value),
    Group(Identity, Rc<Assembled<'ir, P>>),
}
impl<P: Profile> Clone for View<'_, P> {
    fn clone(&self) -> Self {
        match self {
            Self::Atom(id, value) => Self::Atom(id.clone(), value.clone()),
            Self::Group(id, rows) => Self::Group(id.clone(), rows.clone()),
        }
    }
}
enum Response<'ir, P: Profile> {
    Atom(Reply<P::Value>),
    Group(Vec<Accepted<'ir, P>>),
}
struct Receipt<'ir, P: Profile> {
    node: &'ir Node,
    identity: Identity,
    response: Response<'ir, P>,
    buffer: Box<u8>,
}
// Stable fixture domains tie each root and all its member receipts to one IR site.
struct Plan<'ir, P> {
    node: &'ir Node,
    domain: &'ir Domain<P>,
    identity: RefCell<Option<Identity>>,
    members: RefCell<Vec<Identity>>,
}
impl<'ir, P: Profile> HostResultDomain<Receipt<'ir, P>> for Plan<'ir, P> {
    type Error = Refusal;
    fn matches_type(&self, reply: &Receipt<'ir, P>) -> bool {
        std::ptr::eq(self.node, reply.node)
            && matches!(
                (self.node, &reply.response),
                (Node::Call { .. }, Response::Atom(_)) | (Node::Group { .. }, Response::Group(_))
            )
    }
    fn validate_value(&self, reply: &Receipt<'ir, P>) -> Result<(), Refusal> {
        if !self.matches_type(reply) || self.identity.borrow().as_ref() != Some(&reply.identity) {
            return Err(Refusal);
        }
        match &reply.response {
            Response::Atom(input) => {
                if !self.domain.matches_type(&input.value) {
                    return Err(Refusal);
                }
                self.domain.validate_value(&input.value)
            }
            Response::Group(rows) => self.validate_rows(rows),
        }
    }
}
impl<'ir, P: Profile> Plan<'ir, P> {
    fn validate_rows(&self, rows: &[Accepted<'ir, P>]) -> Result<(), Refusal> {
        let Node::Group { branches, .. } = self.node else {
            return Err(Refusal);
        };
        let members = self.members.borrow();
        if rows.len() != branches.len() || members.len() != branches.len() {
            return Err(Refusal);
        }
        for (i, row) in rows.iter().enumerate() {
            let (index, original, identity, domain, input) = row.as_parts();
            if index != i
                || !std::ptr::eq(original, &branches[i])
                || *identity != members[i]
                || !std::ptr::eq(domain, self.domain)
                || !domain.matches_type(&input.value)
            {
                return Err(Refusal);
            }
            domain.validate_value(&input.value)?;
        }
        Ok(())
    }
    fn id(&self) -> Identity {
        self.identity.borrow().as_ref().unwrap().clone()
    }
}
fn plans<'ir, P: Profile>(node: &'ir Node, host: &Host<'_, 'ir, P>) -> Vec<Plan<'ir, P>> {
    let source = host.source();
    let domain = &source
        .catalog
        .authorize(P::OPERATION, source.version, source.granted)
        .unwrap()
        .result;
    let mut plans = Vec::new();
    let mut pending = vec![node];
    let mut seen = 0;
    while let Some(node) = pending.pop() {
        seen += 1;
        assert!(seen <= PURE.max_nodes);
        if matches!(node, Node::Call { .. } | Node::Group { .. }) {
            plans.push(Plan {
                node,
                domain,
                identity: RefCell::new(None),
                members: RefCell::new(Vec::new()),
            });
        }
        pending.extend(node.children());
    }
    plans
}
enum Preparation<'ir, 's, P> {
    Atom(Request<'s, P>),
    Group(Box<PreparedNativeGroup<'ir, Branch, Request<'s, P>>>),
}
struct Prepared<'ir, 's, P> {
    node: &'ir Node,
    preparation: Preparation<'ir, 's, P>,
}
enum Work<'ir, 's, P: Profile> {
    Atom(Dispatch<'s, P>),
    Sequence(Box<Sequence<'ir, 's, P>>),
    Parallel {
        barrier: Box<Parallel<'ir, P>>,
        requests: Vec<ParallelRequest<Dispatch<'s, P>>>,
    },
}
struct Active<'r, 'ir, 's, P: Profile> {
    plan: &'r Plan<'ir, P>,
    work: Work<'ir, 's, P>,
}
struct Runtime<'r, 'ir, 'h, 's, P> {
    host: &'r Host<'h, 's, P>,
    plans: &'r [Plan<'ir, P>],
}
#[derive(Clone, Copy, PartialEq)]
enum TransferPhase {
    Parent,
    ChildAdmission,
}
struct TransferCheckpoint<'scope, Hook> {
    scope: Option<&'scope LocalExecutionScope>,
    hook: Hook,
}
impl<Hook: FnMut(TransferPhase) -> Result<(), Refusal>> TransferCheckpoint<'_, Hook> {
    fn run(&mut self, phase: TransferPhase) -> Result<(), Refusal> {
        (self.hook)(phase)
    }
}
impl<'r, 'ir, 's, P: Profile> Runtime<'r, 'ir, '_, 's, P> {
    fn plan(&self, node: &Node) -> Result<&'r Plan<'ir, P>, Refusal> {
        self.plans
            .iter()
            .find(|p| std::ptr::eq(p.node, node))
            .ok_or(Refusal)
    }
    fn identity(&self) -> Result<Identity, Refusal> {
        self.host
            .serial
            .set(self.host.serial.get().checked_add(1).ok_or(Refusal)?);
        let identity = Identity {
            owner: self.host.lease.clone(),
            serial: self.host.serial.get(),
            revision: self.host.revision.get(),
        };
        self.host.authorize(&identity)?;
        Ok(identity)
    }
    fn admit(&self, request: &Request<'s, P>) -> Result<(), Refusal> {
        let source = self.host.source();
        let schema = source
            .catalog
            .authorize(&request.schema().key, source.version, source.granted)
            .map_err(|_| Refusal)?;
        if !std::ptr::eq(schema, request.schema()) || !self.host.lease.is_open() {
            return Err(Refusal);
        }
        Ok(())
    }
    fn correlate_member(
        &self,
        plan: &Plan<'ir, P>,
        index: usize,
        request: Request<'s, P>,
    ) -> Result<PreparedSequenceMember<'ir, Identity, Domain<P>, Dispatch<'s, P>>, Refusal> {
        self.admit(&request)?;
        if !std::ptr::eq(plan.domain, &request.schema().result)
            || plan.members.borrow().len() != index
        {
            return Err(Refusal);
        }
        let identity = self.identity()?;
        plan.members.borrow_mut().push(identity.clone());
        Ok(PreparedSequenceMember {
            identity: identity.clone(),
            declaration: plan.domain,
            request: Dispatch { identity, request },
        })
    }
    fn publish(
        &self,
        sequence: &mut Sequence<'ir, 's, P>,
    ) -> Result<SequencePoll<Dispatch<'s, P>>, Refusal> {
        sequence
            .poll(|_, _, identity, domain, request| {
                self.host.authorize(identity)?;
                if *identity != request.identity
                    || !std::ptr::eq(domain, &request.request.schema().result)
                {
                    return Err(Refusal);
                }
                self.admit(&request.request)
            })
            .map_err(|_| Refusal)
    }
    fn collect(&self, active: Active<'_, 'ir, 's, P>) -> Result<Receipt<'ir, P>, Refusal> {
        self.collect_with_transfer(active, false)
    }
    fn transfer_sequence(
        &self,
        queue: Sequence<'ir, 's, P>,
        prefix: Vec<Accepted<'ir, P>>,
        plan: &Plan<'ir, P>,
        checkpoint: &mut TransferCheckpoint<'_, impl FnMut(TransferPhase) -> Result<(), Refusal>>,
    ) -> Result<(Sequence<'ir, 's, P>, Vec<Accepted<'ir, P>>), Refusal> {
        use sequence_evaluation::SavedSequenceReply;
        let status = queue.status();
        let invoked = self.host.invoked.borrow().len();
        let serial = self.host.serial.get();
        let pointers: Vec<_> = prefix
            .iter()
            .map(|row| &*row.as_parts().4.buffer as *const u8)
            .collect();
        let saved = queue.try_into_saved(prefix).map_err(|_| Refusal)?;
        checkpoint.run(TransferPhase::Parent)?;
        let scope = checkpoint.scope;
        let admit = |rows: &[SavedSequence<'_, 's, P>]| {
            checkpoint.run(TransferPhase::ChildAdmission)?;
            self.authorize(&plan.id())?;
            let members = plan.members.borrow();
            for row in rows {
                let id = row.reply.identity();
                if members.get(row.index) != Some(id) {
                    return Err(Refusal);
                }
                self.authorize(id)?;
                let domain = match &row.reply {
                    SavedSequenceReply::Prepared(member) => {
                        if member.identity != member.request.identity {
                            return Err(Refusal);
                        }
                        self.admit(&member.request.request)?;
                        if !std::ptr::eq(
                            member.declaration,
                            &member.request.request.schema().result,
                        ) {
                            return Err(Refusal);
                        }
                        member.declaration
                    }
                    SavedSequenceReply::Awaiting { declaration, .. } => *declaration,
                    SavedSequenceReply::Accepted(reply) => {
                        let (_, (), domain, input) = reply.as_parts();
                        if !domain.matches_type(&input.value) {
                            return Err(Refusal);
                        }
                        domain.validate_value(&input.value)?;
                        domain
                    }
                };
                if !std::ptr::eq(domain, plan.domain) {
                    return Err(Refusal);
                }
            }
            Ok(())
        };
        let (queue, prefix) = match scope {
            Some(scope) => Sequence::restore_in_scope(plan.node, saved, BATCH, admit, scope),
            None => Sequence::restore(plan.node, saved, BATCH, admit),
        }
        .map_err(|_| Refusal)?;
        assert_eq!(
            prefix
                .iter()
                .map(|row| &*row.as_parts().4.buffer as *const u8)
                .collect::<Vec<_>>(),
            pointers
        );
        assert_eq!(queue.status(), status);
        assert_eq!(self.host.serial.get(), serial);
        assert_eq!(self.host.invoked.borrow().len(), invoked);
        Ok((queue, prefix))
    }
    fn transfer_parallel(
        &self,
        barrier: Parallel<'ir, P>,
        plan: &Plan<'ir, P>,
        checkpoint: &mut TransferCheckpoint<'_, impl FnMut(TransferPhase) -> Result<(), Refusal>>,
    ) -> Result<Parallel<'ir, P>, Refusal> {
        use parallel_evaluation::SavedParallelReply;
        let status = barrier.status();
        let invoked = self.host.invoked.borrow().len();
        let serial = self.host.serial.get();
        let rows = barrier.try_into_saved().map_err(|_| Refusal)?;
        checkpoint.run(TransferPhase::Parent)?;
        let pointers: Vec<_> = rows
            .iter()
            .filter_map(|row| match &row.reply {
                SavedParallelReply::Accepted(reply) => {
                    Some((row.index, &*reply.as_parts().3.buffer as *const u8))
                }
                _ => None,
            })
            .collect();
        let scope = checkpoint.scope;
        let admit = |rows: &[SavedParallel<'_, P>]| {
            checkpoint.run(TransferPhase::ChildAdmission)?;
            self.authorize(&plan.id())?;
            let members = plan.members.borrow();
            for row in rows {
                let identity = row.reply.identity();
                if members.get(row.index) != Some(identity) {
                    return Err(Refusal);
                }
                self.authorize(identity)?;
                let domain = match &row.reply {
                    SavedParallelReply::Awaiting { declaration, .. } => *declaration,
                    SavedParallelReply::Accepted(accepted) => {
                        let (_, (), domain, reply) = accepted.as_parts();
                        if !domain.matches_type(&reply.value) {
                            return Err(Refusal);
                        }
                        domain.validate_value(&reply.value)?;
                        assert_eq!(
                            &*reply.buffer as *const u8,
                            pointers.iter().find(|(i, _)| *i == row.index).unwrap().1
                        );
                        domain
                    }
                };
                if !std::ptr::eq(domain, plan.domain) {
                    return Err(Refusal);
                }
            }
            Ok(())
        };
        let barrier = match scope {
            Some(scope) => Parallel::restore_in_scope(plan.node, rows, BATCH, admit, scope),
            None => Parallel::restore(plan.node, rows, BATCH, admit),
        }
        .map_err(|_| Refusal)?;
        assert_eq!(barrier.status(), status);
        assert_eq!(self.host.serial.get(), serial);
        assert_eq!(self.host.invoked.borrow().len(), invoked);
        Ok(barrier)
    }
    fn collect_with_transfer(
        &self,
        active: Active<'_, 'ir, 's, P>,
        transfer: bool,
    ) -> Result<Receipt<'ir, P>, Refusal> {
        self.collect_with_checkpoint(active, transfer, None, |_| Ok(()))
    }
    fn collect_with_checkpoint(
        &self,
        active: Active<'_, 'ir, 's, P>,
        transfer: bool,
        scope: Option<&LocalExecutionScope>,
        checkpoint: impl FnMut(TransferPhase) -> Result<(), Refusal>,
    ) -> Result<Receipt<'ir, P>, Refusal> {
        let mut checkpoint = TransferCheckpoint {
            scope,
            hook: checkpoint,
        };
        self.authorize(&active.plan.id())?;
        checkpoint.run(TransferPhase::Parent)?;
        let response = match active.work {
            Work::Atom(request) => {
                let reply = self.host.dispatch(request)?;
                checkpoint.run(TransferPhase::Parent)?;
                Response::Atom(reply)
            }
            Work::Sequence(mut sequence) => {
                let Node::Group { branches, .. } = active.plan.node else {
                    return Err(Refusal);
                };
                let mut rows = Vec::new();
                if transfer {
                    (*sequence, rows) =
                        self.transfer_sequence(*sequence, rows, active.plan, &mut checkpoint)?;
                }
                for expected in 0..branches.len() {
                    let SequencePoll::Request { index, request } = self.publish(&mut sequence)?
                    else {
                        return Err(Refusal);
                    };
                    assert_eq!(index, expected);
                    if transfer {
                        (*sequence, rows) =
                            self.transfer_sequence(*sequence, rows, active.plan, &mut checkpoint)?;
                    }
                    assert!(matches!(
                        self.publish(&mut sequence)?,
                        SequencePoll::Awaiting { .. }
                    ));
                    let identity = request.identity.clone();
                    let reply = self.host.dispatch(request)?;
                    if transfer {
                        (*sequence, rows) =
                            self.transfer_sequence(*sequence, rows, active.plan, &mut checkpoint)?;
                    }
                    rows.push(
                        sequence
                            .try_accept(&identity, reply, self.host)
                            .map_err(|_| Refusal)?,
                    );
                    if transfer {
                        (*sequence, rows) =
                            self.transfer_sequence(*sequence, rows, active.plan, &mut checkpoint)?;
                    }
                }
                Response::Group(rows)
            }
            Work::Parallel {
                mut barrier,
                requests,
            } => {
                if transfer {
                    *barrier = self.transfer_parallel(*barrier, active.plan, &mut checkpoint)?;
                }
                let mut replies = Vec::new();
                for request in requests {
                    let identity = request.request.identity.clone();
                    replies.push((
                        request.index,
                        identity,
                        self.host.dispatch(request.request)?,
                    ));
                    if transfer {
                        *barrier =
                            self.transfer_parallel(*barrier, active.plan, &mut checkpoint)?;
                    }
                }
                for (index, identity, reply) in replies.into_iter().rev() {
                    barrier
                        .try_accept(index, &identity, reply, self.host)
                        .map_err(|_| Refusal)?;
                    if transfer {
                        *barrier =
                            self.transfer_parallel(*barrier, active.plan, &mut checkpoint)?;
                    }
                    if index > 0 {
                        assert!(
                            matches!(barrier.poll().unwrap(), ParallelPoll::Awaiting { remaining } if remaining == index)
                        );
                    }
                }
                let ParallelPoll::Results(rows) = barrier.poll().map_err(|_| Refusal)? else {
                    return Err(Refusal);
                };
                Response::Group(rows)
            }
        };
        checkpoint.run(TransferPhase::Parent)?;
        Ok(Receipt {
            node: active.plan.node,
            identity: active.plan.id(),
            response,
            buffer: Box::new(57),
        })
    }
}
impl<'ir, P: Profile> PureEvaluationEnvironment<String, String> for Runtime<'_, 'ir, '_, '_, P> {
    type Result = View<'ir, P>;
    type Error = Refusal;
    fn field(&self, value: &Self::Result, field: &String) -> Result<ScalarValue, Refusal> {
        let View::Atom(identity, value) = value else {
            return Err(Refusal);
        };
        self.host.authorize(identity)?;
        P::validate(value)?;
        match P::bind(value.clone()) {
            PureValue::Scalar(value) if field == "value" => Ok(value),
            PureValue::Result(value) => P::field(&value, field),
            _ => Err(Refusal),
        }
    }
    fn member(
        &self,
        value: &Self::Result,
        name: &str,
        operation: &String,
    ) -> Result<Self::Result, Refusal> {
        let View::Group(identity, group) = value else {
            return Err(Refusal);
        };
        self.host.authorize(identity)?;
        if operation != P::OPERATION {
            return Err(Refusal);
        }
        let row = group
            .lookup(BATCH.max_branches, name, |row| {
                let (_, _, identity, domain, reply) = row.as_parts();
                self.host.authorize(identity)?;
                domain.validate_value(&reply.value)?;
                Ok(true)
            })
            .map_err(|_: NativeGroupLookupError<Refusal>| Refusal)?
            .ok_or(Refusal)?;
        let (_, _, identity, _, reply) = row.as_parts();
        Ok(View::Atom(identity.clone(), reply.value.clone()))
    }
}
impl<'ir, 's, P: Profile> EffectEvaluationEnvironment<'ir, String, String, (), ()>
    for Runtime<'_, 'ir, '_, 's, P>
{
    type Request = Prepared<'ir, 's, P>;
    type Capture = RestoredEffectBindings<'ir, View<'ir, P>>;
    fn preflight_effect(&self, node: &'ir Node) -> Result<(), Refusal> {
        self.plan(node)?;
        match node {
            Node::Call { .. } => self.host.preflight_effect(node),
            Node::Group { .. } => Ok(()),
            _ => Err(Refusal),
        }
    }
    fn prepare_effect(
        &self,
        node: &'ir Node,
        scope: &mut ScopeFrame<'_, 'ir, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Request, CalculationFailure<Refusal>> {
        self.plan(node)?;
        let source = self.host.source();
        let limits = CallEvaluationLimits {
            pure: PURE,
            max_arguments: 8,
        };
        let preparation = match node {
            Node::Call {
                operation,
                arguments,
            } => {
                let schema = source
                    .catalog
                    .authorize(operation, source.version, source.granted)
                    .map_err(|_| Refusal)?;
                Preparation::Atom(
                    evaluate_call_arguments_in_scope(arguments, schema, scope, self, fuel, limits)
                        .map_err(|_| Refusal)?,
                )
            }
            Node::Group { .. } => Preparation::Group(Box::new(
                prepare_atomic_group_in_scope(
                    node,
                    scope,
                    &CallEvaluationHost {
                        catalog: source.catalog,
                        version: source.version,
                        granted: source.granted,
                        environment: self,
                    },
                    fuel,
                    PreparedGroupEvaluationLimits {
                        call: limits,
                        max_branches: BATCH.max_branches,
                    },
                    |_, _, schema| {
                        if !std::ptr::eq(&schema.result, self.plan(node)?.domain) {
                            return Err(Refusal);
                        }
                        Ok(())
                    },
                )
                .map_err(|_| Refusal)?,
            )),
            _ => return Err(Refusal.into()),
        };
        Ok(Prepared { node, preparation })
    }
    fn capture(
        &self,
        _: &'ir str,
        _: &'ir Node,
        scope: &ScopeFrame<'_, 'ir, PureValue<Self::Result>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Capture, Refusal> {
        let mut saved = Vec::new();
        for (name, value) in scope.bindings() {
            let extra = match value {
                PureValue::Scalar(s) => scalar_copy_cost(s),
                _ => 0,
            };
            fuel.charge(1 + extra).map_err(|_| Refusal)?;
            saved.push((*name, value.clone()));
        }
        Ok(saved)
    }
}
impl<P: Profile> ReplyAuthority<Identity> for Runtime<'_, '_, '_, '_, P> {
    type Error = Refusal;
    fn authorize(&self, identity: &Identity) -> Result<(), Refusal> {
        self.host.authorize(identity)
    }
}
impl<'ir, P: Profile>
    EffectReentryEnvironment<'ir, String, String, (), (), Identity, Plan<'ir, P>, Receipt<'ir, P>>
    for Runtime<'_, 'ir, '_, '_, P>
{
    fn restore_capture(
        &self,
        identity: &Identity,
        _: &Plan<'ir, P>,
        capture: Self::Capture,
        _: &mut Fuel,
        _: EffectEvaluationLimits,
    ) -> Result<Self::Capture, CalculationFailure<Refusal>> {
        self.authorize(identity)?;
        Ok(capture)
    }
    fn bind_reply(
        &self,
        identity: &Identity,
        plan: &Plan<'ir, P>,
        reply: Receipt<'ir, P>,
        fuel: &mut Fuel,
    ) -> Result<PureValue<Self::Result>, CalculationFailure<Refusal>> {
        self.authorize(identity)?;
        plan.validate_value(&reply)?;
        match reply.response {
            Response::Atom(reply) => Ok(match P::bind(reply.value) {
                PureValue::Scalar(v) => PureValue::Scalar(v),
                PureValue::Result(v) => PureValue::Result(View::Atom(identity.clone(), v)),
            }),
            Response::Group(rows) => {
                let group = assemble_group_reply(plan.node, rows, BATCH, fuel, |whole, _| {
                    self.authorize(identity)?;
                    plan.validate_rows(whole.members())
                })
                .map_err(|_| Refusal)?;
                Ok(PureValue::Result(View::Group(
                    identity.clone(),
                    Rc::new(group),
                )))
            }
        }
    }
}
impl<'r, 'ir: 'r, 's, P: Profile> EffectSessionEnvironment<'ir, 'r, String, String, (), ()>
    for Runtime<'r, 'ir, '_, 's, P>
{
    type Identity = Identity;
    type Declaration = Plan<'ir, P>;
    type Reply = Receipt<'ir, P>;
    type Dispatch = Active<'r, 'ir, 's, P>;
    fn correlate_request(
        &self,
        request: Self::Request,
        fuel: &mut Fuel,
    ) -> EffectCorrelation<'r, Identity, Plan<'ir, P>, Self::Dispatch, Refusal> {
        let plan = self.plan(request.node)?;
        if plan.identity.borrow().is_some() {
            return Err(Refusal.into());
        }
        let identity = self.identity()?;
        plan.identity.replace(Some(identity.clone()));
        let work = match request.preparation {
            Preparation::Atom(request) => {
                self.admit(&request)?;
                Work::Atom(Dispatch {
                    identity: identity.clone(),
                    request,
                })
            }
            Preparation::Group(prepared) => {
                let prepared = *prepared;
                let Node::Group { group_kind, .. } = request.node else {
                    return Err(Refusal.into());
                };
                match group_kind {
                    GroupKind::Sequence => Work::Sequence(Box::new(
                        Sequence::start(
                            request.node,
                            prepared,
                            fuel,
                            BATCH,
                            |_, _, request| self.admit(request),
                            |i, _, request, _| self.correlate_member(plan, i, request),
                        )
                        .map_err(|_| Refusal)?,
                    )),
                    GroupKind::Parallel => {
                        let (barrier, requests) = Parallel::start(
                            request.node,
                            prepared,
                            fuel,
                            BATCH,
                            |_, _, request| self.admit(request),
                            |i, _, request, _| self.correlate_member(plan, i, request),
                        )
                        .map_err(|_| Refusal)?;
                        Work::Parallel {
                            barrier: Box::new(barrier),
                            requests,
                        }
                    }
                }
            }
        };
        Ok(CorrelatedEffectRequest {
            identity,
            declaration: plan,
            dispatch: Active { plan, work },
        })
    }
}

mod coupled_transfer;

mod saved_mixed;

trait MixedProfile: Profile {
    fn program(first: &str, last: &str) -> String;
    fn result(first: &str) -> ScalarValue;
    fn inputs(first: &str) -> Vec<ScalarValue>;
}
impl MixedProfile for Counter {
    fn program(first: &str, last: &str) -> String {
        let (group, selected) = if first == "repeat" {
            (
                "repeat(times: 2, body: step(n: seed))".into(),
                "iteration_2",
            )
        } else {
            (
                format!("{first}(left: step(n: seed), right: step(n: add(left: seed, right: 1)))"),
                "right",
            )
        };
        format!(
            r#"
fn step(n: integer) = counter.add(amount: n)
fn main() = bind(seed: step(n: 1),
 body: bind(batch: {group},
 body: bind(selected: member(value: batch, name: "{selected}"),
 body: bind(middle: step(n: field(value: selected, name: "value")),
 body: bind(tail: {last}(left: step(n: middle), right: step(n: 1)),
 body: bind(final: member(value: tail, name: "left"),
 body: add(left: field(value: final, name: "value"), right: seed)))))))
"#
        )
    }
    fn result(first: &str) -> ScalarValue {
        ScalarValue::Integer(if first == "repeat" { 13 } else { 17 })
    }
    fn inputs(first: &str) -> Vec<ScalarValue> {
        let values = if first == "repeat" {
            [1, 1, 1, 3, 6, 1]
        } else {
            [1, 1, 2, 4, 8, 1]
        };
        values.into_iter().map(ScalarValue::Integer).collect()
    }
}
impl MixedProfile for Panel {
    fn program(first: &str, last: &str) -> String {
        let (group, selected) = if first == "repeat" {
            (
                "repeat(times: 2, body: step(text: concat(left: seed, right: \"R\")))".into(),
                "iteration_2",
            )
        } else {
            (
                format!(
                    "{first}(left: step(text: concat(left: seed, right: \"L\")), right: step(text: concat(left: seed, right: \"R\")))"
                ),
                "right",
            )
        };
        format!(
            r#"
fn step(text: string) = panel.set_text(text: text)
fn main() = bind(initial: step(text: "seed"), body: bind(seed: field(value: initial, name: "text"),
 body: bind(batch: {group},
 body: bind(selected: member(value: batch, name: "{selected}"),
 body: bind(middle: step(text: concat(left: field(value: selected, name: "text"), right: "M")),
 body: bind(tail: {last}(left: step(text: concat(left: field(value: middle, name: "text"), right: "A")), right: step(text: "other")),
 body: bind(final: member(value: tail, name: "left"),
 body: concat(left: seed, right: concat(left: "/", right: field(value: final, name: "text"))))))))))
"#
        )
    }
    fn result(_: &str) -> ScalarValue {
        ScalarValue::String("seed/seedRMA".into())
    }
    fn inputs(first: &str) -> Vec<ScalarValue> {
        [
            "seed",
            if first == "repeat" { "seedR" } else { "seedL" },
            "seedR",
            "seedRM",
            "seedRMA",
            "other",
        ]
        .into_iter()
        .map(|s| ScalarValue::String(s.into()))
        .collect()
    }
}
fn run<P: MixedProfile>(first: &str, last: &str, budget: u64) -> Result<u64, ()> {
    let outcome = run_with_transfer::<P>(first, last, budget, false);
    outcome.value.map(|_| outcome.remaining).ok_or(())
}
fn run_with_transfer<P: MixedProfile>(
    first: &str,
    last: &str,
    budget: u64,
    transfer: bool,
) -> TransferOutcome {
    let mut result = None;
    fixture::<P>(|host, scope| {
        let node = compile(&P::program(first, last), &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(budget), STACK);
        for phase in 0..4 {
            let Ok(EffectSessionPoll::Request(active)) = vm.poll(&runtime) else {
                assert_eq!(
                    vm.status(),
                    EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                );
                assert!(!vm.lease().is_open());
                let remaining = vm.fuel_remaining();
                assert!(matches!(
                    vm.poll(&runtime).unwrap(),
                    EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                ));
                assert_eq!(vm.fuel_remaining(), remaining);
                assert_eq!(
                    *host.invoked.borrow(),
                    P::inputs(first)[..host.invoked.borrow().len()]
                );
                result = Some(TransferOutcome {
                    value: None,
                    remaining,
                    invocations: host.invoked.borrow().clone(),
                    requests: host.serial.get(),
                });
                return;
            };
            assert!(matches!(
                (&active.work, phase),
                (Work::Atom(_), 0 | 2) | (Work::Sequence(_) | Work::Parallel { .. }, 1 | 3)
            ));
            let fuel = vm.fuel_remaining();
            assert!(matches!(
                vm.poll(&runtime).unwrap(),
                EffectSessionPoll::Awaiting
            ));
            let reply = runtime.collect_with_transfer(active, transfer).unwrap();
            let identity = reply.identity.clone();
            vm.try_accept(&identity, reply, &runtime).unwrap();
            assert_eq!(vm.fuel_remaining(), fuel);
            assert_eq!(
                *host.invoked.borrow(),
                P::inputs(first)[..host.invoked.borrow().len()]
            );
        }
        let value = match vm.poll(&runtime) {
            Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => {
                assert_eq!(value, P::result(first));
                assert!(matches!(
                    vm.poll(&runtime).unwrap(),
                    EffectSessionPoll::Terminal(EffectSessionEnd::Completed)
                ));
                Some(value)
            }
            Err(_) => {
                assert_eq!(
                    vm.status(),
                    EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                );
                None
            }
            _ => panic!("unexpected mixed result"),
        };
        assert!(!vm.lease().is_open());
        assert_eq!(*host.invoked.borrow(), P::inputs(first));
        result = Some(TransferOutcome {
            value,
            remaining: vm.fuel_remaining(),
            invocations: host.invoked.borrow().clone(),
            requests: host.serial.get(),
        });
    });
    result.unwrap()
}
#[test]
fn two_hosts_mix_atomic_seq_all_repeat_and_captured_successors_through_one_vm() {
    for first in ["seq", "all", "repeat"] {
        for last in ["seq", "all"] {
            assert!(run::<Counter>(first, last, 10_000).is_ok());
            assert!(run::<Panel>(first, last, 10_000).is_ok());
        }
    }
}

#[test]
fn two_hosts_transfer_real_all_barriers_through_one_vm_at_every_fuel_cutoff() {
    fn check<P: MixedProfile>() {
        for (first, last) in [
            ("all", "all"),
            ("seq", "all"),
            ("repeat", "all"),
            ("all", "seq"),
        ] {
            let remaining = run::<P>(first, last, 10_000).unwrap();
            for budget in (0..=10_001 - remaining).chain([10_000]) {
                assert_eq!(
                    run_with_transfer::<P>(first, last, budget, true),
                    run_with_transfer::<P>(first, last, budget, false)
                );
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn two_hosts_transfer_seq_frontiers_and_original_prefixes_at_every_vm_fuel_cutoff() {
    fn check<P: MixedProfile>() {
        for (first, last) in [
            ("seq", "seq"),
            ("repeat", "seq"),
            ("seq", "all"),
            ("all", "seq"),
        ] {
            let remaining = run::<P>(first, last, 10_000).unwrap();
            for budget in (0..=10_001 - remaining).chain([10_000]) {
                assert_eq!(
                    run_with_transfer::<P>(first, last, budget, true),
                    run_with_transfer::<P>(first, last, budget, false)
                );
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

fn reject_group_receipts<P: MixedProfile>(first: &str) {
    fixture::<P>(|host, scope| {
        let node = compile(&P::program(first, "all"), &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
        let mut predecessor = None;
        for phase in 0..4 {
            let EffectSessionPoll::Request(active) = vm.poll(&runtime).unwrap() else {
                panic!()
            };
            let mut reply = runtime.collect(active).unwrap();
            let identity = reply.identity.clone();
            let fuel = vm.fuel_remaining();
            let pointer = &*reply.buffer as *const u8;
            if phase == 1 {
                let original = reply.node;
                reply.node = plans
                    .iter()
                    .find(|p| {
                        matches!(p.node, Node::Group { .. }) && !std::ptr::eq(p.node, original)
                    })
                    .unwrap()
                    .node;
                let rejected = vm.try_accept(&identity, reply, &runtime).unwrap_err();
                reply = rejected.reply;
                assert_eq!(&*reply.buffer as *const u8, pointer);
                reply.node = original;
                let Response::Group(rows) = &mut reply.response else {
                    panic!()
                };
                rows.swap(0, 1);
                reply = vm.try_accept(&identity, reply, &runtime).unwrap_err().reply;
                let Response::Group(rows) = &mut reply.response else {
                    panic!()
                };
                rows.swap(0, 1);
                let last = rows.pop().unwrap();
                reply = vm.try_accept(&identity, reply, &runtime).unwrap_err().reply;
                let Response::Group(rows) = &mut reply.response else {
                    panic!()
                };
                rows.push(last);
                predecessor = Some(identity.clone());
            }
            if phase == 3 {
                reply = vm
                    .try_accept(predecessor.as_ref().unwrap(), reply, &runtime)
                    .unwrap_err()
                    .reply;
            }
            assert_eq!(&*reply.buffer as *const u8, pointer);
            assert_eq!(vm.fuel_remaining(), fuel);
            assert!(vm.lease().is_open());
            assert!(matches!(
                vm.poll(&runtime).unwrap(),
                EffectSessionPoll::Awaiting
            ));
            vm.try_accept(&identity, reply, &runtime).unwrap();
            assert_eq!(vm.fuel_remaining(), fuel);
        }
        let EffectSessionPoll::Value(PureValue::Scalar(value)) = vm.poll(&runtime).unwrap() else {
            panic!()
        };
        assert_eq!(value, P::result(first));
        assert_eq!(*host.invoked.borrow(), P::inputs(first));
    });
}
#[test]
fn mixed_group_wrong_site_order_count_and_stale_root_receipts_preserve_retryable_ownership() {
    for first in ["seq", "all", "repeat"] {
        reject_group_receipts::<Counter>(first);
        reject_group_receipts::<Panel>(first);
    }
}

fn cancel_group<P: MixedProfile>(first: &str, received: usize) {
    fixture::<P>(|host, scope| {
        let node = compile(&P::program(first, "all"), &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
        let EffectSessionPoll::Request(initial) = vm.poll(&runtime).unwrap() else {
            panic!()
        };
        let reply = runtime.collect(initial).unwrap();
        vm.try_accept(&reply.identity.clone(), reply, &runtime)
            .unwrap();
        let EffectSessionPoll::Request(active) = vm.poll(&runtime).unwrap() else {
            panic!()
        };
        let fuel = vm.fuel_remaining();
        if received == 3 {
            let reply = runtime.collect(active).unwrap();
            vm.try_accept(&reply.identity.clone(), reply, &runtime)
                .unwrap();
            assert!(vm.cancel());
            assert!(matches!(
                vm.poll(&runtime).unwrap(),
                EffectSessionPoll::Terminal(EffectSessionEnd::Cancelled)
            ));
            assert_eq!(vm.fuel_remaining(), fuel);
            assert_eq!(*host.invoked.borrow(), P::inputs(first)[..3]);
            return;
        }
        let rows = match active.work {
            Work::Sequence(mut sequence) => {
                let mut rows = Vec::new();
                for _ in 0..received {
                    let SequencePoll::Request { request, .. } =
                        runtime.publish(&mut sequence).unwrap()
                    else {
                        panic!()
                    };
                    let identity = request.identity.clone();
                    rows.push(
                        sequence
                            .try_accept(&identity, host.dispatch(request).unwrap(), &host)
                            .unwrap(),
                    );
                }
                assert!(vm.cancel());
                if received < 2 {
                    assert!(runtime.publish(&mut sequence).is_err());
                }
                rows
            }
            Work::Parallel {
                mut barrier,
                requests,
            } => {
                let mut pending = requests.into_iter();
                for _ in 0..received {
                    let request = pending.next().unwrap();
                    let identity = request.request.identity.clone();
                    barrier
                        .try_accept(
                            request.index,
                            &identity,
                            host.dispatch(request.request).unwrap(),
                            &host,
                        )
                        .unwrap();
                }
                assert!(vm.cancel());
                for request in pending {
                    assert!(host.dispatch(request.request).is_err());
                }
                if received == 2 {
                    let ParallelPoll::Results(rows) = barrier.poll().unwrap() else {
                        panic!()
                    };
                    rows
                } else {
                    assert!(barrier.cancel());
                    Vec::new()
                }
            }
            Work::Atom(_) => panic!(),
        };
        let reply = Receipt {
            node: active.plan.node,
            identity: active.plan.id(),
            response: Response::Group(rows),
            buffer: Box::new(91),
        };
        let pointer = &*reply.buffer as *const u8;
        let rejected = vm
            .try_accept(&reply.identity.clone(), reply, &runtime)
            .unwrap_err();
        assert_eq!(&*rejected.reply.buffer as *const u8, pointer);
        assert_eq!(vm.fuel_remaining(), fuel);
        assert!(matches!(
            vm.poll(&runtime).unwrap(),
            EffectSessionPoll::Terminal(EffectSessionEnd::Cancelled)
        ));
        assert_eq!(*host.invoked.borrow(), P::inputs(first)[..1 + received]);
    });
}
#[test]
fn mixed_partial_and_complete_groups_cannot_escape_parent_cancellation_or_start_a_tail() {
    for first in ["seq", "all", "repeat"] {
        for received in 0..=3 {
            cancel_group::<Counter>(first, received);
            cancel_group::<Panel>(first, received);
        }
    }
}

fn revoked_successor<P: MixedProfile>(first: &str, phase: usize) {
    fixture::<P>(|host, scope| {
        let node = compile(&P::program(first, "all"), &host).unwrap();
        let plans = plans(&node, &host);
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
        for _ in 0..2 {
            let EffectSessionPoll::Request(active) = vm.poll(&runtime).unwrap() else {
                panic!()
            };
            let reply = runtime.collect(active).unwrap();
            vm.try_accept(&reply.identity.clone(), reply, &runtime)
                .unwrap();
        }
        if phase == 0 {
            host.granted.set(false);
        } else {
            host.revision.set(2);
        }
        assert!(vm.poll(&runtime).is_err());
        assert_eq!(
            vm.status(),
            EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
        );
        assert!(!vm.lease().is_open());
        assert_eq!(*host.invoked.borrow(), P::inputs(first)[..3]);
    });
}
#[test]
fn mixed_accepted_group_reentry_rechecks_grants_and_revision_before_the_atomic_successor() {
    for first in ["seq", "all", "repeat"] {
        for phase in 0..2 {
            revoked_successor::<Counter>(first, phase);
            revoked_successor::<Panel>(first, phase);
        }
    }
}

fn fuel<P: MixedProfile>(first: &str, last: &str) {
    let used = 10_000 - run::<P>(first, last, 10_000).unwrap();
    for budget in 0..used {
        assert!(
            run::<P>(first, last, budget).is_err(),
            "{first}/{last}: {budget} < {used}"
        );
    }
    assert_eq!(run::<P>(first, last, used), Ok(0));
    assert_eq!(run::<P>(first, last, used + 1), Ok(1));
}
#[test]
fn mixed_preparation_correlation_assembly_and_successors_share_exactly_one_fuel_budget() {
    for first in ["seq", "all", "repeat"] {
        for last in ["seq", "all"] {
            fuel::<Counter>(first, last);
            fuel::<Panel>(first, last);
        }
    }
}

fn interleaved<P: MixedProfile>(first: &str) {
    fixture::<P>(|left, left_scope| {
        let node = compile(&P::program(first, "all"), &left).unwrap();
        fixture::<P>(|right, right_scope| {
            let left_plans = plans(&node, &left);
            let right_plans = plans(&node, &right);
            let a_host = Runtime {
                host: &left,
                plans: &left_plans,
            };
            let b_host = Runtime {
                host: &right,
                plans: &right_plans,
            };
            let mut a = LocalVm::new(left_scope, &node, Vec::new(), Fuel::new(10_000), STACK);
            let mut b = LocalVm::new(right_scope, &node, Vec::new(), Fuel::new(10_000), STACK);
            let EffectSessionPoll::Request(seed) = a.poll(&a_host).unwrap() else {
                panic!()
            };
            let reply = a_host.collect(seed).unwrap();
            a.try_accept(&reply.identity.clone(), reply, &a_host)
                .unwrap();
            let EffectSessionPoll::Request(seed) = b.poll(&b_host).unwrap() else {
                panic!()
            };
            let reply = b_host.collect(seed).unwrap();
            b.try_accept(&reply.identity.clone(), reply, &b_host)
                .unwrap();
            let EffectSessionPoll::Request(a_group) = a.poll(&a_host).unwrap() else {
                panic!()
            };
            let EffectSessionPoll::Request(b_group) = b.poll(&b_host).unwrap() else {
                panic!()
            };
            assert!(std::ptr::eq(a_group.plan.node, b_group.plan.node));
            assert_eq!(a_group.plan.id().serial, b_group.plan.id().serial);
            let mut reply = b_host.collect(b_group).unwrap();
            let b_identity = reply.identity.clone();
            let pointer = &*reply.buffer as *const u8;
            let a_fuel = a.fuel_remaining();
            let b_fuel = b.fuel_remaining();
            reply = a.try_accept(&b_identity, reply, &a_host).unwrap_err().reply;
            // Matching root/IR labels cannot launder another execution's accepted members.
            reply.identity = a_group.plan.id();
            reply = a
                .try_accept(&reply.identity.clone(), reply, &a_host)
                .unwrap_err()
                .reply;
            assert_eq!(&*reply.buffer as *const u8, pointer);
            assert_eq!(a.fuel_remaining(), a_fuel);
            assert_eq!(b.fuel_remaining(), b_fuel);
            reply.identity = b_identity.clone();
            b.try_accept(&b_identity, reply, &b_host).unwrap();
            assert!(a.cancel());
            assert!(a_host.collect(a_group).is_err());
            assert!(b.lease().is_open());
            for _ in 0..2 {
                let EffectSessionPoll::Request(active) = b.poll(&b_host).unwrap() else {
                    panic!()
                };
                let reply = b_host.collect(active).unwrap();
                b.try_accept(&reply.identity.clone(), reply, &b_host)
                    .unwrap();
            }
            let EffectSessionPoll::Value(PureValue::Scalar(value)) = b.poll(&b_host).unwrap()
            else {
                panic!()
            };
            assert_eq!(value, P::result(first));
            assert_eq!(*left.invoked.borrow(), P::inputs(first)[..1]);
            assert_eq!(*right.invoked.borrow(), P::inputs(first));
        });
    });
}
#[test]
fn mixed_shared_ir_rejects_foreign_group_members_even_with_a_matching_root_label() {
    for first in ["seq", "all", "repeat"] {
        interleaved::<Counter>(first);
        interleaved::<Panel>(first);
    }
}

mod selected_data;

struct ConditionalCase {
    source: String,
    output: ScalarValue,
    inputs: Vec<ScalarValue>,
    cold_call: String,
    invalid_call: String,
    cold_fault_call: String,
}

fn conditional_case<P: Profile>(kind: &str, left: bool, early: bool) -> ConditionalCase {
    match P::ARGUMENT {
        ScalarType::Integer => {
            let selected = if left { 4 } else { 8 };
            let mut inputs = if left { vec![1, 1, 2] } else { vec![1, 3, 4] };
            if !early {
                inputs.push(selected);
            }
            ConditionalCase {
                source: format!(
                    r#"
fn step(n: integer) = counter.add(amount: n)
fn finish(n: integer, seed: integer) = bind(last: step(n: n), body: add(left: last, right: seed))
fn batch(seed: integer, side: boolean) = choose(when: side,
 then: {kind}(left: step(n: seed), right: step(n: add(left: seed, right: 1))),
 otherwise: {kind}(left: step(n: add(left: seed, right: 2)), right: step(n: add(left: seed, right: 3))))
fn main() = bind(seed: step(n: 1),
 body: bind(group: batch(seed: seed, side: eq(left: seed, right: {select_guard})),
 body: bind(alias: group,
 body: bind(selected: field(value: member(value: alias, name: "right"), name: "value"),
 body: choose(when: eq(left: seed, right: {early_guard}),
 then: add(left: selected, right: seed), otherwise: finish(n: selected, seed: seed))))))
"#,
                    select_guard = if left { 1 } else { 2 },
                    early_guard = if early { 1 } else { 2 }
                ),
                output: ScalarValue::Integer(if early {
                    selected + 1
                } else {
                    2 * selected + 1
                }),
                inputs: inputs.into_iter().map(ScalarValue::Integer).collect(),
                cold_call: "step(n: add(left: seed, right: 3))".into(),
                invalid_call: "step(n: false)".into(),
                cold_fault_call: "step(n: div(left: 1, right: 0))".into(),
            }
        }
        ScalarType::String => {
            let selected = if left { "seedR" } else { "seedY" };
            let mut inputs = if left {
                vec!["seed", "seedL", "seedR"]
            } else {
                vec!["seed", "seedX", "seedY"]
            }
            .into_iter()
            .map(|value| ScalarValue::String(value.into()))
            .collect::<Vec<_>>();
            if !early {
                inputs.push(ScalarValue::String(format!("{selected}!")));
            }
            ConditionalCase {
                source: format!(
                    r#"
fn step(text: string) = panel.set_text(text: text)
fn finish(text: string, seed: string) = bind(last: step(text: concat(left: text, right: "!")),
 body: concat(left: seed, right: concat(left: "/", right: field(value: last, name: "text"))))
fn batch(seed: string, side: boolean) = choose(when: side,
 then: {kind}(left: step(text: concat(left: seed, right: "L")), right: step(text: concat(left: seed, right: "R"))),
 otherwise: {kind}(left: step(text: concat(left: seed, right: "X")), right: step(text: concat(left: seed, right: "Y"))))
fn main() = bind(initial: step(text: "seed"), body: bind(seed: field(value: initial, name: "text"),
 body: bind(group: batch(seed: seed, side: eq(left: seed, right: "{select_guard}")),
 body: bind(alias: group,
 body: bind(selected: field(value: member(value: alias, name: "right"), name: "text"),
 body: choose(when: eq(left: seed, right: "{early_guard}"),
 then: concat(left: seed, right: concat(left: "/", right: selected)), otherwise: finish(text: selected, seed: seed)))))))
"#,
                    select_guard = if left { "seed" } else { "other" },
                    early_guard = if early { "seed" } else { "other" }
                ),
                output: ScalarValue::String(format!(
                    "seed/{selected}{}",
                    if early { "" } else { "!" }
                )),
                inputs,
                cold_call: "step(text: concat(left: seed, right: \"Y\"))".into(),
                invalid_call: "step(text: false)".into(),
                cold_fault_call: "step(text: to_string(value: div(left: 1, right: 0)))".into(),
            }
        }
        _ => panic!("unexpected fixture profile"),
    }
}

fn run_conditional<P: Profile>(case: &ConditionalCase, budget: u64) -> Result<u64, ()> {
    let result = Cell::new(Err(()));
    fixture::<P>(|host, scope| {
        let node =
            compile(&case.source, &host).unwrap_or_else(|error| panic!("{error}\n{}", case.source));
        let plans = plans(&node, &host);
        assert_eq!(
            plans
                .iter()
                .filter(|plan| matches!(plan.node, Node::Group { .. }))
                .count(),
            2
        );
        let runtime = Runtime {
            host: &host,
            plans: &plans,
        };
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(budget), STACK);
        for phase in 0..=3 {
            match vm.poll(&runtime) {
                Ok(EffectSessionPoll::Request(active)) => {
                    assert!(matches!(
                        (&active.work, phase),
                        (Work::Atom(_), 0 | 2) | (Work::Sequence(_) | Work::Parallel { .. }, 1)
                    ));
                    let fuel = vm.fuel_remaining();
                    assert!(matches!(
                        vm.poll(&runtime).unwrap(),
                        EffectSessionPoll::Awaiting
                    ));
                    assert_eq!(vm.fuel_remaining(), fuel);
                    let mut reply = runtime.collect(active).unwrap();
                    let identity = reply.identity.clone();
                    if phase == 1 {
                        let original = reply.node;
                        let cold = plans
                            .iter()
                            .find(|plan| {
                                matches!(plan.node, Node::Group { .. })
                                    && !std::ptr::eq(plan.node, original)
                            })
                            .unwrap();
                        assert!(cold.identity.borrow().is_none());
                        assert!(cold.members.borrow().is_empty());
                        let pointer = &*reply.buffer as *const u8;
                        reply.node = cold.node;
                        reply = vm.try_accept(&identity, reply, &runtime).unwrap_err().reply;
                        assert_eq!(&*reply.buffer as *const u8, pointer);
                        assert_eq!(vm.fuel_remaining(), fuel);
                        assert!(vm.lease().is_open());
                        reply.node = original;
                    }
                    vm.try_accept(&identity, reply, &runtime).unwrap();
                    assert_eq!(vm.fuel_remaining(), fuel);
                    assert_eq!(
                        *host.invoked.borrow(),
                        case.inputs[..host.invoked.borrow().len()]
                    );
                }
                Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => {
                    assert_eq!(value, case.output);
                    assert_eq!(*host.invoked.borrow(), case.inputs);
                    assert_eq!(phase, if case.inputs.len() == 3 { 2 } else { 3 });
                    assert_eq!(
                        plans
                            .iter()
                            .filter(|plan| matches!(plan.node, Node::Group { .. })
                                && plan.identity.borrow().is_some())
                            .count(),
                        1
                    );
                    let fuel = vm.fuel_remaining();
                    assert!(matches!(
                        vm.poll(&runtime).unwrap(),
                        EffectSessionPoll::Terminal(EffectSessionEnd::Completed)
                    ));
                    assert_eq!(vm.fuel_remaining(), fuel);
                    assert!(!vm.lease().is_open());
                    result.set(Ok(fuel));
                    return;
                }
                Err(_) => {
                    assert_eq!(
                        vm.status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                    assert!(!vm.lease().is_open());
                    let fuel = vm.fuel_remaining();
                    assert!(matches!(
                        vm.poll(&runtime).unwrap(),
                        EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                    ));
                    assert_eq!(vm.fuel_remaining(), fuel);
                    assert_eq!(
                        *host.invoked.borrow(),
                        case.inputs[..host.invoked.borrow().len()]
                    );
                    return;
                }
                _ => panic!("unexpected conditional pipeline outcome"),
            }
        }
        panic!("conditional pipeline did not terminate");
    });
    result.get()
}

#[test]
fn two_hosts_select_group_helpers_alias_results_and_take_early_or_captured_returns() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for left in [false, true] {
                for early in [false, true] {
                    let mut case = conditional_case::<P>(kind, left, early);
                    assert!(run_conditional::<P>(&case, 10_000).is_ok());
                    if !early {
                        let field = if P::ARGUMENT == ScalarType::Integer {
                            "value"
                        } else {
                            "text"
                        };
                        case.source = case.source.replace(
                                ": selected, seed: seed)",
                                &format!(": field(value: member(value: alias, name: \"right\"), name: \"{field}\"), seed: seed)"),
                            );
                        assert!(run_conditional::<P>(&case, 10_000).is_ok());
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

fn computed_projection_case<P: Profile>(
    kind: &str,
    left: bool,
    early: bool,
    form: usize,
    operand: bool,
) -> ConditionalCase {
    let mut case = conditional_case::<P>(kind, left, early);
    let right = "member(value: alias, name: \"right\")";
    let other = "member(value: alias, name: \"left\")";
    let input = match form {
        0 => format!("choose(when: true, then: {right}, otherwise: {other})"),
        1 => format!("choose(when: false, then: {other}, otherwise: {right})"),
        2 => format!(
            "bind(picked: {right}, body: choose(when: true, then: picked, otherwise: {other}))"
        ),
        3 => format!(
            "choose(when: recover(value: eq(left: div(left: 1, right: 0), right: 0), fallback: true), then: {right}, otherwise: {other})"
        ),
        _ => panic!(),
    };
    let field = if P::ARGUMENT == ScalarType::Integer {
        "value"
    } else {
        "text"
    };
    let projection = format!("field(value: {input}, name: \"{field}\")");
    case.source = case.source.replace(
        &format!("field(value: {right}, name: \"{field}\")"),
        &projection,
    );
    if operand {
        case.source = case.source.replace(
            ": selected, seed: seed)",
            &format!(": {projection}, seed: seed)"),
        );
    }
    case
}

#[test]
fn computed_result_fields_join_two_host_group_reply_and_successor_pipelines() {
    fn check<P: Profile>() {
        let mut cases = 0;
        for kind in ["seq", "all"] {
            for left in [false, true] {
                for early in [false, true] {
                    for form in 0..4 {
                        for operand in [false, true] {
                            if early && operand {
                                continue;
                            }
                            let case =
                                computed_projection_case::<P>(kind, left, early, form, operand);
                            assert!(run_conditional::<P>(&case, 10_000).is_ok());
                            cases += 1;
                        }
                    }
                }
            }
        }
        assert_eq!(cases, 48);
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn computed_result_fields_keep_the_original_meter_at_every_pipeline_cutoff() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for form in 0..4 {
                let case = computed_projection_case::<P>(kind, true, false, form, true);
                let used = 10_000 - run_conditional::<P>(&case, 10_000).unwrap();
                for budget in 0..used {
                    assert!(
                        run_conditional::<P>(&case, budget).is_err(),
                        "{kind}/{form}/{budget}"
                    );
                }
                assert_eq!(run_conditional::<P>(&case, used), Ok(0));
                assert_eq!(run_conditional::<P>(&case, used + 1), Ok(1));
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_group_and_early_exit_keep_exact_fuel_at_every_pipeline_cutoff() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for left in [false, true] {
                for early in [false, true] {
                    let case = conditional_case::<P>(kind, left, early);
                    let used = 10_000 - run_conditional::<P>(&case, 10_000).unwrap();
                    for budget in 0..used {
                        assert!(
                            run_conditional::<P>(&case, budget).is_err(),
                            "{kind}/{left}/{early}: {budget} < {used}"
                        );
                    }
                    assert_eq!(run_conditional::<P>(&case, used), Ok(0));
                    assert_eq!(run_conditional::<P>(&case, used + 1), Ok(1));
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

fn iteration_expression<P: Profile>(form: usize) -> String {
    let field = if P::ARGUMENT == ScalarType::Integer {
        "value"
    } else {
        "text"
    };
    let initial = if P::ARGUMENT == ScalarType::Integer {
        "0"
    } else {
        "\"\""
    };
    let projection = |condition: &str, otherwise: &str| {
        format!(
            "field(value: bind(picked: choose(when: {condition}, then: member(value: alias, name: \"right\"), otherwise: member(value: alias, name: \"{otherwise}\")), body: picked), name: \"{field}\")"
        )
    };
    match form {
        0 => {
            let index = if P::ARGUMENT == ScalarType::Integer {
                "cursor"
            } else {
                "len(value: cursor)"
            };
            let selected = projection(&format!("eq(left: {index}, right: 0)"), "right");
            let (bound, next) = if P::ARGUMENT == ScalarType::Integer {
                (selected, "add(left: cursor, right: 1)".into())
            } else {
                (
                    format!("len(value: {selected})"),
                    format!(
                        "concat(left: cursor, right: value_or(left: char_at(left: {selected}, right: {index}), right: \"\"))"
                    ),
                )
            };
            format!(
                "loop(cursor: {initial}, while: lt(left: {index}, right: {bound}), next: {next}, limit: 8)"
            )
        }
        1 | 2 => {
            let condition = if form == 1 {
                "eq(left: piece, right: \"right\")"
            } else {
                "pick_piece(piece: piece)"
            };
            let selected = projection(condition, "left");
            let next = if form == 1 {
                selected
            } else {
                format!(
                    "loop(cursor: state, while: ne(left: cursor, right: {selected}), next: {selected}, limit: 1)"
                )
            };
            format!(
                "fold(state: {initial}, items: strings(a: \"left\", b: \"right\"), item: \"piece\", next: {next}, limit: 2)"
            )
        }
        _ => panic!(),
    }
}

fn iteration_case<P: Profile>(
    kind: &str,
    left: bool,
    early: bool,
    form: usize,
    operand: bool,
) -> ConditionalCase {
    let mut case = conditional_case::<P>(kind, left, early);
    let field = if P::ARGUMENT == ScalarType::Integer {
        "value"
    } else {
        "text"
    };
    let original =
        format!("field(value: member(value: alias, name: \"right\"), name: \"{field}\")");
    let calculation = iteration_expression::<P>(form);
    assert_eq!(case.source.matches(&original).count(), 1);
    case.source = case.source.replace(&original, &calculation);
    if operand {
        case.source = case.source.replace(
            ": selected, seed: seed)",
            &format!(": {calculation}, seed: seed)"),
        );
    }
    if form == 2 {
        case.source
            .push_str("\nfn pick_piece(piece: string) = eq(left: piece, right: \"right\")\n");
    }
    case
}

#[test]
fn captured_group_iterations_join_result_selection_and_successor_operands_for_two_hosts() {
    fn check<P: Profile>() {
        let mut cases = 0;
        for kind in ["seq", "all"] {
            for left in [false, true] {
                for early in [false, true] {
                    for form in 0..3 {
                        for operand in [false, true] {
                            if early && operand {
                                continue;
                            }
                            let case = iteration_case::<P>(kind, left, early, form, operand);
                            assert!(run_conditional::<P>(&case, 10_000).is_ok());
                            cases += 1;
                        }
                    }
                }
            }
        }
        assert_eq!(cases, 36);
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn captured_group_iterations_keep_the_original_meter_at_every_pipeline_cutoff() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for form in 0..3 {
                let case = iteration_case::<P>(kind, true, false, form, true);
                let used = 10_000 - run_conditional::<P>(&case, 10_000).unwrap();
                for budget in 0..used {
                    assert!(
                        run_conditional::<P>(&case, budget).is_err(),
                        "{kind}/{form}/{budget}"
                    );
                }
                assert_eq!(run_conditional::<P>(&case, used), Ok(0));
                assert_eq!(run_conditional::<P>(&case, used + 1), Ok(1));
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn captured_group_iteration_limits_cannot_be_recovered_into_a_successor() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for early in [false, true] {
                for form in 0..3 {
                    for recover in [false, true] {
                        let mut case = iteration_case::<P>(kind, true, early, form, false);
                        let expression = iteration_expression::<P>(form);
                        let limit = match form {
                            0 => "limit: 8",
                            1 => "limit: 2",
                            _ => "limit: 1",
                        };
                        assert!(expression.contains(limit));
                        let mut refused = expression.replace(limit, "limit: 0");
                        if recover {
                            let fallback = if P::ARGUMENT == ScalarType::Integer {
                                "0"
                            } else {
                                "\"fallback\""
                            };
                            refused = format!("recover(value: {refused}, fallback: {fallback})");
                        }
                        case.source = case.source.replace(&expression, &refused);
                        fixture::<P>(|host, scope| {
                            let node = compile(&case.source, &host).unwrap();
                            let plans = plans(&node, &host);
                            let runtime = Runtime {
                                host: &host,
                                plans: &plans,
                            };
                            let mut vm =
                                LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
                            for _ in 0..2 {
                                let EffectSessionPoll::Request(active) = vm.poll(&runtime).unwrap()
                                else {
                                    panic!()
                                };
                                let reply = runtime.collect(active).unwrap();
                                vm.try_accept(&reply.identity.clone(), reply, &runtime)
                                    .unwrap();
                            }
                            let before = vm.fuel_remaining();
                            assert!(vm.poll(&runtime).is_err());
                            assert!(vm.fuel_remaining() < before);
                            let remaining = vm.fuel_remaining();
                            assert_eq!(
                                vm.status(),
                                EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                            );
                            assert!(!vm.lease().is_open());
                            assert!(matches!(
                                vm.poll(&runtime).unwrap(),
                                EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                            ));
                            assert_eq!(vm.fuel_remaining(), remaining);
                            assert_eq!(*host.invoked.borrow(), case.inputs[..3]);
                        });
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn captured_group_iterations_reject_cold_exports_effects_and_escaped_locals() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for form in 0..3 {
                let case = iteration_case::<P>(kind, true, false, form, false);
                let expression = iteration_expression::<P>(form);
                let field = if P::ARGUMENT == ScalarType::Integer {
                    "value"
                } else {
                    "text"
                };
                let initial = if P::ARGUMENT == ScalarType::Integer {
                    "0"
                } else {
                    "\"\""
                };
                let invalid = format!(
                    "field(value: choose(when: true, then: member(value: alias, name: \"right\"), otherwise: member(value: alias, name: \"missing\")), name: \"{field}\")"
                );
                let effect = if P::ARGUMENT == ScalarType::Integer {
                    "step(n: 1)"
                } else {
                    "step(text: \"unsafe\")"
                };
                for replacement in [
                    format!("loop(cursor: {initial}, while: false, next: {invalid}, limit: 0)"),
                    format!(
                        "fold(state: {initial}, items: strings(), item: \"piece\", next: {invalid}, limit: 0)"
                    ),
                    format!("loop(cursor: {initial}, while: false, next: {effect}, limit: 0)"),
                    "cursor".into(),
                    "piece".into(),
                ] {
                    fixture::<P>(|host, _scope| {
                        let source = case.source.replace(&expression, &replacement);
                        assert_ne!(source, case.source);
                        assert!(compile(&source, &host).is_err());
                        assert!(host.invoked.borrow().is_empty());
                        assert_eq!(host.serial.get(), 0);
                    });
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn unselected_group_helpers_are_typed_but_never_evaluated_or_dispatched() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            let mut case = conditional_case::<P>(kind, true, false);
            assert_eq!(case.source.matches(&case.cold_call).count(), 1);
            fixture::<P>(|host, _scope| {
                for replacement in [&case.invalid_call, "foreign.unknown()"] {
                    let invalid = case.source.replace(&case.cold_call, replacement);
                    assert!(compile(&invalid, &host).is_err());
                    assert!(host.invoked.borrow().is_empty());
                    assert_eq!(host.serial.get(), 0);
                }
                // Even an unselected alternative must retain the exact group mode/export.
                let other = if kind == "seq" { "all" } else { "seq" };
                let invalid = case.source.replace(
                    &format!("otherwise: {kind}("),
                    &format!("otherwise: {other}("),
                );
                assert_ne!(invalid, case.source);
                assert!(compile(&invalid, &host).is_err());
            });
            let ordinary = run_conditional::<P>(&case, 10_000).unwrap();
            case.source = case.source.replace(&case.cold_call, &case.cold_fault_call);
            // Static typing accepts this expression; evaluating it would divide by zero.
            assert_eq!(run_conditional::<P>(&case, 10_000), Ok(ordinary));
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn selected_group_reentry_cannot_bypass_revocation_even_when_returning_early() {
    fn check<P: Profile>() {
        for kind in ["seq", "all"] {
            for early in [false, true] {
                for revoke in 0..4 {
                    for case in std::iter::once(conditional_case::<P>(kind, false, early))
                        .chain((0..4).map(|form| {
                            computed_projection_case::<P>(kind, false, early, form, true)
                        }))
                        .chain(
                            (0..3).map(|form| iteration_case::<P>(kind, false, early, form, true)),
                        )
                    {
                        fixture::<P>(|host, scope| {
                            let node = compile(&case.source, &host).unwrap();
                            let plans = plans(&node, &host);
                            let runtime = Runtime {
                                host: &host,
                                plans: &plans,
                            };
                            let mut vm =
                                LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
                            for _ in 0..2 {
                                let EffectSessionPoll::Request(active) = vm.poll(&runtime).unwrap()
                                else {
                                    panic!()
                                };
                                let reply = runtime.collect(active).unwrap();
                                vm.try_accept(&reply.identity.clone(), reply, &runtime)
                                    .unwrap();
                            }
                            let before = vm.fuel_remaining();
                            match revoke {
                                0 => host.granted.set(false),
                                1 => host.revision.set(2),
                                2 => host.version.set(32),
                                _ => {
                                    assert!(vm.cancel());
                                }
                            }
                            let end = if revoke == 3 {
                                assert_eq!(vm.fuel_remaining(), before);
                                EffectSessionEnd::Cancelled
                            } else {
                                assert!(vm.poll(&runtime).is_err());
                                EffectSessionEnd::Failed
                            };
                            assert_eq!(vm.status(), EffectSessionStatus::Terminal(end));
                            let fuel = vm.fuel_remaining();
                            assert!(fuel <= before);
                            assert!(
                                matches!(vm.poll(&runtime).unwrap(), EffectSessionPoll::Terminal(actual) if actual == end)
                            );
                            assert_eq!(vm.fuel_remaining(), fuel);
                            assert!(!vm.lease().is_open());
                            assert_eq!(*host.invoked.borrow(), case.inputs[..3]);
                        });
                    }
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

fn cold<P: MixedProfile>() {
    fixture::<P>(|host, _scope| {
        let original = P::program("seq", "all");
        let mut unknown = original.clone();
        let index = unknown.rfind("right: step(").unwrap();
        unknown.replace_range(
            index..index + "right: step(".len(),
            "right: foreign.missing(",
        );
        assert!(compile(&unknown, &host).is_err());
        host.version.set(32);
        assert!(compile(&original, &host).is_err());
        host.version.set(31);
        host.granted.set(false);
        assert!(compile(&original, &host).is_err());
        assert_eq!(host.serial.get(), 0);
        assert!(host.invoked.borrow().is_empty());
    });
}
#[test]
fn mixed_invalid_late_group_and_cold_policy_are_rejected_before_the_initial_effect() {
    cold::<Counter>();
    cold::<Panel>();
}
