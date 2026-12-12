// Stop the application before the cancellation replaces the original
// zero-write snapshot. The parent ledger still has an empty reservation.
use super::*;
use PublicationPoint::{FileSynced, PartialWrite};

const STAGED: &str = "member-11/application/operation.json.cancel.pending";
const LEDGER: &str = "group-ledger.json";

fn interrupted_member(point: PublicationPoint) -> (Store, Writer, Readback) {
    let (store, mut writer, sibling) = interrupted_all();
    let records = snapshots(&store);
    let ledger = store.read(LEDGER);
    let checkpoint = store.read("group-checkpoint.json");
    store.write("cancel-request.json", &snapshot(&store, FIRST).request);
    let phase = match point {
        PartialWrite => "cancel-member-partial",
        FileSynced => "cancel-member-synced",
        _ => unreachable!(),
    };
    kill_paused(&store, phase, 11, point);
    assert!(writer.0.0.try_wait().unwrap().is_none());
    assert_eq!(snapshots(&store), records);
    assert_eq!(store.read(LEDGER), ledger);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert!(store.read("group-ledger.json.pending").is_empty());
    let pending = store.read(STAGED);
    assert!(!pending.is_empty());
    assert_eq!(
        serde_json::from_slice::<Application>(&pending).is_ok(),
        point == FileSynced
    );
    assert_eq!(writes(&store), [10, 11, 12]);
    (store, writer, sibling)
}

