use std::{
    borrow::Borrow,
    cell::{Cell, RefCell},
    marker::PhantomData,
};

use call_evaluation::{CallEvaluationLimits, PreparedCall, evaluate_call_arguments_in_scope};
use catalog_program::{CatalogProgramLimits, compile_catalog_program};
use catalog_source::{CatalogSourceEnvironment, CatalogSourceLimits};
use control_source::ControlSourceLimits;
use effect_evaluation::{EffectEvaluationEnvironment, EffectEvaluationLimits};
use effect_reentry::{EffectReentryEnvironment, RestoredEffectBindings};
use effect_session::{
    CorrelatedEffectRequest, EffectCorrelation, EffectSessionEnd, EffectSessionEnvironment,
    EffectSessionPoll, EffectSessionStatus,
};
use effect_stack::EffectStackLimits;
use flow_typing::CallFlowEnvironment;
use ir::Computation;
use leselang_vm::native::{LocalVm, core::*, hir::*, syntax::parse};
use pure_evaluation::{
    PureEvaluationEnvironment, PureEvaluationLimits, PureValue, scalar_copy_cost,
};
use pure_typing::{PureType, PureTypeEnvironment};
use source_call::{SourceCallHost, SourceCallLimits};

#[derive(Debug, PartialEq)]
struct Refusal;

// This is fixture adapter policy, not a language trait or an alternate evaluator.
trait Profile: Default {
    type Value: Clone;
    const OPERATION: &'static str;
    const PARAMETER: &'static str;
    const ARGUMENT: ScalarType;
    const PROGRAM: &'static str;
    fn result_type() -> PureType<()>;
    fn field_type(name: &str) -> Option<ScalarType>;
    fn field(value: &Self::Value, name: &str) -> Result<ScalarValue, Refusal>;
    fn matches(value: &Self::Value) -> bool;
    fn validate(value: &Self::Value) -> Result<(), Refusal>;
    fn invoke(&self, input: ScalarValue) -> Self::Value;
    fn bind(value: Self::Value) -> PureValue<Self::Value>;
    fn invalid_value() -> Self::Value;
    fn expected() -> ScalarValue;
    fn arguments() -> Vec<ScalarValue>;
}

#[derive(Default)]
struct Counter(Cell<u64>);
impl Profile for Counter {
    type Value = ScalarValue;
    const OPERATION: &'static str = "counter.add";
    const PARAMETER: &'static str = "amount";
    const ARGUMENT: ScalarType = ScalarType::Integer;
    const PROGRAM: &'static str = r#"
fn count(n: integer) = bind(answer: counter.add(amount: n), body: add(left: answer, right: 1))
fn main() = bind(step: loop(i: 0, while: lt(left: i, right: 3), next: add(left: i, right: 1), limit: 3),
 body: bind(seed: fold(total: step, items: strings(a: "a", b: "b"), item: "word", next: add(left: total, right: 1), limit: 2),
 body: bind(first: count(n: seed),
 body: bind(second: count(n: recover(value: div(left: first, right: 0), fallback: add(left: first, right: 1))),
 body: add(left: first, right: second)))))
"#;
    fn result_type() -> PureType<()> {
        PureType::Scalar(ScalarType::Integer)
    }
    fn field_type(_: &str) -> Option<ScalarType> {
        None
    }
    fn field(_: &ScalarValue, _: &str) -> Result<ScalarValue, Refusal> {
        Err(Refusal)
    }
    fn matches(value: &ScalarValue) -> bool {
        value.scalar_type() == ScalarType::Integer
    }
    fn validate(value: &ScalarValue) -> Result<(), Refusal> {
        if matches!(value, ScalarValue::Integer(n) if *n <= 100) {
            Ok(())
        } else {
            Err(Refusal)
        }
    }
    fn invoke(&self, input: ScalarValue) -> ScalarValue {
        let ScalarValue::Integer(amount) = input else {
            panic!("typed counter input")
        };
        self.0.set(self.0.get() + amount);
        ScalarValue::Integer(self.0.get())
    }
    fn bind(value: ScalarValue) -> PureValue<ScalarValue> {
        PureValue::Scalar(value)
    }
    fn invalid_value() -> ScalarValue {
        ScalarValue::Integer(101)
    }
    fn expected() -> ScalarValue {
        ScalarValue::Integer(19)
    }
    fn arguments() -> Vec<ScalarValue> {
        vec![ScalarValue::Integer(5), ScalarValue::Integer(7)]
    }
}

