use super::*;

fn request_dir(store: &Store, report: &Report) -> std::path::PathBuf {
    store.path().join(format!("request-{}", report.request))
}

fn report_files(store: &Store, report: &Report) -> [Vec<u8>; 2] {
    let log = request_dir(store, report).join(format!("{}.log", report.phase));
    [store.read(&report.name()), fs::read(log).unwrap()]
}

fn collect(store: &Store, phase: &str) -> CollectedReport {
    try_finish(store, phase, false, spawn(store, phase))
        .unwrap()
        .unwrap()
}

fn acknowledged_probe(store: &Store) -> Report {
    let received = collect(store, "probe");
    received.acknowledge(store).unwrap();
    received.report
}

#[test]
fn acknowledging_one_reader_reclaims_only_its_own_report_and_log() {
    let store = interrupted_recording(FileSynced);
    let evidence = Evidence::capture(&store);
    let done = run(&store, "resume", false).unwrap().outcome.unwrap();
    let saved = store.read("group-ledger.json");
    let unacknowledged = lose_acknowledgement(&store, PROBE);
    let retained = report_files(&store, &unacknowledged);
    let collected = run(&store, "probe", false).unwrap();
    let untouched = report_files(&store, &collected);

    let confirmed = acknowledged_probe(&store);
    assert_eq!(confirmed.outcome.as_ref(), Some(&done));
    assert!(
        !request_dir(&store, &confirmed).exists(),
        "the acknowledged report, worker log and request directory are still present"
    );
    assert_eq!(report_files(&store, &unacknowledged), retained);
    assert_eq!(report_files(&store, &collected), untouched);
    assert_eq!(store.read("group-ledger.json"), saved);
    evidence.verify(&store, &done);
}

#[test]
fn retiring_out_of_order_never_reissues_a_number_to_a_reopened_or_stale_driver() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let done = run(&store, "resume", false).unwrap().outcome.unwrap();
    let saved = store.read("group-ledger.json");
    let waiting = collect(&store, "probe");
    let bytes = report_files(&store, &waiting.report);
    let older = collect(&store, "probe");
    let stale = Store::open_existing(store.path());
    let newest = acknowledged_probe(&store);
    assert!(waiting.report.request < older.report.request && older.report.request < newest.request);
    older.acknowledge(&store).unwrap();

    let reopened = Store::open_existing(store.path());
    let barrier = std::sync::Barrier::new(3);
    let mut numbers = std::thread::scope(|scope| {
        [&stale, &reopened, &store]
            .map(|driver| {
                scope.spawn(|| {
                    barrier.wait();
                    driver.reserve_request()
                })
            })
            .map(|thread| thread.join().unwrap())
    });
    numbers.sort();
    assert!(
        numbers[0] > newest.request,
        "retired through {}, drivers reserved {numbers:?}",
        newest.request
    );
    assert!(numbers.windows(2).all(|ids| ids[0] < ids[1]));
    assert_eq!(report_files(&store, &waiting.report), bytes);
    waiting.acknowledge(&reopened).unwrap();
    let next = acknowledged_probe(&reopened);
    assert!(next.request > numbers[2]);
    assert_eq!(next.outcome, Some(done));
    assert_eq!(store.read("group-ledger.json"), saved);
    assert_eq!(writes(&store), [10, 11, 12, 13]);
}

#[test]
fn acknowledgement_requires_the_collected_bytes_in_the_original_execution() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let foreign = prepare_job(NativeHost::Panel, CUTS[0], Tamper::None);
    let received = collect(&store, "resume");
    let other = collect(&foreign, "resume");
    assert_eq!(received.report.request, other.report.request);
    let original = report_files(&store, &received.report);
    let untouched = report_files(&foreign, &other.report);
    let before = store.read("requests.json");
    assert!(received.acknowledge(&foreign).is_err());

    let mut changed: Report = serde_json::from_slice(&original[0]).unwrap();
    changed.outcome.as_mut().unwrap().remaining += 1;
    store.write(&received.report.name(), &changed);
    let replacement = report_files(&store, &received.report);
    assert!(
        received.acknowledge(&store).is_err(),
        "discarded a report the caller never received"
    );
    assert_eq!(report_files(&store, &received.report), replacement);
    assert_eq!(store.read("requests.json"), before);
    fs::write(store.path().join(received.report.name()), &original[0]).unwrap();
    received.acknowledge(&store).unwrap();
    assert!(received.acknowledge(&store).is_err());
    assert_eq!(report_files(&foreign, &other.report), untouched);
    for s in [&store, &foreign] {
        assert_eq!(writes(s), [10, 11, 12, 13]);
    }
}