#[test]
fn an_interrupted_application_cancellation_keeps_the_writer_fenced() {
    for point in [PartialWrite, FileSynced] {
        let (store, writer, sibling) = interrupted_member(point);
        let pending = store.read(STAGED);
        let records = snapshots(&store);
        release(&store, FIRST);
        assert!(
            !writer_committed(&store, writer),
            "the interrupted cancellation let the old write through"
        );
        assert_eq!(snapshots(&store), records);
        assert_eq!(store.read(STAGED), pending);
        assert_eq!(snapshot(&store, SECOND).current, sibling);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

fn inspect_unsettled(store: &Store, sibling: &Readback) {
    let report = run(store, "inspect-external", false).unwrap();
    assert!(!report.refused && report.outcome.is_none());
    assert_eq!(report.readbacks.len(), 2);
    assert_eq!(report.readbacks[1], *sibling);
    let waiting = &report.readbacks[0];
    assert_eq!(waiting.state, "seedA");
    assert_eq!(waiting.writes, 0);
    assert!(waiting.receipt.is_none() && waiting.cancelled.is_none());
    assert_eq!(
        serde_json::to_value(report).unwrap()["publication"],
        "member_interrupted"
    );
}

#[test]
fn inspection_distinguishes_unpublished_cancellation_from_an_ordinary_wait() {
    for point in [PartialWrite, FileSynced] {
        let (store, writer, sibling) = interrupted_member(point);
        let before = snapshots(&store);
        let stage = store.read(STAGED);
        let prefix = store.read(LEDGER);
        store.set_granted(false).unwrap();
        refuse_readers(&store);
        store.set_granted(true).unwrap();
        for _ in 0..2 {
            inspect_unsettled(&store, &sibling);
        }
        if point == FileSynced {
            let candidate: Application = serde_json::from_slice(&stage).unwrap();
            assert!(candidate.current.cancelled.is_some());
            store.write("selected.json", &selection(&[candidate.current, sibling]));
        }
        for phase in [
            "probe",
            "probe-cancel",
            "record-external",
            "record-cancellation",
            "rebuild-cancellation",
            "cancel-member",
            "application-b",
        ] {
            denied(&store, phase);
        }
        assert_eq!(store.read(STAGED), stage);
        assert_eq!(store.read(LEDGER), prefix);
        assert_eq!(snapshots(&store), before);
        kill_writer(&store, "application-b", writer.0);
    }
}

#[test]
fn removing_temporary_bytes_does_not_rearm_the_original_writer() {
    let (store, writer, sibling) = interrupted_member(FileSynced);
    let records = snapshots(&store);
    fs::remove_file(store.path().join(STAGED)).unwrap();
    release(&store, FIRST);
    assert!(
        !writer_committed(&store, writer),
        "the writer ran after its temporary file disappeared"
    );
    inspect_unsettled(&store, &sibling);
    denied(&store, "cancel-member");
    assert_eq!(snapshots(&store), records);
    let seen = reconcile_member(&store);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

pub(super) fn reconcile_member(store: &Store) -> Vec<Readback> {
    let ledger = store.read(LEDGER);
    let checkpoint = store.read("group-checkpoint.json");
    let before = snapshots(store);
    let report = run(store, "reconcile-member", false).unwrap();
    assert!(
        !report.refused,
        "the application could not resolve its interrupted cancellation"
    );
    assert!(report.outcome.is_none());
    assert_eq!(report.publication, Some(Recording::Reserved));
    assert_eq!(report.readbacks.len(), 2);
    for (i, slot) in [FIRST, SECOND].into_iter().enumerate() {
        let mut actual = snapshot(store, slot);
        assert_eq!(actual.current, report.readbacks[i]);
        if actual.current.writes == 0 {
            let proof = actual.current.cancelled.take().unwrap();
            assert!(!proof.id.is_empty());
            assert_eq!(proof.request, actual.request);
            assert!(actual.current.receipt.is_none());
            assert!(
                !store
                    .path()
                    .join(slot.file("application/operation.json.cancel.pending"))
                    .exists()
            );
        }
        assert_eq!(serde_json::to_vec(&actual).unwrap(), before[i]);
    }
    assert_eq!(store.read(LEDGER), ledger);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert_eq!(writes(store), [10, 11, 12]);
    report.readbacks
}

#[test]
fn only_explicit_reconciliation_can_issue_fresh_cancellation_evidence() {
    for point in [PartialWrite, FileSynced] {
        let (store, writer, sibling) = interrupted_member(point);
        let mut discarded = None;
        if point == FileSynced {
            let mut staged: Application = serde_json::from_slice(&store.read(STAGED)).unwrap();
            let id = &mut staged.current.cancelled.as_mut().unwrap().id;
            discarded = Some(id.clone());
            *id = "unpublished".into();
            store.write(STAGED, &staged);
            store.write(
                "selected.json",
                &selection(&[staged.current, sibling.clone()]),
            );
        }
        inspect_unsettled(&store, &sibling);
        let seen = reconcile_member(&store);
        assert_eq!(seen[1], sibling);
        let proof = seen[0].cancelled.as_ref().unwrap();
        assert_ne!(Some(&proof.id), discarded.as_ref());
        assert_ne!(proof.id, "unpublished");
        release(&store, FIRST);
        assert!(!writer_committed(&store, writer));
        for phase in [
            "cancel-member",
            "reconcile-member",
            "record-cancellation",
            "probe-cancel",
        ] {
            denied(&store, phase);
        }
        inspect(&store, &seen, Recording::Reserved);
        record_cancellation(&store, &seen);
        restart(&store, &seen);
    }
}

#[test]
fn reconciliation_requires_both_original_records_and_an_explicit_target() {
    let (store, writer, sibling) = interrupted_member(FileSynced);
    let stage = store.read(STAGED);
    let before = snapshots(&store);
    let intent = store.read(MEMBER_INTENT);
    let request = store.read("cancel-request.json");
    let other = SECOND.file("application/operation.json");
    let refuse = || {
        let records = snapshots(&store);
        denied(&store, "reconcile-member");
        assert_eq!(snapshots(&store), records);
        assert_eq!(store.read(STAGED), stage);
    };
    fs::remove_file(store.path().join("cancel-request.json")).unwrap();
    refuse();
    store.write("cancel-request.json", &snapshot(&store, SECOND).request);
    refuse();
    fs::write(store.path().join("cancel-request.json"), request).unwrap();

    let mut changed = snapshot(&store, SECOND);
    changed.current.receipt.as_mut().unwrap().id = "same-state-new-receipt".into();
    store.write(&other, &changed);
    refuse_readers(&store);
    refuse();
    fs::write(store.path().join(&other), &before[1]).unwrap();
    let mut changed = snapshot(&store, FIRST);
    changed.writer_pid = std::process::id();
    store.write(APPLICATION, &changed);
    refuse_readers(&store);
    refuse();
    fs::write(store.path().join(APPLICATION), &before[0]).unwrap();

    // An ordinary interrupted application write has unknown effects.
    let ordinary = store.path().join(format!("{APPLICATION}.pending"));
    fs::write(&ordinary, &stage).unwrap();
    refuse_readers(&store);
    refuse();
    assert_eq!(fs::read(&ordinary).unwrap(), stage);
    fs::remove_file(ordinary).unwrap();
    fs::remove_file(store.path().join(MEMBER_INTENT)).unwrap();
    refuse_readers(&store);
    refuse();
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    fs::write(store.path().join(MEMBER_INTENT), intent).unwrap();
    assert_eq!(snapshots(&store), before);
    inspect_unsettled(&store, &sibling);
    reconcile_member(&store);
}

#[test]
fn interrupted_cancellation_of_the_second_member_preserves_the_first_receipt() {
    let (store, caller) = outstanding();
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    let committed = commit(&store, FIRST, "application-b", b);
    kill_writer(&store, "overlap", caller);
    let waiting = snapshot(&store, SECOND);
    store.write("cancel-request.json", &waiting.request);
    denied(&store, "reconcile-member");
    kill_paused(&store, "cancel-member-synced", 12, FileSynced);
    inspect(
        &store,
        &[committed.clone(), waiting.current],
        Recording::MemberInterrupted,
    );
    release(&store, SECOND);
    assert!(finish(&store, "application-c", false, c).unwrap().refused);
    let seen = reconcile_member(&store);
    assert_eq!(seen[0], committed);
    assert_eq!(seen[1].writes, 0);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}

#[test]
fn another_interruption_during_reconciliation_keeps_the_original_intent() {
    use PublicationPoint::Renamed;
    for (phase, point) in [
        ("reconcile-member-partial", PartialWrite),
        ("reconcile-member-synced", FileSynced),
        ("reconcile-member-renamed", Renamed),
    ] {
        let (store, writer, sibling) = interrupted_member(FileSynced);
        let intent = store.read(MEMBER_INTENT);
        let records = snapshots(&store);
        let ledger = store.read(LEDGER);
        let original: Application = serde_json::from_slice(&store.read(STAGED)).unwrap();
        kill_paused(&store, phase, 11, point);
        release(&store, FIRST);
        assert!(!writer_committed(&store, writer));
        assert_eq!(store.read(MEMBER_INTENT), intent);
        assert_eq!(store.read(LEDGER), ledger);
        denied(&store, "probe-cancel");
        let seen = if point == Renamed {
            denied(&store, "reconcile-member");
            vec![snapshot(&store, FIRST).current, sibling.clone()]
        } else {
            assert_eq!(snapshots(&store), records);
            inspect_unsettled(&store, &sibling);
            reconcile_member(&store)
        };
        assert_ne!(seen[0].cancelled, original.current.cancelled);
        assert_eq!(seen[1], sibling);
        inspect(&store, &seen, Recording::Reserved);
        record_cancellation(&store, &seen);
        restart(&store, &seen);
    }
}

#[test]
fn a_recovery_owner_cannot_reconcile_under_a_later_grant() {
    let (store, writer, sibling) = interrupted_member(PartialWrite);
    let before = snapshots(&store);
    let staged = store.read(STAGED);
    let phase = "hold-reconcile-member";
    let (mut child, log) = spawn(&store, phase);
    let marker = "member-reconcile-ready.json";
    wait_for_marker(&store, &mut child, &log, marker);
    assert_eq!(read::<u32>(&store, marker).unwrap(), child.0.id());
    denied(&store, "reconcile-member");
    store.set_granted(false).unwrap();
    store.set_granted(true).unwrap();
    store.write("release-owner", &true);
    let stale = finish(&store, phase, false, (child, log)).unwrap();
    assert!(stale.refused && stale.outcome.is_none() && stale.readbacks.is_empty());
    store.set_granted(false).unwrap();
    denied(&store, "reconcile-member");
    release(&store, FIRST);
    assert!(!writer_committed(&store, writer));
    assert_eq!(snapshots(&store), before);
    assert_eq!(store.read(STAGED), staged);
    store.set_granted(true).unwrap();
    inspect_unsettled(&store, &sibling);
    let seen = reconcile_member(&store);
    record_cancellation(&store, &seen);
    restart(&store, &seen);
}
