use super::*;

mod report_handoff {
    include!("native_report_handoff.rs");
}

// Lose both original replies, recover them in reverse order, then kill
// the process recording the pair in the parent ledger.
fn interrupted_recording(point: PublicationPoint) -> Store {
    interrupted_recording_with_budget(point, 10_000)
}

fn interrupted_recording_with_budget(point: PublicationPoint, budget: u64) -> Store {
    let store = both_interrupted_with_budget(budget);
    let before = panels(&store);
    let checkpoint = store.read("group-checkpoint.json");
    let prefix = store.read("group-ledger.json");
    store.write(CONFIRMED, &pair_confirmation(&store, SECOND));
    let first = run(&store, RECONCILE, false).unwrap();
    assert_eq!(first.publication, Some(Recording::WriteInterrupted));
    store.write(
        CONFIRMED,
        &confirmation(&store, FIRST, &first.readbacks[1], "seedB"),
    );
    let pair = reconcile_once(&store, FIRST, &first.readbacks[1]);
    let records = snapshots(&store);
    fs::remove_file(store.path().join(CONFIRMED)).unwrap();
    store.write("selected.json", &by_completion(&pair));
    let phase = match point {
        PartialWrite => "record-partial",
        FileSynced => "record-synced",
        Renamed => "record-renamed",
        _ => unreachable!(),
    };
    kill_paused(&store, phase, SECOND.0, point);
    if point != Renamed {
        let staged = store.read("group-ledger.json.pending");
        assert!(!staged.is_empty());
        assert_eq!(
            serde_json::from_slice::<Ledger>(&staged).is_ok(),
            point == FileSynced
        );
        inspect(&store, &pair, Recording::Interrupted);
        for phase in ["probe", "probe-cancel", "record-external", RECONCILE] {
            denied(&store, phase);
        }
        assert_eq!(store.read("group-ledger.json.pending"), staged);
        assert_eq!(store.read("group-ledger.json"), prefix);
        let report = run(&store, "rebuild-external", false).unwrap();
        assert_eq!(report.publication, Some(Recording::Recorded));
        assert_eq!(report.readbacks, pair);
        assert!(report.outcome.is_none());
    }
    fs::remove_file(store.path().join("selected.json")).unwrap();
    inspect(&store, &pair, Recording::Recorded);
    assert_ordered(&store, &pair);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert_eq!(snapshots(&store), records);
    assert_eq!(panels(&store), before);
    store
}

// Preserve the evidence before either contender can enter recovery.
struct Evidence {
    checkpoint: Vec<u8>,
    prefix: Ledger,
    panels: [Vec<u8>; 2],
    operations: [Vec<u8>; 2],
}

impl Evidence {
    fn capture(store: &Store) -> Self {
        Self {
            checkpoint: store.read("group-checkpoint.json"),
            prefix: ledger(store),
            panels: panels(store),
            operations: snapshots(store),
        }
    }

    fn verify(&self, store: &Store, done: &Finished) {
        let saved = ledger(store);
        assert_eq!(saved.terminal.as_ref(), Some(done));
        assert!(saved.replies.starts_with(&self.prefix.replies));
        let mut trace = vec![10, 11, 12];
        if done.end == FinishKind::Cancelled {
            let image: Image = serde_json::from_slice(&self.checkpoint).unwrap();
            assert!(saved.cancellation_requested && done.value.is_none());
            assert_eq!(done.remaining, image.remaining);
            assert_eq!(saved.state, "seedC");
        } else {
            assert!(!saved.cancellation_requested);
            let job: Job = read(store, "process-job.json").unwrap();
            assert_eq!(
                *done,
                live_with_groups::<Panel>(job.budget, job.cut.kind(), &job.predecessors)
            );
            assert_eq!(saved.state, "seedC!");
            trace.push(13);
        }
        assert_eq!(
            saved.replies[6..]
                .iter()
                .map(|r| r.serial)
                .collect::<Vec<_>>(),
            trace
        );
        let bytes = store.read("group-ledger.json");
        for phase in ["probe", "probe-cancel"] {
            let replay = run(store, phase, false).unwrap();
            assert!(!replay.refused);
            assert_eq!(replay.outcome.as_ref(), Some(done));
            assert_eq!(store.read("group-ledger.json"), bytes);
            assert_eq!(writes(store), trace);
        }
        assert_eq!(store.read("group-checkpoint.json"), self.checkpoint);
        assert_eq!(panels(store), self.panels);
        assert_eq!(snapshots(store), self.operations);
        assert!(!store.path().join("group-ledger.json.pending").exists());
    }
}

