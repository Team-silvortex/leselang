// Kill the recorder after the external application and original caller
// have both exited. The driver never supplies any local receipt bytes.
use super::*;
use PublicationPoint::{FileSynced, PartialWrite, Renamed};

const LEDGER: &str = "group-ledger.json";
const PENDING: &str = "group-ledger.json.pending";

fn stop_recorder(host: NativeHost, cut: Cut, point: PublicationPoint) -> (Store, Readback) {
    let (store, actual) = interrupted(host, cut, true);
    let before = store.read(LEDGER);
    let application = store.read(APPLICATION);
    let checkpoint = store.read("group-checkpoint.json");
    store.write("selected.json", actual.receipt.as_ref().unwrap());
    let phase = match point {
        PartialWrite => "record-partial",
        FileSynced => "record-synced",
        Renamed => "record-renamed",
        _ => unreachable!(),
    };
    kill_paused(&store, phase, 11, point);
    assert_eq!(store.read(APPLICATION), application);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert_eq!(actual.writes, 1);
    assert_eq!(writes(&store), [10, 11]);
    if point == Renamed {
        assert!(!store.path().join(PENDING).exists());
        assert_eq!(ledger(&store).replies.last().unwrap().serial, 11);
    } else {
        let pending = store.read(PENDING);
        assert!(!pending.is_empty());
        assert_eq!(
            serde_json::from_slice::<Ledger>(&pending).is_ok(),
            point == FileSynced
        );
        assert_eq!(store.read(LEDGER), before);
        assert_eq!(ledger(&store).replies.last().unwrap().serial, 10);
    }
    (store, actual)
}

#[test]
fn only_renaming_the_recorded_row_publishes_the_selected_receipt() {
    for point in [PartialWrite, FileSynced, Renamed] {
        stop_recorder(NativeHost::Counter, CUTS[0], point);
    }
}

#[test]
fn inspection_after_a_recording_crash_does_not_promote_even_a_synced_row() {
    for point in [PartialWrite, FileSynced] {
        let (store, actual) = stop_recorder(NativeHost::Counter, CUTS[0], point);
        let before = store.read(LEDGER);
        let pending = store.read(PENDING);
        let application = store.read(APPLICATION);
        store.set_granted(false).unwrap();
        refused(&store, "inspect-external");
        store.set_granted(true).unwrap();
        for _ in 0..2 {
            let seen = run(&store, "inspect-external", false).unwrap();
            assert!(
                !seen.refused && seen.outcome.is_none(),
                "cannot inspect after {point:?}"
            );
            assert_eq!(seen.readbacks.as_slice(), std::slice::from_ref(&actual));
            assert_eq!(seen.publication, Some(Recording::Interrupted));
        }
        refused_without_writing(&store);
        refused(&store, "probe-cancel");
        refused(&store, "record-external");
        assert_eq!(store.read(LEDGER), before);
        assert_eq!(store.read(PENDING), pending);
        assert_eq!(store.read(APPLICATION), application);
        assert_eq!(writes(&store), [10, 11]);
    }
}

#[test]
fn explicit_rebuild_uses_the_live_receipt_and_never_the_interrupted_file() {
    for point in [PartialWrite, FileSynced] {
        let (store, actual) = stop_recorder(NativeHost::Counter, CUTS[1], point);
        let application = store.read(APPLICATION);
        let selected = actual.receipt.unwrap();
        if point == FileSynced {
            // These bytes parse, but do not match the application's receipt.
            let mut candidate: Ledger = serde_json::from_slice(&store.read(PENDING)).unwrap();
            candidate.replies.last_mut().unwrap().reply =
                Counter::encode(&ScalarValue::Integer(42));
            candidate.state = 42.into();
            store.write(PENDING, &candidate);
        }
        store.set_granted(false).unwrap();
        refused(&store, "rebuild-external");
        store.set_granted(true).unwrap();
        let mut changed = selected.clone();
        changed.id.push('x');
        store.write("selected.json", &changed);
        refused(&store, "rebuild-external");
        store.write("selected.json", &selected);
        fs::remove_file(store.path().join(APPLICATION)).unwrap();
        refused(&store, "rebuild-external");
        fs::write(store.path().join(APPLICATION), &application).unwrap();
        let report = run(&store, "rebuild-external", false).unwrap();
        assert!(
            !report.refused && report.outcome.is_none(),
            "rebuild failed at {point:?}"
        );
        let saved = ledger(&store);
        assert_eq!(saved.state, actual.state);
        assert_eq!(saved.replies.last().unwrap().reply, selected.reply);
        assert_eq!(saved.replies.iter().filter(|r| r.serial == 11).count(), 1);
        assert!(!store.path().join(PENDING).exists());
        assert_eq!(store.read(APPLICATION), application);
        assert_eq!(writes(&store), [10, 11]);
    }
}

