// A published parent checkpoint can legitimately lag application commits.
use super::*;

mod concurrent {
    include!("native_concurrent_reopen.rs");
}

pub(super) fn writes(store: &Store) -> Vec<u64> {
    String::from_utf8(store.read("dispatch.log"))
        .unwrap()
        .lines()
        .map(|line| line.parse().unwrap())
        .collect()
}

pub(super) const CUTS: [Cut; 2] = [
    Cut::Seq {
        accepted: 0,
        phase: SeqPhase::Awaiting,
    },
    Cut::All {
        dispatched: 0,
        mask: 0,
    },
];
pub(super) const PRIOR: [GroupKind; 2] = [GroupKind::Sequence, GroupKind::Parallel];

fn prepared(host: NativeHost, cut: Cut, serial: u64, point: PublicationPoint) -> Store {
    prepare_job(host, cut, Tamper::KillWrite(serial, point))
}

pub(super) fn prepare_job(host: NativeHost, cut: Cut, tamper: Tamper) -> Store {
    prepare_with_budget(host, cut, tamper, 10_000)
}

pub(super) fn prepare_with_budget(
    host: NativeHost,
    cut: Cut,
    tamper: Tamper,
    budget: u64,
) -> Store {
    let store = Store::new();
    job(&store, host, cut, PRIOR, budget, tamper);
    run(&store, "prepare", false).unwrap();
    assert_eq!(ledger(&store).replies.len(), 6);
    fs::File::create(store.path().join("dispatch.log")).unwrap();
    store
}

pub(super) fn refused_without_writing(store: &Store) {
    let before = store.read("group-ledger.json");
    let seen = writes(store);
    let reader = run(store, "probe", false).unwrap();
    assert_eq!(
        writes(store),
        seen,
        "a refused recovery must not dispatch a suffix"
    );
    assert!(
        reader.refused && reader.outcome.is_none(),
        "unexpected readback: {:?}",
        reader.outcome
    );
    assert_eq!(store.read("group-ledger.json"), before);
}

#[test]
fn old_parent_checkpoint_reconciles_commits_after_process_death() {
    fn check<P: GroupProfile>(host: NativeHost, expected_state: Value) {
        for cut in CUTS {
            let expected = live_with_groups::<P>(10_000, cut.kind(), &PRIOR);
            for serial in 10..=13 {
                let store = prepared(host, cut, serial, PublicationPoint::Renamed);
                let old = store.read("group-checkpoint.json");
                let killed = kill_paused(&store, "kill-write", serial, PublicationPoint::Renamed);
                assert_eq!(writes(&store), (10..=serial).collect::<Vec<_>>());
                let saved = ledger(&store);
                assert_eq!(saved.replies.last().unwrap().serial, serial);
                assert!(saved.terminal.is_none());
                assert_eq!(store.read("group-checkpoint.json"), old);
                job(&store, host, cut, PRIOR, 10_000, Tamper::Authority);
                refused_without_writing(&store);
                job(&store, host, cut, PRIOR, 10_000, Tamper::None);
                let resumed = run(&store, "resume", false).unwrap();
                assert_ne!(killed, resumed.pid);
                assert_eq!(resumed.outcome.as_ref(), Some(&expected));
                let committed = store.read("group-ledger.json");
                let replay = run(&store, "resume", false).unwrap();
                assert_ne!(resumed.pid, replay.pid);
                assert_eq!(replay.outcome, resumed.outcome);
                assert_eq!(store.read("group-ledger.json"), committed);
                assert_eq!(ledger(&store).state, expected_state);
                assert_eq!(writes(&store), [10, 11, 12, 13]);
            }
        }
    }
    check::<Counter>(NativeHost::Counter, 43.into());
    check::<Panel>(NativeHost::Panel, "seedC!".into());
}

#[test]
fn a_crash_at_dispatch_requires_reconciliation_even_before_the_first_receipt_byte() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            for point in [
                PublicationPoint::AfterDispatch,
                PublicationPoint::BeforeDispatch,
            ] {
                let store = prepared(host, cut, 10, point);
                let before = store.read("group-ledger.json");
                kill_paused(&store, "kill-write", 10, point);
                assert_eq!(store.read("group-ledger.json"), before);
                assert_eq!(
                    writes(&store),
                    if point == PublicationPoint::AfterDispatch {
                        vec![10]
                    } else {
                        vec![]
                    }
                );
                refused_without_writing(&store);
                assert!(store.read("group-ledger.json.pending").is_empty());
            }
        }
    }
}