#[test]
fn the_parent_has_one_decision_after_each_recording_interruption() {
    for point in [PartialWrite, FileSynced, Renamed] {
        for (phase, contender, expected) in [
            ("hold-cancel", "probe", FinishKind::Cancelled),
            ("hold-successor", "probe-cancel", FinishKind::Completed),
            ("hold-finish", "probe-cancel", FinishKind::Completed),
        ] {
            let store = interrupted_recording(point);
            let evidence = Evidence::capture(&store);
            let (mut owner, log) = held(&store, phase);
            if phase == "hold-finish" {
                assert_eq!(writes(&store), [10, 11, 12, 13]);
            } else {
                assert_eq!(writes(&store), [10, 11, 12]);
            }
            assert!(ledger(&store).terminal.is_none());
            denied(&store, contender);
            assert!(owner.0.try_wait().unwrap().is_none());
            store.write("release-owner", &true);
            let winner = finish(&store, phase, false, (owner, log)).unwrap();
            assert!(!winner.refused);
            let done = winner.outcome.unwrap();
            assert_eq!(done.end, expected);
            evidence.verify(&store, &done);
        }
    }
}

#[test]
fn simultaneous_opposite_requests_may_only_observe_the_same_terminal() {
    for point in [PartialWrite, FileSynced, Renamed] {
        let store = interrupted_recording(point);
        let evidence = Evidence::capture(&store);
        let workers =
            ["race-left", "race-cancel"].map(|phase| (phase, held_at(&store, phase, phase)));
        assert!(ledger(&store) == evidence.prefix);
        store.write("release-owner", &true);
        let reports = workers.map(|(phase, worker)| finish(&store, phase, false, worker).unwrap());
        assert_ne!(reports[0].pid, reports[1].pid);
        let done = ledger(&store).terminal.unwrap();
        // The winner must have executed its own request. A late reader
        // may also return that terminal, even if it asked for the opposite.
        let winner = usize::from(done.end == FinishKind::Cancelled);
        assert!(!reports[winner].refused);
        for report in reports {
            assert_eq!(report.outcome.as_ref(), (!report.refused).then_some(&done));
        }
        evidence.verify(&store, &done);
    }
}

#[test]
fn a_late_cancellation_cannot_refund_an_already_committed_successor() {
    let store = interrupted_recording(FileSynced);
    let evidence = Evidence::capture(&store);
    let checkpoint: Image = read(&store, "group-checkpoint.json").unwrap();
    let expected = live_with_groups::<Panel>(10_000, CUTS[1].kind(), &PRIOR);
    assert!(expected.remaining < checkpoint.remaining);
    let (owner, _) = held(&store, "hold-finish");
    assert_eq!(writes(&store), [10, 11, 12, 13]);
    let saved = ledger(&store);
    assert_eq!(saved.state, "seedC!");
    assert_eq!(saved.replies.last().unwrap().serial, 13);
    assert!(!saved.cancellation_requested && saved.terminal.is_none());
    denied(&store, "probe-cancel");
    kill_writer(&store, "hold-finish", owner);
    let late = run(&store, "probe-cancel", false).unwrap();
    assert!(
        late.refused && late.outcome.is_none(),
        "late cancellation after 13 returned {:?}, checkpoint Fuel {}, uninterrupted Fuel {}",
        late.outcome,
        checkpoint.remaining,
        expected.remaining
    );
    assert!(ledger(&store) == saved);
    let resumed = run(&store, "resume", false).unwrap();
    assert_eq!(resumed.outcome.as_ref(), Some(&expected));
    evidence.verify(&store, &expected);
}

#[test]
fn one_unit_of_fuel_separates_success_and_failure_after_the_last_write() {
    let kind = CUTS[1].kind();
    let cost = 10_000 - live_with_groups::<Panel>(10_000, kind, &PRIOR).remaining;
    for (budget, end, remaining) in [
        (cost - 1, FinishKind::Failed, 1),
        (cost, FinishKind::Completed, 0),
    ] {
        let expected = live_with_groups::<Panel>(budget, kind, &PRIOR);
        assert_eq!(expected.end, end);
        assert_eq!(expected.remaining, remaining);
        let store = interrupted_recording_with_budget(FileSynced, budget);
        let evidence = Evidence::capture(&store);
        let image: Image = read(&store, "group-checkpoint.json").unwrap();
        let (owner, _) = held(&store, "hold-finish");
        kill_writer(&store, "hold-finish", owner);
        let saved = ledger(&store);
        assert!(saved.terminal.is_none() && !saved.cancellation_requested);
        assert_eq!(saved.replies.last().unwrap().serial, 13);
        assert_eq!(saved.state, "seedC!");
        assert_eq!(writes(&store), [10, 11, 12, 13]);
        denied(&store, "probe-cancel");
        store.set_granted(false).unwrap();
        denied(&store, "probe");
        denied(&store, "probe-cancel");
        store.set_granted(true).unwrap();
        assert!(ledger(&store) == saved);
        let done = run(&store, "resume", false).unwrap().outcome.unwrap();
        assert_eq!(done, expected);
        evidence.verify(&store, &done);
        assert!(done.remaining < image.remaining);
    }
}

