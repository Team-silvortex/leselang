use super::*;

mod parent {
    include!("native_external_parent_decision.rs");
}

fn both_interrupted() -> Store {
    both_interrupted_with_budget(10_000)
}

fn both_interrupted_with_budget(budget: u64) -> Store {
    let (store, caller) = outstanding_with_budget(budget);
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    kill_writer(&store, "overlap", caller);
    stop_writer(&store, SECOND, "application-c", c, FileSynced);
    stop_writer(&store, FIRST, "application-b", b, PartialWrite);
    for slot in [FIRST, SECOND] {
        fs::remove_file(store.path().join(slot.write_stage())).unwrap();
    }
    assert_eq!(panel_state(&store, FIRST), ("seedB".into(), 1));
    assert_eq!(panel_state(&store, SECOND), ("seedC".into(), 1));
    let report = run(&store, "inspect-external", false).unwrap();
    assert_eq!(report.publication, Some(Recording::WriteInterrupted));
    assert!(report.outcome.is_none());
    assert_eq!(report.readbacks.len(), 2);
    for (seen, slot) in report.readbacks.iter().zip([FIRST, SECOND]) {
        assert_eq!((seen.state.clone(), seen.writes), panel_state(&store, slot));
        assert!(seen.outcome_id().is_none());
    }
    store
}

fn pair_confirmation(store: &Store, target: Slot) -> Value {
    let members = [(FIRST, "seedB"), (SECOND, "seedC")].map(|(slot, text)| {
        let panel: Value = read(store, &slot.file("application/panel.json")).unwrap();
        serde_json::json!({"panel": panel, "reply": {"text": text, "visible": true}})
    });
    serde_json::json!({
        "generation": store.live_grant().unwrap().generation(),
        "target": target.0,
        "members": members,
    })
}

#[test]
fn delivery_requires_the_original_grant_for_each_panel_readback() {
    for phase in [
        "hold-report-inspect-external",
        "hold-report-reconcile-write",
    ] {
        let store = both_interrupted();
        let before = panels(&store);
        let prefix = store.read("group-ledger.json");
        store.write(CONFIRMED, &pair_confirmation(&store, SECOND));
        let reader = held(&store, phase);
        let records = snapshots(&store);
        let observed = run(&store, "inspect-external", false).unwrap();
        assert_eq!(observed.publication, Some(Recording::WriteInterrupted));
        assert_eq!(observed.readbacks.len(), 2);
        assert!(observed.readbacks[0].outcome_id().is_none());
        assert_eq!(
            observed.readbacks[1].outcome_id().is_some(),
            phase.ends_with(RECONCILE)
        );
        store.set_granted(false).unwrap();
        denied(&store, "inspect-external");
        store.set_granted(true).unwrap();
        inspect(&store, &observed.readbacks, Recording::WriteInterrupted);
        store.write("release-owner", &true);
        let stale = finish(&store, phase, false, reader).unwrap();
        assert!(
            stale.refused
                && stale.outcome.is_none()
                && stale.readbacks.is_empty()
                && stale.publication.is_none(),
            "{phase} disclosed {} panel readbacks and {:?}",
            stale.readbacks.len(),
            stale.publication
        );
        assert_eq!(snapshots(&store), records);
        assert_eq!(panels(&store), before);
        assert_eq!(store.read("group-ledger.json"), prefix);
        assert_eq!(writes(&store), [10, 11, 12]);
    }
}