fn interrupt_cleanup(store: &Store, point: &str) -> (u64, u32) {
    let job = store.read("process-job.json");
    let phase = format!("retire-{point}");
    let (driver, _) = held_at(store, &phase, "cleanup-ready.json");
    let target: (u64, u32) = read(store, "cleanup-target.json").unwrap();
    kill_writer(store, &phase, driver);
    // Subsequent launches belong to the original driver again.
    fs::write(store.path().join("process-job.json"), job).unwrap();
    target
}

fn reopen_and_finish_retirement(store: &Store) -> Store {
    let reopened = Store::open_existing(store.path());
    reopened.resume_retirement().unwrap();
    reopened
}

#[test]
fn a_reopened_host_can_finish_cleanup_without_another_request() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let waiting = run(&store, "resume", false).unwrap();
    let files = report_files(&store, &waiting);
    let saved = store.read("group-ledger.json");
    let (number, _) = interrupt_cleanup(&store, "confirmed");
    let directory = store.path().join(format!("request-{number}"));
    assert!(directory.exists());
    let committed = store.read("requests.json");
    store.set_granted(false).unwrap();
    for _ in 0..2 {
        let reopened = reopen_and_finish_retirement(&store);
        assert!(
            !directory.exists(),
            "an acknowledged report still requires another launch to clean it up"
        );
        assert_eq!(report_files(&reopened, &waiting), files);
        assert_eq!(reopened.read("requests.json"), committed);
        assert_eq!(reopened.read("group-ledger.json"), saved);
        assert_eq!(writes(&reopened), [10, 11, 12, 13]);
    }
    denied(&store, "probe");
    store.set_granted(true).unwrap();
    assert_eq!(
        run(&store, "probe", false).unwrap().outcome,
        waiting.outcome
    );
}

#[test]
fn interrupted_retirement_finishes_only_the_confirmed_request() {
    let cost = 10_000 - live_with_groups::<Panel>(10_000, CUTS[1].kind(), &PRIOR).remaining;
    for (cut, budget, first) in [
        ("report", cost, "resume"),
        ("confirmed", cost - 1, "resume"),
        ("log", cost, "probe-cancel"),
        ("directory", cost, "resume"),
    ] {
        let store = interrupted_recording_with_budget(FileSynced, budget);
        let evidence = Evidence::capture(&store);
        let done = run(&store, first, false).unwrap().outcome.unwrap();
        let saved = store.read("group-ledger.json");
        let lost = lose_acknowledgement(&store, PROBE);
        let retained = report_files(&store, &lost);
        let (number, pid) = interrupt_cleanup(&store, cut);
        let target = store.path().join(format!("request-{number}"));
        assert!(lost.request < number);
        assert_eq!(
            target.join(format!("probe-{pid}.report.json")).exists(),
            cut == "confirmed"
        );
        assert_eq!(
            target.join("probe.log").exists(),
            matches!(cut, "report" | "confirmed")
        );
        assert_eq!(target.exists(), cut != "directory");

        let reopened = Store::open_existing(store.path());
        let next = acknowledged_probe(&reopened);
        assert!(next.request > number);
        assert_eq!(next.outcome.as_ref(), Some(&done));
        assert!(
            !target.exists(),
            "orphaned an acknowledged request after {cut}"
        );
        assert_eq!(report_files(&store, &lost), retained);
        assert_eq!(store.read("group-ledger.json"), saved);
        evidence.verify(&reopened, &done);
    }
}