#[derive(Clone)]
struct WidgetAck {
    text: String,
    visible: bool,
}
#[derive(Default)]
struct Panel(RefCell<String>);
impl Profile for Panel {
    type Value = WidgetAck;
    const OPERATION: &'static str = "panel.set_text";
    const PARAMETER: &'static str = "text";
    const ARGUMENT: ScalarType = ScalarType::String;
    const PROGRAM: &'static str = r#"
fn render(text: string) = bind(ack: panel.set_text(text: text),
 body: choose(when: field(value: ack, name: "visible"), then: field(value: ack, name: "text"), otherwise: "hidden"))
fn main() = bind(word: "ready", body: bind(prefix: fold(text: "", items: strings(a: word, b: "."), item: "part", next: concat(left: text, right: part), limit: 2),
 body: bind(suffix: loop(text: "", while: lt(left: len(value: text), right: 2), next: concat(left: text, right: "!"), limit: 2),
 body: bind(first: render(text: prefix),
 body: bind(second: render(text: concat(left: first, right: suffix)),
 body: concat(left: first, right: concat(left: "/", right: second)))))))
"#;
    fn result_type() -> PureType<()> {
        PureType::Result(())
    }
    fn field_type(name: &str) -> Option<ScalarType> {
        match name {
            "text" => Some(ScalarType::String),
            "visible" => Some(ScalarType::Boolean),
            _ => None,
        }
    }
    fn field(value: &WidgetAck, name: &str) -> Result<ScalarValue, Refusal> {
        match name {
            "text" => Ok(ScalarValue::String(value.text.clone())),
            "visible" => Ok(ScalarValue::Boolean(value.visible)),
            _ => Err(Refusal),
        }
    }
    fn matches(_: &WidgetAck) -> bool {
        true
    }
    fn validate(value: &WidgetAck) -> Result<(), Refusal> {
        if value.text.len() <= 64 {
            Ok(())
        } else {
            Err(Refusal)
        }
    }
    fn invoke(&self, input: ScalarValue) -> WidgetAck {
        let ScalarValue::String(text) = input else {
            panic!("typed panel input")
        };
        self.0.replace(text.clone());
        WidgetAck {
            text,
            visible: true,
        }
    }
    fn bind(value: WidgetAck) -> PureValue<WidgetAck> {
        PureValue::Result(value)
    }
    fn invalid_value() -> WidgetAck {
        WidgetAck {
            text: "x".repeat(65),
            visible: true,
        }
    }
    fn expected() -> ScalarValue {
        ScalarValue::String("ready./ready.!!".into())
    }
    fn arguments() -> Vec<ScalarValue> {
        vec![
            ScalarValue::String("ready.".into()),
            ScalarValue::String("ready.!!".into()),
        ]
    }
}

