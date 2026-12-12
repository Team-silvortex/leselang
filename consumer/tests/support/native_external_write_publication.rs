use super::*;
use PublicationPoint::{FileSynced, PartialWrite, Renamed};

mod reconciliation {
    include!("native_external_write_reconciliation.rs");
}

#[test]
fn a_stale_waiting_record_cannot_cancel_a_written_panel() {
    let (store, first, sibling) = interrupted_all();
    let waiting = snapshot(&store, FIRST);
    let written = commit(&store, FIRST, "application-b", first);
    assert_eq!(written.state, "seedB");
    assert_eq!(written.writes, 1);

    // Only the old waiting record is available to the receipt reader.
    store.write(APPLICATION, &waiting);
    store.write("cancel-request.json", &waiting.request);
    denied(&store, "cancel-member");
    assert!(!store.path().join(MEMBER_INTENT).exists());
    assert_eq!(snapshot(&store, SECOND).current, sibling);
    assert_eq!(writes(&store), [10, 11, 12]);
}

fn panel_state(store: &Store, slot: Slot) -> (Value, u64) {
    // Inspect the panel directly, without going through the receipt reader.
    let value: Value = read(store, &slot.file("application/panel.json")).unwrap();
    assert_eq!(value["request"]["serial"], slot.0);
    (value["state"].clone(), value["writes"].as_u64().unwrap())
}

fn stop_writer(store: &Store, slot: Slot, phase: &str, writer: Writer, point: PublicationPoint) {
    assert_eq!(panel_state(store, slot), ("seedA".into(), 0));
    store.replace(&slot.file("commit"), &point, false).unwrap();
    kill_at_publication(store, phase, slot.0, point, writer);
    assert!(!store.path().join(slot.file("committed.json")).exists());
}

fn inspect_missing_receipt(store: &Store, slot: Slot, sibling: &Readback) {
    let report = run(store, "inspect-external", false).unwrap();
    assert!(
        !report.refused,
        "lost the committed panel while inspecting its missing receipt"
    );
    assert!(report.outcome.is_none());
    let index = usize::from(slot.0 == SECOND.0);
    assert_eq!(report.readbacks.len(), 2);
    assert_eq!(&report.readbacks[1 - index], sibling);
    let seen = &report.readbacks[index];
    assert_eq!((seen.state.clone(), seen.writes), panel_state(store, slot));
    assert!(seen.receipt.is_none() && seen.cancelled.is_none());
    assert_eq!(
        serde_json::to_value(report).unwrap()["publication"],
        "write_interrupted"
    );
}

#[test]
fn a_panel_write_survives_partial_and_synced_success_receipts_without_becoming_a_reply() {
    for point in [PartialWrite, FileSynced] {
        let (store, first, sibling) = interrupted_all();
        let waiting = snapshot(&store, FIRST);
        let records = snapshots(&store);
        let checkpoint = store.read("group-checkpoint.json");
        let prefix = store.read("group-ledger.json");
        stop_writer(&store, FIRST, "application-b", first, point);
        assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
        assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
        assert_eq!(snapshots(&store), records);
        let stage = format!("{APPLICATION}.write.pending");
        let bytes = store.read(&stage);
        assert!(!bytes.is_empty());
        let staged = serde_json::from_slice::<Application>(&bytes);
        assert_eq!(staged.is_ok(), point == FileSynced);
        if let Ok(app) = staged {
            store.write(
                "selected.json",
                &[app.current.receipt, sibling.receipt.clone()],
            );
        }
        store.write("cancel-request.json", &waiting.request);
        store.set_granted(false).unwrap();
        denied(&store, "inspect-external");
        store.set_granted(true).unwrap();
        for temporary_exists in [true, false] {
            if !temporary_exists {
                assert_eq!(store.read(&stage), bytes);
                fs::remove_file(store.path().join(&stage)).unwrap();
            }
            inspect_missing_receipt(&store, FIRST, &sibling);
            for phase in [
                "cancel-member",
                "reconcile-member",
                "record-cancellation",
                "record-external",
                "rebuild-external",
                "probe",
                "probe-cancel",
                "application-b",
                "application-c",
            ] {
                denied(&store, phase);
            }
            assert_eq!(snapshots(&store), records);
            assert_eq!(store.read("group-checkpoint.json"), checkpoint);
            assert_eq!(store.read("group-ledger.json"), prefix);
            assert!(store.read("group-ledger.json.pending").is_empty());
            assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
            assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
            assert_eq!(writes(&store), [10, 11, 12]);
        }
    }
}

