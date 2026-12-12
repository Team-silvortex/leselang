//! Observe native ownership at disposal, including unpublished outputs.

use super::*;

fn assert_stopped<'schema>(
    vm: &mut RestoredSession<'_, 'schema>,
    host: &Host<'schema>,
    owner: &LocalExecutionScope,
    end: EffectSessionEnd,
    fuel: u64,
    wrote: bool,
) {
    let status = EffectSessionStatus::Terminal(end);
    assert!(!owner.is_open());
    assert_eq!(vm.status(), status);
    let calls = host.hooks.events.borrow().len();
    let late = host.reply(ScalarValue::Integer(99));
    let original = &*late.buffer as *const u8;
    let refused = vm
        .try_accept_in_scope(&host.identity(1, 2), late, host, owner)
        .unwrap_err();
    assert!(matches!(refused.error, EffectSessionReplyError::NotAwaiting(s) if s == status));
    assert_eq!(&*refused.reply.buffer as *const u8, original);
    assert!(matches!(
        vm.poll_in_scope(host, owner).unwrap(),
        EffectSessionPoll::Terminal(reason) if reason == end
    ));
    assert_eq!(host.hooks.events.borrow().len(), calls);
    assert_eq!(vm.fuel_remaining(), fuel);
    assert_eq!(host.serial.get(), usize::from(wrote));
    assert_eq!(host.invocations.get(), usize::from(wrote));
    assert_eq!(host.actual.get(), if wrote { 73 } else { 41 });
}

fn check_capture_cleanup(reentry: bool, mode: Mode) {
    host!(hooks, domains, host);
    let owner = LocalExecutionScope::new();
    hooks.lease.replace(Some(owner.lease()));
    let next = bind(
        "outer",
        bind("inner", call(2, integer(99)), local("inner")),
        local("outer"),
    );
    let expression = if reentry {
        bind("saved", call(2, integer(73)), next)
    } else {
        next
    };
    // A successful first capture reaches the one-frame limit at the outer bind.
    let limits = EffectStackLimits {
        max_frames: 1,
        ..STACK_LIMITS
    };
    let mut vm = RestoredSession::new(&expression, Vec::new(), Fuel::new(100), limits);
    if reentry {
        let first = request(vm.poll_in_scope(&host, &owner).unwrap());
        vm.try_accept_in_scope(&host.identity(1, 2), host.invoke(first), &host, &owner)
            .unwrap();
    }
    hooks.cleanup_liveness.borrow_mut().clear();
    hooks.fault.set((Stage::Capture, mode));
    let result = catch_unwind(AssertUnwindSafe(|| vm.poll_in_scope(&host, &owner)));
    let end = match mode {
        Mode::Reject => {
            assert!(matches!(
                result.unwrap(),
                Err(CalculationFailure::External(EffectStackFault::Control(
                    EffectEvaluationFault::Native(_)
                )))
            ));
            EffectSessionEnd::Failed
        }
        Mode::Unwind => {
            assert!(result.is_err());
            EffectSessionEnd::HostUncertain
        }
        _ => {
            assert!(matches!(
                result.unwrap(),
                Err(CalculationFailure::External(EffectStackFault::ReturnLimit))
            ));
            EffectSessionEnd::Failed
        }
    };
    let captured = mode == Mode::Normal;
    let fuel = if reentry {
        93 - u64::from(captured)
    } else {
        96
    };
    assert_stopped(&mut vm, &host, &owner, end, fuel, reentry);
    assert_eq!(hooks.request_drops.get(), 1 + usize::from(reentry));
    assert_eq!(
        hooks.capture_drops.get(),
        usize::from(captured) + usize::from(reentry)
    );
    let events = hooks.cleanup_liveness.borrow();
    assert!(events.contains(&("request", true)), "{events:?}");
    if captured {
        assert!(events.contains(&("capture", true)), "{events:?}");
    }
}