struct Domain<P>(PhantomData<P>);
impl<P: Profile> HostResultDomain<P::Value> for Domain<P> {
    type Error = Refusal;
    fn matches_type(&self, value: &P::Value) -> bool {
        P::matches(value)
    }
    fn validate_value(&self, value: &P::Value) -> Result<(), Refusal> {
        P::validate(value)
    }
}
type Node = Computation<String, String, (), ()>;
type Catalog<'s, P> = OperationCatalog<'s, String, &'s str, ScalarTypeSet, Domain<P>, u8>;
type Request<'s, P> = PreparedCall<'s, String, ScalarTypeSet, Domain<P>, u8>;
struct Reply<Value> {
    value: Value,
    buffer: Box<u8>,
}
impl<Value> Borrow<Value> for Reply<Value> {
    fn borrow(&self) -> &Value {
        &self.value
    }
}
#[derive(Clone)]
struct Identity {
    owner: LocalExecutionLease,
    serial: u64,
    revision: u64,
}
impl PartialEq for Identity {
    fn eq(&self, other: &Self) -> bool {
        self.owner.same_scope(&other.owner)
            && self.serial == other.serial
            && self.revision == other.revision
    }
}
struct Dispatch<'s, P> {
    identity: Identity,
    request: Request<'s, P>,
}
struct Host<'h, 's, P> {
    catalog: &'h Catalog<'s, P>,
    profile: P,
    lease: LocalExecutionLease,
    version: Cell<u32>,
    revision: Cell<u64>,
    granted: Cell<bool>,
    serial: Cell<u64>,
    invoked: RefCell<Vec<ScalarValue>>,
}
impl<'s, P: Profile> Host<'_, 's, P> {
    fn source(&self) -> SourceCallHost<'_, 's, String, ScalarTypeSet, Domain<P>, u8> {
        SourceCallHost {
            catalog: self.catalog,
            version: self.version.get(),
            granted: if self.granted.get() { &[7] } else { &[] },
        }
    }
    fn dispatch(&self, dispatch: Dispatch<'_, P>) -> Result<Reply<P::Value>, Refusal> {
        self.authorize(&dispatch.identity)?;
        let source = self.source();
        let schema = source
            .catalog
            .authorize(
                &dispatch.request.schema().key,
                source.version,
                source.granted,
            )
            .map_err(|_| Refusal)?;
        if !std::ptr::eq(schema, dispatch.request.schema()) {
            return Err(Refusal);
        }
        let (_, mut args) = dispatch.request.into_parts();
        let value = args.pop().ok_or(Refusal)?.value;
        self.invoked.borrow_mut().push(value.clone());
        Ok(Reply {
            value: self.profile.invoke(value),
            buffer: Box::new(23),
        })
    }
}
impl<P: Profile> PureTypeEnvironment<String, String> for Host<'_, '_, P> {
    type Result = ();
    fn field_type(&self, _: &(), field: &String) -> Option<ScalarType> {
        P::field_type(field)
    }
    fn member_result(&self, _: &(), _: &str, _: &String) -> Option<()> {
        None
    }
}
impl<'s, P: Profile> CallFlowEnvironment<'s, String, String, Domain<P>> for Host<'_, 's, P> {
    fn call_result_type(&self, _: &String, _: &'s Domain<P>) -> Option<PureType<()>> {
        Some(P::result_type())
    }
}
impl<'source, 's, P: Profile> CatalogSourceEnvironment<'source, 's, String, String, Domain<P>>
    for Host<'_, 's, P>
{
    type Error = Refusal;
    fn source_operation(&self, original: &String) -> Result<String, Refusal> {
        Ok(original.clone())
    }
    fn source_field(
        &self,
        _: &(),
        name: &'source str,
    ) -> Result<Option<(String, ScalarType)>, Refusal> {
        Ok(P::field_type(name).map(|ty| (name.into(), ty)))
    }
    fn source_member(
        &self,
        _: &(),
        _: &'source str,
        _: &'source str,
    ) -> Result<Option<(String, ())>, Refusal> {
        Ok(None)
    }
}
impl<P: Profile> PureEvaluationEnvironment<String, String> for Host<'_, '_, P> {
    type Result = P::Value;
    type Error = Refusal;
    fn field(&self, value: &P::Value, field: &String) -> Result<ScalarValue, Refusal> {
        P::field(value, field)
    }
    fn member(&self, _: &P::Value, _: &str, _: &String) -> Result<P::Value, Refusal> {
        Err(Refusal)
    }
}
const PURE: PureEvaluationLimits = PureEvaluationLimits {
    max_nodes: 1024,
    max_depth: 64,
    max_bindings: 32,
};
const EFFECTS: EffectEvaluationLimits = EffectEvaluationLimits {
    pure: PURE,
    max_arguments: 8,
    max_branches: group_exports::MAX_GROUP_EXPORT_MEMBERS,
};
const STACK: EffectStackLimits = EffectStackLimits {
    effects: EFFECTS,
    max_frames: 16,
};
const PROGRAM: CatalogProgramLimits = CatalogProgramLimits {
    expression: CatalogSourceLimits {
        control: ControlSourceLimits {
            source: SourceCallLimits {
                max_source_nodes: 1024,
                max_source_depth: 64,
                max_lowered_nodes: 1024,
                max_lowered_depth: 64,
                max_arguments: 8,
            },
            max_bindings: 32,
        },
        max_calls: 16,
    },
    max_functions: leselang_vm::native::syntax::MAX_FUNCTIONS,
    max_parameters: leselang_vm::native::syntax::MAX_FUNCTION_PARAMETERS,
    max_compilation_nodes: 8192,
    max_expansion_depth: 32,
};
impl<'ir, 's, P: Profile> EffectEvaluationEnvironment<'ir, String, String, (), ()>
    for Host<'_, 's, P>
{
    type Request = Request<'s, P>;
    type Capture = RestoredEffectBindings<'ir, P::Value>;
    fn preflight_effect(&self, node: &'ir Node) -> Result<(), Refusal> {
        let Node::Call {
            operation,
            arguments,
        } = node
        else {
            return Err(Refusal);
        };
        let source = self.source();
        let schema = source
            .catalog
            .authorize(operation, source.version, source.granted)
            .map_err(|_| Refusal)?;
        schema
            .bind_arguments(
                &arguments
                    .iter()
                    .map(|a| a.name.as_str())
                    .collect::<Vec<_>>(),
            )
            .map_err(|_| Refusal)?;
        Ok(())
    }
    fn prepare_effect(
        &self,
        node: &'ir Node,
        scope: &mut ScopeFrame<'_, 'ir, PureValue<P::Value>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Request, CalculationFailure<Refusal>> {
        let Node::Call {
            operation,
            arguments,
        } = node
        else {
            return Err(Refusal.into());
        };
        let source = self.source();
        let schema = source
            .catalog
            .authorize(operation, source.version, source.granted)
            .map_err(|_| Refusal)?;
        evaluate_call_arguments_in_scope(
            arguments,
            schema,
            scope,
            self,
            fuel,
            CallEvaluationLimits {
                pure: PURE,
                max_arguments: 8,
            },
        )
        .map_err(|_| Refusal.into())
    }
    fn capture(
        &self,
        _: &'ir str,
        _: &'ir Node,
        scope: &ScopeFrame<'_, 'ir, PureValue<P::Value>>,
        fuel: &mut Fuel,
    ) -> Result<Self::Capture, Refusal> {
        let mut saved = Vec::new();
        for (name, value) in scope.bindings() {
            let extra = match value {
                PureValue::Scalar(value) => scalar_copy_cost(value),
                _ => 0,
            };
            fuel.charge(1 + extra).map_err(|_| Refusal)?;
            saved.push((*name, value.clone()));
        }
        Ok(saved)
    }
}
impl<P: Profile> ReplyAuthority<Identity> for Host<'_, '_, P> {
    type Error = Refusal;
    fn authorize(&self, identity: &Identity) -> Result<(), Refusal> {
        if !identity.owner.same_scope(&self.lease)
            || !self.lease.is_open()
            || identity.revision != self.revision.get()
            || identity.serial == 0
            || identity.serial > self.serial.get()
            || !self.granted.get()
            || self.version.get() != self.catalog.version()
        {
            Err(Refusal)
        } else {
            Ok(())
        }
    }
}
impl<'ir, 's, P: Profile>
    EffectReentryEnvironment<'ir, String, String, (), (), Identity, Domain<P>, Reply<P::Value>>
    for Host<'_, 's, P>
{
    fn restore_capture(
        &self,
        identity: &Identity,
        _: &Domain<P>,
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
        domain: &Domain<P>,
        reply: Reply<P::Value>,
        _: &mut Fuel,
    ) -> Result<PureValue<P::Value>, CalculationFailure<Refusal>> {
        self.authorize(identity)?;
        domain.validate_value(&reply.value)?;
        Ok(P::bind(reply.value))
    }
}
impl<'ir, 's, P: Profile> EffectSessionEnvironment<'ir, 's, String, String, (), ()>
    for Host<'_, 's, P>
{
    type Identity = Identity;
    type Declaration = Domain<P>;
    type Reply = Reply<P::Value>;
    type Dispatch = Dispatch<'s, P>;
    fn correlate_request(
        &self,
        request: Self::Request,
        _: &mut Fuel,
    ) -> EffectCorrelation<'s, Identity, Domain<P>, Self::Dispatch, Refusal> {
        self.serial
            .set(self.serial.get().checked_add(1).ok_or(Refusal)?);
        let identity = Identity {
            owner: self.lease.clone(),
            serial: self.serial.get(),
            revision: self.revision.get(),
        };
        self.authorize(&identity)?;
        Ok(CorrelatedEffectRequest {
            identity: identity.clone(),
            declaration: &request.schema().result,
            dispatch: Dispatch { identity, request },
        })
    }
}
fn compile<P: Profile>(source: &str, host: &Host<'_, '_, P>) -> Result<Node, String> {
    let tree = parse(source);
    if !tree.diagnostics.is_empty() {
        return Err(format!("syntax: {:?}", tree.diagnostics));
    }
    let functions: Vec<_> = tree.function.iter().chain(&tree.helpers).collect();
    compile_catalog_program(&functions, "main", PROGRAM, &host.source(), host)
        .map(|(node, _)| node)
        .map_err(|error| error.to_string())
}
fn fixture<P: Profile>(test: impl FnOnce(Host<'_, '_, P>, LocalExecutionScope)) {
    let parameters = [NamedParameter::required(
        P::PARAMETER,
        ScalarTypeSet::only(P::ARGUMENT),
    )];
    let schemas = [OperationSchema {
        key: P::OPERATION.into(),
        parameters: &parameters,
        result: Domain::<P>(PhantomData),
        required_capability: 7,
    }];
    let catalog = OperationCatalog::new(
        31,
        &schemas,
        OperationCatalogLimits {
            max_operations: 1,
            max_parameters_per_operation: 1,
        },
    )
    .unwrap();
    let scope = LocalExecutionScope::new();
    let host = Host {
        catalog: &catalog,
        profile: P::default(),
        lease: scope.lease(),
        version: Cell::new(31),
        revision: Cell::new(1),
        granted: Cell::new(true),
        serial: Cell::new(0),
        invoked: RefCell::new(Vec::new()),
    };
    test(host, scope);
}

