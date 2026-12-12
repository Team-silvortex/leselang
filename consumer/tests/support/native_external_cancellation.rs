// The application settles one request. A separate host decision can then
// publish both outcomes without inventing a successful reply for that member.
use super::*;

mod publication {
    include!("native_external_cancel_publication.rs");
}
mod intent {
    include!("native_external_intent_publication.rs");
}

fn cancel_member(store: &Store, slot: Slot) -> Vec<Readback> {
    let app = snapshot(store, slot);
    let prefix = store.read("group-ledger.json");
    store.write("cancel-request.json", &app.request);
    let report = run(store, "cancel-member", false).unwrap();
    assert!(
        !report.refused,
        "the application did not settle the selected member"
    );
    assert!(report.outcome.is_none());
    assert_eq!(report.publication, Some(Recording::Reserved));
    assert_eq!(report.readbacks.len(), 2);
    let seen = snapshot(store, slot).current;
    assert_eq!(seen.state, app.before);
    assert_eq!(seen.writes, 0);
    assert!(seen.receipt.is_none());
    let proof = &serde_json::to_value(&seen).unwrap()["cancelled"];
    assert_eq!(proof["request"], serde_json::json!(app.request));
    assert!(!proof["id"].as_str().unwrap().is_empty());
    assert_eq!(store.read("group-ledger.json"), prefix);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert_eq!(writes(store), [10, 11, 12]);
    report.readbacks
}

#[test]
fn only_the_application_can_confirm_that_a_pending_member_will_not_write() {
    let (store, first, second) = interrupted_all();
    let zero = snapshot(&store, FIRST).current;
    inspect(&store, &[zero.clone(), second.clone()], Recording::Reserved);
    denied(&store, "probe-cancel");
    denied(&store, "cancel-member");
    store.write("cancel-request.json", &snapshot(&store, SECOND).request);
    denied(&store, "cancel-member");
    let confirmed = cancel_member(&store, FIRST);
    assert_ne!(confirmed[0], zero);
    assert_eq!(confirmed[0], snapshot(&store, FIRST).current);
    assert_eq!(confirmed[1], second);
    inspect(&store, &confirmed, Recording::Reserved);
    denied(&store, "cancel-member");
    denied(&store, "probe");
    denied(&store, "probe-cancel");
    kill_writer(&store, "application-b", first.0);
}

