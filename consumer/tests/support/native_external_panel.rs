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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ConfirmedPanel {
    panel: PanelState,
    reply: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PairConfirmation {
    generation: u64,
    target: u64,
    members: [ConfirmedPanel; 2],
}

impl ConfirmedPanel {
    fn verify(
        &self,
        store: &Store,
        member: &Member,
        seen: &Readback,
    ) -> Result<Application, Refusal> {
        let app: Application = read(
            store,
            &Slot(member.serial).file("application/operation.json"),
        )?;
        let ack = Panel::decode(self.reply.clone())?;
        if seen.writes != 1
            || seen.outcome_id().is_some()
            || self.panel != PanelState::load(store, &app)?
            || !self.panel.matches(seen)
            || !ack.visible
            || self.panel.state != ack.text
        {
            return Err(Refusal);
        }
        Ok(app)
    }
}

// The recovery owner holds the live commit guard. Only the application
// can confirm the reply, independently of any interrupted publication.
fn reconcile_write(
    grant: LiveGrant<'_>,
    image: &Image,
    readbacks: &mut [Readback],
    stop_at: Option<PublicationPoint>,
) -> Result<Recording, Refusal> {
    let store = grant.store;
    let [_, first, second] = image.members.as_slice() else {
        return Err(Refusal);
    };
    let [left, right] = readbacks else {
        return Err(Refusal);
    };
    let (index, mut app, reply, state) = match (&left.receipt, &right.receipt) {
        (None, None) => {
            // Validate both observations before publishing either. The
            // first publication invalidates this form of confirmation.
            let pair: PairConfirmation = read(store, "confirmed-write.json")?;
            if pair.generation != grant.generation() {
                return Err(Refusal);
            }
            let [a, b] = pair.members;
            let app_a = a.verify(store, first, left)?;
            let app_b = b.verify(store, second, right)?;
            if pair.target == first.serial {
                (0, app_a, a.reply, Recording::WriteInterrupted)
            } else if pair.target == second.serial {
                (1, app_b, b.reply, Recording::WriteInterrupted)
            } else {
                return Err(Refusal);
            }
        }
        (None, Some(sibling)) | (Some(sibling), None) => {
            let single: WriteConfirmation = read(store, "confirmed-write.json")?;
            if single.generation != grant.generation() || single.sibling != *sibling {
                return Err(Refusal);
            }
            let index = usize::from(left.receipt.is_some());
            let confirmed = ConfirmedPanel {
                panel: single.panel,
                reply: single.reply,
            };
            let app = confirmed.verify(store, [first, second][index], &readbacks[index])?;
            (index, app, confirmed.reply, Recording::Reserved)
        }
        _ => return Err(Refusal),
    };
    app.current = readbacks[index].clone();
    app.current.receipt = Some(Receipt {
        id: receipt_id(),
        request: app.request.clone(),
        reply,
    });
    app.publish_success(store, true, stop_at)?;
    readbacks[index] = app.current;
    Ok(state)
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
