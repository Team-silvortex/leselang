// The host controls when each external request is allowed to commit.
use super::*;

mod cancellation {
    include!("native_external_cancellation.rs");
}
mod write_publication {
    include!("native_external_write_publication.rs");
}

fn outstanding() -> (Store, ChildGuard) {
    outstanding_with_budget(10_000)
}

fn outstanding_with_budget(budget: u64) -> (Store, ChildGuard) {
    let store = handoff::prepare_with_budget(NativeHost::Panel, CUTS[1], Tamper::None, budget);
    let caller = waiting(&store, FIRST, "overlap");
    assert_eq!(
        writes(&store),
        [10, 11, 12],
        "All should issue both requests before any reply"
    );
    let image: Image = read(&store, "group-checkpoint.json").unwrap();
    for (slot, member) in [FIRST, SECOND].into_iter().zip(&image.members[1..]) {
        let request: ExternalRequest = read(&store, &slot.file("request.json")).unwrap();
        assert_eq!(request.serial, member.serial);
        assert_eq!(request.call, member.call);
        assert_eq!(request.execution, image.execution);
        assert_eq!(request.revision, image.revision);
        assert!(!store.path().join(slot.file("application")).exists());
    }
    assert_eq!(ledger(&store).state, "seedA");
    assert!(store.read("group-ledger.json.pending").is_empty());
    (store, caller)
}

#[test]
fn only_independent_all_members_can_be_in_flight_together() {
    for (host, cut) in [(NativeHost::Panel, CUTS[0]), (NativeHost::Counter, CUTS[1])] {
        let store = prepare_job(host, cut, Tamper::None);
        let caller = waiting(&store, FIRST, "overlap");
        assert_eq!(writes(&store), [10, 11]);
        assert!(!store.path().join(SECOND.directory()).exists());
        kill_writer(&store, "overlap", caller);
        refused_without_writing(&store);
    }
    let (store, caller) = outstanding();
    kill_writer(&store, "overlap", caller);
    denied(&store, "inspect-external");
    refused_without_writing(&store);
}

type Writer = (ChildGuard, std::path::PathBuf);

fn snapshot(store: &Store, slot: Slot) -> Application {
    read(store, &slot.file("application/operation.json")).unwrap()
}

fn started(store: &Store, slot: Slot, phase: &str) -> Writer {
    let (mut child, log) = spawn(store, phase);
    let marker = slot.file("application-ready.json");
    wait_for_marker(store, &mut child, &log, &marker);
    let app = snapshot(store, slot);
    assert_eq!(app.writer_pid, child.0.id());
    assert_eq!(app.request.serial, slot.0);
    assert_eq!(app.before, "seedA");
    assert_eq!(app.current.state, app.before);
    assert_eq!(app.current.writes, 0);
    assert!(app.current.receipt.is_none());
    (child, log)
}

fn release(store: &Store, slot: Slot) {
    fs::File::create_new(store.path().join(slot.file("commit"))).unwrap();
}

fn commit(store: &Store, slot: Slot, phase: &str, (mut child, log): Writer) -> Readback {
    release(store, slot);
    let marker = slot.file("committed.json");
    wait_for_marker(store, &mut child, &log, &marker);
    let pid = kill_writer(store, phase, child);
    let app = snapshot(store, slot);
    assert_eq!(app.writer_pid, pid);
    assert_eq!(app.current.writes, 1);
    assert_eq!(app.current.receipt.as_ref().unwrap().request, app.request);
    app.current
}

fn interrupted_all() -> (Store, Writer, Readback) {
    let (store, caller) = outstanding();
    let first = started(&store, FIRST, "application-b");
    let second = started(&store, SECOND, "application-c");
    let committed = commit(&store, SECOND, "application-c", second);
    assert_eq!(committed.state, "seedC");
    kill_writer(&store, "overlap", caller);
    assert_eq!(snapshot(&store, FIRST).current.writes, 0);
    assert_eq!(ledger(&store).replies.last().unwrap().serial, 10);
    assert_eq!(writes(&store), [10, 11, 12]);
    (store, first, committed)
}

#[test]
fn the_second_writer_can_commit_while_the_first_is_still_waiting() {
    let (store, first, second) = interrupted_all();
    let later = commit(&store, FIRST, "application-b", first);
    assert_eq!(later.state, "seedB");
    assert_eq!(snapshot(&store, SECOND).current, second);
    assert_eq!(ledger(&store).state, "seedA");
    assert_eq!(writes(&store), [10, 11, 12]);
}