// Successful application writers pause before acknowledgement. A writer
// refused at its commit boundary exits and returns a report instead.
fn writer_committed(store: &Store, (mut child, log): Writer) -> bool {
    let marker = store.path().join(FIRST.file("committed.json"));
    let deadline = Instant::now() + Duration::from_secs(30);
    while child.0.try_wait().unwrap().is_none() {
        if marker.exists() {
            kill_writer(store, "application-b", child);
            return true;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    let report = finish(store, "application-b", false, (child, log)).unwrap();
    assert!(report.refused && report.outcome.is_none());
    false
}

#[test]
fn a_waiting_writer_cannot_overwrite_its_confirmed_cancellation() {
    let (store, first, second) = interrupted_all();
    let confirmed = cancel_member(&store, FIRST);
    let before = snapshots(&store);
    release(&store, FIRST);
    let committed = writer_committed(&store, first);
    let actual = snapshot(&store, FIRST).current;
    assert_eq!(actual.writes, 0, "old writer replaced a final cancellation");
    assert!(!committed);
    assert_eq!(actual, confirmed[0]);
    assert_eq!(snapshot(&store, SECOND).current, second);
    denied(&store, "application-b");
    assert_eq!(snapshots(&store), before);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn a_late_cancel_cannot_relabel_two_real_writes_as_one() {
    let (store, first, second) = interrupted_all();
    store.write("cancel-request.json", &snapshot(&store, FIRST).request);
    let earlier = commit(&store, FIRST, "application-b", first);
    let both = [earlier, second];
    let records = snapshots(&store);
    denied(&store, "cancel-member");
    inspect(&store, &both, Recording::Reserved);
    store.write("selected.json", &by_completion(&both));
    assert_eq!(
        run(&store, "record-external", false).unwrap().readbacks,
        both
    );
    let checkpoint = store.read("group-checkpoint.json");
    verify_final_choice::<Panel>(&store, CUTS[1], true, &checkpoint);
    assert_eq!(snapshots(&store), records);
    assert_eq!(writes(&store), [10, 11, 12]);
}

fn selection(seen: &[Readback]) -> Value {
    let cancelled = seen.iter().find(|r| r.writes == 0).unwrap();
    let committed = seen.iter().find_map(|r| r.receipt.as_ref()).unwrap();
    serde_json::json!({
        "cancelled": serde_json::to_value(cancelled).unwrap()["cancelled"],
        "committed": committed
    })
}

fn settled() -> (Store, Vec<Readback>) {
    let (store, first, _) = interrupted_all();
    let seen = cancel_member(&store, FIRST);
    release(&store, FIRST);
    assert!(!writer_committed(&store, first));
    (store, seen)
}

fn record_cancellation(store: &Store, seen: &[Readback]) {
    store.write("selected.json", &selection(seen));
    let report = run(store, "record-cancellation", false).unwrap();
    assert_eq!(
        report.publication,
        Some(Recording::Recorded),
        "the host could not record both independent outcomes"
    );
    assert!(!report.refused && report.outcome.is_none());
    assert_eq!(report.readbacks, seen);
    let saved = ledger(store);
    assert!(saved.cancellation_requested && saved.terminal.is_none());
    assert_eq!(saved.state, "seedA");
    assert_eq!(saved.replies.last().unwrap().serial, 10);
    assert_eq!(
        serde_json::to_value(saved).unwrap()["partial_cancellation"],
        selection(seen)
    );
    assert!(!store.path().join("group-ledger.json.pending").exists());
    assert_eq!(writes(store), [10, 11, 12]);
}

#[test]
fn recording_the_two_outcomes_keeps_the_contiguous_success_prefix_intact() {
    let (store, seen) = settled();
    let records = snapshots(&store);
    let checkpoint = store.read("group-checkpoint.json");
    let selected = selection(&seen);
    denied(&store, "record-cancellation");
    for field in ["committed", "cancelled"] {
        let mut wrong = selected.clone();
        wrong[field]["id"] = "other".into();
        store.write("selected.json", &wrong);
        denied(&store, "record-cancellation");
    }
    store.write("selected.json", &selected);
    denied(&store, "record-external");
    denied(&store, "probe-cancel");
    record_cancellation(&store, &seen);
    denied(&store, "record-cancellation");
    assert_eq!(snapshots(&store), records);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
}

fn restart(store: &Store, seen: &[Readback]) {
    let image: Image = read(store, "group-checkpoint.json").unwrap();
    let before = snapshots(store);
    denied(store, "probe");
    let done = run(store, "probe-cancel", false).unwrap();
    assert!(
        !done.refused,
        "explicit retry failed after both application outcomes were recorded"
    );
    let result = done.outcome.unwrap();
    assert_eq!(result.end, FinishKind::Cancelled);
    assert_eq!(result.remaining, image.remaining);
    assert!(result.value.is_none());
    let terminal = store.read("group-ledger.json");
    for phase in ["resume", "replay-cancel"] {
        let replay = run(store, phase, false).unwrap();
        assert_eq!(replay.outcome.as_ref(), Some(&result));
    }
    inspect(store, seen, Recording::Recorded);
    assert_eq!(store.read("group-ledger.json"), terminal);
    assert_eq!(snapshots(store), before);
    assert_eq!(writes(store), [10, 11, 12]);
}

#[test]
fn a_fresh_reader_can_check_both_outcomes_after_the_selection_is_gone() {
    let (store, seen) = settled();
    record_cancellation(&store, &seen);
    for file in ["selected.json", "cancel-request.json"] {
        fs::remove_file(store.path().join(file)).unwrap();
    }
    inspect(&store, &seen, Recording::Recorded);
    denied(&store, "record-external");
    denied(&store, "probe");
}

#[test]
fn only_explicit_cancellation_may_finish_a_partially_committed_parent() {
    let (store, seen) = settled();
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

fn competing_canceller(store: &Store) -> Writer {
    store.write("cancel-request.json", &snapshot(store, FIRST).request);
    let (mut child, log) = spawn(store, "race-cancel-member");
    wait_for_marker(store, &mut child, &log, "member-cancel-ready.json");
    assert_eq!(
        read::<u32>(store, "member-cancel-ready.json").unwrap(),
        child.0.id()
    );
    (child, log)
}

#[test]
fn concurrent_cancel_and_commit_have_one_winner_and_one_durable_history() {
    for _ in 0..6 {
        let (store, writer, second) = interrupted_all();
        let canceller = competing_canceller(&store);
        release(&store, FIRST);
        let cancelled = finish(&store, "race-cancel-member", false, canceller).unwrap();
        let committed = writer_committed(&store, writer);
        assert_eq!(
            cancelled.refused, committed,
            "one and only one operation should win"
        );
        let actual = [snapshot(&store, FIRST).current, second];
        let records = snapshots(&store);
        assert_eq!(actual[0].writes, u64::from(committed));
        assert_eq!(actual[0].receipt.is_some(), committed);
        assert_eq!(actual[0].cancelled.is_some(), !committed);
        assert_eq!(snapshot(&store, SECOND).current, actual[1]);
        inspect(&store, &actual, Recording::Reserved);
        if committed {
            assert!(cancelled.readbacks.is_empty());
            store.write("selected.json", &by_completion(&actual));
            assert_eq!(
                run(&store, "record-external", false).unwrap().readbacks,
                actual
            );
            let checkpoint = store.read("group-checkpoint.json");
            verify_final_choice::<Panel>(&store, CUTS[1], true, &checkpoint);
        } else {
            assert_eq!(cancelled.readbacks, actual);
            record_cancellation(&store, &actual);
            restart(&store, &actual);
        }
        assert_eq!(snapshots(&store), records);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

#[test]
fn regrant_cannot_settle_either_side_of_an_old_race() {
    let (store, writer, second) = interrupted_all();
    let canceller = competing_canceller(&store);
    let records = snapshots(&store);
    store.set_granted(false).unwrap();
    store.set_granted(true).unwrap();
    release(&store, FIRST);
    let stale = finish(&store, "race-cancel-member", false, canceller).unwrap();
    assert!(stale.refused && stale.readbacks.is_empty());
    assert!(!writer_committed(&store, writer));
    assert_eq!(snapshots(&store), records);
    denied(&store, "probe-cancel");
    let seen = cancel_member(&store, FIRST);
    assert_eq!(seen[1], second);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

#[test]
fn a_lost_application_acknowledgement_does_not_reopen_the_cancelled_write() {
    let (store, first, second) = interrupted_all();
    store.write("cancel-request.json", &snapshot(&store, FIRST).request);
    kill_paused(
        &store,
        "cancel-member-renamed",
        11,
        PublicationPoint::Renamed,
    );
    let current = snapshot(&store, FIRST).current;
    assert!(current.cancelled.is_some() && current.receipt.is_none());
    let seen = [current, second];
    let records = snapshots(&store);
    release(&store, FIRST);
    assert!(!writer_committed(&store, first));
    denied(&store, "cancel-member");
    inspect(&store, &seen, Recording::Reserved);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
    assert_eq!(snapshots(&store), records);
}

#[test]
fn interrupted_cancellation_evidence_is_rebuilt_only_from_both_original_records() {
    use PublicationPoint::{FileSynced, PartialWrite, Renamed};
    for (phase, point) in [
        ("cancellation-partial", PartialWrite),
        ("cancellation-synced", FileSynced),
        ("cancellation-renamed", Renamed),
    ] {
        let (store, seen) = settled();
        let records = snapshots(&store);
        let prefix = store.read("group-ledger.json");
        let selection = selection(&seen);
        store.write("selected.json", &selection);
        kill_paused(&store, phase, 11, point);
        if point != Renamed {
            assert_eq!(store.read("group-ledger.json"), prefix);
            inspect(&store, &seen, Recording::Interrupted);
            denied(&store, "probe-cancel");
            denied(&store, "record-cancellation");
            let pending = store.read("group-ledger.json.pending");
            let mut wrong = selection.clone();
            wrong["committed"]["id"] = "wrong".into();
            store.write("selected.json", &wrong);
            denied(&store, "rebuild-cancellation");
            assert_eq!(store.read("group-ledger.json.pending"), pending);
            store.write("selected.json", &selection);
            let report = run(&store, "rebuild-cancellation", false).unwrap();
            assert_eq!(report.publication, Some(Recording::Recorded));
            assert_eq!(report.readbacks, seen);
        }
        denied(&store, "rebuild-cancellation");
        inspect(&store, &seen, Recording::Recorded);
        restart(&store, &seen);
        assert_eq!(snapshots(&store), records);
    }
}

fn refuse_readers(store: &Store) {
    for phase in ["inspect-external", "probe", "probe-cancel"] {
        denied(store, phase);
    }
}

#[test]
fn intent_and_terminal_replay_require_both_original_application_records() {
    let (store, seen) = settled();
    record_cancellation(&store, &seen);
    for terminal in [false, true] {
        if terminal {
            restart(&store, &seen);
        }
        store.set_granted(false).unwrap();
        refuse_readers(&store);
        store.set_granted(true).unwrap();
        for (slot, field) in [(FIRST, "cancelled"), (SECOND, "receipt")] {
            let file = slot.file("application/operation.json");
            let path = store.path().join(&file);
            let original = store.read(&file);
            let mut app: Value = read(&store, &file).unwrap();
            app["current"][field]["id"] = "changed".into();
            store.write(&file, &app);
            refuse_readers(&store);
            app["current"][field] = Value::Null;
            store.write(&file, &app);
            refuse_readers(&store);
            fs::remove_file(&path).unwrap();
            refuse_readers(&store);
            fs::write(path, original).unwrap();
        }
        let original = store.read("group-ledger.json");
        for field in ["cancelled", "committed"] {
            let mut changed: Value = serde_json::from_slice(&original).unwrap();
            changed["partial_cancellation"][field]["id"] = "unrelated".into();
            store.write("group-ledger.json", &changed);
            refuse_readers(&store);
        }
        fs::write(store.path().join("group-ledger.json"), original).unwrap();
        inspect(&store, &seen, Recording::Recorded);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
    assert_eq!(
        run(&store, "resume", false).unwrap().outcome.unwrap().end,
        FinishKind::Cancelled
    );
}

#[test]
fn the_other_member_can_be_cancelled_without_rewriting_the_first_commit() {
    let (store, caller) = outstanding();
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    let committed = commit(&store, FIRST, "application-b", b);
    kill_writer(&store, "overlap", caller);
    let seen = cancel_member(&store, SECOND);
    assert_eq!(seen[0], committed);
    release(&store, SECOND);
    assert!(finish(&store, "application-c", false, c).unwrap().refused);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
    assert_eq!(snapshot(&store, FIRST).current.state, "seedB");
    assert_eq!(snapshot(&store, SECOND).current.state, "seedA");
}

#[test]
fn revocation_blocks_application_settlement_and_parent_recording_independently() {
    let (store, writer, _) = interrupted_all();
    let before = snapshots(&store);
    store.write("cancel-request.json", &snapshot(&store, FIRST).request);
    store.set_granted(false).unwrap();
    denied(&store, "cancel-member");
    assert_eq!(snapshots(&store), before);
    store.set_granted(true).unwrap();
    let seen = cancel_member(&store, FIRST);
    let after = snapshots(&store);
    store.write("selected.json", &selection(&seen));
    store.set_granted(false).unwrap();
    denied(&store, "record-cancellation");
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    assert_eq!(snapshots(&store), after);
    store.set_granted(true).unwrap();
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

#[test]
fn readback_rejects_a_cancellation_id_reused_from_the_successful_sibling() {
    let (store, seen) = settled();
    let mut changed = snapshot(&store, FIRST);
    changed.current.cancelled.as_mut().unwrap().id = seen[1].receipt.as_ref().unwrap().id.clone();
    store.write(APPLICATION, &changed);
    denied(&store, "inspect-external");
}

fn hide_cancelled_target_and_redeliver(store: &Store) {
    let dir = store.path().join(FIRST.file("application"));
    let offline = store.path().join("offline");
    fs::rename(&dir, &offline).unwrap();
    let duplicate = spawn(store, "application-b");
    assert!(
        !writer_committed(store, duplicate),
        "an offline target was written again"
    );
    assert!(
        !dir.exists(),
        "redelivery recreated an unavailable application"
    );
    refuse_readers(store);
    fs::rename(offline, dir).unwrap();
}

#[test]
fn an_offline_application_cannot_rearm_an_already_delivered_request() {
    let (store, seen) = settled();
    hide_cancelled_target_and_redeliver(&store);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

#[test]
fn an_offline_application_cannot_rearm_a_terminal_parent() {
    let (store, seen) = settled();
    record_cancellation(&store, &seen);
    restart(&store, &seen);
    hide_cancelled_target_and_redeliver(&store);
    inspect(&store, &seen, Recording::Recorded);
}

#[test]
fn an_old_zero_write_snapshot_cannot_override_published_parent_cancellation() {
    let (store, writer, _) = interrupted_all();
    let old = store.read(APPLICATION);
    let seen = cancel_member(&store, FIRST);
    let confirmed = store.read(APPLICATION);
    record_cancellation(&store, &seen);
    fs::write(store.path().join(APPLICATION), &old).unwrap();
    release(&store, FIRST);
    assert!(
        !writer_committed(&store, writer),
        "old writer ignored parent cancellation"
    );
    assert_eq!(store.read(APPLICATION), old);
    refuse_readers(&store);
    fs::write(store.path().join(APPLICATION), confirmed).unwrap();
    restart(&store, &seen);
}