#[test]
fn two_missing_receipts_are_reconciled_one_at_a_time_before_the_parent_can_choose() {
    for (target, next, text, cancel) in [
        (SECOND, FIRST, "seedB", false),
        (FIRST, SECOND, "seedC", true),
    ] {
        let store = both_interrupted();
        let before = panels(&store);
        let prefix = store.read("group-ledger.json");
        let checkpoint = store.read("group-checkpoint.json");
        let waiting = snapshots(&store);
        let index = usize::from(target.0 == SECOND.0);
        store.write("cancel-request.json", &snapshot(&store, target).request);
        for phase in ["record-external", "cancel-member", "probe", "probe-cancel"] {
            denied(&store, phase);
        }
        let decision = pair_confirmation(&store, target);
        store.write(CONFIRMED, &decision);
        let report = run(&store, RECONCILE, false).unwrap();
        assert!(
            !report.refused,
            "both confirmed writes could not restore the selected receipt"
        );
        assert!(report.outcome.is_none());
        assert_eq!(report.publication, Some(Recording::WriteInterrupted));
        let published = snapshot(&store, target).current;
        assert_eq!(report.readbacks[index], published);
        assert_eq!(report.readbacks[1 - index].state, text);
        assert_eq!(report.readbacks[1 - index].writes, 1);
        assert!(report.readbacks[1 - index].outcome_id().is_none());
        let receipt = published.receipt.as_ref().unwrap();
        assert!(!receipt.id.is_empty());
        assert_eq!(receipt.request, snapshot(&store, target).request);
        assert_eq!(receipt.reply, decision["members"][index]["reply"]);
        assert_eq!(snapshots(&store)[1 - index], waiting[1 - index]);
        inspect_missing_receipt(&store, next, &published);
        store.write("selected.json", receipt);
        for phase in [RECONCILE, "record-external", "probe", "probe-cancel"] {
            denied(&store, phase);
        }
        store.write(CONFIRMED, &confirmation(&store, next, &published, text));
        let actual = reconcile_once(&store, next, &published);
        assert_eq!(store.read("group-checkpoint.json"), checkpoint);
        assert_eq!(store.read("group-ledger.json"), prefix);
        denied(&store, "record-external");
        store.write("selected.json", &by_completion(&actual));
        let recorded = run(&store, "record-external", false).unwrap();
        assert_eq!(recorded.publication, Some(Recording::Recorded));
        assert!(recorded.outcome.is_none());
        assert_ordered(&store, &actual);
        verify_final_choice::<Panel>(&store, CUTS[1], cancel, &checkpoint);
        assert_eq!(panels(&store), before);
    }
}

#[test]
fn only_a_fresh_owner_can_publish_the_newly_confirmed_target() {
    let store = both_interrupted();
    let waiting = snapshots(&store);
    store.write(CONFIRMED, &pair_confirmation(&store, FIRST));
    reject_stale_owner(&store, || pair_confirmation(&store, SECOND));
    let report = run(&store, RECONCILE, false).unwrap();
    assert_eq!(report.publication, Some(Recording::WriteInterrupted));
    assert!(report.outcome.is_none());
    assert_eq!(snapshots(&store)[0], waiting[0]);
    let published = snapshot(&store, SECOND).current;
    assert!(published.receipt.is_some());
    inspect_missing_receipt(&store, FIRST, &published);
    assert_eq!(writes(&store), [10, 11, 12]);
    assert!(store.read("group-ledger.json.pending").is_empty());
}

#[test]
fn neither_member_can_be_published_from_a_stale_incomplete_or_mixed_pair() {
    let store = both_interrupted();
    let foreign = both_interrupted();
    let before = panels(&store);
    let waiting = snapshots(&store);
    let prefix = store.read("group-ledger.json");
    let checkpoint = store.read("group-checkpoint.json");
    let refuse = || {
        denied(&store, RECONCILE);
        assert_eq!(snapshots(&store), waiting);
        assert_eq!(panels(&store), before);
        assert!(store.read("group-ledger.json.pending").is_empty());
        for slot in [FIRST, SECOND] {
            assert!(!store.path().join(slot.write_stage()).exists());
        }
    };
    refuse();
    let old = pair_confirmation(&store, FIRST);
    store.write(CONFIRMED, &old);
    store.set_granted(false).unwrap();
    refuse();
    store.set_granted(true).unwrap();
    refuse();

    let fresh = pair_confirmation(&store, FIRST);
    let other = pair_confirmation(&foreign, FIRST);
    for (field, bad) in [
        ("/target", 13.into()),
        ("/members", serde_json::json!([fresh["members"][0]])),
        ("/members/0", fresh["members"][1].clone()),
        ("/members/1", other["members"][1].clone()),
        ("/members/0/panel/writer_pid", 0.into()),
        (
            "/members/1/panel/request/parallel/generation",
            fresh["generation"].clone(),
        ),
        ("/members/1/panel/before", "old".into()),
        ("/members/1/panel/state", "seedB".into()),
        ("/members/1/panel/writes", 2.into()),
        ("/members/0/reply/text", "seedC".into()),
        ("/members/1/reply/visible", false.into()),
        (
            "/members/1/reply",
            serde_json::json!({"text":"seedC","visible":true,"extra":0}),
        ),
    ] {
        let mut changed = fresh.clone();
        let value = changed.pointer_mut(field).unwrap();
        assert_ne!(*value, bad);
        *value = bad;
        store.write(CONFIRMED, &changed);
        refuse();
    }
    let mut swapped = fresh.clone();
    swapped["members"].as_array_mut().unwrap().swap(0, 1);
    store.write(CONFIRMED, &swapped);
    refuse();
    store.write(CONFIRMED, &fresh);
    let pending = store.reserve(CONFIRMED).unwrap();
    refuse();
    pending.discard_unstarted().unwrap();
    assert_eq!(store.read("group-ledger.json"), prefix);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    assert_eq!(writes(&store), [10, 11, 12]);
    assert_eq!(
        run(&store, RECONCILE, false).unwrap().publication,
        Some(Recording::WriteInterrupted)
    );
}

