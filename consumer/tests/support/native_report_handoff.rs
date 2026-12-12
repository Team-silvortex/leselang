use super::*;

mod retirement {
    include!("native_report_retirement.rs");
}

const PROBE: &str = "hold-ack-probe";

// Inspect the published bytes as the test driver. The caller never sees
// a successful exit from this worker and cannot acknowledge its report.
fn lose_acknowledgement(store: &Store, phase: &str) -> Report {
    store.write("publish-report", &true);
    let (reader, _) = held_at(store, phase, "after-report.json");
    let name = reader.report_name();
    let bytes = store.read(&name);
    assert!(!store.path().join(format!("{name}.pending")).exists());
    let pid = kill_paused_child(reader);
    assert_eq!(store.read(&name), bytes);
    let report: Report = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(report.pid, pid);
    assert_eq!(report.parent, std::process::id());
    assert_eq!(report.phase, phase);
    assert!(!report.refused);
    for marker in ["before-report.json", "publish-report", "after-report.json"] {
        fs::remove_file(store.path().join(marker)).unwrap();
    }
    report
}

#[test]
fn a_reused_pid_cannot_overwrite_an_unacknowledged_report() {
    let store = interrupted_recording(FileSynced);
    let evidence = Evidence::capture(&store);
    let done = run(&store, "resume", false).unwrap().outcome.unwrap();
    let published = store.read("group-ledger.json");
    let mut orphan = lose_acknowledgement(&store, PROBE);
    assert_eq!(orphan.outcome.as_ref(), Some(&done));
    store.set_granted(false).unwrap();
    denied(&store, "probe");
    store.set_granted(true).unwrap();

    let (child, log) = held_at(&store, PROBE, "before-report.json");
    // Project only the old PID onto the new OS-assigned PID. Retain
    // the exact original request and let both real processes run.
    orphan.pid = child.0.id();
    let old = orphan.name();
    store.write(&old, &orphan);
    let bytes = store.read(&old);
    store.set_granted(false).unwrap();
    store.write("publish-report", &true);
    store.write("ack-report", &true);
    let denied = finish(&store, PROBE, false, (child, log)).unwrap();
    assert!(
        denied.refused
            && denied.outcome.is_none()
            && denied.readbacks.is_empty()
            && denied.publication.is_none()
    );
    assert!(
        store.read(&old) == bytes,
        "the new refusal replaced the previous unacknowledged success"
    );
    store.set_granted(true).unwrap();
    evidence.verify(&store, &done);
    assert_eq!(store.read("group-ledger.json"), published);
}