#[test]
fn a_lost_confirmation_is_read_back_without_replaying_the_record_command() {
    for cut in CUTS {
        let (store, actual) = stop_recorder(NativeHost::Panel, cut, Renamed);
        let published = store.read(LEDGER);
        let application = store.read(APPLICATION);
        // The UI's selection is transient. A published receipt must stand on its own.
        fs::remove_file(store.path().join("selected.json")).unwrap();
        store.set_granted(false).unwrap();
        assert!(run(&store, "inspect-external", false).unwrap().refused);
        refused_without_writing(&store);
        store.set_granted(true).unwrap();
        for _ in 0..2 {
            let seen = run(&store, "inspect-external", false).unwrap();
            assert!(
                !seen.refused && seen.outcome.is_none(),
                "published receipt became unreadable"
            );
            assert_eq!(seen.readbacks.as_slice(), std::slice::from_ref(&actual));
            assert_eq!(
                serde_json::to_value(seen).unwrap()["publication"],
                "recorded"
            );
        }
        store.write("selected.json", actual.receipt.as_ref().unwrap());
        for phase in ["record-external", "rebuild-external"] {
            assert!(run(&store, phase, false).unwrap().refused);
        }
        assert_eq!(store.read(LEDGER), published);
        assert_eq!(store.read(APPLICATION), application);
        assert_eq!(writes(&store), [10, 11]);
    }
}

#[test]
fn reopening_cannot_substitute_a_different_receipt_with_the_same_result() {
    for cut in CUTS {
        let (store, _) = stop_recorder(NativeHost::Counter, cut, Renamed);
        let original = store.read(APPLICATION);
        let mut changed: Application = read(&store, APPLICATION).unwrap();
        let receipt = changed.current.receipt.as_mut().unwrap();
        receipt.id.push('x');
        store.write("selected.json", receipt);
        store.write(APPLICATION, &changed);
        assert!(run(&store, "inspect-external", false).unwrap().refused);
        refused_without_writing(&store);
        assert!(run(&store, "probe-cancel", false).unwrap().refused);
        assert_eq!(writes(&store), [10, 11]);
        fs::write(store.path().join(APPLICATION), &original).unwrap();
        let done = run(&store, "resume", false).unwrap().outcome.unwrap();
        assert_eq!(
            done,
            live_with_groups::<Counter>(10_000, cut.kind(), &PRIOR)
        );
        store.write(APPLICATION, &changed);
        refused_without_writing(&store);
        fs::write(store.path().join(APPLICATION), original).unwrap();
        assert_eq!(run(&store, "resume", false).unwrap().outcome, Some(done));
        assert_eq!(writes(&store), [10, 11, 12, 13]);
    }
}

#[test]
fn losing_the_reservation_does_not_prove_either_commit_or_non_dispatch() {
    let (store, _) = stop_recorder(NativeHost::Panel, CUTS[1], FileSynced);
    fs::remove_file(store.path().join(PENDING)).unwrap();
    assert!(run(&store, "inspect-external", false).unwrap().refused);
    refused_without_writing(&store);
    assert_eq!(ledger(&store).replies.last().unwrap().serial, 10);
}

#[test]
fn interrupted_recording_preserves_each_host_write_and_the_original_fuel() {
    fn check<P: GroupProfile>(host: NativeHost) {
        for cut in CUTS {
            for point in [PartialWrite, FileSynced, Renamed] {
                for cancel in [false, true] {
                    let (store, actual) = stop_recorder(host, cut, point);
                    let application = store.read(APPLICATION);
                    let checkpoint = store.read("group-checkpoint.json");
                    store.set_granted(false).unwrap();
                    let denied = run(&store, "inspect-external", false).unwrap();
                    assert!(
                        denied.refused
                            && denied.readbacks.is_empty()
                            && denied.publication.is_none()
                    );
                    store.set_granted(true).unwrap();
                    let seen = run(&store, "inspect-external", false).unwrap();
                    assert_eq!(seen.readbacks.as_slice(), std::slice::from_ref(&actual));
                    if point == Renamed {
                        assert_eq!(seen.publication, Some(Recording::Recorded));
                    } else {
                        assert_eq!(seen.publication, Some(Recording::Interrupted));
                        let rebuilt = run(&store, "rebuild-external", false).unwrap();
                        assert_eq!(rebuilt.publication, Some(Recording::Recorded));
                        assert!(rebuilt.outcome.is_none());
                    }
                    let saved = ledger(&store);
                    let row = saved.replies.last().unwrap();
                    assert_eq!(row.receipt_id.as_ref(), Some(&actual.receipt.unwrap().id));
                    assert_eq!(row.serial, 11);
                    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
                    assert_eq!(writes(&store), [10, 11]);
                    verify_final_choice::<P>(&store, cut, cancel, &checkpoint);
                    assert_eq!(store.read(APPLICATION), application);
                }
            }
        }
    }
    check::<Counter>(NativeHost::Counter);
    check::<Panel>(NativeHost::Panel);
}
