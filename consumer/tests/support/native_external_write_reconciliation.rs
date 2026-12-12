use super::*;

mod pair {
    include!("native_external_write_pair.rs");
}

const CONFIRMED: &str = "confirmed-write.json";
const RECONCILE: &str = "reconcile-write";

fn interrupted_success(point: PublicationPoint) -> (Store, Readback) {
    let (store, first, sibling) = interrupted_all();
    stop_writer(&store, FIRST, "application-b", first, point);
    inspect_missing_receipt(&store, FIRST, &sibling);
    (store, sibling)
}

// The driver acts as the application and explicitly confirms a visible
// result. It has no dependency on the contents of the receipt staging file.
fn confirmation(store: &Store, target: Slot, sibling: &Readback, text: &str) -> Value {
    let panel: Value = read(store, &target.file("application/panel.json")).unwrap();
    serde_json::json!({
        "generation": store.live_grant().unwrap().generation(),
        "panel": panel,
        "sibling": sibling.receipt.as_ref().unwrap(),
        "reply": {"text": text, "visible": true},
    })
}

fn panels(store: &Store) -> [Vec<u8>; 2] {
    [FIRST, SECOND].map(|slot| store.read(&slot.file("application/panel.json")))
}

fn reconcile_once(store: &Store, target: Slot, sibling: &Readback) -> [Readback; 2] {
    let index = usize::from(target.0 == SECOND.0);
    let prior = snapshots(store);
    let before = panels(store);
    let prefix = store.read("group-ledger.json");
    let checkpoint = store.read("group-checkpoint.json");
    let decision: Value = read(store, CONFIRMED).unwrap();
    let report = run(store, RECONCILE, false).unwrap();
    assert!(
        !report.refused,
        "application could not confirm an interrupted write"
    );
    assert!(report.outcome.is_none());
    assert_eq!(report.publication, Some(Recording::Reserved));
    let actual = [FIRST, SECOND].map(|slot| snapshot(store, slot).current);
    assert_eq!(report.readbacks, actual);
    assert_eq!(&actual[1 - index], sibling);
    assert_eq!(snapshots(store)[1 - index], prior[1 - index]);
    let receipt = actual[index].receipt.as_ref().unwrap();
    assert!(!receipt.id.is_empty());
    assert_ne!(receipt.id, sibling.receipt.as_ref().unwrap().id);
    assert_eq!(
        serde_json::json!(receipt.request),
        decision["panel"]["request"]
    );
    assert_eq!(receipt.reply, decision["reply"]);
    assert_eq!(actual[index].state, decision["panel"]["state"]);
    assert_eq!(actual[index].writes, 1);
    assert!(actual[index].cancelled.is_none());
    assert!(!store.path().join(target.write_stage()).exists());
    let published = snapshots(store);
    denied(store, RECONCILE);
    denied(store, "probe");
    denied(store, "probe-cancel");
    inspect(store, &actual, Recording::Reserved);
    assert_eq!(snapshots(store), published);
    assert_eq!(panels(store), before);
    assert_eq!(store.read("group-ledger.json"), prefix);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert_eq!(writes(store), [10, 11, 12]);
    actual
}

#[test]
fn application_confirmation_restores_only_the_missing_receipt_under_fresh_authority() {
    let (store, sibling) = interrupted_success(FileSynced);
    let staged: Application = serde_json::from_slice(&store.read(&FIRST.write_stage())).unwrap();
    let original = staged.current.receipt.unwrap();
    fs::remove_file(store.path().join(FIRST.write_stage())).unwrap();
    store.set_granted(false).unwrap();
    store.set_granted(true).unwrap();
    store.write(CONFIRMED, &confirmation(&store, FIRST, &sibling, "seedB"));
    let actual = reconcile_once(&store, FIRST, &sibling);
    assert_ne!(actual[0].receipt.as_ref().unwrap().id, original.id);
    store.write(
        "selected.json",
        &[&original, sibling.receipt.as_ref().unwrap()],
    );
    denied(&store, "record-external");
    store.write("selected.json", &by_completion(&actual));
    let recorded = run(&store, "record-external", false).unwrap();
    assert_eq!(recorded.publication, Some(Recording::Recorded));
    assert_eq!(recorded.readbacks, actual);
    assert_ordered(&store, &actual);
    let checkpoint = store.read("group-checkpoint.json");
    verify_final_choice::<Panel>(&store, CUTS[1], false, &checkpoint);
    assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
    assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
}

