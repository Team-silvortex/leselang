// The driver owns the VM caller and the application writers. Fresh host
// processes inspect and reconcile their records after the caller exits.
use super::*;
use handoff::{CUTS, PRIOR, prepare_job, refused_without_writing, writes};

mod publication {
    include!("native_external_publication.rs");
}
mod pair {
    include!("native_external_pair.rs");
}
mod overlap {
    include!("native_external_overlap.rs");
}

const APPLICATION: &str = "member-11/application/operation.json";

// Store already identifies the execution. A member gets its own directory
// before dispatch, and a second send cannot replace the first one's request.
#[derive(Clone, Copy)]
struct Slot(u64);

const FIRST: Slot = Slot(11);
const SECOND: Slot = Slot(12);

impl Slot {
    fn write_stage(self) -> String {
        self.file("application/operation.json.write.pending")
    }

    fn directory(self) -> String {
        format!("member-{}", self.0)
    }

    fn file(self, name: &str) -> String {
        format!("{}/{name}", self.directory())
    }
}

impl ExternalRequest {
    pub(crate) fn caller_marker(&self) -> String {
        Slot(self.serial).file("caller-ready.json")
    }

    pub(crate) fn send(&self, store: &Store) -> Result<(), Refusal> {
        let slot = Slot(self.serial);
        fs::create_dir(store.path().join(slot.directory())).map_err(|_| Refusal)?;
        store
            .replace(&slot.file("request.json"), self, false)
            .map_err(|_| Refusal)?;
        store.observe_dispatch(self.serial);
        Ok(())
    }