fn complete<P: Profile>(budget: u64) -> Result<u64, ()> {
    let outcome = Cell::new(Err(()));
    fixture::<P>(|host, scope| {
        let node = compile(P::PROGRAM, &host).unwrap();
        assert!(host.invoked.borrow().is_empty());
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(budget), STACK);
        for index in 0..2 {
            let Ok(EffectSessionPoll::Request(dispatch)) = vm.poll(&host) else {
                assert_eq!(
                    vm.status(),
                    EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                );
                assert!(!vm.lease().is_open());
                let remaining = vm.fuel_remaining();
                assert!(matches!(
                    vm.poll(&host).unwrap(),
                    EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                ));
                assert_eq!(vm.fuel_remaining(), remaining);
                assert_eq!(host.invoked.borrow().len(), index);
                return;
            };
            let remaining = vm.fuel_remaining();
            assert!(matches!(
                vm.poll(&host).unwrap(),
                EffectSessionPoll::Awaiting
            ));
            assert_eq!(vm.fuel_remaining(), remaining);
            let identity = dispatch.identity.clone();
            let reply = host.dispatch(dispatch).unwrap();
            assert_eq!(*host.invoked.borrow(), P::arguments()[..=index]);
            vm.try_accept(&identity, reply, &host).unwrap();
            assert_eq!(vm.fuel_remaining(), remaining);
        }
        match vm.poll(&host) {
            Ok(EffectSessionPoll::Value(PureValue::Scalar(value))) => {
                assert_eq!(value, P::expected());
                outcome.set(Ok(vm.fuel_remaining()));
                assert!(matches!(
                    vm.poll(&host).unwrap(),
                    EffectSessionPoll::Terminal(EffectSessionEnd::Completed)
                ));
            }
            Err(_) => {
                assert_eq!(
                    vm.status(),
                    EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                );
                let remaining = vm.fuel_remaining();
                assert!(matches!(
                    vm.poll(&host).unwrap(),
                    EffectSessionPoll::Terminal(EffectSessionEnd::Failed)
                ));
                assert_eq!(vm.fuel_remaining(), remaining);
            }
            _ => panic!("unexpected pipeline result"),
        }
        assert_eq!(*host.invoked.borrow(), P::arguments());
        assert!(!vm.lease().is_open());
    });
    outcome.get()
}