#[test]
fn confirmation_binds_the_current_grant_panel_sibling_and_actual_reply() {
    let (store, sibling) = interrupted_success(FileSynced);
    let staged = store.read(&FIRST.write_stage());
    let old = confirmation(&store, FIRST, &sibling, "seedB");
    let records = snapshots(&store);
    let original = panels(&store);
    let refuse = || {
        denied(&store, RECONCILE);
        assert_eq!(store.read(&FIRST.write_stage()), staged);
        assert_eq!(snapshots(&store), records);
        assert_eq!(panels(&store), original);
        assert!(store.read("group-ledger.json.pending").is_empty());
    };
    refuse();
    store.write(CONFIRMED, &old);
    store.set_granted(false).unwrap();
    refuse();
    store.set_granted(true).unwrap();
    refuse();

    let fresh = confirmation(&store, FIRST, &sibling, "seedB");
    assert_ne!(old["generation"], fresh["generation"]);
    for (field, bad) in [
        ("/panel/writer_pid", 0.into()),
        ("/panel/request/execution", "other-run".into()),
        ("/panel/request/serial", 12.into()),
        (
            "/panel/request/parallel/generation",
            fresh["generation"].clone(),
        ),
        ("/panel/before", "old".into()),
        ("/panel/state", "seedC".into()),
        ("/panel/writes", 2.into()),
        ("/sibling/id", "other-commit".into()),
        ("/sibling/request/serial", 11.into()),
        ("/sibling/reply/text", "seedB".into()),
        ("/reply/text", "seedC".into()),
        ("/reply/visible", false.into()),
        (
            "/reply",
            serde_json::json!({"text":"seedB", "visible":true, "extra":0}),
        ),
    ] {
        let mut decision = fresh.clone();
        let value = decision.pointer_mut(field).unwrap();
        assert_ne!(*value, bad);
        *value = bad;
        store.write(CONFIRMED, &decision);
        refuse();
    }
    store.write(CONFIRMED, &fresh);
    let other = SECOND.file("application/operation.json");
    let mut changed = snapshot(&store, SECOND);
    changed.current.receipt.as_mut().unwrap().id.push('x');
    store.write(&other, &changed);
    denied(&store, RECONCILE);
    fs::write(store.path().join(&other), &records[1]).unwrap();
    let pending = store.reserve(CONFIRMED).unwrap();
    refuse();
    pending.discard_unstarted().unwrap();
    reconcile_once(&store, FIRST, &sibling);
}

#[test]
fn a_second_member_can_be_confirmed_without_promoting_foreign_staged_bytes() {
    let (store, caller) = outstanding();
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    let sibling = commit(&store, FIRST, "application-b", b);
    kill_writer(&store, "overlap", caller);
    stop_writer(&store, SECOND, "application-c", c, PartialWrite);
    store.write(&SECOND.write_stage(), &snapshot(&store, FIRST));
    store.write(CONFIRMED, &confirmation(&store, SECOND, &sibling, "seedC"));
    let actual = reconcile_once(&store, SECOND, &sibling);
    store.write("selected.json", &by_completion(&actual));
    let recorded = run(&store, "record-external", false).unwrap();
    assert_eq!(recorded.readbacks, actual);
    assert_ordered(&store, &actual);
    let checkpoint = store.read("group-checkpoint.json");
    verify_final_choice::<Panel>(&store, CUTS[1], true, &checkpoint);
    assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
    assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
}

#[test]
fn neither_a_waiting_sibling_nor_two_missing_receipts_permit_one_sided_confirmation() {
    let (store, caller) = outstanding();
    let first = started(&store, FIRST, "application-b");
    let second = started(&store, SECOND, "application-c");
    kill_writer(&store, "overlap", caller);
    stop_writer(&store, FIRST, "application-b", first, PartialWrite);
    let other = snapshot(&store, SECOND);
    let mut proposed = other.current.clone();
    proposed.receipt = Some(Receipt {
        id: "unpublished".into(),
        request: other.request,
        reply: serde_json::json!({"text":"seedC", "visible":true}),
    });
    store.write(CONFIRMED, &confirmation(&store, FIRST, &proposed, "seedB"));
    let check = |second_writes| {
        let records = snapshots(&store);
        let before = panels(&store);
        let report = run(&store, "inspect-external", false).unwrap();
        assert_eq!(report.publication, Some(Recording::WriteInterrupted));
        assert_eq!(report.readbacks[0].writes, 1);
        assert_eq!(report.readbacks[1].writes, second_writes);
        assert!(report.readbacks.iter().all(|r| r.outcome_id().is_none()));
        for phase in [RECONCILE, "record-external", "probe", "probe-cancel"] {
            denied(&store, phase);
        }
        assert_eq!(snapshots(&store), records);
        assert_eq!(panels(&store), before);
        assert_eq!(writes(&store), [10, 11, 12]);
    };
    check(0);
    stop_writer(&store, SECOND, "application-c", second, FileSynced);
    let staged: Application = serde_json::from_slice(&store.read(&SECOND.write_stage())).unwrap();
    store.write(
        CONFIRMED,
        &confirmation(&store, FIRST, &staged.current, "seedB"),
    );
    check(1);
}

