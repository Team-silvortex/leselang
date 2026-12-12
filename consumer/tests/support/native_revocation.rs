use super::*;

fn refused(report: Report) {
    assert!(
        report.refused && report.outcome.is_none(),
        "unexpected outcome from {}: {:?}",
        report.phase,
        report.outcome
    );
}

#[test]
fn delivery_requires_the_original_grant_for_two_effects() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        let store = Store::new();
        job(&store, host, CUTS[0], PRIOR, 10_000, Tamper::None);
        fs::File::create(store.path().join("dispatch.log")).unwrap();
        let first = held(&store, "hold-atomic");
        store.write("release-owner", &true);
        let expected = finish(&store, "hold-atomic", false, first)
            .unwrap()
            .outcome
            .unwrap();
        for name in ["owner-ready.json", "release-owner"] {
            fs::remove_file(store.path().join(name)).unwrap();
        }
        let committed = store.read("ledger.json");
        let checkpoint = store.read("checkpoint.json");
        let phase = "hold-report-probe-atomic";
        let reader = held(&store, phase);
        store.set_granted(false).unwrap();
        refused(run(&store, "probe-atomic", false).unwrap());
        store.set_granted(true).unwrap();
        assert_eq!(
            run(&store, "probe-atomic", false).unwrap().outcome,
            Some(expected)
        );
        store.write("release-owner", &true);
        refused(finish(&store, phase, false, reader).unwrap());
        assert_eq!(store.read("ledger.json"), committed);
        assert_eq!(store.read("checkpoint.json"), checkpoint);
        assert_eq!(writes(&store), [1, 2]);
    }
}

// The parent controls authority. Neither worker receives a replacement job.
fn interrupt(store: &Store, phase: &str, expected: &[u64], regrant_early: bool) {
    let (checkpoint, ledger, probe) = if phase.starts_with("hold-atomic") {
        ("checkpoint.json", "ledger.json", "probe-atomic")
    } else {
        ("group-checkpoint.json", "group-ledger.json", "probe")
    };
    let (mut owner, log) = held(store, phase);
    let old = store.read(checkpoint);
    let before = store.read(ledger);
    assert_eq!(writes(store), expected);
    assert_eq!(
        store.path().join(format!("{ledger}.pending")).exists(),
        phase == "hold-reserved"
    );
    store.set_granted(false).unwrap();
    let contender = run(store, probe, false).unwrap();
    assert_ne!(owner.0.id(), contender.pid);
    assert!(owner.0.try_wait().unwrap().is_none());
    refused(contender);
    if regrant_early {
        store.set_granted(true).unwrap();
    }
    fs::File::create(store.path().join("release-owner")).unwrap();
    let report = finish(store, phase, false, (owner, log)).unwrap();
    assert_eq!(
        writes(store),
        expected,
        "dispatch after revocation at {phase}"
    );
    assert!(
        before == store.read(ledger),
        "revoked owner published a change at {phase}"
    );
    refused(report);
    assert!(!store.path().join(format!("{ledger}.pending")).exists());
    if !regrant_early {
        // No recovery lock remains. Fresh processes must observe revocation too.
        refused(run(store, probe, false).unwrap());
        if probe == "probe" {
            refused(run(store, "probe-cancel", false).unwrap());
        }
        store.set_granted(true).unwrap();
    }
    assert_eq!(writes(store), expected);
    assert_eq!(store.read(checkpoint), old);
    assert_eq!(store.read(ledger), before);
}

fn groups<P: GroupProfile>(host: NativeHost, phase: &str, prefix: &[u64], early: bool) {
    for cut in CUTS {
        let store = prepare_job(host, cut, Tamper::None);
        let old = store.read("group-checkpoint.json");
        interrupt(&store, phase, prefix, early);
        let expected = live_with_groups::<P>(10_000, cut.kind(), &PRIOR);
        let done = run(&store, "resume", false).unwrap();
        assert_eq!(done.outcome.as_ref(), Some(&expected));
        assert_eq!(ledger(&store).replies.len(), 10);
        assert_eq!(store.read("group-checkpoint.json"), old);
        assert_eq!(writes(&store), [10, 11, 12, 13]);
        store.set_granted(false).unwrap();
        refused_without_writing(&store);
        store.set_granted(true).unwrap();
        assert_eq!(
            run(&store, "resume", false).unwrap().outcome,
            Some(expected)
        );
        assert_eq!(writes(&store), [10, 11, 12, 13]);
    }
}

#[test]
fn revoked_owner_cannot_dispatch_or_repeat_a_committed_prefix() {
    for (phase, prefix) in [
        ("hold-dispatch", &[][..]),
        ("hold-next", &[10][..]),
        ("hold-successor", &[10, 11, 12][..]),
    ] {
        groups::<Counter>(NativeHost::Counter, phase, prefix, false);
        groups::<Panel>(NativeHost::Panel, phase, prefix, false);
    }
}

#[test]
fn regrant_requires_a_new_recovery_even_when_the_owner_is_still_alive() {
    groups::<Counter>(NativeHost::Counter, "hold-next", &[10], true);
    groups::<Panel>(NativeHost::Panel, "hold-next", &[10], true);
}

