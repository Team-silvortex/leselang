use super::*;

trait FinalProfile: Profile {
    const DIRECT: &'static str;
    const CAPTURED: &'static str;
    fn returned(value: PureValue<Self::Value>) -> ScalarValue;
    fn expected_final(captured: bool) -> ScalarValue;
}
impl FinalProfile for Counter {
    const DIRECT: &'static str = "fn main() = counter.add(amount: 5)";
    const CAPTURED: &'static str = "fn update(n: integer) = counter.add(amount: n)\nfn main() = bind(first: update(n: 5), body: update(n: add(left: first, right: 1)))";
    fn returned(value: PureValue<ScalarValue>) -> ScalarValue {
        let PureValue::Scalar(value) = value else {
            panic!("scalar final reply")
        };
        value
    }
    fn expected_final(captured: bool) -> ScalarValue {
        ScalarValue::Integer(if captured { 11 } else { 5 })
    }
}
impl FinalProfile for Panel {
    const DIRECT: &'static str = "fn main() = panel.set_text(text: \"ready\")";
    const CAPTURED: &'static str = "fn render(text: string) = panel.set_text(text: text)\nfn main() = bind(first: render(text: \"ready\"), body: render(text: concat(left: field(value: first, name: \"text\"), right: \"!\")))";
    fn returned(value: PureValue<WidgetAck>) -> ScalarValue {
        let PureValue::Result(value) = value else {
            panic!("structured final reply")
        };
        assert!(value.visible);
        ScalarValue::String(value.text)
    }
    fn expected_final(captured: bool) -> ScalarValue {
        ScalarValue::String(if captured { "ready!" } else { "ready" }.into())
    }
}

fn transfer<'ir, 's, P: Profile>(
    vm: PipelineVm<'ir, 's, P>,
    host: &Host<'_, 's, P>,
) -> PipelineVm<'ir, 's, P> {
    let vm = vm.try_into_pending_binding().unwrap_err();
    let remaining = vm.fuel_remaining();
    let saved = vm.try_into_pending_final().unwrap();
    let declaration = saved.declaration;
    let serial = host.serial.get();
    let invoked = host.invoked.borrow().len();
    let mut restored = PipelineVm::restore_pending_final(
        saved.identity,
        saved.declaration,
        saved.fuel,
        saved.limits,
        |identity, domain, fuel| {
            host.authorize(identity)?;
            assert!(std::ptr::eq(domain, declaration));
            assert_eq!(identity.serial, serial);
            assert_eq!(fuel.remaining(), remaining);
            Ok::<_, Refusal>(())
        },
    )
    .unwrap();
    assert!(matches!(
        restored.poll(host).unwrap(),
        EffectSessionPoll::Awaiting
    ));
    assert_eq!(host.serial.get(), serial);
    assert_eq!(host.invoked.borrow().len(), invoked);
    assert_eq!(restored.fuel_remaining(), remaining);
    restored
}