#[test]
fn scoped_capture_rejection_revokes_before_unpublished_request_cleanup() {
    for reentry in [true, false] {
        check_capture_cleanup(reentry, Mode::Reject);
    }
}

#[test]
fn scoped_capture_unwind_revokes_before_unpublished_request_cleanup() {
    for reentry in [true, false] {
        check_capture_cleanup(reentry, Mode::Unwind);
    }
}

#[test]
fn scoped_capture_limit_revokes_before_nested_frame_cleanup() {
    for reentry in [true, false] {
        check_capture_cleanup(reentry, Mode::Normal);
    }
}

#[test]
fn scoped_capture_cleanup_unwind_releases_the_outer_error_once() {
    host!(hooks, domains, host);
    let owner = LocalExecutionScope::new();
    hooks.lease.replace(Some(owner.lease()));
    hooks.capture_drop_panic.set(true);
    let expression = nested_identity_program();
    // Four nodes and one saved binding leave no Fuel for the outer capture.
    let mut vm = RestoredSession::new(
        &expression,
        vec![("native", PureValue::Scalar(ScalarValue::Integer(1)))],
        Fuel::new(5),
        STACK_LIMITS,
    );
    let before = PRIVATE_ERROR_DROPS.with(Cell::get);
    assert!(catch_unwind(AssertUnwindSafe(|| vm.poll_in_scope(&host, &owner))).is_err());
    assert_stopped(
        &mut vm,
        &host,
        &owner,
        EffectSessionEnd::HostUncertain,
        0,
        false,
    );
    assert_eq!(hooks.capture_drops.get(), 1);
    assert_eq!(hooks.request_drops.get(), 1);
    assert!(
        hooks
            .cleanup_liveness
            .borrow()
            .iter()
            .all(|(_, closed)| *closed)
    );
    assert_eq!(PRIVATE_ERROR_DROPS.with(Cell::get), before + 1);
}

#[test]
fn scoped_capture_invalid_binding_revokes_before_request_cleanup() {
    for full in [false, true] {
        host!(hooks, domains, host);
        let owner = LocalExecutionScope::new();
        hooks.lease.replace(Some(owner.lease()));
        let expression = bind("same", call(2, integer(99)), local("same"));
        let mut limits = STACK_LIMITS;
        let bindings = if full {
            limits.effects.pure.max_bindings = 0;
            Vec::new()
        } else {
            vec![("same", PureValue::Scalar(ScalarValue::Integer(41)))]
        };
        let mut vm = RestoredSession::new(&expression, bindings, Fuel::new(100), limits);
        let error = vm.poll_in_scope(&host, &owner).unwrap_err();
        assert!(matches!(
            (full, error),
            (
                true,
                CalculationFailure::External(EffectStackFault::Control(
                    EffectEvaluationFault::Pure(PureEvaluationFault::BindingLimit)
                ))
            ) | (
                false,
                CalculationFailure::External(EffectStackFault::Control(
                    EffectEvaluationFault::Pure(PureEvaluationFault::InvalidContract)
                ))
            )
        ));
        assert_stopped(&mut vm, &host, &owner, EffectSessionEnd::Failed, 97, false);
        assert_eq!(hooks.capture_drops.get(), 0);
        assert!(hooks.cleanup_liveness.borrow().contains(&("request", true)));
    }
}

#[test]
fn scoped_prefix_unwind_revokes_before_the_initial_request_is_dropped() {
    check_prefix_unwind(false);
}

#[test]
fn scoped_prefix_unwind_revokes_before_the_successor_is_dropped() {
    check_prefix_unwind(true);
}