#[test]
fn a_staged_success_cannot_coexist_with_a_zero_write_or_a_published_outcome() {
    let (store, first, sibling) = interrupted_all();
    let waiting = snapshot(&store, FIRST);
    let staged = format!("{APPLICATION}.write.pending");
    store.write("cancel-request.json", &waiting.request);
    store.write(&staged, &waiting);
    denied(&store, "cancel-member");
    denied(&store, "inspect-external");
    assert!(!store.path().join(MEMBER_INTENT).exists());
    release(&store, FIRST);
    let report = finish(&store, "application-b", false, first).unwrap();
    assert!(report.refused);
    assert_eq!(panel_state(&store, FIRST), ("seedA".into(), 0));
    assert_eq!(snapshot(&store, SECOND).current, sibling);

    let (store, actual) = completed_all();
    store.write("selected.json", &by_completion(&actual));
    store.write(&staged, &snapshot(&store, FIRST));
    denied(&store, "inspect-external");
    denied(&store, "record-external");
    assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
}

#[test]
fn replacement_preserves_the_original_success_and_replays_only_the_successor() {
    for cancel in [false, true] {
        let (store, first, sibling) = interrupted_all();
        let checkpoint = store.read("group-checkpoint.json");
        stop_writer(&store, FIRST, "application-b", first, Renamed);
        assert!(
            !store
                .path()
                .join(format!("{APPLICATION}.write.pending"))
                .exists()
        );
        let app = snapshot(&store, FIRST);
        store.write("cancel-request.json", &app.request);
        let actual = [app.current, sibling];
        assert_eq!(actual[0].state, "seedB");
        assert_eq!(actual[0].writes, 1);
        let records = snapshots(&store);
        store.set_granted(false).unwrap();
        denied(&store, "inspect-external");
        store.set_granted(true).unwrap();
        inspect(&store, &actual, Recording::Reserved);
        denied(&store, "cancel-member");
        denied(&store, "application-b");
        store.write("selected.json", &by_completion(&actual));
        let report = run(&store, "record-external", false).unwrap();
        assert_eq!(report.publication, Some(Recording::Recorded));
        assert_eq!(report.readbacks, actual);
        denied(&store, "record-external");
        assert_ordered(&store, &actual);
        verify_final_choice::<Panel>(&store, CUTS[1], cancel, &checkpoint);
        assert_eq!(snapshots(&store), records);
        assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
        assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
    }
}

#[test]
fn the_second_panel_can_lose_its_receipt_without_changing_the_first() {
    let (store, caller) = outstanding();
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    let sibling = commit(&store, FIRST, "application-b", b);
    kill_writer(&store, "overlap", caller);
    stop_writer(&store, SECOND, "application-c", c, FileSynced);
    inspect_missing_receipt(&store, SECOND, &sibling);
    store.write("cancel-request.json", &snapshot(&store, SECOND).request);
    denied(&store, "cancel-member");
    denied(&store, "probe-cancel");
    denied(&store, "probe");
    assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
    assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
    assert_eq!(snapshot(&store, FIRST).current, sibling);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn inspection_and_terminal_replay_require_both_original_panel_records() {
    let (store, actual) = completed_all();
    store.write("selected.json", &by_completion(&actual));
    for terminal in [false, true] {
        if terminal {
            let checkpoint = store.read("group-checkpoint.json");
            assert_eq!(
                run(&store, "record-external", false).unwrap().publication,
                Some(Recording::Recorded)
            );
            verify_final_choice::<Panel>(&store, CUTS[1], false, &checkpoint);
        }
        for slot in [FIRST, SECOND] {
            let path = slot.file("application/panel.json");
            let original: Value = read(&store, &path).unwrap();
            let check = || {
                denied(&store, "inspect-external");
                denied(&store, if terminal { "probe" } else { "record-external" });
            };
            for (field, bad) in [
                ("/writer_pid", std::process::id().into()),
                ("/request/parallel/generation", 0.into()),
                ("/before", "wrong".into()),
                ("/state", "seedA".into()),
                ("/writes", 2.into()),
            ] {
                let mut changed = original.clone();
                let value = changed.pointer_mut(field).unwrap();
                assert_ne!(*value, bad);
                *value = bad;
                store.write(&path, &changed);
                check();
            }
            fs::remove_file(store.path().join(&path)).unwrap();
            check();
            store.write(&path, &original);
        }
    }
    assert!(run(&store, "resume", false).unwrap().outcome.is_some());
    assert_eq!(writes(&store), [10, 11, 12, 13]);
}