fn run<P: FinalProfile>(captured: bool, budget: u64, mode: u8) -> TransferOutcome {
    let mut output = None;
    fixture::<P>(|host, _scope| {
        let node = compile(if captured { P::CAPTURED } else { P::DIRECT }, &host).unwrap();
        let mut vm = PipelineVm::new(&node, Vec::new(), Fuel::new(budget), STACK);
        let mut value = None;
        let mut previous = None;
        let last = usize::from(captured);
        for index in 0..=last {
            let dispatch = match vm.poll(&host) {
                Ok(EffectSessionPoll::Request(dispatch)) => dispatch,
                Err(_) => break,
                _ => panic!("expected request"),
            };
            let identity = dispatch.identity.clone();
            let reply = if index != last {
                vm = vm.try_into_pending_final().unwrap_err();
                if mode != 0 {
                    vm = transfer_pending(vm, &host);
                }
                host.dispatch(dispatch).unwrap()
            } else if mode == 2 {
                let reply = host.dispatch(dispatch).unwrap();
                vm = transfer(vm, &host);
                reply
            } else {
                if mode == 1 {
                    vm = transfer(vm, &host);
                }
                host.dispatch(dispatch).unwrap()
            };
            let fuel = vm.fuel_remaining();
            if let Some(stale) = &previous {
                let bad = Reply {
                    value: P::invalid_value(),
                    buffer: Box::new(9),
                };
                let error = vm.try_accept(stale, bad, &host).unwrap_err();
                assert!(matches!(
                    error.error,
                    effect_session::EffectSessionReplyError::Reply(
                        ReplyAcceptanceError::IdentityMismatch
                    )
                ));
            }
            let bad = Reply {
                value: P::invalid_value(),
                buffer: Box::new(10),
            };
            let pointer = &*bad.buffer as *const u8;
            let bad = vm.try_accept(&identity, bad, &host).unwrap_err();
            assert_eq!(&*bad.reply.buffer as *const u8, pointer);
            assert_eq!(vm.fuel_remaining(), fuel);
            vm.try_accept(&identity, reply, &host).unwrap();
            vm = vm.try_into_pending_final().unwrap_err();
            vm = vm.try_into_pending_binding().unwrap_err();
            assert_eq!(vm.status(), EffectSessionStatus::Ready);
            assert_eq!(vm.fuel_remaining(), fuel);
            previous = Some(identity);
            if index == last {
                match vm.poll(&host) {
                    Ok(EffectSessionPoll::Value(result)) => value = Some(P::returned(result)),
                    Err(_) => {}
                    _ => panic!("final request produced a successor"),
                }
            }
        }
        let end = if value.is_some() {
            EffectSessionEnd::Completed
        } else {
            EffectSessionEnd::Failed
        };
        assert_eq!(vm.status(), EffectSessionStatus::Terminal(end));
        vm = vm.try_into_pending_final().unwrap_err();
        assert!(
            matches!(vm.poll(&host).unwrap(), EffectSessionPoll::Terminal(actual) if actual == end)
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
fn two_hosts_restore_direct_and_captured_final_requests_before_or_after_dispatch_at_every_fuel_cutoff()
 {
    fn check<P: FinalProfile>() {
        for captured in [false, true] {
            let baseline = run::<P>(captured, 10_000, 0);
            assert_eq!(baseline.value, Some(P::expected_final(captured)));
            assert_eq!(baseline.requests, 1 + u64::from(captured));
            assert_eq!(baseline.invocations.len(), 1 + usize::from(captured));
            for budget in 0..=10_001 - baseline.remaining {
                let expected = run::<P>(captured, budget, 0);
                for mode in 1..=2 {
                    assert_eq!(
                        run::<P>(captured, budget, mode),
                        expected,
                        "captured={captured} budget={budget} mode={mode}"
                    );
                }
            }
        }
    }
    check::<Counter>();
    check::<Panel>();
}

#[test]
fn two_hosts_final_restore_and_local_ownership_preserve_revocation_and_cancellation() {
    fn check<P: FinalProfile>() {
        for phase in 0..6 {
            fixture::<P>(|host, scope| {
                let node = compile(P::DIRECT, &host).unwrap();
                let mut vm = PipelineVm::new(&node, Vec::new(), Fuel::new(100), STACK);
                let EffectSessionPoll::Request(dispatch) = vm.poll(&host).unwrap() else {
                    panic!()
                };
                let identity = dispatch.identity.clone();
                let saved = vm.try_into_pending_final().unwrap();
                let remaining = saved.fuel.remaining();
                if phase == 0 {
                    host.granted.set(false);
                }
                let restored = LocalVm::restore_pending_final(
                    scope,
                    saved.identity,
                    saved.declaration,
                    saved.fuel,
                    saved.limits,
                    |id, _, _| host.authorize(id),
                );
                if phase == 0 {
                    assert!(restored.is_err());
                    assert!(host.dispatch(dispatch).is_err());
                    assert!(host.invoked.borrow().is_empty());
                    return;
                }
                let mut vm = restored.unwrap();
                let lease = vm.lease();
                let reply = host.dispatch(dispatch).unwrap();
                if phase == 1 {
                    host.revision.set(2);
                    assert!(vm.try_accept(&identity, reply, &host).is_err());
                    assert_eq!(vm.status(), EffectSessionStatus::Awaiting);
                    vm.cancel();
                } else if phase == 3 {
                    vm.cancel();
                    assert!(vm.try_accept(&identity, reply, &host).is_err());
                } else {
                    vm.try_accept(&identity, reply, &host).unwrap();
                    if phase == 2 {
                        host.granted.set(false);
                        assert!(vm.poll(&host).is_err());
                    } else if phase == 4 {
                        vm.cancel();
                    } else {
                        let EffectSessionPoll::Value(value) = vm.poll(&host).unwrap() else {
                            panic!()
                        };
                        assert_eq!(P::returned(value), P::expected_final(false));
                    }
                }
                let end = match phase {
                    2 => EffectSessionEnd::Failed,
                    5 => EffectSessionEnd::Completed,
                    _ => EffectSessionEnd::Cancelled,
                };
                assert_eq!(vm.status(), EffectSessionStatus::Terminal(end));
                assert!(
                    matches!(vm.poll(&host).unwrap(), EffectSessionPoll::Terminal(actual) if actual == end)
                );
                assert_eq!(vm.fuel_remaining(), remaining);
                assert!(!lease.is_open());
                assert_eq!(host.invoked.borrow().len(), 1);
                assert_eq!(host.serial.get(), 1);
            });
        }
    }
    check::<Counter>();
    check::<Panel>();
}
