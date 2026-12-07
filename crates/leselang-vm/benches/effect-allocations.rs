//! Standalone allocator probe for the two-Effect benchmark. Run as its own
//! process so the shared runtime and timing executables use their usual allocator.
use std::{
    alloc::{GlobalAlloc, Layout, System},
    cell::Cell,
    sync::atomic::{AtomicUsize, Ordering::Relaxed},
};

use leselang_vm::embedding::{
    Fuel, Host, HostBuilder, Limits, Poll, Program, ScalarType, ScalarValue, parameter,
};

struct Counter;
#[global_allocator]
static ALLOCATOR: Counter = Counter;
static ALLOCS: AtomicUsize = AtomicUsize::new(0);
static REALLOCS: AtomicUsize = AtomicUsize::new(0);
static FREES: AtomicUsize = AtomicUsize::new(0);
static REQUESTED: AtomicUsize = AtomicUsize::new(0);

// SAFETY: Forward every pointer and layout unchanged to System. Counters only touch
// static atomics, including when the runtime allocates before main.
unsafe impl GlobalAlloc for Counter {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = unsafe { System.alloc(layout) };
        ALLOCS.fetch_add(1, Relaxed);
        REQUESTED.fetch_add(layout.size(), Relaxed);
        ptr
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let new_ptr = unsafe { System.realloc(ptr, layout, new_size) };
        REALLOCS.fetch_add(1, Relaxed);
        REQUESTED.fetch_add(new_size, Relaxed);
        new_ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        FREES.fetch_add(1, Relaxed);
        unsafe { System.dealloc(ptr, layout) }
    }
}

fn snapshot() -> [usize; 4] {
    [
        ALLOCS.load(Relaxed),
        REALLOCS.load(Relaxed),
        FREES.load(Relaxed),
        REQUESTED.load(Relaxed),
    ]
}

const STAGES: [&str; 11] = [
    "start",
    "poll-1",
    "authorize-1",
    "dispatch-1",
    "accept-1",
    "poll-2",
    "authorize-2",
    "dispatch-2",
    "accept-2",
    "poll-final",
    "drop",
];

fn grant_stage<T>(
    width: usize,
    round: usize,
    stage: &str,
    work: impl FnOnce() -> T,
) -> (T, [usize; 4]) {
    let before = snapshot();
    let value = work();
    let after = snapshot();
    let counts = std::array::from_fn(|i| after[i] - before[i]);
    if round > 0 {
        let [allocs, reallocs, frees, bytes] = counts;
        println!("{width}\t{round}\t{stage}\t{allocs}\t{reallocs}\t{frees}\t{bytes}");
    }
    (value, counts)
}

fn measure_grants(host: &Host<'_>, program: &Program, width: usize) -> bool {
    let start = |grants: &[&str]| host.start(program, grants, Fuel::new(1_000)).unwrap();
    let mut within_budget = true;
    for round in 0..4 {
        let (empty, base) = grant_stage(width, round, "start-empty", || start(&[]));
        drop(std::hint::black_box(empty));
        let (mut session, short) =
            grant_stage(width, round, "start-short", || start(&["page.read"]));
        let (_, replace) = grant_stage(width, round, "replace-short", || {
            session.set_grants(&["page.write"]);
        });
        assert!(matches!(session.poll().unwrap(), Poll::Request(_)));
        for (stage, grants) in [
            (
                "start-long",
                &["a.capability.longer.than.the.inline.name.storage"][..],
            ),
            ("start-many", &["page.read", "page.write"][..]),
        ] {
            let (session, counts) = grant_stage(width, round, stage, || start(grants));
            drop(std::hint::black_box(session));
            if round > 0 {
                within_budget &= counts == base;
            }
        }
        if round > 0 {
            // The empty control includes the independent session lease.
            within_budget &= base[0] <= 1 && base[1] == 0 && short == base && replace == [0; 4];
        }
    }
    within_budget
}

fn check_catalog_start() {
    let mut within_budget = true;
    for round in 0..4 {
        let mut limits = Limits::default();
        limits.catalog.max_operations = 64;
        let mut builder = HostBuilder::with_limits(limits);
        for slot in 0..64 {
            builder
                .register(
                    &format!("op{slot}"),
                    vec![],
                    ScalarType::Integer,
                    &format!("cap{slot}"),
                    move |_, _| Ok(ScalarValue::Integer(slot)),
                )
                .unwrap();
        }
        let host = builder.build();
        let grants = ["cap63"];
        let program = host.compile("fn main() = op63()", &grants).unwrap();
        for stage in ["start-catalog64-cold", "start-catalog64-warm"] {
            let (mut session, counts) = grant_stage(0, round, stage, || {
                host.start(&program, &grants, Fuel::new(10)).unwrap()
            });
            let Poll::Request(request) = session.poll().unwrap() else {
                panic!("expected a request for slot 63")
            };
            assert_eq!(request.operation(), "op63");
            let grant = session.authorize(request).unwrap();
            let receipt = session.dispatch(grant).unwrap();
            session.accept(receipt).unwrap();
            assert!(matches!(
                session.poll().unwrap(),
                Poll::Value(ScalarValue::Integer(63))
            ));
            assert_eq!(session.fuel_remaining(), 9);
            if round > 0 {
                within_budget &= counts[0] <= 3 && counts[1] == 0;
            }
        }
    }
    assert!(
        within_budget,
        "a single grant for a 64-operation host exceeded three allocations on first or subsequent start (see catalog64 rows)"
    );
}