#[test]
fn unresolved_write_publication_blocks_restart_and_redispatch() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            for point in [PublicationPoint::PartialWrite, PublicationPoint::FileSynced] {
                let store = prepared(host, cut, 10, point);
                let before = store.read("group-ledger.json");
                kill_paused(&store, "kill-write", 10, point);
                let pending = store.read("group-ledger.json.pending");
                assert_eq!(store.read("group-ledger.json"), before);
                assert_eq!(writes(&store), [10]);
                refused_without_writing(&store);
                assert_eq!(store.read("group-ledger.json.pending"), pending);
            }
        }
    }
}

#[test]
fn wrong_member_receipt_cannot_advance_an_old_checkpoint() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            let store = prepared(host, cut, 10, PublicationPoint::Renamed);
            kill_paused(&store, "kill-write", 10, PublicationPoint::Renamed);
            let mut saved = ledger(&store);
            // Correct pending serial and input, valid type, but another member's result.
            saved.replies[6].reply = saved.replies[1].reply.clone();
            store.write("group-ledger.json", &saved);
            refused_without_writing(&store);
        }
    }
}

#[test]
fn foreign_receipt_cannot_satisfy_the_same_serial_and_input() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            let a = prepared(host, cut, 10, PublicationPoint::Renamed);
            let b = prepared(host, cut, 10, PublicationPoint::Renamed);
            for store in [&a, &b] {
                kill_paused(store, "kill-write", 10, PublicationPoint::Renamed);
            }
            let mut saved = ledger(&a);
            saved.replies[6] = ledger(&b).replies.pop().unwrap();
            a.write("group-ledger.json", &saved);
            refused_without_writing(&a);
        }
    }
}

#[test]
fn cancellation_on_restart_keeps_the_committed_child_and_blocks_the_successor() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            let store = prepared(host, cut, 12, PublicationPoint::Renamed);
            kill_paused(&store, "kill-write", 12, PublicationPoint::Renamed);
            let committed = effects(&store);
            let checkpoint: Image =
                serde_json::from_slice(&store.read("group-checkpoint.json")).unwrap();
            let cancelled = run(&store, "retry-cancel", false).unwrap().outcome.unwrap();
            assert_eq!(cancelled.end, FinishKind::Cancelled);
            assert_eq!(cancelled.remaining, checkpoint.remaining);
            assert!(cancelled.value.is_none());
            assert_eq!(
                run(&store, "resume", false).unwrap().outcome,
                Some(cancelled)
            );
            assert_eq!(effects(&store), committed);
            assert_eq!(writes(&store), [10, 11, 12]);
        }
    }
}

#[test]
fn a_committed_successor_excludes_old_checkpoint_cancellation_records() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            let store = prepared(host, cut, 13, PublicationPoint::Renamed);
            kill_paused(&store, "kill-write", 13, PublicationPoint::Renamed);
            let checkpoint: Image =
                serde_json::from_slice(&store.read("group-checkpoint.json")).unwrap();
            let mut saved = ledger(&store);
            assert_eq!(saved.replies.last().unwrap().serial, 13);
            assert!(saved.terminal.is_none());
            // A previous writer could persist this obsolete cancellation
            // alongside the successor, with or without a terminal reply.
            saved.cancellation_requested = true;
            for terminal in [true, false] {
                saved.terminal = terminal.then_some(Finished {
                    end: FinishKind::Cancelled,
                    value: None,
                    remaining: checkpoint.remaining,
                });
                store.write("group-ledger.json", &saved);
                for phase in ["probe", "probe-cancel"] {
                    let report = run(&store, phase, false).unwrap();
                    assert!(
                        report.refused && report.outcome.is_none(),
                        "replayed obsolete cancellation via {phase}: {:?}",
                        report.outcome
                    );
                    assert!(ledger(&store) == saved);
                    assert_eq!(writes(&store), [10, 11, 12, 13]);
                }
            }
        }
    }
}

