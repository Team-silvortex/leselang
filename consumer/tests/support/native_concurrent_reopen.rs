// Distinct phase names isolate each worker's report and output file.
use super::*;

mod revocation {
    include!("native_revocation.rs");
}

#[test]
fn delivery_distinguishes_grant_contention_from_a_replacement_grant() {
    let phase = "hold-report-resume";
    for replace in [false, true] {
        let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
        let (mut owner, log) = held(&store, phase);
        let saved = store.read("group-ledger.json");
        let done = live_with_groups::<Counter>(10_000, CUTS[0].kind(), &PRIOR);
        assert_eq!(ledger(&store).terminal.as_ref(), Some(&done));
        // A competing opener briefly owns the grant lock after the
        // winner releases recovery, before the winner can send its report.
        let reader = store.live_grant().unwrap().enter().unwrap();
        store.write("release-owner", &true);
        wait_for_marker(&store, &mut owner, &log, "delivery-busy.json");
        assert!(!store.path().join(owner.report_name()).exists());
        drop(reader);
        if replace {
            store.set_granted(false).unwrap();
            store.set_granted(true).unwrap();
        }
        store.write("retry-delivery", &true);
        let reply = finish(&store, phase, false, (owner, log)).unwrap();
        assert_eq!(
            reply.refused, replace,
            "an unchanged grant must still deliver the winner's result"
        );
        assert_eq!(reply.outcome.as_ref(), (!replace).then_some(&done));
        assert_eq!(run(&store, "probe", false).unwrap().outcome, Some(done));
        assert_eq!(store.read("group-ledger.json"), saved);
        assert_eq!(writes(&store), [10, 11, 12, 13]);
    }
}

#[test]
fn simultaneous_readers_of_one_checkpoint_dispatch_each_member_once() {
    fn check<P: GroupProfile>(host: NativeHost) {
        for cut in CUTS {
            let store = prepare_job(host, cut, Tamper::None);
            let checkpoint = store.read("group-checkpoint.json");
            let left = held_at(&store, "race-left", "race-left");
            let right = held_at(&store, "race-right", "race-right");
            assert!(writes(&store).is_empty());
            fs::File::create(store.path().join("release-owner")).unwrap();
            let reports = [
                finish(&store, "race-left", false, left).unwrap(),
                finish(&store, "race-right", false, right).unwrap(),
            ];
            assert_ne!(reports[0].pid, reports[1].pid);
            let expected = live_with_groups::<P>(10_000, cut.kind(), &PRIOR);
            // A late entrant may already be reading the committed terminal.
            assert!(reports.iter().any(|report| !report.refused));
            for report in reports {
                assert_eq!(
                    report.outcome.as_ref(),
                    (!report.refused).then_some(&expected)
                );
            }
            assert_eq!(store.read("group-checkpoint.json"), checkpoint);
            assert_eq!(writes(&store), [10, 11, 12, 13]);
            let log = ledger(&store);
            assert_eq!(log.replies.len(), 10);
            assert_eq!(log.terminal.as_ref(), Some(&expected));
            assert_eq!(
                run(&store, "resume", false).unwrap().outcome,
                Some(expected)
            );
            assert_eq!(writes(&store), [10, 11, 12, 13]);
        }
    }
    check::<Counter>(NativeHost::Counter);
    check::<Panel>(NativeHost::Panel);
}

fn compete<P: GroupProfile>(host: NativeHost, phase: &str, contender: &str) {
    for cut in CUTS {
        let store = prepare_job(host, cut, Tamper::None);
        let checkpoint = store.read("group-checkpoint.json");
        let (mut first, path) = held(&store, phase);
        let before = store.read("group-ledger.json");
        assert!(!store.path().join("group-ledger.json.pending").exists());
        let second = run(&store, contender, false).unwrap();
        assert_ne!(first.0.id(), second.pid);
        assert!(first.0.try_wait().unwrap().is_none());
        let after = store.read("group-ledger.json");
        fs::File::create(store.path().join("release-owner")).unwrap();
        let owner = finish(&store, phase, false, (first, path))
            .unwrap()
            .outcome
            .unwrap();

        // The final file alone would hide both a repeated dispatch and an
        // earlier writer's receipts lost to a stale snapshot.
        let log = ledger(&store);
        let calls = writes(&store);
        assert_eq!(
            log.replies[6..]
                .iter()
                .map(|r| r.serial)
                .collect::<Vec<_>>(),
            calls
        );
        if let Some(reported) = &second.outcome {
            assert_eq!(
                reported, &owner,
                "one execution reported two terminal outcomes"
            );
        }
        assert!(second.refused && second.outcome.is_none());
        assert!(before == after, "contender changed the ledger");
        assert_eq!(log.terminal.as_ref(), Some(&owner));
        assert_eq!(store.read("group-checkpoint.json"), checkpoint);
        if phase == "hold-cancel" {
            assert!(calls.is_empty());
            assert!(log.cancellation_requested);
            assert_eq!(owner.end, FinishKind::Cancelled);
            assert!(owner.value.is_none());
        } else {
            assert_eq!(calls, [10, 11, 12, 13]);
            assert!(!log.cancellation_requested);
            assert_eq!(owner, live_with_groups::<P>(10_000, cut.kind(), &PRIOR));
        }
        let committed = store.read("group-ledger.json");
        assert_eq!(run(&store, "resume", false).unwrap().outcome, Some(owner));
        assert_eq!(writes(&store), calls);
        assert_eq!(store.read("group-ledger.json"), committed);
    }
}