#[test]
fn both_hosts_run_continuous_control_helpers_and_two_replies_through_native_vm() {
    assert!(complete::<Counter>(10_000).is_ok());
    assert!(complete::<Panel>(10_000).is_ok());
}

type PipelineVm<'ir, 's, P> = leselang_vm::native::Vm<
    'ir,
    's,
    Node,
    <P as Profile>::Value,
    RestoredEffectBindings<'ir, <P as Profile>::Value>,
    Identity,
    Domain<P>,
    Reply<<P as Profile>::Value>,
>;

// The host retains its scope; this moves real VM state, not a fabricated saved
// frame or an external-effect durability claim. LocalVm cannot escape its owner.
fn transfer_pending<'ir, 's, P: Profile>(
    vm: PipelineVm<'ir, 's, P>,
    host: &Host<'_, 's, P>,
) -> PipelineVm<'ir, 's, P> {
    let remaining = vm.fuel_remaining();
    let serial = host.serial.get();
    let invocations = host.invoked.borrow().len();
    let saved = vm.try_into_pending_binding().unwrap();
    assert_eq!(format!("{saved:?}"), "PendingStackedBinding");
    assert_eq!(saved.fuel.remaining(), remaining);
    assert_eq!(saved.limits, STACK);
    let declaration = saved.declaration;
    let frames: Vec<_> = saved
        .continuation
        .into_frames()
        .into_iter()
        .map(|frame| {
            let (name, body, capture) = frame.into_parts();
            effect_stack::SavedEffectReturnFrame {
                name,
                body,
                capture,
            }
        })
        .collect();
    let originals: Vec<_> = frames
        .iter()
        .map(|frame| {
            (
                frame.name.as_ptr(),
                frame.body as *const Node,
                frame.capture.as_ptr(),
            )
        })
        .collect();
    let mut restored = PipelineVm::restore_pending(
        saved.identity,
        declaration,
        frames,
        saved.fuel,
        saved.limits,
        |identity, domain, frames, fuel| {
            host.authorize(identity)?;
            assert_eq!(identity.serial, serial);
            assert!(std::ptr::eq(domain, declaration));
            assert_eq!(fuel.remaining(), remaining);
            assert_eq!(frames.len(), originals.len());
            for (frame, original) in frames.iter().zip(&originals) {
                assert_eq!(
                    (
                        frame.name.as_ptr(),
                        frame.body as *const Node,
                        frame.capture.as_ptr()
                    ),
                    *original
                );
            }
            Ok::<_, Refusal>(())
        },
    )
    .unwrap();
    assert_eq!(host.serial.get(), serial);
    assert_eq!(host.invoked.borrow().len(), invocations);
    assert!(matches!(
        restored.poll(host).unwrap(),
        EffectSessionPoll::Awaiting
    ));
    assert_eq!(restored.fuel_remaining(), remaining);
    restored
}

#[derive(Debug, PartialEq)]
struct TransferOutcome {
    value: Option<ScalarValue>,
    remaining: u64,
    invocations: Vec<ScalarValue>,
    requests: u64,
}