#[test]
fn a_synced_but_unpublished_acknowledgement_cannot_discard_a_report_or_block_the_next_ack() {
    let store = prepare_job(NativeHost::Counter, CUTS[0], Tamper::None);
    let done = run(&store, "resume", false).unwrap().outcome.unwrap();
    let saved = store.read("group-ledger.json");
    let previous = acknowledged_probe(&store);
    let committed = store.read("requests.json");
    let (request, pid) = interrupt_cleanup(&store, "staged");
    let victim: Report = read(&store, &report_name(request, "probe", pid)).unwrap();
    let bytes = report_files(&store, &victim);
    assert!(request > previous.request);
    assert_eq!(victim.outcome.as_ref(), Some(&done));
    assert_eq!(store.read("requests.json"), committed);
    assert_ne!(store.read("requests.json.pending"), committed);

    let reopened = Store::open_existing(store.path());
    let next = collect(&reopened, "probe");
    assert!(next.report.request > request);
    assert_eq!(next.report.outcome.as_ref(), Some(&done));
    assert!(
        next.acknowledge(&reopened).is_ok(),
        "an unpublished acknowledgement blocked the next independent cleanup"
    );
    assert_eq!(report_files(&store, &victim), bytes);
    assert!(!request_dir(&store, &next.report).exists());
    assert!(!store.path().join("requests.json.pending").exists());
    assert_eq!(store.read("group-ledger.json"), saved);
    assert_eq!(writes(&store), [10, 11, 12, 13]);
}

#[derive(Debug, Default)]
struct Usage {
    directories: u64,
    files: u64,
    bytes: u64,
    #[cfg(unix)]
    allocated: u64,
}

fn request_usage(store: &Store) -> Usage {
    fn count(path: &std::path::Path, usage: &mut Usage) {
        let metadata = fs::symlink_metadata(path).unwrap();
        if metadata.is_dir() {
            usage.directories += 1;
            for entry in fs::read_dir(path).unwrap() {
                count(&entry.unwrap().path(), usage);
            }
        } else {
            assert!(metadata.is_file());
            usage.files += 1;
            usage.bytes += metadata.len();
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                usage.allocated += metadata.blocks() * 512;
            }
        }
    }
    let mut usage = Usage::default();
    for entry in fs::read_dir(store.path()).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name();
        let name = name.to_str().unwrap();
        if name.starts_with("request-") || name.starts_with("requests.") {
            count(&entry.path(), &mut usage);
        }
    }
    usage
}

#[test]
fn two_callers_reclaim_a_batch_without_per_request_tombstones() {
    let store = prepare_job(NativeHost::Panel, CUTS[0], Tamper::None);
    let waiting = run(&store, "resume", false).unwrap();
    let retained = report_files(&store, &waiting);
    let saved = store.read("group-ledger.json");
    let baseline = request_usage(&store);
    let batch: Vec<_> = (0..32).map(|_| collect(&store, "probe")).collect();
    assert!(batch.iter().all(|r| r.report.outcome == waiting.outcome));
    let before = request_usage(&store);
    assert_eq!(before.directories, baseline.directories + 32);
    assert_eq!(before.files, baseline.files + 64);
    let start = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        for half in batch.chunks(16) {
            let driver = Store::open_existing(store.path());
            let start = &start;
            scope.spawn(move || {
                start.wait();
                for received in half.iter().rev() {
                    received.acknowledge(&driver).unwrap();
                }
            });
        }
    });
    let after = request_usage(&store);
    println!("32 panel reads: baseline={baseline:?} before={before:?} after={after:?}");
    assert_eq!(after.directories, baseline.directories);
    assert_eq!(after.files, baseline.files);
    assert!(after.bytes <= baseline.bytes + 256);
    assert_eq!(report_files(&store, &waiting), retained);
    let reopened = Store::open_existing(store.path());
    assert!(reopened.reserve_request() > batch.last().unwrap().report.request);
    assert_eq!(store.read("group-ledger.json"), saved);
    assert_eq!(writes(&store), [10, 11, 12, 13]);
}