#[test]
fn a_late_inspection_cannot_hide_a_newly_reconciled_receipt() {
    let phase = "hold-ack-inspect-external";
    let store = both_interrupted();
    let before = panels(&store);
    let prefix = store.read("group-ledger.json");
    let mut previous = lose_acknowledgement(&store, phase);
    assert_eq!(previous.readbacks.len(), 2);
    assert!(
        previous
            .readbacks
            .iter()
            .all(|row| row.outcome_id().is_none())
    );

    store.set_granted(false).unwrap();
    denied(&store, "inspect-external");
    store.set_granted(true).unwrap();
    store.write(CONFIRMED, &pair_confirmation(&store, SECOND));
    let recovered = run(&store, RECONCILE, false).unwrap();
    assert!(recovered.readbacks[0].outcome_id().is_none());
    assert!(recovered.readbacks[1].outcome_id().is_some());
    let records = snapshots(&store);

    store.write("publish-report", &true);
    let (reader, log) = held_at(&store, phase, "after-report.json");
    let name = reader.report_name();
    let current: Report = read(&store, &name).unwrap();
    assert_eq!(current.readbacks, recovered.readbacks);
    assert_ne!(current.request, previous.request);
    // Fault injection: a delayed report reaches the new inbox in place
    // of the current report. The new child really does exit successfully.
    previous.pid = reader.0.id();
    store.write(&name, &previous);
    store.write("ack-report", &true);
    assert!(
        try_finish(&store, phase, false, (reader, log)).is_err(),
        "the caller accepted the previous snapshot with both receipts missing"
    );
    inspect(&store, &recovered.readbacks, Recording::WriteInterrupted);
    assert_eq!(snapshots(&store), records);
    assert_eq!(panels(&store), before);
    assert_eq!(store.read("group-ledger.json"), prefix);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn a_matching_local_request_number_cannot_import_another_executions_success() {
    let kind = CUTS[1].kind();
    let cost = 10_000 - live_with_groups::<Panel>(10_000, kind, &PRIOR).remaining;
    let other = interrupted_recording_with_budget(FileSynced, cost);
    run(&other, "resume", false).unwrap();
    let mut previous = lose_acknowledgement(&other, PROBE);
    assert_eq!(
        previous.outcome.as_ref().unwrap().end,
        FinishKind::Completed
    );

    let store = interrupted_recording_with_budget(FileSynced, cost - 1);
    let evidence = Evidence::capture(&store);
    let failed = live_with_groups::<Panel>(cost - 1, kind, &PRIOR);
    assert_eq!(failed.end, FinishKind::Failed);
    assert_eq!(
        run(&store, "resume", false).unwrap().outcome.as_ref(),
        Some(&failed)
    );
    let published = store.read("group-ledger.json");
    store.write("publish-report", &true);
    let (reader, log) = held_at(&store, PROBE, "after-report.json");
    let name = reader.report_name();
    let current: Report = read(&store, &name).unwrap();
    assert_eq!(current.outcome.as_ref(), Some(&failed));

    // Both stores actually allocated the same request number. Only PID
    // reuse is simulated. Leave the source execution and result intact.
    assert_eq!(previous.request, current.request);
    assert_ne!(previous.execution, current.execution);
    previous.pid = reader.0.id();
    store.write(&name, &previous);
    store.write("ack-report", &true);
    assert!(
        try_finish(&store, PROBE, false, (reader, log)).is_err(),
        "a different execution's success masked the one-unit-short failure"
    );
    evidence.verify(&store, &failed);
    assert_eq!(store.read("group-ledger.json"), published);
}

#[test]
fn reopening_after_lost_acknowledgement_preserves_the_terminal_and_fuel() {
    let kind = CUTS[1].kind();
    let cost = 10_000 - live_with_groups::<Panel>(10_000, kind, &PRIOR).remaining;
    for (budget, end, first) in [
        (cost, FinishKind::Completed, "resume"),
        (cost - 1, FinishKind::Failed, "resume"),
        (cost, FinishKind::Cancelled, "probe-cancel"),
    ] {
        let store = interrupted_recording_with_budget(FileSynced, budget);
        let evidence = Evidence::capture(&store);
        let expected = run(&store, first, false).unwrap().outcome.unwrap();
        assert_eq!(expected.end, end);
        let published = store.read("group-ledger.json");
        let lost = lose_acknowledgement(&store, PROBE);
        assert_eq!(lost.outcome.as_ref(), Some(&expected));
        let old = store.read(&lost.name());
        store.set_granted(false).unwrap();
        denied(&store, "probe");
        store.set_granted(true).unwrap();

        // Reopening the same store discards the old driver's allocation
        // hint. No old request directory may be reused, even for a retry
        // that returns exactly the same terminal.
        let reopened = Store::open_existing(store.path());
        store.write("publish-report", &true);
        store.write("ack-report", &true);
        let fresh = run(&reopened, PROBE, false).unwrap();
        assert_eq!(lost.execution, fresh.execution);
        assert_ne!(lost.request, fresh.request);
        assert!(!fresh.refused);
        assert_eq!(fresh.outcome.as_ref(), Some(&expected));
        assert_eq!(store.read(&lost.name()), old);
        evidence.verify(&reopened, &expected);
        assert_eq!(store.read("group-ledger.json"), published);
    }
}

#[test]
fn a_caller_switching_stores_cannot_change_which_request_it_launched() {
    let other = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let mut orphan = lose_acknowledgement(&other, PROBE);
    let store = prepare_job(NativeHost::Panel, CUTS[0], Tamper::None);
    store.write("publish-report", &true);
    let (reader, log) = held_at(&store, PROBE, "after-report.json");
    let expected = live_with_groups::<Panel>(10_000, CUTS[0].kind(), &PRIOR);
    let current: Report = read(&store, &reader.report_name()).unwrap();
    assert_eq!(current.outcome.as_ref(), Some(&expected));
    assert_ne!(orphan.outcome, current.outcome);
    assert_eq!(orphan.request, current.request);
    let saved = [&other, &store].map(|s| s.read("group-ledger.json"));

    // The other execution has a perfectly valid local report. A caller
    // switching its active store must not redirect the in-flight request.
    orphan.pid = reader.0.id();
    other.write(&orphan.name(), &orphan);
    store.write("ack-report", &true);
    assert!(
        try_finish(&other, PROBE, false, (reader, log)).is_err(),
        "switching stores redirected the panel request to the counter result"
    );
    assert_eq!(run(&store, "probe", false).unwrap().outcome, Some(expected));
    assert_eq!(run(&other, "probe", false).unwrap().outcome, orphan.outcome);
    for (s, bytes) in [&other, &store].into_iter().zip(saved) {
        assert_eq!(s.read("group-ledger.json"), bytes);
        assert_eq!(writes(s), [10, 11, 12, 13]);
    }
}