fn fixture<'a>(
    single: bool,
    capability: &str,
    total: &'a Cell<u64>,
    calls: &'a Cell<usize>,
) -> (Host<'a>, Program) {
    let width = usize::from(single);
    let mut builder = HostBuilder::new();
    let parameters = if single {
        vec![parameter("left", ScalarType::Integer)]
    } else {
        vec![]
    };
    builder
        .register(
            "canvas.update",
            parameters,
            ScalarType::Integer,
            capability,
            move |args, _| {
                assert_eq!(args.iter().len(), width);
                let mut delta = 1;
                for (name, value) in args.iter() {
                    assert_eq!((name, value), ("left", &ScalarValue::Integer(1)));
                    let ScalarValue::Integer(value) = value else {
                        unreachable!()
                    };
                    delta += value;
                }
                total.set(total.get() + delta);
                calls.set(calls.get() + 1);
                Ok(ScalarValue::Integer(total.get()))
            },
        )
        .unwrap();
    let host = builder.build();
    let args = if single { "left: 1" } else { "" };
    let call = format!("canvas.update({args})");
    let program = host
        .compile(
            &format!("fn main() = bind(first: {call}, body: {call})"),
            &[capability],
        )
        .unwrap();
    (host, program)
}

fn measure(single: bool, check_grants: bool) -> ([usize; 2], [usize; 2], bool) {
    let width = usize::from(single);
    let total = Cell::new(0);
    let calls = Cell::new(0);
    let grants_within_budget = !check_grants || {
        // Both grant names in this probe also fit the 11-byte inline limit on 32-bit targets.
        let (host, program) = fixture(single, "page.write", &total, &calls);
        measure_grants(&host, &program, width)
    };
    let grants = ["canvas.write"];
    let (host, program) = fixture(single, grants[0], &total, &calls);

    let mut poll_max = [0; 2];
    let mut poll_realloc_max = [0; 2];
    for round in 0..4 {
        total.set(0);
        calls.set(0);
        let mut stamps = [[0; 4]; STAGES.len() + 1];
        stamps[0] = snapshot();
        let mut session = host.start(&program, &grants, Fuel::new(1_000)).unwrap();
        stamps[1] = snapshot();
        for effect in 0..2 {
            let offset = 2 + 4 * effect;
            let Poll::Request(request) = session.poll().unwrap() else {
                panic!("expected Effect")
            };
            stamps[offset] = snapshot();
            let authorized = session.authorize(request).unwrap();
            stamps[offset + 1] = snapshot();
            let receipt = session.dispatch(authorized).unwrap();
            stamps[offset + 2] = snapshot();
            session.accept(receipt).unwrap();
            stamps[offset + 3] = snapshot();
        }
        assert!(
            matches!(session.poll().unwrap(), Poll::Value(ScalarValue::Integer(n)) if n == 2 + 2 * width as u64)
        );
        stamps[10] = snapshot();
        assert_eq!(total.get(), 2 + 2 * width as u64);
        assert_eq!(calls.get(), 2);
        assert_eq!(session.fuel_remaining(), 997 - 2 * width as u64);
        drop(session);
        stamps[11] = snapshot();
        if round > 0 {
            for (poll, end) in [2, 6].into_iter().enumerate() {
                poll_max[poll] = poll_max[poll].max(stamps[end][0] - stamps[end - 1][0]);
                poll_realloc_max[poll] =
                    poll_realloc_max[poll].max(stamps[end][1] - stamps[end - 1][1]);
            }
            for (stage, pair) in STAGES.iter().zip(stamps.windows(2)) {
                let [allocs, reallocs, frees, bytes] =
                    std::array::from_fn(|i| pair[1][i] - pair[0][i]);
                println!("{width}\t{round}\t{stage}\t{allocs}\t{reallocs}\t{frees}\t{bytes}");
            }
        }
    }
    (poll_max, poll_realloc_max, grants_within_budget)
}

fn main() {
    println!("arguments\tround\tstage\tallocs\treallocs\tfrees\trequested_bytes");
    let check_grants = std::env::args().skip(1).any(|arg| arg == "--check-grants");
    let (plain, plain_realloc, plain_grants) = measure(false, check_grants);
    let (single, single_realloc, single_grants) = measure(true, check_grants);
    assert!(
        plain_grants && single_grants,
        "single-operation host: short-, long- and multi-grant startup must match empty-grant lease allocation; replacing a short grant must perform no heap operations (see stage rows)"
    );
    if check_grants {
        check_catalog_start();
    }
    if std::env::args().skip(1).any(|arg| arg == "--check-polls") {
        assert_eq!(
            (plain_realloc, single_realloc),
            ([0, 0], [0, 0]),
            "request-producing polls reallocated argument storage"
        );
        assert!(
            plain[0] <= 1 && plain[1] <= 1 && single[0] <= 2 && single[1] <= 2,
            "poll allocations {plain:?}, {single:?} exceeded zero-/one-argument limits [1, 1], [2, 2]"
        );
    }
}