fn transferred_pipeline<P: Profile>(budget: u64, mask: u8) -> TransferOutcome {
    let mut output = None;
    fixture::<P>(|host, _scope| {
        let node = compile(P::PROGRAM, &host).unwrap();
        let mut vm = PipelineVm::new(&node, Vec::new(), Fuel::new(budget), STACK);
        vm = vm.try_into_pending_binding().unwrap_err();
        let mut previous = None;
        let mut value = None;
        for index in 0..=2 {
            match vm.poll(&host) {
                Ok(EffectSessionPoll::Request(dispatch)) => {
                    assert!(index < 2);
                    if mask & (1 << index) != 0 {
                        vm = transfer_pending(vm, &host);
                    }
                    let remaining = vm.fuel_remaining();
                    if let Some(old) = &previous {
                        let input = Reply {
                            value: P::invalid_value(),
                            buffer: Box::new(91),
                        };
                        let address = &*input.buffer as *const u8;
                        let refused = vm.try_accept(old, input, &host).unwrap_err();
                        assert!(matches!(
                            refused.error,
                            effect_session::EffectSessionReplyError::Reply(
                                ReplyAcceptanceError::IdentityMismatch
                            )
                        ));
                        assert_eq!(&*refused.reply.buffer as *const u8, address);
                    }
                    let identity = dispatch.identity.clone();
                    vm.try_accept(&identity, host.dispatch(dispatch).unwrap(), &host)
                        .unwrap();
                    // An accepted receipt must never escape as an awaiting frame.
                    vm = vm.try_into_pending_binding().unwrap_err();
                    assert_eq!(vm.status(), EffectSessionStatus::Ready);
                    assert_eq!(vm.fuel_remaining(), remaining);
                    previous = Some(identity);
                }
                Ok(EffectSessionPoll::Value(PureValue::Scalar(result))) => {
                    assert_eq!(result, P::expected());
                    value = Some(result);
                    break;
                }
                Err(_) => {
                    assert_eq!(
                        vm.status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                    break;
                }
                _ => panic!("unexpected native pipeline state"),
            }
        }
        let terminal = if value.is_some() {
            EffectSessionEnd::Completed
        } else {
            EffectSessionEnd::Failed
        };
        vm = vm.try_into_pending_binding().unwrap_err();
        assert_eq!(vm.status(), EffectSessionStatus::Terminal(terminal));
        assert!(
            matches!(vm.poll(&host).unwrap(), EffectSessionPoll::Terminal(end) if end == terminal)
        );
        output = Some(TransferOutcome {
            value,
            remaining: vm.fuel_remaining(),
            invocations: host.invoked.borrow().clone(),
            requests: host.serial.get(),
        });
    });
    output.unwrap()
}

#[test]
fn both_hosts_move_actual_pending_vm_frames_and_recover_without_budget_reset_or_replay() {
    fn check<P: Profile>() {
        let baseline = transferred_pipeline::<P>(10_000, 0);
        assert!(baseline.value.is_some());
        assert_eq!(baseline.invocations, P::arguments());
        let used = 10_000 - baseline.remaining;
        for budget in 0..=used + 1 {
            let original = transferred_pipeline::<P>(budget, 0);
            for mask in 1..=3 {
                assert_eq!(
                    transferred_pipeline::<P>(budget, mask),
                    original,
                    "budget={budget} mask={mask}"
                );
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn both_hosts_recheck_policy_and_keep_cancelled_transferred_sessions_terminal() {
    fn check<P: Profile>() {
        for phase in 0..3 {
            fixture::<P>(|host, scope| {
                let node = compile(P::PROGRAM, &host).unwrap();
                let mut vm = PipelineVm::new(&node, Vec::new(), Fuel::new(10_000), STACK);
                let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
                    panic!()
                };
                vm = transfer_pending(vm, &host);
                let identity = dispatch.identity.clone();
                if phase == 0 {
                    host.granted.set(false);
                    assert!(host.dispatch(dispatch).is_err());
                    assert!(host.invoked.borrow().is_empty());
                } else {
                    let reply = host.dispatch(dispatch).unwrap();
                    if phase == 1 {
                        host.revision.set(2);
                        assert!(vm.try_accept(&identity, reply, &host).is_err());
                        assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                    } else {
                        vm.try_accept(&identity, reply, &host).unwrap();
                        host.version.set(32);
                        assert!(vm.poll(&host).is_err());
                        assert_eq!(
                            vm.status(),
                            EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                        );
                    }
                    assert_eq!(host.invoked.borrow().len(), 1);
                }
                let end = if phase == 2 {
                    EffectSessionEnd::Failed
                } else {
                    EffectSessionEnd::Cancelled
                };
                scope.close();
                vm.cancel();
                let remaining = vm.fuel_remaining();
                vm = vm.try_into_pending_binding().unwrap_err();
                assert_eq!(vm.status(), EffectSessionStatus::Terminal(end));
                assert!(
                    matches!(vm.poll(&host).unwrap(), EffectSessionPoll::Terminal(reason) if reason == end)
                );
                assert_eq!(vm.fuel_remaining(), remaining);
            });
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn pipeline_matrix_covers_atomic_control_nodes_without_claiming_group_or_opaque_host_coverage() {
    fn covered<P: Profile>() -> std::collections::BTreeSet<&'static str> {
        let mut covered = std::collections::BTreeSet::new();
        fixture::<P>(|host, _scope| {
            let root = compile(P::PROGRAM, &host).unwrap();
            let mut pending = vec![&root];
            while let Some(node) = pending.pop() {
                covered.insert(match node {
                    Node::Literal { .. } => "literal",
                    Node::Strings { .. } => "strings",
                    Node::Local { .. } => "local",
                    Node::Field { .. } => "field",
                    Node::Binary { .. } => "binary",
                    Node::Unary { .. } => "unary",
                    Node::Bind { .. } => "bind",
                    Node::Loop { .. } => "loop",
                    Node::Fold { .. } => "fold",
                    Node::Choose { .. } => "choose",
                    Node::Recover { .. } => "recover",
                    Node::Call { .. } => "call",
                    Node::Group { .. } | Node::Member { .. } | Node::Host { .. } => {
                        panic!("new pipeline surface requires its own acceptance cases")
                    }
                });
                pending.extend(node.children());
            }
        });
        covered
    }
    let mut nodes = covered::<Counter>();
    nodes.extend(covered::<Panel>());
    assert_eq!(
        nodes,
        [
            "literal", "strings", "local", "field", "binary", "unary", "bind", "loop", "fold",
            "choose", "recover", "call"
        ]
        .into_iter()
        .collect()
    );
}

mod final_pipeline;

fn rejected_reply<P: Profile>() {
    fixture::<P>(|host, scope| {
        let node = compile(P::PROGRAM, &host).unwrap();
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
        let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
            panic!()
        };
        let identity = dispatch.identity.clone();
        let good = host.dispatch(dispatch).unwrap();
        let bad = Reply {
            value: P::invalid_value(),
            buffer: Box::new(99),
        };
        let address = &*bad.buffer as *const u8;
        let remaining = vm.fuel_remaining();
        let rejected = vm.try_accept(&identity, bad, &host).unwrap_err();
        let bad = rejected.reply;
        assert_eq!(&*bad.buffer as *const u8, address);
        assert_eq!(vm.fuel_remaining(), remaining);
        assert!(matches!(
            vm.poll(&host).unwrap(),
            EffectSessionPoll::Awaiting
        ));
        assert_eq!(host.invoked.borrow().len(), 1);
        vm.try_accept(&identity, good, &host).unwrap();
        let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
            panic!()
        };
        assert_eq!(dispatch.identity.serial, 2);
        assert_eq!(host.invoked.borrow().len(), 1);
        vm.cancel();
        assert!(host.dispatch(dispatch).is_err());
    });
}
#[test]
fn both_hosts_reject_invalid_owned_receipts_without_replay_or_losing_pending_work() {
    rejected_reply::<Counter>();
    rejected_reply::<Panel>();
}

fn revocation<P: Profile>() {
    for phase in 0..3 {
        fixture::<P>(|host, scope| {
            let node = compile(P::PROGRAM, &host).unwrap();
            let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
            let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
                panic!()
            };
            if phase == 0 {
                host.granted.set(false);
                assert!(host.dispatch(dispatch).is_err());
                assert!(host.invoked.borrow().is_empty());
                vm.cancel();
            } else {
                let identity = dispatch.identity.clone();
                let reply = host.dispatch(dispatch).unwrap();
                if phase == 1 {
                    host.revision.set(2);
                    assert!(vm.try_accept(&identity, reply, &host).is_err());
                    assert!(matches!(
                        vm.poll(&host).unwrap(),
                        EffectSessionPoll::Awaiting
                    ));
                    vm.cancel();
                } else {
                    vm.try_accept(&identity, reply, &host).unwrap();
                    host.version.set(32);
                    assert!(vm.poll(&host).is_err());
                    assert_eq!(
                        vm.status(),
                        EffectSessionStatus::Terminal(EffectSessionEnd::Failed)
                    );
                }
                assert_eq!(host.invoked.borrow().len(), 1);
            }
            assert!(!vm.lease().is_open());
        });
    }
}
#[test]
fn both_hosts_recheck_authority_at_dispatch_acceptance_and_captured_reentry() {
    revocation::<Counter>();
    revocation::<Panel>();
}

fn cancellation<P: Profile>() {
    for phase in 0..4 {
        fixture::<P>(|host, scope| {
            let node = compile(P::PROGRAM, &host).unwrap();
            let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
            let mut escaped = None;
            if phase > 0 {
                let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
                    panic!()
                };
                if phase == 1 {
                    escaped = Some(dispatch);
                } else {
                    let identity = dispatch.identity.clone();
                    let reply = host.dispatch(dispatch).unwrap();
                    vm.try_accept(&identity, reply, &host).unwrap();
                    if phase == 3 {
                        let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
                            panic!()
                        };
                        escaped = Some(dispatch);
                    }
                }
            }
            let remaining = vm.fuel_remaining();
            assert!(vm.cancel());
            assert!(!vm.cancel());
            if let Some(dispatch) = escaped {
                assert!(host.dispatch(dispatch).is_err());
            }
            assert!(matches!(
                vm.poll(&host).unwrap(),
                EffectSessionPoll::Terminal(EffectSessionEnd::Cancelled)
            ));
            assert_eq!(vm.fuel_remaining(), remaining);
            assert_eq!(host.invoked.borrow().len(), usize::from(phase >= 2));
        });
    }
}
#[test]
fn both_hosts_cancel_cold_pending_accepted_and_successor_work_without_rollback_claims() {
    cancellation::<Counter>();
    cancellation::<Panel>();
}

fn cold_refusal<P: Profile>() {
    fixture::<P>(|host, _scope| {
        for source in [
            P::PROGRAM.replace(P::OPERATION, "foreign.unknown"),
            P::PROGRAM.replace(&format!("{}:", P::PARAMETER), "wrong:"),
            format!("fn main() = {}({}: false)", P::OPERATION, P::PARAMETER),
            format!(
                "fn main() = choose(when: true, then: {}({}: false), otherwise: foreign.unknown())",
                P::OPERATION,
                P::PARAMETER
            ),
        ] {
            assert!(compile(&source, &host).is_err());
        }
        host.version.set(32);
        assert!(compile(P::PROGRAM, &host).is_err());
        host.version.set(31);
        host.granted.set(false);
        assert!(compile(P::PROGRAM, &host).is_err());
        assert!(host.invoked.borrow().is_empty());
        assert_eq!(host.serial.get(), 0);
    });
}
#[test]
fn both_hosts_fail_closed_before_dispatch_for_unknown_operations_signatures_and_policy() {
    cold_refusal::<Counter>();
    cold_refusal::<Panel>();
}

fn fuel_boundaries<P: Profile>() {
    let used = 10_000 - complete::<P>(10_000).unwrap();
    for budget in 0..used {
        assert!(complete::<P>(budget).is_err(), "budget {budget} < {used}");
    }
    assert_eq!(complete::<P>(used), Ok(0));
    assert_eq!(complete::<P>(used + 1), Ok(1));
}
#[test]
fn both_hosts_preserve_one_budget_at_every_pipeline_debit_without_hidden_refills() {
    fuel_boundaries::<Counter>();
    fuel_boundaries::<Panel>();
}

fn isolated<P: Profile>() {
    fixture::<P>(|left, left_scope| {
        let node = compile(P::PROGRAM, &left).unwrap();
        fixture::<P>(|right, right_scope| {
            let mut a = LocalVm::new(left_scope, &node, Vec::new(), Fuel::new(10_000), STACK);
            let mut b = LocalVm::new(right_scope, &node, Vec::new(), Fuel::new(10_000), STACK);
            let EffectSessionPoll::Request(a_dispatch) = a.poll(&left).unwrap() else {
                panic!()
            };
            let EffectSessionPoll::Request(b_dispatch) = b.poll(&right).unwrap() else {
                panic!()
            };
            assert_eq!(a_dispatch.identity.serial, b_dispatch.identity.serial);
            let b_id = b_dispatch.identity.clone();
            let reply = right.dispatch(b_dispatch).unwrap();
            let address = &*reply.buffer as *const u8;
            let a_fuel = a.fuel_remaining();
            let b_fuel = b.fuel_remaining();
            let rejected = a.try_accept(&b_id, reply, &left).unwrap_err();
            assert_eq!(&*rejected.reply.buffer as *const u8, address);
            assert_eq!(a.fuel_remaining(), a_fuel);
            assert_eq!(b.fuel_remaining(), b_fuel);
            b.try_accept(&b_id, rejected.reply, &right).unwrap();
            assert!(a.cancel());
            assert!(left.dispatch(a_dispatch).is_err());
            assert!(b.lease().is_open());
            let EffectSessionPoll::Request(dispatch) = b.poll(&right).unwrap() else {
                panic!()
            };
            let identity = dispatch.identity.clone();
            b.try_accept(&identity, right.dispatch(dispatch).unwrap(), &right)
                .unwrap();
            let EffectSessionPoll::Value(PureValue::Scalar(result)) = b.poll(&right).unwrap()
            else {
                panic!()
            };
            assert_eq!(result, P::expected());
            assert!(left.invoked.borrow().is_empty());
            assert_eq!(*right.invoked.borrow(), P::arguments());
        });
    });
}
#[test]
fn both_hosts_share_one_compiled_ir_without_cross_acceptance_or_sibling_cancellation() {
    isolated::<Counter>();
    isolated::<Panel>();
}

fn stale_reply<P: Profile>() {
    fixture::<P>(|host, scope| {
        let node = compile(P::PROGRAM, &host).unwrap();
        let mut vm = LocalVm::new(scope, &node, Vec::new(), Fuel::new(10_000), STACK);
        let EffectSessionPoll::Request(first) = vm.poll(&host).unwrap() else {
            panic!()
        };
        let old_id = first.identity.clone();
        let reply = host.dispatch(first).unwrap();
        let stale = Reply {
            value: reply.value.clone(),
            buffer: Box::new(89),
        };
        let address = &*stale.buffer as *const u8;
        vm.try_accept(&old_id, reply, &host).unwrap();
        let EffectSessionPoll::Request(second) = vm.poll(&host).unwrap() else {
            panic!()
        };
        let remaining = vm.fuel_remaining();
        let rejected = vm.try_accept(&old_id, stale, &host).unwrap_err();
        assert_eq!(&*rejected.reply.buffer as *const u8, address);
        assert_eq!(vm.fuel_remaining(), remaining);
        assert!(vm.lease().is_open());
        assert_eq!(host.invoked.borrow().len(), 1);
        let identity = second.identity.clone();
        vm.try_accept(&identity, host.dispatch(second).unwrap(), &host)
            .unwrap();
        let EffectSessionPoll::Value(PureValue::Scalar(value)) = vm.poll(&host).unwrap() else {
            panic!()
        };
        assert_eq!(value, P::expected());
        assert_eq!(*host.invoked.borrow(), P::arguments());
    });
}
#[test]
fn both_hosts_reject_a_settled_predecessor_receipt_without_consuming_the_successor() {
    stale_reply::<Counter>();
    stale_reply::<Panel>();
}

mod mixed;