#[test]
fn the_pair_confirmation_cannot_turn_an_unchanged_panel_into_a_write() {
    let (store, caller) = outstanding();
    let b = started(&store, FIRST, "application-b");
    let c = started(&store, SECOND, "application-c");
    kill_writer(&store, "overlap", caller);
    stop_writer(&store, FIRST, "application-b", b, FileSynced);
    let staged = store.read(&FIRST.write_stage());
    let before = panels(&store);
    let waiting = snapshots(&store);
    for target in [FIRST, SECOND] {
        let mut decision = pair_confirmation(&store, target);
        // Even a reply that matches the observed text cannot prove a write.
        decision["members"][1]["reply"]["text"] = "seedA".into();
        store.write(CONFIRMED, &decision);
        denied(&store, RECONCILE);
        assert_eq!(snapshots(&store), waiting);
        assert_eq!(panels(&store), before);
        assert_eq!(store.read(&FIRST.write_stage()), staged);
    }
    let sibling = commit(&store, SECOND, "application-c", c);
    inspect_missing_receipt(&store, FIRST, &sibling);
    denied(&store, RECONCILE);
}

#[test]
fn losing_the_first_acknowledgement_preserves_its_id_through_the_second_recovery() {
    let store = both_interrupted();
    let before = panels(&store);
    let prefix = store.read("group-ledger.json");
    let checkpoint = store.read("group-checkpoint.json");
    let waiting = snapshots(&store);
    let decision = pair_confirmation(&store, SECOND);
    store.write(CONFIRMED, &decision);
    kill_paused(&store, "reconcile-write-synced", SECOND.0, FileSynced);
    let staged: Application = serde_json::from_slice(&store.read(&SECOND.write_stage())).unwrap();
    assert_eq!(snapshots(&store), waiting);
    denied(&store, "record-external");
    kill_paused(&store, "reconcile-write-renamed", SECOND.0, Renamed);
    let published = snapshot(&store, SECOND).current;
    let id = &published.receipt.as_ref().unwrap().id;
    assert_ne!(*id, staged.current.receipt.as_ref().unwrap().id);
    let exposed = snapshots(&store);
    assert_eq!(exposed[0], waiting[0]);
    inspect_missing_receipt(&store, FIRST, &published);
    denied(&store, RECONCILE);
    store.write(CONFIRMED, &pair_confirmation(&store, FIRST));
    denied(&store, RECONCILE);
    store.write(
        CONFIRMED,
        &confirmation(&store, FIRST, &staged.current, "seedB"),
    );
    denied(&store, RECONCILE);
    store.write(CONFIRMED, &confirmation(&store, FIRST, &published, "seedB"));
    store.set_granted(false).unwrap();
    denied(&store, "inspect-external");
    denied(&store, RECONCILE);
    store.set_granted(true).unwrap();
    denied(&store, RECONCILE);
    inspect_missing_receipt(&store, FIRST, &published);
    store.write(CONFIRMED, &confirmation(&store, FIRST, &published, "seedB"));
    kill_paused(&store, "reconcile-write-synced", FIRST.0, FileSynced);
    let other: Application = serde_json::from_slice(&store.read(&FIRST.write_stage())).unwrap();
    store.write(
        "selected.json",
        &[&other.current.receipt, &published.receipt],
    );
    store.write("cancel-request.json", &other.request);
    for phase in [
        "application-b",
        "application-c",
        "cancel-member",
        "record-external",
        "record-cancellation",
        "rebuild-external",
        "probe",
        "probe-cancel",
    ] {
        denied(&store, phase);
    }
    assert_eq!(snapshots(&store), exposed);
    assert_eq!(panels(&store), before);
    assert_eq!(store.read("group-ledger.json"), prefix);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    let actual = reconcile_once(&store, FIRST, &published);
    assert_eq!(snapshots(&store)[1], exposed[1]);
    denied(&store, "record-external");
    store.write(
        "selected.json",
        &[&actual[0].receipt, &staged.current.receipt],
    );
    denied(&store, "record-external");
    store.write("selected.json", &by_completion(&actual));
    let report = run(&store, "record-external", false).unwrap();
    assert_eq!(report.publication, Some(Recording::Recorded));
    assert!(report.outcome.is_none());
    assert_ordered(&store, &actual);
    assert_eq!(store.read("group-checkpoint.json"), checkpoint);
    verify_final_choice::<Panel>(&store, CUTS[1], false, &checkpoint);
    assert_eq!(panels(&store), before);
    assert_eq!(snapshots(&store)[1], exposed[1]);
}
