include!("../../../fixtures/rust/vm/embedding.rs");

#[test]
fn two_effects_require_every_explicit_step_and_reuse_the_original_session() {
    let total = Cell::new(0);
    let calls = Cell::new(0);
    let host = counter_host(&total, &calls);
    let program = host.compile(TWO_EFFECTS, GRANTS).unwrap();
    let mut session = host.start(&program, GRANTS, Fuel::new(1000)).unwrap();
    let lease = session.lease();
    assert_eq!(session.status(), EffectSessionStatus::Ready);
    assert_eq!(calls.get(), 0);

    for (amount, expected_total) in [(19, 19), (23, 42)] {
        let work = request(session.poll().unwrap());
        assert_eq!(integer(work.arguments(), "amount"), amount);
        let fuel = session.fuel_remaining();
        let before_calls = calls.get();
        assert!(matches!(session.poll().unwrap(), Poll::Awaiting));
        assert_eq!(session.fuel_remaining(), fuel);
        assert_eq!(calls.get(), before_calls);

        let authorized = session.authorize(work).unwrap();
        assert_eq!(calls.get(), before_calls);
        let receipt = session.dispatch(authorized).unwrap();
        assert_eq!(receipt.value(), &ScalarValue::Integer(expected_total));
        assert_eq!(calls.get(), before_calls + 1);
        assert_eq!(session.status(), EffectSessionStatus::Awaiting);
        assert!(matches!(session.poll().unwrap(), Poll::Awaiting));

        session.accept(receipt).unwrap();
        assert_eq!(session.status(), EffectSessionStatus::Ready);
        assert_eq!(calls.get(), before_calls + 1);
        assert!(lease.is_open());
    }
    assert!(matches!(
        session.poll().unwrap(),
        Poll::Value(ScalarValue::Integer(42))
    ));
    assert_eq!(total.get(), 42);
    assert_eq!(calls.get(), 2);
    assert!(!lease.is_open());
    let remaining = session.fuel_remaining();
    assert!(remaining < 1000);
    assert!(!session.cancel());
    assert!(matches!(
        session.poll().unwrap(),
        Poll::Terminal(EffectSessionEnd::Completed)
    ));
    assert_eq!(session.fuel_remaining(), remaining);
}

#[test]
fn a_callback_unwind_reports_the_dispatch_failure_before_the_next_poll() {
    use leselang_vm::logging::{LogLevel, LogRecord, LogStage, SessionLog};

    let mut builder = HostBuilder::new();
    let calls = Cell::new(0);
    builder
        .register("store", vec![], ScalarType::None, "write", |_, fuel| {
            fuel.charge(3).unwrap();
            calls.set(calls.get() + 1);
            panic!("storage failed after write")
        })
        .unwrap();
    let host = builder.build();
    let program = host.compile("fn main() = store()", &["write"]).unwrap();
    let failures = std::cell::RefCell::new(Vec::new());
    let sink = |record: LogRecord<'_>| {
        failures.borrow_mut().push((
            record.event,
            record.stage,
            record.effect_index,
            record.operation.map(str::to_owned),
            record.fuel_remaining,
        ));
    };
    let log = SessionLog::new("write", LogLevel::Error, &sink).unwrap();
    let mut session = host
        .start_logged(&program, &["write"], Fuel::new(100), log)
        .unwrap();
    let request = request(session.poll().unwrap());
    let authorized = session.authorize(request).unwrap();
    let fuel = session.fuel_remaining();
    let panic = catch_unwind(AssertUnwindSafe(|| session.dispatch(authorized))).unwrap_err();
    assert_eq!(
        panic.downcast_ref::<&str>(),
        Some(&"storage failed after write")
    );
    assert_eq!(calls.get(), 1);
    assert_eq!(
        failures.borrow().as_slice(),
        &[(
            "session_failed",
            Some(LogStage::Dispatch),
            Some(1),
            Some("store".into()),
            fuel - 3
        )]
    );
    assert!(matches!(
        session.poll().unwrap(),
        Poll::Terminal(EffectSessionEnd::HostUncertain)
    ));
    assert_eq!(failures.borrow().len(), 1);
}
