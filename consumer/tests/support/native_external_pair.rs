use super::*;

const SECOND_APPLICATION: &str = "member-12/application/operation.json";

fn recorded_first(host: NativeHost, cut: Cut) -> (Store, Readback) {
    let (store, first) = interrupted(host, cut, true);
    store.write("selected.json", first.receipt.as_ref().unwrap());
    let recorded = run(&store, "record-external", false).unwrap();
    assert_eq!(recorded.publication, Some(Recording::Recorded));
    assert_eq!(ledger(&store).replies.last().unwrap().serial, 11);
    (store, first)
}

#[test]
fn dispatching_the_next_member_preserves_the_first_request() {
    for cut in CUTS {
        let (store, first) = recorded_first(NativeHost::Counter, cut);
        let first_request = first.receipt.unwrap().request;
        let caller = waiting(&store, SECOND, "external-next");
        assert_eq!(writes(&store), [10, 11, 12]);
        let original: ExternalRequest = read(&store, &FIRST.file("request.json")).unwrap();
        assert_eq!(
            original, first_request,
            "member 12 replaced the request for 11"
        );
        let next: ExternalRequest = read(&store, &SECOND.file("request.json")).unwrap();
        assert_eq!(next.serial, 12);
        kill_writer(&store, "external-next", caller);
        refused_without_writing(&store);
    }
}

fn committed_pair(host: NativeHost, cut: Cut) -> (Store, [Readback; 2]) {
    let (store, first) = recorded_first(host, cut);
    let original = store.read(APPLICATION);
    let second = interrupt_member(&store, SECOND, "external-next", true);
    let before: Application = read(&store, APPLICATION).unwrap();
    assert_ne!(second.writer_pid, before.writer_pid);
    assert_eq!(store.read(APPLICATION), original);
    assert_eq!(second.before, first.state);
    assert_eq!(second.request.serial, 12);
    assert_eq!(first.writes, 1);
    assert_eq!(second.current.writes, 1);
    assert_ne!(
        first.receipt.as_ref().unwrap().id,
        second.current.receipt.as_ref().unwrap().id
    );
    assert_eq!(ledger(&store).replies.last().unwrap().serial, 11);
    assert_eq!(writes(&store), [10, 11, 12]);
    (store, [first, second.current])
}

#[test]
fn independent_application_processes_each_commit_one_change() {
    for cut in CUTS {
        let (_, counter) = committed_pair(NativeHost::Counter, cut);
        assert_eq!(counter.map(|r| r.state), [Value::from(17), Value::from(21)]);
        let (_, panel) = committed_pair(NativeHost::Panel, cut);
        assert_eq!(
            panel.map(|r| r.state),
            [Value::from("seedB"), Value::from("seedC")]
        );
    }
}

