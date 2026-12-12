// This fixture has one overlapping pair per execution. Keep the intent
// beside the requests even when the application's staging file is lost.
const MEMBER_INTENT: &str = "member-cancel-intent.json";
const INTENT_STAGE: &str = "member-cancel-intent.json.pending";

#[derive(PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct MemberIntent {
    waiting: Application,
    committed: Receipt,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IntentConfirmation {
    generation: u64,
    selection: MemberIntent,
}

impl MemberIntent {
    fn publish(
        &self,
        store: &Store,
        rebuild: bool,
        stop_at: Option<PublicationPoint>,
    ) -> Result<(), Refusal> {
        let slot = Slot(self.waiting.request.serial);
        if !rebuild {
            // One create under the commit guard blocks the writer. This
            // empty marker carries no decision that could be replayed.
            fs::File::create_new(store.path().join(slot.cancel_hold())).map_err(|_| Refusal)?;
        }
        store
            .stage_replacement(MEMBER_INTENT, INTENT_STAGE, rebuild)
            .and_then(|writer| {
                writer.publish(self, false, |point| {
                    if stop_at == Some(point) {
                        pause_writer(store, slot.0, point);
                    }
                })
            })
            .map_err(|_| Refusal)
    }
}

impl Slot {
    fn cancel_hold(self) -> String {
        self.file("cancel-held")
    }

    fn cancellation_stage(self) -> String {
        self.file("application/operation.json.cancel.pending")
    }
}

fn has_member_intent(store: &Store) -> Result<bool, Refusal> {
    store
        .require_published(MEMBER_INTENT)
        .map_err(|_| Refusal)?;
    record_present(store, MEMBER_INTENT)
}

fn waiting_index(readbacks: &[Readback]) -> Result<usize, Refusal> {
    match readbacks {
        [a, b] if a.writes == 0 && b.writes == 1 => Ok(0),
        [a, b] if a.writes == 1 && b.writes == 0 => Ok(1),
        _ => Err(Refusal),
    }
}

// Called after validating the published application records. A staging
// file can prevent progress but its contents can never prove cancellation.
fn member_state(
    store: &Store,
    image: &Image,
    readbacks: &[Readback],
    parent: Recording,
) -> Result<Recording, Refusal> {
    let mut staged = None;
    let mut held = None;
    for member in &image.members {
        let slot = Slot(member.serial);
        if record_present(store, &slot.cancellation_stage())?
            && staged.replace(member.serial).is_some()
        {
            return Err(Refusal);
        }
        match record_size(store, &slot.cancel_hold())? {
            None => (),
            Some(0) if held.is_none() => held = Some(member.serial),
            Some(_) => return Err(Refusal),
        }
    }
    let Some(serial) = held else {
        return (!has_member_intent(store)?
            && staged.is_none()
            && readbacks.iter().all(|r| r.cancelled.is_none()))
        .then_some(parent)
        .ok_or(Refusal);
    };
    let index = waiting_index(readbacks)?;
    if image.members.get(index + 1).ok_or(Refusal)?.serial != serial
        || staged.is_some_and(|target| target != serial)
    {
        return Err(Refusal);
    }
    let mut actual: Application = read(store, &Slot(serial).file("application/operation.json"))?;
    if actual.request.parallel.is_none() || actual.current != readbacks[index] {
        return Err(Refusal);
    }
    let cancelled = actual.current.cancelled.take();
    let pending = record_present(store, INTENT_STAGE)?;
    if !record_present(store, MEMBER_INTENT)? {
        return (parent == Recording::Reserved && staged.is_none() && cancelled.is_none())
            .then_some(Recording::IntentInterrupted)
            .ok_or(Refusal);
    }
    if pending {
        return Err(Refusal);
    }
    let intent: MemberIntent = read(store, MEMBER_INTENT)?;
    if actual != intent.waiting || readbacks[1 - index].receipt.as_ref() != Some(&intent.committed)
    {
        return Err(Refusal);
    }
    match cancelled {
        Some(_) if staged.is_none() => Ok(parent),
        None if parent == Recording::Reserved => Ok(Recording::MemberInterrupted),
        _ => Err(Refusal),
    }
}

fn selected_intent(
    store: &Store,
    image: &Image,
    readbacks: &[Readback],
) -> Result<(usize, MemberIntent), Refusal> {
    let selected: ExternalRequest = read(store, "cancel-request.json")?;
    let index = waiting_index(readbacks)?;
    let slot = Slot(image.members[index + 1].serial);
    let path = slot.file("application/operation.json");
    let app: Application = read(store, &path)?;
    if selected != app.request || app.current != readbacks[index] || app.current.cancelled.is_some()
    {
        return Err(Refusal);
    }
    Ok((
        index,
        MemberIntent {
            waiting: app,
            committed: readbacks[1 - index].receipt.clone().ok_or(Refusal)?,
        },
    ))
}

// The grant guard spans both the decision and replacement, as it does
// for a writer's final commit. The parent ledger is still reserved.
fn cancel_pending(
    store: &Store,
    image: &Image,
    readbacks: &mut [Readback],
    action: Action,
    stop_at: Option<PublicationPoint>,
) -> Result<(), Refusal> {
    let (index, intent) = selected_intent(store, image, readbacks)?;
    match action {
        Action::CancelMember => intent.publish(store, false, None)?,
        Action::StopIntentAt(point) => intent.publish(store, false, Some(point))?,
        Action::ReconcileMember => (),
        _ => return Err(Refusal),
    }
    let mut app = intent.waiting;
    let slot = Slot(app.request.serial);
    let path = slot.file("application/operation.json");
    app.current.cancelled = Some(Cancellation {
        id: receipt_id(),
        request: app.request.clone(),
    });
    store
        .stage_replacement(
            &path,
            &slot.cancellation_stage(),
            action == Action::ReconcileMember,
        )
        .and_then(|writer| {
            writer.publish(&app, false, |point| {
                if stop_at == Some(point) {
                    pause_writer(store, slot.0, point);
                }
            })
        })
        .map_err(|_| Refusal)?;
    readbacks[index] = app.current;
    Ok(())
}
