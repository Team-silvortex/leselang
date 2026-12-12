// Stop the application before it has even started staging the cancellation.
use super::*;
use PublicationPoint::{FileSynced, PartialWrite, Renamed};

const PENDING: &str = "member-cancel-intent.json.pending";
const LEDGER: &str = "group-ledger.json";
const INTENT_CUTS: [(&str, PublicationPoint); 3] = [
    ("intent-partial", PartialWrite),
    ("intent-synced", FileSynced),
    ("intent-renamed", Renamed),
];

fn interrupted_intent(phase: &str, point: PublicationPoint) -> (Store, Writer, Readback) {
    let (store, mut writer, sibling) = interrupted_all();
    let records = snapshots(&store);
    let prefix = store.read(LEDGER);
    let checkpoint = store.read("group-checkpoint.json");
    store.write("cancel-request.json", &snapshot(&store, FIRST).request);
    kill_paused(&store, phase, 11, point);
    assert!(writer.0.0.try_wait().unwrap().is_none());
    assert_eq!(snapshots(&store), records);
    assert_eq!(store.read(LEDGER), prefix);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert!(!store.path().join(FIRST.cancellation_stage()).exists());
    assert_eq!(store.path().join(MEMBER_INTENT).exists(), point == Renamed);
    assert_eq!(store.path().join(PENDING).exists(), point != Renamed);
    let bytes = store.read(if point == Renamed {
        MEMBER_INTENT
    } else {
        PENDING
    });
    assert!(!bytes.is_empty());
    assert_eq!(
        serde_json::from_slice::<MemberIntent>(&bytes).is_ok(),
        point != PartialWrite
    );
    assert_eq!(writes(&store), [10, 11, 12]);
    (store, writer, sibling)
}