    // The restored All barrier supplied both requests. Reserve one ledger
    // replacement before either leaves the caller, then let each application
    // recheck authority independently at its commit boundary.
    pub(crate) fn send_pair<P: GroupProfile>(
        host: &Host<'_, '_, P>,
        grant: LiveGrant<'_>,
        ledger: &Ledger,
        pair: [Dispatch<'_, P>; 2],
    ) -> Result<(), Refusal> {
        let store = grant.store;
        let base = ledger.replies.last().ok_or(Refusal)?.serial;
        if !P::INDEPENDENT_TARGETS || &read_ledger(store)? != ledger {
            return Err(Refusal);
        }
        for (index, dispatch) in pair.iter().enumerate() {
            host.authorize(&dispatch.identity)?;
            if dispatch.identity.serial != base + 1 + index as u64 {
                return Err(Refusal);
            }
        }
        let requests = pair.map(|dispatch| Self {
            execution: ledger.execution.clone(),
            revision: dispatch.identity.revision,
            serial: dispatch.identity.serial,
            call: Call::save(&dispatch.request),
            parallel: Some(ParallelOrigin {
                base,
                generation: grant.generation(),
            }),
        });
        {
            let _permit = grant.enter()?;
            let _reservation = store.reserve("group-ledger.json").map_err(|_| Refusal)?;
            for request in &requests {
                request.send(store)?;
            }
        }
        store.pause_recovery(&requests[0].caller_marker());
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
    request: ExternalRequest,
    reply: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cancellation {
    id: String,
    request: ExternalRequest,
}

#[derive(PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PartialCancellation {
    cancelled: Cancellation,
    committed: Receipt,
}

impl PartialCancellation {
    fn verify(&self, readbacks: &[Readback]) -> Result<(), Refusal> {
        if readbacks.len() != 2
            || self.cancelled.id == self.committed.id
            || !readbacks
                .iter()
                .any(|r| r.cancelled.as_ref() == Some(&self.cancelled))
            || !readbacks
                .iter()
                .any(|r| r.receipt.as_ref() == Some(&self.committed))
        {
            return Err(Refusal);
        }
        Ok(())
    }
}

fn receipt_id() -> String {
    format!(
        "app-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    )
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Readback {
    state: Value,
    writes: u64,
    receipt: Option<Receipt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cancelled: Option<Cancellation>,
}

impl Readback {
    fn outcome_id(&self) -> Option<&str> {
        self.receipt
            .as_ref()
            .map(|r| r.id.as_str())
            .or_else(|| self.cancelled.as_ref().map(|c| c.id.as_str()))
    }
}

#[derive(PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Application {
    writer_pid: u32,
    request: ExternalRequest,
    before: Value,
    current: Readback,
}

include!("native_external_panel.rs");

fn read<T: serde::de::DeserializeOwned>(store: &Store, name: &str) -> Result<T, Refusal> {
    store.require_published(name).map_err(|_| Refusal)?;
    serde_json::from_slice(&store.try_read(name).map_err(|_| Refusal)?).map_err(|_| Refusal)
}

#[derive(PartialEq)]
pub(super) enum Action {
    Inspect,
    ReconcileWrite,
    PauseReconcileWrite,
    StopReconcileWriteAt(PublicationPoint),
    CancelMember,
    StopIntentAt(PublicationPoint),
    ConfirmIntent,
    PauseConfirmIntent,
    StopConfirmIntentAt(PublicationPoint),
    ReconcileMember,
    PauseReconcileMember,
    StopReconcileMemberAt(PublicationPoint),
    StopMemberAt(PublicationPoint),
    RaceCancelMember,
    RecordCancellation,
    RebuildCancellation,
    Record,
    Rebuild,
    PauseRecord,
    StopAt(PublicationPoint),
    StopCancellationAt(PublicationPoint),
}

impl Action {
    pub(super) fn for_phase(phase: &str) -> Option<Self> {
        match phase {
            "inspect-external" => Some(Self::Inspect),
            "reconcile-write" => Some(Self::ReconcileWrite),
            "hold-reconcile-write" => Some(Self::PauseReconcileWrite),
            "cancel-member" => Some(Self::CancelMember),
            "race-cancel-member" => Some(Self::RaceCancelMember),
            "confirm-intent" => Some(Self::ConfirmIntent),
            "hold-confirm-intent" => Some(Self::PauseConfirmIntent),
            "reconcile-member" => Some(Self::ReconcileMember),
            "hold-reconcile-member" => Some(Self::PauseReconcileMember),
            "record-cancellation" => Some(Self::RecordCancellation),
            "rebuild-cancellation" => Some(Self::RebuildCancellation),
            "record-external" => Some(Self::Record),
            "rebuild-external" => Some(Self::Rebuild),
            "hold-record" => Some(Self::PauseRecord),
            _ => {
                let (operation, cut) = phase.rsplit_once('-')?;
                let point = match cut {
                    "partial" => PublicationPoint::PartialWrite,
                    "synced" => PublicationPoint::FileSynced,
                    "renamed" => PublicationPoint::Renamed,
                    _ => return None,
                };
                match operation {
                    "reconcile-write" => Some(Self::StopReconcileWriteAt(point)),
                    "intent" => Some(Self::StopIntentAt(point)),
                    "confirm-intent" => Some(Self::StopConfirmIntentAt(point)),
                    "cancel-member" => Some(Self::StopMemberAt(point)),
                    "reconcile-member" => Some(Self::StopReconcileMemberAt(point)),
                    "record" => Some(Self::StopAt(point)),
                    "cancellation" => Some(Self::StopCancellationAt(point)),
                    _ => None,
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Recording {
    Reserved,
    WriteInterrupted,
    IntentInterrupted,
    MemberInterrupted,
    Interrupted,
    Recorded,
}

fn record_size(store: &Store, name: &str) -> Result<Option<u64>, Refusal> {
    match fs::symlink_metadata(store.path().join(name)) {
        Ok(meta) if meta.is_file() && meta.len() <= MAX_BYTES as u64 => Ok(Some(meta.len())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(Refusal),
    }
}

fn record_present(store: &Store, name: &str) -> Result<bool, Refusal> {
    Ok(record_size(store, name)?.is_some())
}

// A nonempty reservation says only that a writer started. Never parse it
// to choose a receipt, even if the writer finished syncing the file.
fn publication_state(store: &Store) -> Result<Recording, Refusal> {
    Ok(match record_size(store, "group-ledger.json.pending")? {
        Some(0) => Recording::Reserved,
        Some(_) => Recording::Interrupted,
        None => Recording::Recorded,
    })
}

pub(super) fn reconcile<P: GroupProfile>(
    store: &Store,
    action: Action,
) -> Result<(Vec<Readback>, Recording), Refusal> {
    let _owner = store.claim_recovery()?;
    let grant = store.live_grant()?;
    let (action, stop_at) = match action {
        Action::RaceCancelMember => {
            store.pause_until("member-cancel-ready.json", &FIRST.file("commit"));
            (Action::CancelMember, None)
        }
        Action::PauseRecord => {
            store.pause_recovery("record-ready.json");
            (Action::Record, None)
        }
        Action::PauseReconcileWrite => {
            store.pause_recovery("write-reconcile-ready.json");
            (Action::ReconcileWrite, None)
        }
        Action::StopReconcileWriteAt(point) => (Action::ReconcileWrite, Some(point)),
        Action::PauseReconcileMember => {
            store.pause_recovery("member-reconcile-ready.json");
            (Action::ReconcileMember, None)
        }
        Action::PauseConfirmIntent => {
            store.pause_recovery("intent-confirm-ready.json");
            (Action::ConfirmIntent, None)
        }
        Action::StopConfirmIntentAt(point) => (Action::ConfirmIntent, Some(point)),
        Action::StopReconcileMemberAt(point) => (Action::ReconcileMember, Some(point)),
        Action::StopMemberAt(point) => (Action::CancelMember, Some(point)),
        Action::StopAt(point) => (Action::Record, Some(point)),
        Action::StopCancellationAt(point) => (Action::RecordCancellation, Some(point)),
        other => (other, None),
    };
    let _permit = grant.enter()?;
    let image: Image = read(store, "group-checkpoint.json")?;
    validate_image::<P>(store, &image)?;
    let mut ledger = matching_ledger(store, &image)?;
    if (ledger.terminal.is_some() || ledger.cancellation_requested)
        && !(action == Action::Inspect && ledger.partial_cancellation.is_some())
    {
        return Err(Refusal);
    }
    verify_commits::<P>(&image, &ledger)?;
    let parent = publication_state(store)?;
    let CheckedApplications {
        mut readbacks,
        pending,
        state,
    } = check_applications::<P>(store, &image, &ledger, parent)?;
    if readbacks.is_empty() {
        return Err(Refusal);
    }
    let rebuild = match (&action, state) {
        (Action::Inspect, _) => return Ok((readbacks, state)),
        (Action::ReconcileWrite, Recording::WriteInterrupted) => {
            let index = match pending.as_slice() {
                [None, Some(_)] => 0,
                [Some(_), None] => 1,
                _ => return Err(Refusal),
            };
            let slot = Slot(image.members.get(index + 1).ok_or(Refusal)?.serial);
            reconcile_write(grant, slot, &mut readbacks, index, stop_at)?;
            return Ok((readbacks, Recording::Reserved));
        }
        (Action::ConfirmIntent, Recording::IntentInterrupted) if pending.len() == 2 => {
            let (_, intent) = selected_intent(store, &image, &readbacks)?;
            let confirmation: IntentConfirmation = read(store, "confirmed-intent.json")?;
            if confirmation.generation != grant.generation() || confirmation.selection != intent {
                return Err(Refusal);
            }
            intent.publish(store, true, stop_at)?;
            return Ok((readbacks, Recording::MemberInterrupted));
        }
        (Action::CancelMember | Action::StopIntentAt(_), Recording::Reserved)
        | (Action::ReconcileMember, Recording::MemberInterrupted)
            if pending.len() == 2 =>
        {
            cancel_pending(store, &image, &mut readbacks, action, stop_at)?;
            return Ok((readbacks, Recording::Reserved));
        }
        (Action::Rebuild | Action::RebuildCancellation, Recording::Interrupted) => true,
        (Action::Record | Action::RecordCancellation, Recording::Reserved) => false,
        _ => return Err(Refusal),
    };
    let target = if matches!(
        action,
        Action::RecordCancellation | Action::RebuildCancellation
    ) {
        if pending.len() != 2 {
            return Err(Refusal);
        }
        let selected: PartialCancellation = read(store, "selected.json")?;
        selected.verify(&readbacks)?;
        let serial = selected.cancelled.request.serial;
        ledger.partial_cancellation = Some(selected);
        ledger.cancellation_requested = true;
        serial
    } else {
        append_selected(store, &mut ledger, &readbacks, pending)?
    };
    verify_commits::<P>(&image, &ledger)?;
    store
        .finish_reservation("group-ledger.json", &ledger, rebuild, |point| {
            if stop_at == Some(point) {
                pause_writer(store, target, point);
            }
        })
        .map_err(|_| Refusal)?;
    Ok((readbacks, Recording::Recorded))
}

fn append_selected(
    store: &Store,
    ledger: &mut Ledger,
    readbacks: &[Readback],
    pending: Vec<Option<Recorded>>,
) -> Result<u64, Refusal> {
    // Selection can arrive in completion order. Verify the entire set
    // before publishing a single replacement in declaration order.
    let selected = match pending.len() {
        1 => vec![read::<Receipt>(store, "selected.json")?],
        2 => Vec::from(read::<[Receipt; 2]>(store, "selected.json")?),
        _ => return Err(Refusal),
    };
    for seen in readbacks.iter().rev().take(pending.len()) {
        if !selected.contains(seen.receipt.as_ref().ok_or(Refusal)?) {
            return Err(Refusal);
        }
    }
    let current = readbacks.last().ok_or(Refusal)?;
    let target = current.receipt.as_ref().ok_or(Refusal)?.request.serial;
    for row in pending {
        ledger.replies.push(row.ok_or(Refusal)?);
    }
    ledger.state = current.state.clone();
    Ok(target)
}

include!("native_external_cancel_intent.rs");

// Called under recovery ownership, before returning a terminal value,
// accepting cancellation or allowing the VM to dispatch a suffix.
pub(crate) fn verify_published<P: GroupProfile>(
    grant: LiveGrant<'_>,
    image: &Image,
    ledger: &Ledger,
) -> Result<(), Refusal> {
    let _permit = grant.enter()?;
    check_applications::<P>(grant.store, image, ledger, Recording::Recorded)?;
    Ok(())
}

// Read only the bounded member range. An outbound request is still
// outstanding if a process loses the local reservation before publishing.
fn requests_for_group<P: GroupProfile>(
    store: &Store,
    image: &Image,
) -> Result<Vec<ExternalRequest>, Refusal> {
    let mut requests = Vec::new();
    for serial in image.root_serial + 1..=image.watermark {
        let slot = Slot(serial);
        if store
            .path()
            .join(slot.directory())
            .try_exists()
            .map_err(|_| Refusal)?
        {
            let request: ExternalRequest = read(store, &slot.file("request.json"))?;
            if request.serial != serial {
                return Err(Refusal);
            }
            requests.push(request);
        }
    }
    if let Some(origin) = requests.iter().find_map(|request| request.parallel) {
        // Both copies are bound to the same committed prefix. Losing one
        // must never turn an overlapping request into an ordered one.
        let base = image.root_serial + 1;
        if !P::INDEPENDENT_TARGETS
            || image.kind != GroupKind::Parallel
            || origin.base != base
            || origin.generation == 0
            || requests.len() != 2
            || requests.iter().enumerate().any(|(i, request)| {
                request.parallel != Some(origin) || request.serial != base + 1 + i as u64
            })
        {
            return Err(Refusal);
        }
    }
    Ok(requests)
}

struct CheckedApplications {
    state: Recording,
    readbacks: Vec<Readback>,
    // Each pending member has one slot, even if it has not written yet.
    pending: Vec<Option<Recorded>>,
}

fn check_applications<P: GroupProfile>(
    store: &Store,
    image: &Image,
    ledger: &Ledger,
    state: Recording,
) -> Result<CheckedApplications, Refusal> {
    let requests = requests_for_group::<P>(store, image)?;
    // A partial cancellation records two application outcomes beside the
    // successful prefix. Neither member supplied a new row in that prefix.
    let pending = match state {
        Recording::Recorded if ledger.partial_cancellation.is_none() => 0,
        _ if requests.first().is_some_and(|r| r.parallel.is_some()) => 2,
        _ => 1,
    };
    let confirmed = requests.len().checked_sub(pending).ok_or(Refusal)?;
    if confirmed
        != ledger
            .replies
            .iter()
            .filter(|r| r.receipt_id.is_some())
            .count()
    {
        return Err(Refusal);
    }
    let mut readbacks: Vec<Readback> = Vec::new();
    let mut candidates = Vec::with_capacity(pending);
    for (i, sent) in requests.into_iter().enumerate() {
        let awaiting = i >= confirmed;
        if awaiting {
            let last = ledger.replies.last().ok_or(Refusal)?.serial;
            if sent.serial != last + 1 + (i - confirmed) as u64 {
                return Err(Refusal);
            }
        }
        let (current, row) = check_application::<P>(store, image, ledger, sent, awaiting)?;
        if let Some(id) = current.outcome_id()
            && readbacks.iter().any(|prior| prior.outcome_id() == Some(id))
        {
            return Err(Refusal);
        }
        if awaiting {
            candidates.push(row);
        }
        readbacks.push(current);
    }
    if let Some(proof) = &ledger.partial_cancellation {
        if state != Recording::Recorded || !ledger.cancellation_requested || pending != 2 {
            return Err(Refusal);
        }
        recorded_terminal(image, ledger)?;
        proof.verify(&readbacks)?;
    }
    let mut state = member_state(store, image, &readbacks, state)?;
    if readbacks
        .iter()
        .any(|r| r.writes == 1 && r.receipt.is_none())
    {
        if state != Recording::Reserved {
            return Err(Refusal);
        }
        state = Recording::WriteInterrupted;
    }
    Ok(CheckedApplications {
        state,
        readbacks,
        pending: candidates,
    })
}

fn check_application<P: GroupProfile>(
    store: &Store,
    image: &Image,
    ledger: &Ledger,
    sent: ExternalRequest,
    awaiting: bool,
) -> Result<(Readback, Option<Recorded>), Refusal> {
    let app: Application = read(store, &Slot(sent.serial).file("application/operation.json"))?;
    if app.request != sent || sent.execution != image.execution || sent.revision != image.revision {
        return Err(Refusal);
    }
    let published = if awaiting {
        if app.before != ledger.state {
            return Err(Refusal);
        }
        None
    } else {
        // Ordered calls start at the preceding row. Independent targets
        // started at the same prefix, even if one receipt was listed first.
        let index = ledger
            .replies
            .iter()
            .position(|r| r.serial == sent.serial)
            .ok_or(Refusal)?;
        let before = ledger.replies[..index]
            .iter()
            .take_while(|row| sent.parallel.is_none_or(|origin| row.serial <= origin.base))
            .try_fold(P::default().state(), |s, r| P::state_after(&s, r))?;
        if before != app.before {
            return Err(Refusal);
        }
        Some(&ledger.replies[index])
    };
    let member = image
        .members
        .iter()
        .find(|m| m.serial == sent.serial)
        .ok_or(Refusal)?;
    if member.call != sent.call || member.accepted.is_some() {
        return Err(Refusal);
    }
    let mut input = Err(Refusal);
    fixture::<P>(|host, _scope| {
        host.serial.set(image.watermark);
        let identity = Identity {
            owner: host.lease.clone(),
            serial: sent.serial,
            revision: sent.revision,
        };
        input = sent.call.restore(&host, &identity).and_then(|call| {
            call.arguments()
                .first()
                .map(|a| a.value.clone())
                .ok_or(Refusal)
        });
    });
    let input = input?;
    if sent.parallel.is_some()
        && let Some(observed) = PanelState::interrupted_write(store, &app, &input, awaiting)?
    {
        return Ok((observed, None));
    }
    if let Some(cancellation) = &app.current.cancelled
        && (sent.parallel.is_none()
            || cancellation.id.is_empty()
            || cancellation.request != sent
            || app.current.writes != 0)
    {
        return Err(Refusal);
    }
    let row = match (app.current.writes, &app.current.receipt) {
        (0, None) if published.is_none() && app.current.state == app.before => None,
        (1, Some(receipt)) if !receipt.id.is_empty() && receipt.request == sent => {
            let row = Recorded {
                execution: sent.execution,
                serial: sent.serial,
                input,
                reply: receipt.reply.clone(),
                receipt_id: Some(receipt.id.clone()),
            };
            if published.is_some_and(|saved| saved != &row)
                || P::state_after(&app.before, &row)? != app.current.state
            {
                return Err(Refusal);
            }
            Some(row)
        }
        _ => return Err(Refusal),
    };
    Ok((app.current, row))
}

fn waiting(store: &Store, slot: Slot, phase: &str) -> ChildGuard {
    let (mut owner, log) = spawn(store, phase);
    let marker = slot.file("caller-ready.json");
    wait_for_marker(store, &mut owner, &log, &marker);
    assert_eq!(read::<u32>(store, &marker).unwrap(), owner.0.id());
    assert!(store.path().join(slot.file("request.json")).is_file());
    owner
}

#[test]
fn an_external_request_is_bound_to_the_pending_member_before_any_ack() {
    for cut in CUTS {
        let store = prepare_job(NativeHost::Counter, cut, Tamper::None);
        let owner = waiting(&store, FIRST, "external-call");
        let image: Image = serde_json::from_slice(&store.read("group-checkpoint.json")).unwrap();
        let member = &image.members[1];
        let request: Value =
            serde_json::from_slice(&store.read(&FIRST.file("request.json"))).unwrap();
        assert_eq!(
            request,
            serde_json::json!({
                "execution": image.execution, "revision": image.revision,
                "serial": member.serial, "call": member.call,
            })
        );
        assert_eq!(writes(&store), [10, 11]);
        assert_eq!(ledger(&store).replies.last().unwrap().serial, 10);
        kill_writer(&store, "external-call", owner);
        refused_without_writing(&store);
    }
}

// No reply crosses back to the VM. Ordered calls publish a single image,
// while overlapping writers commit to their own panels before publication.
pub(super) fn serve<P: GroupProfile>(store: &Store, phase: &str) -> Result<(), Refusal> {
    let saved = read_ledger(store)?;
    if saved.cancellation_requested
        || saved.terminal.is_some()
        || saved.partial_cancellation.is_some()
        || publication_state(store)? != Recording::Reserved
    {
        return Err(Refusal);
    }
    let base = saved.replies.last().ok_or(Refusal)?.serial;
    let (slot, grant) = match phase {
        "application-b" => (FIRST, Some(store.live_grant()?)),
        "application-c" => (SECOND, Some(store.live_grant()?)),
        _ => (Slot(base + 1), None),
    };
    let request: ExternalRequest = read(store, &slot.file("request.json"))?;
    // Fresh authority permits inspecting an old receipt, but a delayed
    // writer must still be in the grant generation that sent the request.
    if request.serial != slot.0
        || request.execution != saved.execution
        || request.parallel
            != grant.map(|g| ParallelOrigin {
                base,
                generation: g.generation(),
            })
    {
        return Err(Refusal);
    }
    // Keep delivery ownership beside the outbound request so an offline
    // application cannot be mistaken for a request that never arrived.
    fs::File::create_new(store.path().join(slot.file("delivered"))).map_err(|_| Refusal)?;
    fs::create_dir(store.path().join(slot.file("application"))).map_err(|_| Refusal)?;
    let path = slot.file("application/operation.json");
    let before = saved.state.clone();
    let mut app = Application {
        writer_pid: std::process::id(),
        request,
        current: Readback {
            state: before.clone(),
            writes: 0,
            receipt: None,
            cancelled: None,
        },
        before,
    };
    if grant.is_some() {
        PanelState::initialize(store, &app)?;
    }
    store.replace(&path, &app, false).unwrap();
    let ready = slot.file("application-ready.json");
    if let Some(grant) = grant {
        store.pause_until(&ready, &slot.file("commit"));
        let _permit = grant.enter()?;
        // The application may have cancelled while this writer was
        // waiting. Recheck its exact zero-write record under the same
        // guard that protects the operation and its published outcome.
        if read_ledger(store)? != saved
            || publication_state(store)? != Recording::Reserved
            || read::<Application>(store, &path)? != app
            || record_present(store, &slot.cancel_hold())?
            || record_present(store, &slot.write_stage())?
            || has_member_intent(store)?
            || record_present(store, &slot.cancellation_stage())?
        {
            return Err(Refusal);
        }
        PanelState::commit::<P>(store, &mut app)?;
    } else if phase == "application-after" {
        // In the ordered fixture the caller still holds the grant.
        apply_operation::<P>(&mut app);
        store.replace(&path, &app, false).map_err(|_| Refusal)?;
    }
    if grant.is_some() {
        store.pause_recovery(&slot.file("committed.json"));
    } else {
        store.pause_recovery(&ready);
    }
    panic!("driver did not stop the application at the commit boundary");
}

fn apply_operation<P: GroupProfile>(app: &mut Application) {
    fixture::<P>(|host, _scope| {
        host.profile.load(app.before.clone()).unwrap();
        host.serial.set(app.request.serial);
        let identity = Identity {
            owner: host.lease.clone(),
            serial: app.request.serial,
            revision: app.request.revision,
        };
        let request = app.request.call.restore(&host, &identity).unwrap();
        let reply = host.dispatch(Dispatch { identity, request }).unwrap();
        app.current.writes += 1;
        app.current.state = host.profile.state();
        app.current.receipt = Some(Receipt {
            id: receipt_id(),
            request: app.request.clone(),
            reply: P::encode(&reply.value),
        });
    });
}

fn interrupted(host: NativeHost, cut: Cut, commit: bool) -> (Store, Readback) {
    let store = prepare_job(host, cut, Tamper::None);
    let first = interrupt_member(&store, FIRST, "external-call", commit);
    (store, first.current)
}

fn interrupt_member(store: &Store, slot: Slot, caller_phase: &str, commit: bool) -> Application {
    let owner = waiting(store, slot, caller_phase);
    let phase = if commit {
        "application-after"
    } else {
        "application-before"
    };
    let (mut application, log) = spawn(store, phase);
    let marker = slot.file("application-ready.json");
    wait_for_marker(store, &mut application, &log, &marker);
    assert_eq!(read::<u32>(store, &marker).unwrap(), application.0.id());
    let writer = kill_writer(store, phase, application);
    let caller = kill_writer(store, caller_phase, owner);
    let stored: Application = read(store, &slot.file("application/operation.json")).unwrap();
    assert_ne!(
        stored.writer_pid,
        std::process::id(),
        "the application still runs inside the test driver"
    );
    assert_eq!(stored.writer_pid, writer);
    assert_ne!(writer, caller);
    stored
}

#[test]
fn fresh_authorized_readback_distinguishes_zero_and_one_external_commit_without_retry() {
    for host in [NativeHost::Counter, NativeHost::Panel] {
        for cut in CUTS {
            for commit in [false, true] {
                let (store, actual) = interrupted(host, cut, commit);
                let checkpoint = store.read("group-checkpoint.json");
                let before = store.read("group-ledger.json");
                let published = store.read(APPLICATION);
                if !commit {
                    refused(&store, "record-external");
                }
                assert_eq!(actual.writes, u64::from(commit));
                assert_eq!(actual.receipt.is_some(), commit);
                store.set_granted(false).unwrap();
                let denied = run(&store, "inspect-external", false).unwrap();
                assert!(denied.refused && denied.readbacks.is_empty() && denied.outcome.is_none());
                store.set_granted(true).unwrap();
                for _ in 0..2 {
                    let report = run(&store, "inspect-external", false).unwrap();
                    assert!(
                        !report.refused,
                        "fresh authority could not inspect the application"
                    );
                    assert_eq!(report.readbacks.as_slice(), std::slice::from_ref(&actual));
                    assert_eq!(report.publication, Some(Recording::Reserved));
                    assert!(report.outcome.is_none());
                }
                refused_without_writing(&store);
                assert_eq!(store.read("group-checkpoint.json"), checkpoint);
                assert_eq!(store.read("group-ledger.json"), before);
                assert!(store.read("group-ledger.json.pending").is_empty());
                assert_eq!(store.read(APPLICATION), published);
                assert_eq!(writes(&store), [10, 11]);
            }
        }
    }
}

fn denied(store: &Store, phase: &str) {
    let before = store.read("group-ledger.json");
    let trace = writes(store);
    let report = run(store, phase, false).unwrap();
    assert!(
        report.refused,
        "{phase} accepted inconsistent or unauthorized receipts"
    );
    assert!(
        report.readbacks.is_empty() && report.publication.is_none() && report.outcome.is_none()
    );
    assert_eq!(store.read("group-ledger.json"), before);
    assert_eq!(writes(store), trace);
}

fn refused(store: &Store, phase: &str) {
    let pending = store.read("group-ledger.json.pending");
    denied(store, phase);
    assert_eq!(store.read("group-ledger.json.pending"), pending);
    assert_eq!(writes(store), [10, 11]);
}

#[test]
fn external_readback_requires_the_exact_request_and_consistent_application_state() {
    let (store, _) = interrupted(NativeHost::Counter, CUTS[0], true);
    let (other, _) = interrupted(NativeHost::Counter, CUTS[0], true);
    let original: Value = read(&store, APPLICATION).unwrap();
    let foreign: Value = read(&other, APPLICATION).unwrap();
    assert_eq!(original["request"]["call"], foreign["request"]["call"]);
    store.write(APPLICATION, &foreign);
    refused(&store, "inspect-external");
    let mut swapped = original.clone();
    swapped["current"]["receipt"] = foreign["current"]["receipt"].clone();
    store.write(APPLICATION, &swapped);
    refused(&store, "inspect-external");
    for (path, replacement) in [
        ("/request/serial", 12.into()),
        ("/request/revision", 2.into()),
        ("/request/call/operation", "other.add".into()),
        ("/request/call/operands/0/name", "other".into()),
        ("/before", 0.into()),
        ("/current/writes", 0.into()),
        ("/current/writes", 2.into()),
        ("/current/receipt/id", "".into()),
        (
            "/current/receipt/reply",
            Counter::encode(&ScalarValue::Integer(42)),
        ),
        ("/current/state", 99.into()),
    ] {
        let mut changed = original.clone();
        let field = changed.pointer_mut(path).unwrap();
        assert_ne!(*field, replacement);
        *field = replacement;
        store.write(APPLICATION, &changed);
        refused(&store, "inspect-external");
    }
    fs::remove_file(store.path().join(APPLICATION)).unwrap();
    refused(&store, "inspect-external");
    fs::write(store.path().join(APPLICATION), b"{").unwrap();
    refused(&store, "inspect-external");
    store.write(APPLICATION, &original);
    let _partial = store.reserve(APPLICATION).unwrap();
    refused(&store, "inspect-external");
}

fn verify_final_choice<P: GroupProfile>(store: &Store, cut: Cut, cancel: bool, checkpoint: &[u8]) {
    let committed = writes(store);
    let phase = if cancel { "retry-cancel" } else { "resume" };
    let done = run(store, phase, false).unwrap().outcome.unwrap();
    if cancel {
        let image: Image = serde_json::from_slice(checkpoint).unwrap();
        assert_eq!(done.end, FinishKind::Cancelled);
        assert_eq!(done.remaining, image.remaining);
        assert!(done.value.is_none());
    } else {
        assert_eq!(done, live_with_groups::<P>(10_000, cut.kind(), &PRIOR));
    }
    assert_eq!(run(store, "resume", false).unwrap().outcome, Some(done));
    let expected: &[u64] = if cancel {
        &committed
    } else {
        &[10, 11, 12, 13]
    };
    assert_eq!(writes(store), expected);
}

#[test]
fn recording_one_selected_receipt_neither_resumes_nor_cancels_the_parent() {
    fn check<P: GroupProfile>(host: NativeHost) {
        for cut in CUTS {
            for cancel in [false, true] {
                let (store, actual) = interrupted(host, cut, true);
                let checkpoint = store.read("group-checkpoint.json");
                let application = store.read(APPLICATION);
                store.set_granted(false).unwrap();
                refused(&store, "inspect-external");
                store.set_granted(true).unwrap();
                let readbacks = run(&store, "inspect-external", false).unwrap().readbacks;
                assert_eq!(readbacks.as_slice(), std::slice::from_ref(&actual));
                let selected = readbacks[0].receipt.as_ref().unwrap();
                store.write("selected.json", selected);
                let recorded = run(&store, "record-external", false).unwrap();
                assert!(!recorded.refused && recorded.outcome.is_none());
                let saved = ledger(&store);
                let last = saved.replies.last().unwrap();
                assert_eq!(last.serial, 11, "host receipt was never recorded");
                assert_eq!(last.reply, selected.reply);
                assert_eq!(saved.state, actual.state);
                assert!(!saved.cancellation_requested && saved.terminal.is_none());
                assert_eq!(store.read("group-checkpoint.json"), checkpoint);
                assert_eq!(writes(&store), [10, 11]);
                verify_final_choice::<P>(&store, cut, cancel, &checkpoint);
                assert_eq!(store.read(APPLICATION), application);
            }
        }
    }
    check::<Counter>(NativeHost::Counter);
    check::<Panel>(NativeHost::Panel);
}

#[test]
fn record_requires_a_current_selection_and_an_intact_parent_history() {
    let (store, actual) = interrupted(NativeHost::Counter, CUTS[1], true);
    let application = store.read(APPLICATION);
    refused(&store, "record-external");
    let mut selected = actual.receipt.unwrap();
    selected.id.push('x');
    store.write("selected.json", &selected);
    refused(&store, "record-external");
    selected.id.pop();
    store.write("selected.json", &selected);
    store.set_granted(false).unwrap();
    refused(&store, "record-external");
    store.set_granted(true).unwrap();
    let mut damaged = ledger(&store);
    damaged.replies[0].reply = damaged.replies[1].reply.clone();
    store.write("group-ledger.json", &damaged);
    refused(&store, "record-external");
    assert_eq!(store.read(APPLICATION), application);
}

#[test]
fn an_old_recorder_cannot_borrow_a_regrant_or_race_another_owner() {
    for cut in CUTS {
        let (store, actual) = interrupted(NativeHost::Counter, cut, true);
        store.write("selected.json", &actual.receipt.unwrap());
        let before = store.read("group-ledger.json");
        let (mut owner, log) = spawn(&store, "hold-record");
        wait_for_marker(&store, &mut owner, &log, "record-ready.json");
        refused(&store, "record-external");
        store.set_granted(false).unwrap();
        store.set_granted(true).unwrap();
        fs::File::create(store.path().join("release-owner")).unwrap();
        let stale = finish(&store, "hold-record", false, (owner, log)).unwrap();
        assert!(stale.refused && stale.readbacks.is_empty() && stale.outcome.is_none());
        assert_eq!(store.read("group-ledger.json"), before);
        assert!(store.read("group-ledger.json.pending").is_empty());
        assert!(!run(&store, "record-external", false).unwrap().refused);
        let recorded = store.read("group-ledger.json");
        assert!(run(&store, "record-external", false).unwrap().refused);
        assert_eq!(store.read("group-ledger.json"), recorded);
        assert_eq!(writes(&store), [10, 11]);
    }
}