#[test]
fn revoked_owner_cannot_publish_a_cancellation_or_terminal_result() {
    for (phase, prefix) in [
        ("hold-cancel", &[][..]),
        ("hold-finish", &[10, 11, 12, 13][..]),
    ] {
        groups::<Counter>(NativeHost::Counter, phase, prefix, false);
        groups::<Panel>(NativeHost::Panel, phase, prefix, false);
    }
}

#[test]
fn revoked_atomic_owner_and_old_checkpoint_cannot_write_until_reauthorized() {
    fn check<P: GroupProfile>(host: NativeHost) {
        for (phase, prefix) in [("hold-atomic", &[][..]), ("hold-atomic-next", &[1][..])] {
            let store = Store::new();
            job(&store, host, CUTS[0], PRIOR, 10_000, Tamper::None);
            fs::File::create(store.path().join("dispatch.log")).unwrap();
            interrupt(&store, phase, prefix, false);
            let done = run(&store, "probe-atomic", false).unwrap().outcome.unwrap();
            assert_eq!(done.value, Some(P::expected()));
            assert_eq!(done.remaining, complete::<P>(10_000).unwrap());
            let committed = store.read("ledger.json");
            store.set_granted(false).unwrap();
            refused(run(&store, "probe-atomic", false).unwrap());
            store.set_granted(true).unwrap();
            assert_eq!(
                run(&store, "probe-atomic", false).unwrap().outcome,
                Some(done)
            );
            assert_eq!(store.read("ledger.json"), committed);
            assert_eq!(writes(&store), [1, 2]);
        }
    }
    check::<Counter>(NativeHost::Counter);
    check::<Panel>(NativeHost::Panel);
}

#[test]
fn conflicting_update_cannot_acknowledge_revocation_inside_the_call() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let owner = held(&store, "hold-in-call");
    let before = store.read("grant.json");
    assert!(store.set_granted(false).is_err());
    assert_eq!(store.read("grant.json"), before);
    refused_without_writing(&store);
    fs::File::create(store.path().join("release-owner")).unwrap();
    let report = finish(&store, "hold-in-call", false, owner).unwrap();
    assert_eq!(
        report.outcome,
        Some(live_with_groups::<Counter>(10_000, CUTS[0].kind(), &PRIOR))
    );
    assert_eq!(writes(&store), [10, 11, 12, 13]);
    store.set_granted(false).unwrap();
    refused_without_writing(&store);
}

#[test]
fn revoked_before_dispatch_discards_only_the_unstarted_reservation() {
    groups::<Counter>(NativeHost::Counter, "hold-reserved", &[10], false);
    groups::<Panel>(NativeHost::Panel, "hold-reserved", &[10], false);
}

#[test]
fn revocation_after_dispatch_preserves_the_receipt_and_blocks_the_next_write() {
    for cut in CUTS {
        let store = prepare_job(NativeHost::Counter, cut, Tamper::None);
        let owner = held(&store, "hold-written");
        assert!(store.path().join("group-ledger.json.pending").exists());
        assert_eq!(writes(&store), [10, 11]);
        assert_eq!(ledger(&store).replies.last().unwrap().serial, 10);
        store.set_granted(false).unwrap();
        refused_without_writing(&store);
        fs::File::create(store.path().join("release-owner")).unwrap();
        let report = finish(&store, "hold-written", false, owner).unwrap();
        assert_eq!(writes(&store), [10, 11]);
        refused(report);
        let saved = ledger(&store);
        assert_eq!(saved.replies.last().unwrap().serial, 11);
        assert!(saved.terminal.is_none() && !saved.cancellation_requested);
        refused_without_writing(&store);
        store.set_granted(true).unwrap();
        let done = run(&store, "resume", false).unwrap().outcome.unwrap();
        assert_eq!(
            done,
            live_with_groups::<Counter>(10_000, cut.kind(), &PRIOR)
        );
        assert_eq!(writes(&store), [10, 11, 12, 13]);
    }
}

#[test]
fn unreadable_or_foreign_grants_never_authorize_a_reopen() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let original = store.read("grant.json");
    let path = store.path().join("grant.json");
    fs::remove_file(&path).unwrap();
    refused_without_writing(&store);
    fs::write(&path, b"{").unwrap();
    refused_without_writing(&store);
    fs::write(&path, Store::new().read("grant.json")).unwrap();
    refused_without_writing(&store);
    fs::write(&path, original).unwrap();
    let pending = store.reserve("grant.json").unwrap();
    refused_without_writing(&store);
    drop(pending);
    assert!(store.path().join("grant.json.pending").exists());
}

#[test]
fn revocation_outlives_the_process_holding_recovery() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let (owner, _) = held(&store, "hold-next");
    store.set_granted(false).unwrap();
    refused_without_writing(&store);
    kill_writer(&store, "hold-next", owner);
    assert_eq!(writes(&store), [10]);
    refused_without_writing(&store);
    store.set_granted(true).unwrap();
    let done = run(&store, "resume", false).unwrap().outcome.unwrap();
    assert_eq!(
        done,
        live_with_groups::<Counter>(10_000, CUTS[0].kind(), &PRIOR)
    );
    assert_eq!(writes(&store), [10, 11, 12, 13]);
}
