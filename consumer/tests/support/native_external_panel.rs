// The two independent panels own their writes. Publishing a receipt is a
// separate step and cannot change the panel or its count.
#[derive(PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PanelState {
    writer_pid: u32,
    request: ExternalRequest,
    before: Value,
    state: Value,
    writes: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteConfirmation {
    generation: u64,
    panel: PanelState,
    sibling: Receipt,
    reply: Value,
}

// The recovery owner holds the live commit guard. Only the application
// can confirm the reply, independently of any interrupted publication.
fn reconcile_write(
    grant: LiveGrant<'_>,
    slot: Slot,
    readbacks: &mut [Readback],
    index: usize,
    stop_at: Option<PublicationPoint>,
) -> Result<(), Refusal> {
    let store = grant.store;
    let path = slot.file("application/operation.json");
    let mut app: Application = read(store, &path)?;
    let confirmation: WriteConfirmation = read(store, "confirmed-write.json")?;
    let panel = PanelState::load(store, &app)?;
    if confirmation.generation != grant.generation()
        || confirmation.panel != panel
        || !panel.matches(&readbacks[index])
        || readbacks[1 - index].receipt.as_ref() != Some(&confirmation.sibling)
    {
        return Err(Refusal);
    }
    let ack = Panel::decode(confirmation.reply.clone())?;
    if !ack.visible || panel.state != ack.text {
        return Err(Refusal);
    }
    app.current = readbacks[index].clone();
    app.current.receipt = Some(Receipt {
        id: receipt_id(),
        request: app.request.clone(),
        reply: confirmation.reply,
    });
    app.publish_success(store, true, stop_at)?;
    readbacks[index] = app.current;
    Ok(())
}

impl Application {
    fn publish_success(
        &self,
        store: &Store,
        rebuild: bool,
        stop_at: Option<PublicationPoint>,
    ) -> Result<(), Refusal> {
        let slot = Slot(self.request.serial);
        store
            .stage_replacement(
                &slot.file("application/operation.json"),
                &slot.write_stage(),
                rebuild,
            )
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

impl PanelState {
    fn save(&self, store: &Store) -> Result<(), Refusal> {
        store
            .replace(
                &Slot(self.request.serial).file("application/panel.json"),
                self,
                false,
            )
            .map_err(|_| Refusal)
    }

    fn load(store: &Store, app: &Application) -> Result<Self, Refusal> {
        let panel: Self = read(
            store,
            &Slot(app.request.serial).file("application/panel.json"),
        )?;
        if panel.writer_pid != app.writer_pid
            || panel.request != app.request
            || panel.before != app.before
        {
            return Err(Refusal);
        }
        Ok(panel)
    }

    fn matches(&self, seen: &Readback) -> bool {
        self.state == seen.state && self.writes == seen.writes
    }

    fn initialize(store: &Store, app: &Application) -> Result<(), Refusal> {
        Self {
            writer_pid: app.writer_pid,
            request: app.request.clone(),
            before: app.before.clone(),
            state: app.before.clone(),
            writes: 0,
        }
        .save(store)
    }

    // Only an outstanding request can have changed its panel while the
    // operation record still shows the original waiting state. Never read
    // staging bytes as a reply, even if the temporary file was synced.
    fn interrupted_write(
        store: &Store,
        app: &Application,
        input: &ScalarValue,
        awaiting: bool,
    ) -> Result<Option<Readback>, Refusal> {
        let panel = Self::load(store, app)?;
        let staged = record_present(store, &Slot(app.request.serial).write_stage())?;
        if panel.matches(&app.current) {
            return if staged { Err(Refusal) } else { Ok(None) };
        }
        if !awaiting
            || app.current.writes != 0
            || app.current.state != app.before
            || app.current.outcome_id().is_some()
            || panel.writes != 1
            || !matches!(input, ScalarValue::String(text) if panel.state == *text)
        {
            return Err(Refusal);
        }
        Ok(Some(Readback {
            state: panel.state,
            writes: panel.writes,
            receipt: None,
            cancelled: None,
        }))
    }

    // The caller holds the same live grant guard across both publications.
    fn commit<P: GroupProfile>(store: &Store, app: &mut Application) -> Result<(), Refusal> {
        let mut panel = Self::load(store, app)?;
        if !panel.matches(&app.current) {
            return Err(Refusal);
        }
        // A normal release marker is empty. The driver can instead
        // specify the point at which to pause receipt publication.
        let slot = Slot(panel.request.serial);
        let marker = slot.file("commit");
        let stop_at = match record_size(store, &marker)? {
            Some(0) => None,
            Some(_) => Some(read::<PublicationPoint>(store, &marker)?),
            None => return Err(Refusal),
        };
        apply_operation::<P>(app);
        panel.state = app.current.state.clone();
        panel.writes += 1;
        panel.save(store)?;
        app.publish_success(store, false, stop_at)
    }
}