#[test]
fn the_second_record_requires_explicit_selection_and_returns_both_receipts() {
    for cut in CUTS {
        let (store, actual) = committed_pair(NativeHost::Counter, cut);
        let before = store.read("group-ledger.json");
        let inspection = run(&store, "inspect-external", false).unwrap();
        assert!(
            !inspection.refused,
            "member 12 could not be inspected after recording 11"
        );
        assert_eq!(inspection.publication, Some(Recording::Reserved));
        assert_eq!(inspection.readbacks, actual);
        // The selection from the first recording is still on disk.
        assert!(run(&store, "record-external", false).unwrap().refused);
        assert_eq!(store.read("group-ledger.json"), before);
        assert!(store.read("group-ledger.json.pending").is_empty());
        store.write("selected.json", actual[1].receipt.as_ref().unwrap());
        let recorded = run(&store, "record-external", false).unwrap();
        assert_eq!(recorded.publication, Some(Recording::Recorded));
        assert!(recorded.outcome.is_none());
        assert_eq!(recorded.readbacks, actual);
        let saved = ledger(&store);
        assert_eq!(saved.state, actual[1].state);
        assert_eq!(saved.replies.last().unwrap().serial, 12);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

#[test]
fn a_missing_second_reservation_cannot_hide_behind_a_recorded_first_member() {
    let (store, _) = committed_pair(NativeHost::Panel, CUTS[1]);
    fs::remove_file(store.path().join("group-ledger.json.pending")).unwrap();
    refused_without_writing(&store);
    assert!(run(&store, "probe-cancel", false).unwrap().refused);
    assert!(run(&store, "inspect-external", false).unwrap().refused);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn a_zero_write_second_snapshot_cannot_reuse_the_first_commit() {
    let (store, first) = recorded_first(NativeHost::Counter, CUTS[0]);
    let second = interrupt_member(&store, SECOND, "external-next", false);
    assert_eq!(second.current.writes, 0);
    assert!(second.current.receipt.is_none());
    assert_eq!(second.current.state, first.state);
    let records = snapshots(&store);
    let seen = run(&store, "inspect-external", false).unwrap();
    assert_eq!(seen.publication, Some(Recording::Reserved));
    assert_eq!(seen.readbacks, [first, second.current]);
    for phase in ["record-external", "probe", "probe-cancel"] {
        denied(&store, phase);
    }
    assert_eq!(snapshots(&store), records);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert_eq!(ledger(&store).state, 17);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn a_receipt_id_cannot_be_reused_for_a_second_member_of_the_same_application() {
    let (store, actual) = committed_pair(NativeHost::Counter, CUTS[0]);
    let mut second: Application = read(&store, SECOND_APPLICATION).unwrap();
    // Keep both original calls, replies and application states intact.
    let duplicate = second.current.receipt.as_mut().unwrap();
    duplicate
        .id
        .clone_from(&actual[0].receipt.as_ref().unwrap().id);
    store.write("selected.json", duplicate);
    store.write(SECOND_APPLICATION, &second);
    denied(&store, "record-external");
    denied(&store, "inspect-external");
    assert!(store.read("group-ledger.json.pending").is_empty());
}

fn snapshots(store: &Store) -> [Vec<u8>; 2] {
    [store.read(APPLICATION), store.read(SECOND_APPLICATION)]
}

fn lost_confirmation(host: NativeHost, cut: Cut) -> (Store, [Readback; 2]) {
    let (store, actual) = committed_pair(host, cut);
    let records = snapshots(&store);
    let checkpoint = store.read("group-checkpoint.json");
    store.write("selected.json", actual[1].receipt.as_ref().unwrap());
    kill_paused(&store, "record-renamed", 12, PublicationPoint::Renamed);
    fs::remove_file(store.path().join("selected.json")).unwrap();
    let saved = ledger(&store);
    assert!(saved.terminal.is_none() && !saved.cancellation_requested);
    assert_eq!(saved.state, actual[1].state);
    let published: Vec<_> = saved
        .replies
        .iter()
        .filter_map(|r| r.receipt_id.as_ref().map(|id| (r.serial, id, &r.reply)))
        .collect();
    assert_eq!(
        published,
        actual.each_ref().map(|r| {
            let receipt = r.receipt.as_ref().unwrap();
            (receipt.request.serial, &receipt.id, &receipt.reply)
        })
    );
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert_eq!(snapshots(&store), records);
    assert_eq!(writes(&store), [10, 11, 12]);
    (store, actual)
}

#[test]
fn losing_the_second_confirmation_preserves_both_commits_and_the_original_fuel() {
    fn check<P: GroupProfile>(host: NativeHost, final_state: Value) {
        for cut in CUTS {
            for cancel in [false, true] {
                let (store, actual) = lost_confirmation(host, cut);
                let checkpoint = store.read("group-checkpoint.json");
                let published = store.read("group-ledger.json");
                let records = snapshots(&store);
                store.set_granted(false).unwrap();
                for phase in ["inspect-external", "probe", "probe-cancel"] {
                    denied(&store, phase);
                }
                store.set_granted(true).unwrap();
                for _ in 0..2 {
                    let seen = run(&store, "inspect-external", false).unwrap();
                    assert_eq!(seen.publication, Some(Recording::Recorded));
                    assert_eq!(seen.readbacks, actual);
                    assert!(!seen.refused && seen.outcome.is_none());
                }
                store.write("selected.json", actual[1].receipt.as_ref().unwrap());
                denied(&store, "record-external");
                denied(&store, "rebuild-external");
                assert_eq!(store.read("group-checkpoint.json"), checkpoint);
                assert_eq!(store.read("group-ledger.json"), published);
                assert_eq!(writes(&store), [10, 11, 12]);
                verify_final_choice::<P>(&store, cut, cancel, &checkpoint);
                let expected = if cancel {
                    &actual[1].state
                } else {
                    &final_state
                };
                assert_eq!(&ledger(&store).state, expected);
                assert_eq!(snapshots(&store), records);
            }
        }
    }
    check::<Counter>(NativeHost::Counter, 43.into());
    check::<Panel>(NativeHost::Panel, "seedC!".into());
}

#[test]
fn swapping_receipts_or_just_their_ids_cannot_advance_or_replay_the_group() {
    for cut in CUTS {
        let (store, _) = lost_confirmation(NativeHost::Panel, cut);
        let original = snapshots(&store);
        // Swap the complete receipts, then swap only the IDs while leaving
        // the typed inputs, replies and resulting states unchanged.
        for ids_only in [false, true] {
            let mut first: Application = serde_json::from_slice(&original[0]).unwrap();
            let mut second: Application = serde_json::from_slice(&original[1]).unwrap();
            let a = first.current.receipt.as_mut().unwrap();
            let b = second.current.receipt.as_mut().unwrap();
            if ids_only {
                std::mem::swap(&mut a.id, &mut b.id);
            } else {
                std::mem::swap(a, b);
            }
            store.write(APPLICATION, &first);
            store.write(SECOND_APPLICATION, &second);
            for phase in ["inspect-external", "probe", "probe-cancel"] {
                denied(&store, phase);
            }
        }
        let swapped = snapshots(&store);
        fs::write(store.path().join(APPLICATION), &original[0]).unwrap();
        fs::write(store.path().join(SECOND_APPLICATION), &original[1]).unwrap();
        let done = run(&store, "resume", false).unwrap().outcome.unwrap();
        assert_eq!(done, live_with_groups::<Panel>(10_000, cut.kind(), &PRIOR));
        fs::write(store.path().join(APPLICATION), &swapped[0]).unwrap();
        fs::write(store.path().join(SECOND_APPLICATION), &swapped[1]).unwrap();
        denied(&store, "probe");
        denied(&store, "probe-cancel");
        assert_eq!(writes(&store), [10, 11, 12, 13]);
    }
}

#[test]
fn losing_either_member_record_blocks_partial_readback_and_terminal_replay() {
    let (store, actual) = lost_confirmation(NativeHost::Panel, CUTS[1]);
    for terminal in [false, true] {
        for slot in [FIRST, SECOND] {
            let dir = store.path().join(slot.directory());
            let hidden = store.path().join("unavailable");
            fs::rename(&dir, &hidden).unwrap();
            denied(&store, "inspect-external");
            denied(&store, "probe-cancel");
            denied(&store, "probe");
            fs::rename(hidden, dir).unwrap();
        }
        if !terminal {
            assert_eq!(
                run(&store, "inspect-external", false).unwrap().readbacks,
                actual
            );
        }
        let result = run(&store, "retry-cancel", false).unwrap().outcome.unwrap();
        assert_eq!(result.end, FinishKind::Cancelled);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

#[test]
fn recording_or_rebuilding_the_second_receipt_rechecks_the_first_application() {
    for rebuild in [false, true] {
        let (store, actual) = committed_pair(NativeHost::Counter, CUTS[0]);
        store.write("selected.json", actual[1].receipt.as_ref().unwrap());
        let phase = if rebuild {
            kill_paused(&store, "record-synced", 12, PublicationPoint::FileSynced);
            "rebuild-external"
        } else {
            "record-external"
        };
        let inspected = run(&store, "inspect-external", false).unwrap();
        assert_eq!(inspected.readbacks, actual);
        let pending = store.read("group-ledger.json.pending");
        let first = store.read(APPLICATION);
        fs::remove_file(store.path().join(APPLICATION)).unwrap();
        denied(&store, phase);
        denied(&store, "inspect-external");
        assert_eq!(store.read("group-ledger.json.pending"), pending);
        fs::write(store.path().join(APPLICATION), first).unwrap();
        assert_eq!(run(&store, phase, false).unwrap().readbacks, actual);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

#[test]
fn checkpoint_member_order_is_checked_before_recording_both_receipts() {
    let (store, actual) = committed_pair(NativeHost::Counter, CUTS[0]);
    store.write("selected.json", actual[1].receipt.as_ref().unwrap());
    let mut image: Image = read(&store, "group-checkpoint.json").unwrap();
    image.members.swap(1, 2);
    store.write("group-checkpoint.json", &image);
    denied(&store, "record-external");
    denied(&store, "inspect-external");
    assert!(store.read("group-ledger.json.pending").is_empty());
}

#[test]
fn checkpoint_member_index_is_checked_before_returning_either_receipt() {
    let (store, _) = lost_confirmation(NativeHost::Panel, CUTS[1]);
    let mut image: Image = read(&store, "group-checkpoint.json").unwrap();
    image.members[1].index = 2;
    store.write("group-checkpoint.json", &image);
    denied(&store, "inspect-external");
    denied(&store, "probe-cancel");
}

#[test]
fn checkpoint_member_names_are_checked_even_on_terminal_replay() {
    let (store, _) = lost_confirmation(NativeHost::Panel, CUTS[1]);
    run(&store, "resume", false).unwrap().outcome.unwrap();
    let mut image: Image = read(&store, "group-checkpoint.json").unwrap();
    image.members[2].name = image.members[1].name.clone();
    store.write("group-checkpoint.json", &image);
    denied(&store, "probe");
    denied(&store, "probe-cancel");
}