fn inspect(store: &Store, expected: &[Readback], state: Recording) {
    let before = store.read("group-ledger.json");
    let report = run(store, "inspect-external", false).unwrap();
    assert!(
        !report.refused,
        "the independent member snapshots were not readable"
    );
    assert!(report.outcome.is_none());
    assert_eq!(report.readbacks, expected);
    assert_eq!(report.publication, Some(state));
    assert_eq!(store.read("group-ledger.json"), before);
}

#[test]
fn a_committed_later_member_cannot_settle_its_unresolved_sibling() {
    let (store, first, second) = interrupted_all();
    let earlier = snapshot(&store, FIRST).current;
    assert_eq!(earlier.state, "seedA");
    let partial = [earlier, second];
    store.write("selected.json", partial[1].receipt.as_ref().unwrap());
    for _ in 0..2 {
        inspect(&store, &partial, Recording::Reserved);
        for phase in ["record-external", "probe", "probe-cancel"] {
            denied(&store, phase);
        }
    }
    assert_eq!(snapshot(&store, FIRST).current, partial[0]);
    assert_eq!(snapshot(&store, SECOND).current, partial[1]);
    assert!(store.read("group-ledger.json.pending").is_empty());
    assert_eq!(writes(&store), [10, 11, 12]);
    kill_writer(&store, "application-b", first.0);
}

#[test]
fn a_missing_second_target_cannot_downgrade_the_batch_to_a_single_request() {
    let (store, caller) = outstanding();
    let first = started(&store, FIRST, "application-b");
    let snapshot = commit(&store, FIRST, "application-b", first);
    kill_writer(&store, "overlap", caller);
    fs::rename(
        store.path().join(SECOND.directory()),
        store.path().join("offline"),
    )
    .unwrap();
    store.write("selected.json", snapshot.receipt.as_ref().unwrap());
    denied(&store, "record-external");
    denied(&store, "inspect-external");
    assert_eq!(ledger(&store).replies.last().unwrap().serial, 10);
    assert!(store.read("group-ledger.json.pending").is_empty());
}

fn completed_all() -> (Store, [Readback; 2]) {
    let (store, first, c) = interrupted_all();
    let partial = [snapshot(&store, FIRST).current, c.clone()];
    inspect(&store, &partial, Recording::Reserved);
    denied(&store, "probe");
    let b = commit(&store, FIRST, "application-b", first);
    assert_eq!(b.state, "seedB");
    let actual = [b, c];
    inspect(&store, &actual, Recording::Reserved);
    assert_eq!(writes(&store), [10, 11, 12]);
    (store, actual)
}

fn by_completion(actual: &[Readback; 2]) -> [&Receipt; 2] {
    [1, 0].map(|i| actual[i].receipt.as_ref().unwrap())
}

fn assert_ordered(store: &Store, actual: &[Readback; 2]) {
    let saved = ledger(store);
    assert!(!saved.cancellation_requested && saved.terminal.is_none());
    let received: Vec<_> = saved
        .replies
        .iter()
        .filter(|row| row.receipt_id.is_some())
        .collect();
    assert_eq!(received.len(), 2);
    for (i, row) in received.iter().enumerate() {
        let receipt = actual[i].receipt.as_ref().unwrap();
        assert_eq!(row.serial, 11 + i as u64);
        assert_eq!(row.receipt_id.as_ref(), Some(&receipt.id));
        assert_eq!(row.reply, receipt.reply);
    }
    assert_eq!(writes(store), [10, 11, 12]);
    assert!(!store.path().join("group-ledger.json.pending").exists());
}

#[test]
fn reverse_completion_requires_both_original_receipts_before_publishing_in_member_order() {
    let (store, actual) = completed_all();
    let [c, b] = by_completion(&actual);
    store.write("selected.json", b);
    denied(&store, "record-external");
    store.write("selected.json", &[c, c]);
    denied(&store, "record-external");
    let mut swapped = [c.clone(), b.clone()];
    let [left, right] = &mut swapped;
    std::mem::swap(&mut left.id, &mut right.id);
    store.write("selected.json", &swapped);
    denied(&store, "record-external");
    store.write("selected.json", &[c, b]);
    let report = run(&store, "record-external", false).unwrap();
    assert_eq!(report.publication, Some(Recording::Recorded));
    assert_eq!(report.readbacks, actual);
    assert!(report.outcome.is_none());
    assert_ordered(&store, &actual);
}

fn snapshots(store: &Store) -> [Vec<u8>; 2] {
    [FIRST, SECOND].map(|slot| store.read(&slot.file("application/operation.json")))
}