#[test]
fn a_verified_result_cannot_cross_revocation_before_delivery() {
    let kind = CUTS[1].kind();
    let cost = 10_000 - live_with_groups::<Panel>(10_000, kind, &PRIOR).remaining;
    for budget in [cost, cost - 1] {
        for regrant_early in [false, true] {
            let store = interrupted_recording_with_budget(FileSynced, budget);
            let evidence = Evidence::capture(&store);
            let expected = live_with_groups::<Panel>(budget, kind, &PRIOR);
            assert_eq!(
                run(&store, "resume", false).unwrap().outcome.as_ref(),
                Some(&expected)
            );
            let published = store.read("group-ledger.json");
            let phase = "hold-report-probe";
            let (mut reader, log) = held(&store, phase);
            let path = store.path().join(reader.report_name());
            assert!(!path.exists());
            store.set_granted(false).unwrap();
            denied(&store, "probe");
            if regrant_early {
                store.set_granted(true).unwrap();
                // The old reader has finished recovery. A new one need not wait for its report.
                assert_eq!(
                    run(&store, "probe", false).unwrap().outcome.as_ref(),
                    Some(&expected)
                );
            }
            assert!(reader.0.try_wait().unwrap().is_none());
            assert!(!path.exists());
            store.write("release-owner", &true);
            let stale = finish(&store, phase, false, (reader, log)).unwrap();
            assert!(
                stale.refused
                    && stale.outcome.is_none()
                    && stale.readbacks.is_empty()
                    && stale.publication.is_none(),
                "revoked reader delivered {:?} (early regrant: {regrant_early})",
                stale.outcome
            );
            if !regrant_early {
                denied(&store, "probe-cancel");
                store.set_granted(true).unwrap();
            }
            assert_eq!(store.read("group-ledger.json"), published);
            evidence.verify(&store, &expected);
        }
    }
}

#[test]
fn the_final_cached_reply_still_requires_the_readers_original_grant() {
    let kind = CUTS[1].kind();
    let cost = 10_000 - live_with_groups::<Panel>(10_000, kind, &PRIOR).remaining;
    for budget in [cost, cost - 1] {
        let store = interrupted_recording_with_budget(FileSynced, budget);
        let evidence = Evidence::capture(&store);
        let expected = live_with_groups::<Panel>(budget, kind, &PRIOR);
        assert_eq!(
            run(&store, "resume", false).unwrap().outcome.as_ref(),
            Some(&expected)
        );
        let published = store.read("group-ledger.json");
        // This pause is inside verification, before releasing recovery.
        let reader = held(&store, "hold-finish");
        store.set_granted(false).unwrap();
        store.set_granted(true).unwrap();
        denied(&store, "probe-cancel");
        store.write("release-owner", &true);
        let stale = finish(&store, "hold-finish", false, reader).unwrap();
        assert!(stale.refused && stale.outcome.is_none());
        assert_eq!(store.read("group-ledger.json"), published);
        evidence.verify(&store, &expected);
    }
}

#[test]
fn a_cancelled_terminal_cannot_be_delivered_under_a_later_grant() {
    let cost = 10_000 - live_with_groups::<Panel>(10_000, CUTS[1].kind(), &PRIOR).remaining;
    let store = interrupted_recording_with_budget(FileSynced, cost);
    let evidence = Evidence::capture(&store);
    let expected = run(&store, "probe-cancel", false).unwrap().outcome.unwrap();
    assert_eq!(expected.end, FinishKind::Cancelled);
    let published = store.read("group-ledger.json");
    let phase = "hold-report-probe-cancel";
    let reader = held(&store, phase);
    store.set_granted(false).unwrap();
    denied(&store, "probe");
    store.set_granted(true).unwrap();
    store.write("release-owner", &true);
    let stale = finish(&store, phase, false, reader).unwrap();
    assert!(stale.refused && stale.outcome.is_none());
    assert_eq!(store.read("group-ledger.json"), published);
    evidence.verify(&store, &expected);
}

#[test]
fn a_synced_report_holds_authority_until_publication_or_process_exit() {
    let phase = "hold-publish-probe";
    for interrupt in [false, true] {
        let store = interrupted_recording(FileSynced);
        let evidence = Evidence::capture(&store);
        let done = run(&store, "resume", false).unwrap().outcome.unwrap();
        let published = store.read("group-ledger.json");
        let (reader, log) = held(&store, phase);
        let name = reader.report_name();
        let path = store.path().join(&name);
        let pending = format!("{name}.pending");
        let staged = store.read(&pending);
        let grant = store.read("grant.json");
        assert!(!path.exists());
        assert!(store.set_granted(false).is_err());
        assert_eq!(store.read("grant.json"), grant);
        if interrupt {
            kill_writer(&store, phase, reader);
        } else {
            store.write("release-owner", &true);
            let report = finish(&store, phase, false, (reader, log)).unwrap();
            assert!(!report.refused);
            assert_eq!(report.outcome.as_ref(), Some(&done));
            assert_eq!(store.read(&name), staged);
            assert!(!store.path().join(&pending).exists());
        }
        store.set_granted(false).unwrap();
        denied(&store, "probe");
        store.set_granted(true).unwrap();
        evidence.verify(&store, &done);
        assert_eq!(store.read("group-ledger.json"), published);
        if interrupt {
            assert!(!path.exists());
            assert_eq!(store.read(&pending), staged);
        }
    }
}