#[test]
fn a_terminal_from_the_neighboring_fuel_budget_cannot_replace_the_real_outcome() {
    fn check<P: GroupProfile>(host: NativeHost) {
        for cut in CUTS {
            let kind = cut.kind();
            let cost = 10_000 - live_with_groups::<P>(10_000, kind, &PRIOR).remaining;
            let failed = live_with_groups::<P>(cost - 1, kind, &PRIOR);
            let completed = live_with_groups::<P>(cost, kind, &PRIOR);
            assert_eq!(failed.end, FinishKind::Failed);
            assert_eq!(completed.end, FinishKind::Completed);
            for (budget, real, other) in
                [(cost - 1, &failed, &completed), (cost, &completed, &failed)]
            {
                let point = PublicationPoint::Renamed;
                let store = prepare_with_budget(host, cut, Tamper::KillWrite(13, point), budget);
                let checkpoint = store.read("group-checkpoint.json");
                kill_paused(&store, "kill-write", 13, point);
                assert_eq!(writes(&store), [10, 11, 12, 13]);
                let resumed = run(&store, "resume", false).unwrap();
                assert_eq!(resumed.outcome.as_ref(), Some(real));
                let original = store.read("group-ledger.json");
                let mut changed = ledger(&store);
                changed.terminal = Some(other.clone());
                store.write("group-ledger.json", &changed);
                for phase in ["probe", "probe-cancel"] {
                    let report = run(&store, phase, false).unwrap();
                    assert!(
                        report.refused && report.outcome.is_none(),
                        "{phase} accepted {:?} with budget {budget}, expected {real:?}",
                        report.outcome
                    );
                    assert!(ledger(&store) == changed);
                }
                fs::write(store.path().join("group-ledger.json"), &original).unwrap();
                for phase in ["probe-cancel", "probe"] {
                    assert_eq!(
                        run(&store, phase, false).unwrap().outcome.as_ref(),
                        Some(real)
                    );
                    assert_eq!(store.read("group-ledger.json"), original);
                }
                assert_eq!(store.read("group-checkpoint.json"), checkpoint);
                assert_eq!(writes(&store), [10, 11, 12, 13]);
            }
        }
    }
    check::<Panel>(NativeHost::Panel);
    check::<Counter>(NativeHost::Counter);
}

#[test]
fn terminal_fuel_must_be_exact_even_when_the_outcome_is_unchanged() {
    let cut = CUTS[1];
    let cost = 10_000 - live_with_groups::<Panel>(10_000, cut.kind(), &PRIOR).remaining;
    for budget in [cost - 1, cost, cost + 1] {
        let store = prepare_with_budget(NativeHost::Panel, cut, Tamper::None, budget);
        let outcome = run(&store, "resume", false).unwrap().outcome.unwrap();
        let image: Image = serde_json::from_slice(&store.read("group-checkpoint.json")).unwrap();
        let mut changed = ledger(&store);
        let wrong = if outcome.remaining == 0 { 1 } else { 0 };
        assert!(wrong <= image.remaining);
        changed.terminal.as_mut().unwrap().remaining = wrong;
        store.write("group-ledger.json", &changed);
        for phase in ["probe-cancel", "probe"] {
            let report = run(&store, phase, false).unwrap();
            assert!(
                report.refused && report.outcome.is_none(),
                "{phase} accepted {wrong} Fuel instead of {} for {:?}",
                outcome.remaining,
                outcome.end
            );
            assert!(ledger(&store) == changed);
            assert_eq!(writes(&store), [10, 11, 12, 13]);
        }
    }
}

#[test]
fn a_failed_terminal_cannot_hide_a_missing_successor_receipt() {
    let cut = CUTS[1];
    let cost = 10_000 - live_with_groups::<Panel>(10_000, cut.kind(), &PRIOR).remaining;
    let store = prepare_with_budget(NativeHost::Panel, cut, Tamper::None, cost - 1);
    let done = run(&store, "resume", false).unwrap().outcome.unwrap();
    assert_eq!(done.end, FinishKind::Failed);
    let mut saved = ledger(&store);
    assert_eq!(saved.replies.pop().unwrap().serial, 13);
    saved.state = "seedC".into();
    store.write("group-ledger.json", &saved);
    refused_without_writing(&store);
    let late = run(&store, "probe-cancel", false).unwrap();
    assert!(late.refused && late.outcome.is_none());
    assert!(ledger(&store) == saved);
    assert_eq!(writes(&store), [10, 11, 12, 13]);
}

#[test]
fn stale_terminal_value_cannot_replace_the_recovered_result() {
    let store = prepared(NativeHost::Counter, CUTS[0], 12, PublicationPoint::Renamed);
    kill_paused(&store, "kill-write", 12, PublicationPoint::Renamed);
    run(&store, "resume", false).unwrap();
    let mut saved = ledger(&store);
    saved.terminal.as_mut().unwrap().value = Some(Counter::captured_output());
    store.write("group-ledger.json", &saved);
    refused_without_writing(&store);
}