#[test]
fn interrupted_reconciliation_preserves_both_writes_and_only_publishes_once() {
    let (store, sibling) = interrupted_success(PartialWrite);
    let before = panels(&store);
    let initial = snapshots(&store);
    let prefix = store.read("group-ledger.json");
    let checkpoint = store.read("group-checkpoint.json");
    let decision = confirmation(&store, FIRST, &sibling, "seedB");
    store.write(CONFIRMED, &decision);
    let mut synced = None;
    for (phase, point) in [
        ("reconcile-write-partial", PartialWrite),
        ("reconcile-write-synced", FileSynced),
        ("reconcile-write-renamed", Renamed),
    ] {
        kill_paused(&store, phase, FIRST.0, point);
        assert_eq!(panels(&store), before);
        assert_eq!(store.read("group-ledger.json"), prefix);
        assert_eq!(store.read("group-checkpoint.json"), checkpoint);
        assert!(store.read("group-ledger.json.pending").is_empty());
        assert_eq!(writes(&store), [10, 11, 12]);
        assert_eq!(snapshots(&store)[1], initial[1]);
        denied(&store, "probe");
        denied(&store, "probe-cancel");
        if point == Renamed {
            break;
        }
        assert_eq!(snapshots(&store), initial);
        let pending = store.read(&FIRST.write_stage());
        assert!(!pending.is_empty());
        let parsed = serde_json::from_slice::<Application>(&pending);
        assert_eq!(parsed.is_ok(), point == FileSynced);
        if let Ok(app) = parsed {
            synced = app.current.receipt;
            store.write(
                "selected.json",
                &[synced.as_ref().unwrap(), sibling.receipt.as_ref().unwrap()],
            );
            store.set_granted(false).unwrap();
            denied(&store, RECONCILE);
            store.set_granted(true).unwrap();
            denied(&store, RECONCILE);
            assert_eq!(store.read(&FIRST.write_stage()), pending);
            store.write(CONFIRMED, &confirmation(&store, FIRST, &sibling, "seedB"));
        }
        inspect_missing_receipt(&store, FIRST, &sibling);
        denied(&store, "record-external");
    }
    assert!(!store.path().join(FIRST.write_stage()).exists());
    let published = snapshots(&store);
    let actual = [snapshot(&store, FIRST).current, sibling];
    let recovered = actual[0].receipt.as_ref().unwrap();
    assert_ne!(recovered.id, synced.unwrap().id);
    assert_eq!(recovered.reply, decision["reply"]);
    fs::remove_file(store.path().join(CONFIRMED)).unwrap();
    inspect(&store, &actual, Recording::Reserved);
    store.write(CONFIRMED, &confirmation(&store, FIRST, &actual[1], "seedB"));
    denied(&store, RECONCILE);
    denied(&store, "record-external");
    store.write("selected.json", &by_completion(&actual));
    let recorded = run(&store, "record-external", false).unwrap();
    assert_eq!(recorded.publication, Some(Recording::Recorded));
    assert_ordered(&store, &actual);
    verify_final_choice::<Panel>(&store, CUTS[1], false, &checkpoint);
    assert_eq!(snapshots(&store), published);
    assert_eq!(panels(&store), before);
}

fn reject_stale_owner(store: &Store, replacement: impl FnOnce() -> Value) {
    let originals = snapshots(store);
    let before = panels(store);
    let phase = "hold-reconcile-write";
    let (mut owner, log) = spawn(store, phase);
    let marker = "write-reconcile-ready.json";
    wait_for_marker(store, &mut owner, &log, marker);
    assert_eq!(read::<u32>(store, marker).unwrap(), owner.0.id());
    denied(store, RECONCILE);
    store.set_granted(false).unwrap();
    store.set_granted(true).unwrap();
    store.write(CONFIRMED, &replacement());
    denied(store, RECONCILE);
    store.write("release-owner", &true);
    let stale = finish(store, phase, false, (owner, log)).unwrap();
    assert!(stale.refused && stale.outcome.is_none() && stale.readbacks.is_empty());
    assert_eq!(snapshots(store), originals);
    assert_eq!(panels(store), before);
}

#[test]
fn a_paused_reconciler_cannot_use_a_replacement_grant_or_its_new_confirmation() {
    let (store, sibling) = interrupted_success(FileSynced);
    let pending = store.read(&FIRST.write_stage());
    let decision = || confirmation(&store, FIRST, &sibling, "seedB");
    store.write(CONFIRMED, &decision());
    reject_stale_owner(&store, decision);
    assert_eq!(store.read(&FIRST.write_stage()), pending);
    reconcile_once(&store, FIRST, &sibling);
}