#[test]
fn a_delayed_writer_cannot_commit_at_any_intent_publication_cut() {
    for (phase, point) in INTENT_CUTS {
        let (store, writer, sibling) = interrupted_intent(phase, point);
        let before = snapshots(&store);
        release(&store, FIRST);
        assert!(!writer_committed(&store, writer));
        denied(&store, "probe");
        denied(&store, "probe-cancel");
        assert_eq!(snapshots(&store), before);
        assert_eq!(snapshot(&store, SECOND).current, sibling);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

fn inspect_intent(store: &Store, sibling: &Readback) {
    let report = run(store, "inspect-external", false).unwrap();
    assert!(!report.refused, "cannot inspect an interrupted intent");
    assert!(report.outcome.is_none());
    let waiting = snapshot(store, FIRST).current;
    assert_eq!(waiting.state, "seedA");
    assert_eq!(waiting.writes, 0);
    assert!(waiting.receipt.is_none() && waiting.cancelled.is_none());
    assert_eq!(report.readbacks, [waiting, sibling.clone()]);
    assert_eq!(
        serde_json::to_value(report).unwrap()["publication"],
        "intent_interrupted"
    );
}

#[test]
fn inspection_distinguishes_an_unpublished_intent_from_a_confirmed_intent() {
    for (phase, point) in INTENT_CUTS {
        let (store, writer, sibling) = interrupted_intent(phase, point);
        let records = snapshots(&store);
        let name = if point == Renamed {
            MEMBER_INTENT
        } else {
            PENDING
        };
        let bytes = store.read(name);
        let prefix = store.read(LEDGER);
        store.set_granted(false).unwrap();
        refuse_readers(&store);
        store.set_granted(true).unwrap();
        for _ in 0..2 {
            if point == Renamed {
                inspect(
                    &store,
                    &[snapshot(&store, FIRST).current, sibling.clone()],
                    Recording::MemberInterrupted,
                );
            } else {
                inspect_intent(&store, &sibling);
                denied(&store, "reconcile-member");
            }
        }
        for phase in [
            "cancel-member",
            "record-cancellation",
            "record-external",
            "probe",
            "probe-cancel",
        ] {
            denied(&store, phase);
        }
        assert_eq!(snapshots(&store), records);
        assert_eq!(store.read(name), bytes);
        assert_eq!(store.read(LEDGER), prefix);
        kill_writer(&store, "application-b", writer.0);
    }
}

#[test]
fn losing_unpublished_intent_bytes_cannot_release_the_waiting_writer() {
    let (store, writer, sibling) = interrupted_intent("intent-synced", FileSynced);
    let before = snapshots(&store);
    fs::remove_file(store.path().join(PENDING)).unwrap();
    release(&store, FIRST);
    assert!(
        !writer_committed(&store, writer),
        "lost intent bytes let the original writer commit"
    );
    assert_eq!(snapshots(&store), before);
    inspect_intent(&store, &sibling);
    for phase in ["cancel-member", "reconcile-member", "probe", "probe-cancel"] {
        denied(&store, phase);
    }
    assert_eq!(writes(&store), [10, 11, 12]);
    confirm_intent(&store, &confirmation(&store, FIRST, &sibling));
    let seen = publication::reconcile_member(&store);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

const CONFIRMATION: &str = "confirmed-intent.json";

// The test driver is the application. Its decision comes from independent
// published snapshots and the live grant, never from pending bytes.
fn confirmation(store: &Store, target: Slot, sibling: &Readback) -> Value {
    serde_json::json!({
        "generation": store.live_grant().unwrap().generation(),
        "selection": {
            "waiting": snapshot(store, target),
            "committed": sibling.receipt.as_ref().unwrap()
        }
    })
}

fn confirm_intent(store: &Store, decision: &Value) {
    let records = snapshots(store);
    let ledger = store.read(LEDGER);
    let checkpoint = store.read("group-checkpoint.json");
    let seen = [
        snapshot(store, FIRST).current,
        snapshot(store, SECOND).current,
    ];
    store.write(CONFIRMATION, decision);
    let report = run(store, "confirm-intent", false).unwrap();
    assert!(
        !report.refused,
        "fresh application confirmation could not resolve the intent"
    );
    assert!(report.outcome.is_none());
    assert_eq!(report.publication, Some(Recording::MemberInterrupted));
    assert_eq!(report.readbacks, seen);
    assert_eq!(snapshots(store), records);
    assert_eq!(store.read(LEDGER), ledger);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert!(!store.path().join(PENDING).exists());
    assert_eq!(
        read::<Value>(store, MEMBER_INTENT).unwrap(),
        decision["selection"]
    );
    denied(store, "confirm-intent");
    denied(store, "probe-cancel");
    inspect(store, &seen, Recording::MemberInterrupted);
    assert_eq!(writes(store), [10, 11, 12]);
}

#[test]
fn only_fresh_application_confirmation_can_rebuild_an_unpublished_intent() {
    for (phase, point) in INTENT_CUTS {
        let (store, writer, sibling) = interrupted_intent(phase, point);
        let decision = confirmation(&store, FIRST, &sibling);
        if point == Renamed {
            let original = store.read(MEMBER_INTENT);
            store.write(CONFIRMATION, &decision);
            denied(&store, "confirm-intent");
            assert_eq!(store.read(MEMBER_INTENT), original);
        } else {
            denied(&store, "confirm-intent");
            if point == FileSynced {
                let mut wrong: Value = serde_json::from_slice(&store.read(PENDING)).unwrap();
                wrong["committed"]["id"] = "unpublished-receipt".into();
                store.write(PENDING, &wrong);
            }
            inspect_intent(&store, &sibling);
            confirm_intent(&store, &decision);
        }
        release(&store, FIRST);
        assert!(!writer_committed(&store, writer));
        let seen = publication::reconcile_member(&store);
        assert_eq!(seen[1], sibling);
        record_cancellation(&store, &seen);
        restart(&store, &seen);
    }
}

#[test]
fn intent_confirmation_binds_the_live_generation_and_both_published_outcomes() {
    let (store, writer, sibling) = interrupted_intent("intent-synced", FileSynced);
    let pending = store.read(PENDING);
    let before = snapshots(&store);
    let stale = confirmation(&store, FIRST, &sibling);
    store.write(CONFIRMATION, &stale);
    let refuse = || {
        denied(&store, "confirm-intent");
        assert_eq!(store.read(PENDING), pending);
        assert!(!store.path().join(MEMBER_INTENT).exists());
    };
    store.set_granted(false).unwrap();
    refuse();
    store.set_granted(true).unwrap();
    refuse();
    let fresh = confirmation(&store, FIRST, &sibling);
    assert_eq!(fresh["selection"], stale["selection"]);
    assert_ne!(fresh["generation"], stale["generation"]);

    // Even fully synced bytes cannot stand in for application confirmation.
    fs::write(store.path().join(CONFIRMATION), &pending).unwrap();
    refuse();
    store.write(CONFIRMATION, &fresh);
    let mut waiting = snapshot(&store, FIRST);
    waiting.writer_pid = std::process::id();
    store.write(APPLICATION, &waiting);
    refuse();
    fs::write(store.path().join(APPLICATION), &before[0]).unwrap();
    let other = SECOND.file("application/operation.json");
    let mut changed = snapshot(&store, SECOND);
    changed.current.receipt.as_mut().unwrap().id = "different-commit".into();
    store.write(&other, &changed);
    refuse();
    fs::write(store.path().join(&other), &before[1]).unwrap();
    store.write("cancel-request.json", &changed.request);
    refuse();
    store.write("cancel-request.json", &waiting.request);
    assert_eq!(snapshots(&store), before);
    confirm_intent(&store, &fresh);
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    assert_eq!(snapshots(&store), before);
}

#[test]
fn conflicting_publications_cannot_be_resolved_as_a_torn_intent() {
    let (store, writer, sibling) = interrupted_intent("intent-synced", FileSynced);
    let pending = store.read(PENDING);
    let records = snapshots(&store);
    let decision = confirmation(&store, FIRST, &sibling);
    store.write(CONFIRMATION, &decision);
    for name in [
        MEMBER_INTENT.to_owned(),
        format!("{APPLICATION}.pending"),
        FIRST.cancellation_stage(),
        SECOND.cancel_hold(),
    ] {
        let path = store.path().join(name);
        assert!(!path.exists());
        fs::write(&path, &pending).unwrap();
        refuse_readers(&store);
        denied(&store, "confirm-intent");
        assert_eq!(fs::read(&path).unwrap(), pending);
        assert_eq!(store.read(PENDING), pending);
        fs::remove_file(path).unwrap();
    }
    assert_eq!(snapshots(&store), records);
    fs::write(store.path().join(PENDING), []).unwrap();
    inspect_intent(&store, &sibling);
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    confirm_intent(&store, &decision);
}

#[test]
fn an_invalid_hold_blocks_writing_without_inviting_recovery() {
    let (store, writer, sibling) = interrupted_intent("intent-partial", PartialWrite);
    let records = snapshots(&store);
    let pending = store.read(PENDING);
    let hold = store.path().join(FIRST.cancel_hold());
    assert!(fs::read(&hold).unwrap().is_empty());
    store.write(CONFIRMATION, &confirmation(&store, FIRST, &sibling));
    fs::write(&hold, &pending).unwrap();
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    refuse_readers(&store);
    denied(&store, "confirm-intent");
    assert_eq!(store.read(PENDING), pending);
    assert_eq!(snapshots(&store), records);
}

#[test]
fn a_hold_for_the_second_member_keeps_the_first_commit_intact() {
    let (store, caller) = outstanding();
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    let committed = commit(&store, FIRST, "application-b", b);
    kill_writer(&store, "overlap", caller);
    let waiting = snapshot(&store, SECOND);
    store.write("cancel-request.json", &waiting.request);
    let decision = confirmation(&store, SECOND, &committed);
    store.write(CONFIRMATION, &decision);
    denied(&store, "confirm-intent");
    kill_paused(&store, "intent-partial", 12, PartialWrite);
    inspect(
        &store,
        &[committed.clone(), waiting.current],
        Recording::IntentInterrupted,
    );
    release(&store, SECOND);
    assert!(finish(&store, "application-c", false, c).unwrap().refused);
    confirm_intent(&store, &decision);
    let seen = publication::reconcile_member(&store);
    assert_eq!(seen[0], committed);
    assert_eq!(seen[1].writes, 0);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

#[test]
fn interruption_during_intent_confirmation_preserves_the_same_hold() {
    for (phase, point) in [
        ("confirm-intent-partial", PartialWrite),
        ("confirm-intent-synced", FileSynced),
        ("confirm-intent-renamed", Renamed),
    ] {
        let (store, writer, sibling) = interrupted_intent("intent-partial", PartialWrite);
        let records = snapshots(&store);
        let original = store.read(LEDGER);
        let decision = confirmation(&store, FIRST, &sibling);
        store.write(CONFIRMATION, &decision);
        kill_paused(&store, phase, 11, point);
        assert!(store.read(&FIRST.cancel_hold()).is_empty());
        assert_eq!(store.read(LEDGER), original);
        assert_eq!(snapshots(&store), records);
        assert!(!store.path().join(FIRST.cancellation_stage()).exists());
        release(&store, FIRST);
        assert!(!writer_committed(&store, writer));
        if point == Renamed {
            assert!(!store.path().join(PENDING).exists());
            denied(&store, "confirm-intent");
        } else {
            let pending = store.read(PENDING);
            assert_eq!(
                serde_json::from_slice::<MemberIntent>(&pending).is_ok(),
                point == FileSynced
            );
            inspect_intent(&store, &sibling);
            denied(&store, "reconcile-member");
            confirm_intent(&store, &decision);
        }
        assert_eq!(
            read::<Value>(&store, MEMBER_INTENT).unwrap(),
            decision["selection"]
        );
        let seen = publication::reconcile_member(&store);
        record_cancellation(&store, &seen);
        restart(&store, &seen);
    }
}

#[test]
fn an_old_owner_cannot_borrow_a_new_intent_confirmation_after_regrant() {
    let (store, writer, sibling) = interrupted_intent("intent-synced", FileSynced);
    let pending = store.read(PENDING);
    let before = snapshots(&store);
    let phase = "hold-confirm-intent";
    let (mut owner, log) = spawn(&store, phase);
    let marker = "intent-confirm-ready.json";
    wait_for_marker(&store, &mut owner, &log, marker);
    assert_eq!(read::<u32>(&store, marker).unwrap(), owner.0.id());
    store.set_granted(false).unwrap();
    store.set_granted(true).unwrap();
    let fresh = confirmation(&store, FIRST, &sibling);
    store.write(CONFIRMATION, &fresh);
    denied(&store, "confirm-intent");
    store.write("release-owner", &true);
    let stale = finish(&store, phase, false, (owner, log)).unwrap();
    assert!(stale.refused && stale.outcome.is_none() && stale.readbacks.is_empty());
    assert_eq!(store.read(PENDING), pending);
    assert_eq!(snapshots(&store), before);
    assert!(!store.path().join(MEMBER_INTENT).exists());
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    confirm_intent(&store, &fresh);
    let seen = publication::reconcile_member(&store);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}