#[test]
fn competing_recovery_does_not_repeat_dispatch_after_the_ledger_check() {
    compete::<Counter>(NativeHost::Counter, "hold-dispatch", "probe");
    compete::<Panel>(NativeHost::Panel, "hold-dispatch", "probe");
}

#[test]
fn competing_resume_cannot_lose_its_receipts_to_a_stale_cancellation() {
    compete::<Counter>(NativeHost::Counter, "hold-cancel", "probe");
    compete::<Panel>(NativeHost::Panel, "hold-cancel", "probe");
}

#[test]
fn competing_cancellation_and_completion_cannot_report_conflicting_outcomes() {
    compete::<Counter>(NativeHost::Counter, "hold-finish", "probe-cancel");
    compete::<Panel>(NativeHost::Panel, "hold-finish", "probe-cancel");
}

#[test]
fn competing_atomic_recovery_keeps_both_effects_once() {
    fn check<P: GroupProfile>(host: NativeHost) {
        let store = Store::new();
        job(&store, host, CUTS[0], PRIOR, 10_000, Tamper::None);
        fs::File::create(store.path().join("dispatch.log")).unwrap();
        let first = held(&store, "hold-atomic");
        let before = store.read("ledger.json");
        let second = run(&store, "probe-atomic", false).unwrap();
        let after = store.read("ledger.json");
        fs::File::create(store.path().join("release-owner")).unwrap();
        let owner = finish(&store, "hold-atomic", false, first).unwrap();
        assert_ne!(owner.pid, second.pid);
        assert_eq!(writes(&store), [1, 2]);
        assert!(second.refused && second.outcome.is_none());
        assert_eq!(before, after);
        let done = owner.outcome.unwrap();
        assert_eq!(done.value, Some(P::expected()));
        assert_eq!(done.remaining, complete::<P>(10_000).unwrap());
        let committed = store.read("ledger.json");
        let replay = run(&store, "probe-atomic", false).unwrap();
        assert_eq!(replay.outcome, Some(done));
        assert_eq!(store.read("ledger.json"), committed);
        assert_eq!(writes(&store), [1, 2]);
    }
    check::<Counter>(NativeHost::Counter);
    check::<Panel>(NativeHost::Panel);
}

#[test]
fn unrelated_execution_can_finish_while_another_recovery_is_paused() {
    let first = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let other = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let owner = held(&first, "hold-dispatch");
    let completed = run(&other, "resume", false).unwrap();
    assert_eq!(writes(&other), [10, 11, 12, 13]);
    assert!(writes(&first).is_empty());
    fs::File::create(first.path().join("release-owner")).unwrap();
    let resumed = finish(&first, "hold-dispatch", false, owner).unwrap();
    assert_eq!(resumed.outcome, completed.outcome);
    assert_eq!(writes(&first), [10, 11, 12, 13]);
}

#[test]
fn ownership_survives_ledger_rename_and_is_released_on_process_death() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            let store = prepared(host, cut, 10, PublicationPoint::Renamed);
            let (mut writer, path) = spawn(&store, "kill-write");
            wait_for_marker(&store, &mut writer, &path, "kill-ready.json");
            let marker: (u32, u64, PublicationPoint) =
                serde_json::from_slice(&store.read("kill-ready.json")).unwrap();
            assert_eq!(marker, (writer.0.id(), 10, PublicationPoint::Renamed));
            assert_eq!(writes(&store), [10]);
            assert!(!store.path().join("group-ledger.json.pending").exists());
            refused_without_writing(&store);
            kill_writer(&store, "kill-write", writer);
            let done = run(&store, "resume", false).unwrap().outcome.unwrap();
            assert_eq!(done.end, FinishKind::Completed);
            assert_eq!(run(&store, "resume", false).unwrap().outcome, Some(done));
            assert_eq!(writes(&store), [10, 11, 12, 13]);
        }
    }
}