fn check_prefix_unwind(reentry: bool) {
    host!(hooks, domains, host);
    let owner = LocalExecutionScope::new();
    hooks.lease.replace(Some(owner.lease()));
    let next = call(2, integer(99));
    let expression = if reentry {
        bind("saved", call(2, integer(73)), next)
    } else {
        next
    };
    let panic = Rc::new(Cell::new(false));
    let drops = Rc::new(Cell::new(0));
    let value = Rc::new(View {
        panic: panic.clone(),
        drops: drops.clone(),
        hooks: Some(hooks.clone()),
    });
    let mut vm = RestoredSession::new(
        &expression,
        vec![("native", PureValue::Result(value))],
        Fuel::new(100),
        STACK_LIMITS,
    );
    if reentry {
        let first = request(vm.poll_in_scope(&host, &owner).unwrap());
        vm.try_accept_in_scope(&host.identity(1, 2), host.invoke(first), &host, &owner)
            .unwrap();
    }
    hooks.cleanup_liveness.borrow_mut().clear();
    panic.set(true);
    // Re-entry also charges one unit for the single restored binding.
    let fuel = vm.fuel_remaining() - 2 - u64::from(reentry);
    let unwind = catch_unwind(AssertUnwindSafe(|| vm.poll_in_scope(&host, &owner)));
    assert!(unwind.is_err());
    assert_stopped(
        &mut vm,
        &host,
        &owner,
        EffectSessionEnd::HostUncertain,
        fuel,
        reentry,
    );
    assert_eq!(drops.get(), 1);
    assert_eq!(hooks.request_drops.get(), 1 + usize::from(reentry));
    let events = hooks.cleanup_liveness.borrow();
    assert!(events.contains(&("value", false)), "{events:?}");
    assert!(events.contains(&("request", true)), "{events:?}");
}

#[test]
fn scoped_local_unwind_releases_the_unpublished_request_after_revocation() {
    check_local_cleanup(Mode::Normal, true);
}

#[test]
fn scoped_local_unwind_releases_the_unpublished_native_error_once() {
    check_local_cleanup(Mode::Reject, true);
}

#[test]
fn scoped_local_cleanup_observes_preparation_failure_before_disposal() {
    for mode in [Mode::Reject, Mode::Unwind] {
        check_local_cleanup(mode, false);
    }
}

fn check_local_cleanup(mode: Mode, unwind_on_drop: bool) {
    host!(hooks, domains, host);
    let owner = LocalExecutionScope::new();
    hooks.lease.replace(Some(owner.lease()));
    hooks.fault.set((Stage::Prepare, mode));
    let group = Rc::new(View {
        panic: Rc::new(Cell::new(false)),
        drops: Rc::new(Cell::new(0)),
        hooks: None,
    });
    let expression = bind(
        "item",
        Node::Member {
            group: "source".into(),
            name: if unwind_on_drop {
                "panicking"
            } else {
                "temporary"
            }
            .into(),
            operation: Operation(1),
        },
        call(2, integer(99)),
    );
    let mut vm = RestoredSession::new(
        &expression,
        vec![("source", PureValue::Result(group))],
        Fuel::new(100),
        STACK_LIMITS,
    );
    let before = PRIVATE_ERROR_DROPS.with(Cell::get);
    let outcome = catch_unwind(AssertUnwindSafe(|| vm.poll_in_scope(&host, &owner)));
    let end = if mode == Mode::Reject && !unwind_on_drop {
        assert!(outcome.unwrap().is_err());
        EffectSessionEnd::Failed
    } else {
        assert!(outcome.is_err());
        EffectSessionEnd::HostUncertain
    };
    let prepared = mode == Mode::Normal;
    assert_eq!(
        PRIVATE_ERROR_DROPS.with(Cell::get) - before,
        usize::from(mode == Mode::Reject)
    );
    assert_stopped(
        &mut vm,
        &host,
        &owner,
        end,
        if prepared { 96 } else { 97 },
        false,
    );
    let events = hooks.cleanup_liveness.borrow();
    assert_eq!(
        hooks.request_drops.get(),
        usize::from(prepared),
        "{events:?}"
    );
    assert!(events.contains(&("value", !prepared)), "{events:?}");
    if prepared {
        assert!(events.contains(&("request", true)), "{events:?}");
    }
}
