use super::*;
use leselang_hir::{
    catalog_group_source::{
        CatalogGroupProgramLimits, CatalogGroupSourceEnvironment, CatalogGroupSourceLimits,
        compile_catalog_prepared_group_helper_program, compile_catalog_prepared_group_source,
    },
    catalog_program::CatalogProgramLimits,
    catalog_source::{CatalogSourceEnvironment, CatalogSourceLimits},
    control_source::ControlSourceLimits,
    flow_typing::{CallFlowEnvironment, GroupFlowEnvironment, GroupMemberType},
    pure_typing::{PureType, PureTypeEnvironment},
    source_call::{SourceCallHost, SourceCallLimits},
};
use leselang_runtime_core::{OperationCatalog, OperationCatalogLimits, ScalarType};

#[derive(Clone, Debug, PartialEq)]
enum Meta {
    Atom(usize),
    Group(GroupKind, Vec<(String, Operation)>),
}
struct Types(ScalarType);
impl PureTypeEnvironment<(), Operation> for Types {
    type Result = Meta;
    fn field_type(&self, result: &Meta, _: &()) -> Option<ScalarType> {
        matches!(result, Meta::Atom(0..=2)).then_some(self.0)
    }
    fn member_result(&self, result: &Meta, name: &str, op: &Operation) -> Option<Meta> {
        let Meta::Group(_, rows) = result else {
            return None;
        };
        rows.iter()
            .any(|(n, key)| n == name && key == op)
            .then_some(Meta::Atom(op.index))
    }
}
impl<'s> CallFlowEnvironment<'s, (), Operation, usize> for Types {
    fn call_result_type(&self, op: &Operation, declaration: &'s usize) -> Option<PureType<Meta>> {
        if op != &super::super::super::op(*declaration) {
            return None;
        }
        match op.index {
            0..=2 => Some(PureType::Result(Meta::Atom(op.index))),
            9 => Some(PureType::Scalar(self.0)),
            _ => None,
        }
    }
}
impl<'src, 's> CatalogSourceEnvironment<'src, 's, (), Operation, usize> for Types {
    type Error = &'static str;
    fn source_operation(&self, original: &Operation) -> Result<Operation, Self::Error> {
        Ok(original.clone())
    }
    fn source_field(
        &self,
        result: &Meta,
        name: &'src str,
    ) -> Result<Option<((), ScalarType)>, Self::Error> {
        Ok((name == "value")
            .then(|| self.field_type(result, &()))
            .flatten()
            .map(|ty| ((), ty)))
    }
    fn source_member(
        &self,
        result: &Meta,
        _: &'src str,
        name: &'src str,
    ) -> Result<Option<(Operation, Meta)>, Self::Error> {
        let Meta::Group(_, rows) = result else {
            return Ok(None);
        };
        Ok(rows
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, op)| (op.clone(), Meta::Atom(op.index))))
    }
}
impl<'e, 's> GroupFlowEnvironment<'e, 's, (), Operation, usize, usize> for Types {
    fn group_branch_type_matches(&self, tag: &usize, inferred: &PureType<Meta>) -> bool {
        *inferred == PureType::Result(Meta::Atom(*tag))
    }
    fn group_result_type(
        &self,
        kind: GroupKind,
        members: &[GroupMemberType<'e, Operation, Meta>],
    ) -> Option<Meta> {
        let mut rows = Vec::new();
        for member in members {
            if !self.group_branch_type_matches(&member.operation.index, &member.inferred) {
                return None;
            }
            rows.push((member.name.into(), member.operation.clone()));
        }
        Some(Meta::Group(kind, rows))
    }
}
impl<'src, 's> CatalogGroupSourceEnvironment<'src, 's, (), Operation, usize, usize> for Types {
    fn source_group_branch(
        &self,
        _: &'src leselang_syntax::NamedArgument,
        op: &Operation,
        _: &'s usize,
        _: &PureType<Meta>,
    ) -> Result<usize, Self::Error> {
        Ok(op.index)
    }
}
const COMPILE: CatalogGroupSourceLimits = CatalogGroupSourceLimits {
    expression: CatalogSourceLimits {
        control: ControlSourceLimits {
            source: SourceCallLimits {
                max_source_nodes: 256,
                max_source_depth: 32,
                max_lowered_nodes: 256,
                max_lowered_depth: 32,
                max_arguments: 4,
            },
            max_bindings: 8,
        },
        max_calls: 4,
    },
    max_groups: 1,
    max_branches: 3,
};
fn compile<T: Projection>(
    source: &str,
    captured: GroupKind,
    version: u32,
    granted: &[u8],
) -> Result<Node, String> {
    compile_model::<T>(source, Some(captured), version, granted)
}
pub(super) fn compile_model<T: Projection>(
    source: &str,
    captured: Option<GroupKind>,
    version: u32,
    granted: &[u8],
) -> Result<Node, String> {
    compile_model_with_budget::<T>(source, captured, version, granted, 7, 4)
}
pub(super) fn compile_model_with_budget<T: Projection>(
    source: &str,
    captured: Option<GroupKind>,
    version: u32,
    granted: &[u8],
    max_calls: usize,
    max_groups: usize,
) -> Result<Node, String> {
    compile_model_with_result::<T>(
        source, captured, version, granted, max_calls, max_groups, None,
    )
}
pub(super) fn compile_model_with_result<T: Projection>(
    source: &str,
    captured: Option<GroupKind>,
    version: u32,
    granted: &[u8],
    max_calls: usize,
    max_groups: usize,
    final_group: Option<GroupKind>,
) -> Result<Node, String> {
    let syntax = leselang_syntax::parse(source);
    if !syntax.diagnostics.is_empty() {
        return Err(format!("{:?}", syntax.diagnostics));
    }
    let ty = T::sample(0).scalar().scalar_type();
    let parameters = [NamedParameter::required("value", ScalarTypeSet::only(ty))];
    let schemas: Vec<_> = [0, 1, 2, 9]
        .into_iter()
        .map(|index| OperationSchema {
            key: op(index),
            parameters: if index == 9 { &[] } else { &parameters },
            result: index,
            required_capability: if index == 9 { 8 } else { 7 },
        })
        .collect();
    let catalog = OperationCatalog::new(
        31,
        &schemas,
        OperationCatalogLimits {
            max_operations: 4,
            max_parameters_per_operation: 1,
        },
    )
    .unwrap();
    let host = SourceCallHost {
        catalog: &catalog,
        version,
        granted,
    };
    let (tree, result) = if let Some(captured) = captured {
        let keep = PureType::Scalar(ScalarType::Boolean);
        let seed = PureType::Result(Meta::Atom(0));
        let group = PureType::Result(Meta::Group(
            captured,
            (0..3).map(|i| (format!("m{i}"), op(i))).collect(),
        ));
        // Only type observations enter compilation; runtime captures come from the host.
        let prefix = [
            ("keep", &keep),
            ("seed", &seed),
            ("batch", &group),
            ("alias", &group),
        ];
        let expression = &syntax.function.as_ref().ok_or("entry")?.body;
        compile_catalog_prepared_group_source(expression, &prefix, COMPILE, &host, &Types(ty))
            .map_err(|e| e.to_string())?
    } else {
        let declarations: Vec<_> = syntax.function.iter().chain(&syntax.helpers).collect();
        let mut expression = COMPILE.expression;
        expression.max_calls = max_calls;
        compile_catalog_prepared_group_helper_program(
            &declarations,
            "main",
            CatalogGroupProgramLimits {
                program: CatalogProgramLimits {
                    expression,
                    max_functions: 3,
                    max_parameters: 0,
                    max_compilation_nodes: 1024,
                    max_expansion_depth: 16,
                },
                max_groups,
                max_branches: 3,
            },
            &host,
            &Types(ty),
        )
        .map_err(|e| e.to_string())?
    };
    let expected = match final_group {
        Some(kind) => PureType::Result(Meta::Group(
            kind,
            (0..3).map(|i| (format!("m{i}"), op(i))).collect(),
        )),
        None => PureType::Scalar(ty),
    };
    assert_eq!(result, expected);
    Ok(tree)
}
pub(super) fn program<T: Projection>(kind: GroupKind) -> String {
    let kind = if kind == GroupKind::Sequence {
        "seq"
    } else {
        "all"
    };
    let members = (0..3).map(|i| format!(
                    "m{i}: operation{i}(value: field(value: member(value: alias, name: \"m{i}\"), name: \"value\"))"
                )).collect::<Vec<_>>().join(", ");
    program_with_group::<T>(&format!("{kind}({members})"), "m2")
}
pub(super) fn program_with_group<T: Projection>(group: &str, last: &str) -> String {
    let scalar = match T::sample(0).scalar() {
        ScalarValue::Integer(value) => value.to_string(),
        ScalarValue::String(value) => serde_json::to_string(&value).unwrap(),
        _ => panic!("fixture payload"),
    };
    format!(
        "fn main() = bind(output: bind(reply: {group}, body: \
                    choose(when: keep, then: choose(when: eq(left: field(value: seed, name: \"value\"), right: {scalar}), \
                    then: field(value: member(value: reply, name: \"{last}\"), name: \"value\"), otherwise: {scalar}), otherwise: {scalar})), \
                    body: choose(when: false, then: operation9(), otherwise: output))"
    )
}
fn initial<T: Projection>(
    kind: GroupKind,
    active: GroupKind,
    frontier: usize,
    order: [usize; 3],
    allowance: Option<u64>,
    save: bool,
) -> Initial {
    let tree = compile::<T>(&program::<T>(active), kind, 31, &[7, 8]).unwrap();
    match active {
        GroupKind::Sequence => super::initial_with_tree::<T>(kind, frontier, allowance, save, tree),
        GroupKind::Parallel => {
            parallel::initial_with_tree::<T>(kind, frontier, order, allowance, save, tree)
        }
    }
}
pub(super) fn resume<T: Projection>(
    saved: &Saved<T>,
    active: GroupKind,
    frontier: usize,
    order: [usize; 3],
    mode: usize,
) -> Result<Report, &'static str> {
    match active {
        GroupKind::Sequence => {
            let (report, restored, dispatched, rebuilt) = super::restored(saved, mode)?;
            if mode == 0 && report.value.is_ok() {
                assert_eq!(
                    (restored, dispatched, rebuilt),
                    (3 - frontier.div_ceil(2), 3 - frontier.div_ceil(2), 1)
                );
            }
            Ok(report)
        }
        GroupKind::Parallel => {
            let (report, rebuilt) = parallel::restored(saved, order, mode)?;
            if mode == 0 && report.value.is_ok() {
                assert_eq!(rebuilt, 1);
            }
            Ok(report)
        }
    }
}
pub(super) fn cases(mut run: impl FnMut(GroupKind, GroupKind, usize, [usize; 3])) {
    for captured in KINDS {
        for frontier in 0..7 {
            run(captured, GroupKind::Sequence, frontier, [0, 1, 2]);
        }
        for mask in 0..8 {
            for order in parallel::ORDERS {
                run(captured, GroupKind::Parallel, mask, order);
            }
        }
    }
}
#[test]
fn source_compiled_seq_and_all_restore_bytes_through_the_original_walker() {
    fn run<T: Projection>() {
        cases(|kind, active, frontier, order| {
            let Initial::Finished(expected) =
                initial::<T>(kind, active, frontier, order, None, false)
            else {
                panic!()
            };
            let Initial::Saved(bytes) = initial::<T>(kind, active, frontier, order, None, true)
            else {
                panic!()
            };
            let decoded = decode::<T>(&bytes, &bytes).unwrap();
            let actual = resume(&decoded, active, frontier, order, 0).unwrap();
            assert_eq!(actual, expected);
            assert_eq!(actual.value, Ok(T::sample(2).scalar()));
            assert_eq!((actual.restored, actual.projected), (2, 1));
        });
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn source_compiled_recovery_matches_every_assembly_and_return_fuel_cutoff() {
    fn run<T: Projection>() {
        cases(|kind, active, frontier, order| {
            let Initial::Saved(bytes) = initial::<T>(kind, active, frontier, order, None, true)
            else {
                panic!()
            };
            let decoded = decode::<T>(&bytes, &bytes).unwrap();
            let needed = decoded.remaining
                - resume(&decoded, active, frontier, order, 0)
                    .unwrap()
                    .remaining;
            for allowance in 0..=needed + 1 {
                let Initial::Finished(expected) =
                    initial::<T>(kind, active, frontier, order, Some(allowance), false)
                else {
                    panic!()
                };
                let Initial::Saved(bytes) =
                    initial::<T>(kind, active, frontier, order, Some(allowance), true)
                else {
                    panic!()
                };
                let decoded = decode::<T>(&bytes, &bytes).unwrap();
                let actual = resume(&decoded, active, frontier, order, 0).unwrap();
                assert_eq!(
                    actual, expected,
                    "{active:?}/{frontier}/{order:?}/{allowance}"
                );
                assert_eq!(
                    actual.value,
                    if allowance < needed {
                        Err(Failure::Fuel)
                    } else {
                        Ok(T::sample(2).scalar())
                    }
                );
            }
        });
    }
    run::<u64>();
    run::<String>();
}
#[test]
fn source_compiled_cold_and_current_authority_checks_still_guard_return_frames() {
    cases(|kind, active, frontier, order| {
        let Initial::Saved(bytes) = initial::<String>(kind, active, frontier, order, None, true)
        else {
            panic!()
        };
        let decoded = decode::<String>(&bytes, &bytes).unwrap();
        assert!(resume(&decoded, active, frontier, order, 1).is_err());
        assert!(resume(&decoded, active, frontier, order, 2).is_err());
        let cold = resume(&decoded, active, frontier, order, 3).unwrap();
        assert_eq!(cold.value, Err(Failure::Native("cold schema")));
        assert_eq!(
            (cold.remaining, cold.restored, cold.projected),
            (decoded.remaining - 4, 0, 0)
        );
        let late = resume(&decoded, active, frontier, order, 4).unwrap();
        assert!(late.value.is_err());
        assert_eq!((late.restored, late.projected), (2, 1));
    });
}
#[test]
fn source_compiler_refuses_bad_names_types_and_cold_capabilities_before_execution() {
    for kind in KINDS {
        let text = program::<String>(kind);
        assert!(compile::<String>(&text, kind, 31, &[7, 8]).is_ok());
        for invalid in [
                        text.replace("operation1(", "missing("),
                        text.replace("name: \"value\"", "name: \"missing\""),
                        text.replace("name: \"m1\"", "name: \"missing\""),
                        text.replace("value: alias", "value: absent"),
                        text.replace("operation9()", "operation9(value: 0)"),
                        text.replace("operation9()", "missing()"),
                        text.replace("operation1(value: field(value: member(value: alias, name: \"m1\"), name: \"value\"))", "operation1(value: 1)"),
                        text.replace("fn main()", "fn main("),
                    ] {
                        assert_ne!(invalid, text);
                        assert!(compile::<String>(&invalid, kind, 31, &[7, 8]).is_err(), "{invalid}");
                    }
        assert!(compile::<String>(&text, kind, 30, &[7, 8]).is_err());
        assert!(compile::<String>(&text, kind, 31, &[]).is_err());
        assert!(compile::<String>(&text, kind, 31, &[7]).is_err());
    }
}