#[test]
fn interrupted_pair_publication_reopens_in_declaration_order_and_preserves_fuel() {
    use PublicationPoint::{FileSynced, PartialWrite, Renamed};
    for (phase, point) in [
        ("record-renamed", Renamed),
        ("record-partial", PartialWrite),
        ("record-synced", FileSynced),
    ] {
        for cancel in [false, true] {
            let (store, actual) = completed_all();
            let checkpoint = store.read("group-checkpoint.json");
            let prefix = store.read("group-ledger.json");
            let records = snapshots(&store);
            store.write("selected.json", &by_completion(&actual));
            kill_paused(&store, phase, 12, point);
            store.set_granted(false).unwrap();
            for refused in [
                "inspect-external",
                "probe",
                "probe-cancel",
                "rebuild-external",
            ] {
                denied(&store, refused);
            }
            store.set_granted(true).unwrap();
            if point != Renamed {
                assert_eq!(store.read("group-ledger.json"), prefix);
                inspect(&store, &actual, Recording::Interrupted);
                denied(&store, "probe");
                denied(&store, "probe-cancel");
                let report = run(&store, "rebuild-external", false).unwrap();
                assert_eq!(report.readbacks, actual);
                assert_eq!(report.publication, Some(Recording::Recorded));
            }
            fs::remove_file(store.path().join("selected.json")).unwrap();
            assert_ordered(&store, &actual);
            inspect(&store, &actual, Recording::Recorded);
            denied(&store, "record-external");
            assert_eq!(store.read("group-checkpoint.json"), checkpoint);
            assert_eq!(snapshots(&store), records);
            verify_final_choice::<Panel>(&store, CUTS[1], cancel, &checkpoint);
            assert_eq!(
                ledger(&store).state,
                if cancel { "seedC" } else { "seedC!" }
            );
            assert_eq!(snapshots(&store), records);
        }
    }
}

#[test]
fn regrant_cannot_release_an_old_writer_after_its_sibling_committed() {
    let (store, first, second) = interrupted_all();
    let records = snapshots(&store);
    store.set_granted(false).unwrap();
    denied(&store, "inspect-external");
    store.set_granted(true).unwrap();
    release(&store, FIRST);
    let report = finish(&store, "application-b", false, first).unwrap();
    assert!(report.refused && report.outcome.is_none());
    let zero = snapshot(&store, FIRST).current;
    assert_eq!(zero.writes, 0);
    inspect(&store, &[zero, second], Recording::Reserved);
    denied(&store, "probe");
    denied(&store, "probe-cancel");
    assert_eq!(snapshots(&store), records);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn duplicate_delivery_cannot_replace_the_waiting_writer_or_its_committed_sibling() {
    let (store, first, second) = interrupted_all();
    let records = snapshots(&store);
    for phase in ["application-c", "application-b"] {
        denied(&store, phase);
        assert_eq!(snapshots(&store), records);
    }
    let b = commit(&store, FIRST, "application-b", first);
    inspect(&store, &[b, second], Recording::Reserved);
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn a_delayed_delivery_cannot_start_under_a_replacement_grant() {
    let (store, caller) = outstanding();
    kill_writer(&store, "overlap", caller);
    store.set_granted(false).unwrap();
    store.set_granted(true).unwrap();
    let (mut child, log) = spawn(&store, "application-c");
    release(&store, SECOND);
    let deadline = Instant::now() + Duration::from_secs(30);
    while child.0.try_wait().unwrap().is_none() {
        assert!(
            !store.path().join(SECOND.file("committed.json")).exists(),
            "a delayed request committed under a replacement grant"
        );
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(
        finish(&store, "application-c", false, (child, log))
            .unwrap()
            .refused
    );
    assert!(!store.path().join(SECOND.file("application")).exists());
    assert_eq!(ledger(&store).state, "seedA");
    assert_eq!(writes(&store), [10, 11, 12]);
}

#[test]
fn seq_waits_for_a_published_first_receipt_before_issuing_the_second() {
    let cut = CUTS[0];
    let store = prepare_job(NativeHost::Panel, cut, Tamper::None);
    let checkpoint = store.read("group-checkpoint.json");
    let b = interrupt_member(&store, FIRST, "overlap", true);
    assert_eq!(writes(&store), [10, 11]);
    assert!(!store.path().join(SECOND.directory()).exists());
    denied(&store, "probe");
    store.write("selected.json", b.current.receipt.as_ref().unwrap());
    assert_eq!(
        run(&store, "record-external", false).unwrap().readbacks,
        [b.current]
    );
    assert!(!store.path().join(SECOND.directory()).exists());
    let c = interrupt_member(&store, SECOND, "external-next", true);
    assert_eq!(c.before, "seedB");
    store.write("selected.json", c.current.receipt.as_ref().unwrap());
    assert_eq!(
        run(&store, "record-external", false).unwrap().publication,
        Some(Recording::Recorded)
    );
    verify_final_choice::<Panel>(&store, cut, false, &checkpoint);
}