#[test]
fn terminal_replay_requires_a_complete_ordered_ledger_and_matching_state() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        let store = prepared(host, CUTS[1], 13, PublicationPoint::Renamed);
        kill_paused(&store, "kill-write", 13, PublicationPoint::Renamed);
        run(&store, "resume", false).unwrap();
        let committed = store.read("group-ledger.json");
        for fault in 0..6 {
            let mut saved: Ledger = serde_json::from_slice(&committed).unwrap();
            match fault {
                0 => {
                    saved.replies.pop();
                }
                1 => saved.replies[8].serial = saved.replies[7].serial,
                2 => saved.replies.swap(6, 7),
                3 => saved.replies[6].input = saved.replies[7].input.clone(),
                4 => {
                    saved.state = match host {
                        NativeHost::Counter => 21.into(),
                        NativeHost::Panel => "seedC".into(),
                    }
                }
                5 => saved.replies[7].reply = saved.replies[6].reply.clone(),
                _ => unreachable!(),
            }
            store.write("group-ledger.json", &saved);
            refused_without_writing(&store);
        }
    }
}

#[test]
fn missing_or_partial_ledger_never_implies_an_uncommitted_child() {
    let store = prepared(NativeHost::Panel, CUTS[0], 10, PublicationPoint::Renamed);
    kill_paused(&store, "kill-write", 10, PublicationPoint::Renamed);
    fs::write(store.path().join("group-ledger.json"), b"{").unwrap();
    refused_without_writing(&store);
    fs::rename(
        store.path().join("group-ledger.json"),
        store.path().join("unavailable"),
    )
    .unwrap();
    let reader = run(&store, "probe", false).unwrap();
    assert!(reader.refused && reader.outcome.is_none());
    assert_eq!(writes(&store), [10]);
    assert!(!store.path().join("group-ledger.json").exists());
}

#[test]
fn member_commit_preserves_the_previous_published_image_until_replacement() {
    let store = prepared(NativeHost::Counter, CUTS[0], 10, PublicationPoint::Renamed);
    let before = store.read("group-ledger.json");
    // A reader that opened the old file must not see an in-place rewrite.
    let mut old = fs::File::open(store.path().join("group-ledger.json")).unwrap();
    kill_paused(&store, "kill-write", 10, PublicationPoint::Renamed);
    assert_eq!(writes(&store), [10]);
    assert_eq!(ledger(&store).replies.len(), 7);
    let mut retained = Vec::new();
    std::io::Read::read_to_end(&mut old, &mut retained).unwrap();
    assert!(
        retained == before,
        "member commit rewrote the open ledger in place"
    );
}

#[test]
fn terminal_commit_preserves_the_last_write_image_until_replacement() {
    let store = prepared(NativeHost::Panel, CUTS[1], 13, PublicationPoint::Renamed);
    kill_paused(&store, "kill-write", 13, PublicationPoint::Renamed);
    let before = store.read("group-ledger.json");
    let mut old = fs::File::open(store.path().join("group-ledger.json")).unwrap();
    assert!(ledger(&store).terminal.is_none());
    assert!(run(&store, "resume", false).unwrap().outcome.is_some());
    assert_eq!(writes(&store), [10, 11, 12, 13]);
    let mut retained = Vec::new();
    std::io::Read::read_to_end(&mut old, &mut retained).unwrap();
    assert!(
        retained == before,
        "terminal commit rewrote the last write in place"
    );
}

#[test]
fn stale_adapter_cannot_dispatch_over_a_new_member_receipt() {
    fn check<P: GroupProfile>() {
        let store = Store::new();
        let cut = Cut::Seq {
            accepted: 0,
            phase: SeqPhase::Awaiting,
        };
        let old = save_cut::<P>(&store, cut, 10_000);
        let snapshot = store.read("group-checkpoint.json");
        let stale = ledger(&store);
        assert!(stale.replies.is_empty());
        // Another adapter commits the pending member and stops before its successor.
        assert!(
            reopen::<P>(
                &store,
                &snapshot,
                &old,
                ORDERS[0],
                Fault::PublicationDenied(1)
            )
            .is_err()
        );
        let current = ledger(&store);
        assert_eq!(current.replies.len(), 1);
        assert!(current.terminal.is_none());
        assert!(!current.cancellation_requested);
        stale_dispatch_is_fenced::<P>(&store, &serde_json::from_slice(&snapshot).unwrap(), stale);
    }
    check::<Counter>();
    check::<Panel>();
}
