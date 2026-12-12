// Host-private request directories. Allocation and retirement share one
// lock, independent of recovery ownership and application grants.
use super::*;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestIndex {
    execution: String,
    highest_retired: u64,
    last: Option<RetiredRequest>,
}

impl RequestIndex {
    fn finish(&self, store: &Store, cut: impl FnMut(&'static str)) -> Result<(), Refusal> {
        if let Some(last) = &self.last {
            last.finish(store, cut)?;
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RetiredRequest {
    number: u64,
    phase: String,
    pid: u32,
}
impl RetiredRequest {
    fn valid(&self) -> bool {
        self.number > 0
            && self.pid > 0
            && !self.phase.is_empty()
            && self
                .phase
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }

    fn finish(&self, store: &Store, mut cut: impl FnMut(&'static str)) -> Result<(), Refusal> {
        fn already_done(result: std::io::Result<()>) -> Result<(), Refusal> {
            match result {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(Refusal),
            }
        }
        let dir = store.path.join(format!("request-{}", self.number));
        match fs::symlink_metadata(&dir) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Ok(meta) if meta.is_dir() => (),
            _ => return Err(Refusal),
        }
        already_done(fs::remove_file(
            dir.join(format!("{}-{}.report.json", self.phase, self.pid)),
        ))?;
        cut("report");
        already_done(fs::remove_file(dir.join(format!("{}.log", self.phase))))?;
        cut("log");
        already_done(fs::remove_dir(dir))?;
        cut("directory");
        Ok(())
    }
}

impl Store {
    pub(super) fn initialize_requests(&self) {
        self.write(
            "requests.json",
            &RequestIndex {
                execution: self.execution_id().into(),
                highest_retired: 0,
                last: None,
            },
        );
    }
    fn request_lock(&self) -> Result<FileGuard, Refusal> {
        let file = self.open_lock("requests.lock")?;
        file.lock().map_err(|_| Refusal)?;
        Ok(FileGuard(file))
    }
    fn request_index(&self) -> Result<RequestIndex, Refusal> {
        let bytes = self.try_read("requests.json").map_err(|_| Refusal)?;
        let index: RequestIndex = serde_json::from_slice(&bytes).map_err(|_| Refusal)?;
        let valid = match &index.last {
            Some(last) => last.valid() && last.number <= index.highest_retired,
            None => index.highest_retired == 0,
        };
        if !valid || index.execution != self.execution_id() {
            return Err(Refusal);
        }
        Ok(index)
    }
    // Every driver, including a previously opened one, observes the
    // retirement floor before trying to reserve a directory.
    pub(crate) fn reserve_request(&self) -> u64 {
        let _lock = self.request_lock().unwrap();
        let highest = self.request_index().unwrap().highest_retired;
        let mut id = self
            .next_request
            .load(Ordering::Relaxed)
            .max(highest.checked_add(1).unwrap());
        loop {
            let next = id.checked_add(1).expect("request numbers exhausted");
            match fs::create_dir(self.path.join(format!("request-{id}"))) {
                Ok(()) => {
                    self.next_request.store(next, Ordering::Relaxed);
                    return id;
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => id = next,
                Err(e) => panic!("cannot reserve worker request: {e}"),
            }
        }
    }
    pub(crate) fn resume_retirement(&self) -> Result<(), Refusal> {
        let _lock = self.request_lock()?;
        self.request_index()?.finish(self, |_| {})
    }
    pub(crate) fn retire_request(
        &self,
        request: u64,
        phase: &str,
        pid: u32,
        received: &[u8],
        mut cut: impl FnMut(&'static str),
    ) -> Result<(), Refusal> {
        let target = RetiredRequest {
            number: request,
            phase: phase.into(),
            pid,
        };
        if !target.valid() {
            return Err(Refusal);
        }
        let _lock = self.request_lock()?;
        let name = format!("request-{request}/{phase}-{pid}.report.json");
        self.require_published(&name).map_err(|_| Refusal)?;
        if self.try_read(&name).map_err(|_| Refusal)? != received {
            return Err(Refusal);
        }
        let mut index = self.request_index()?;
        // Retire at most one request at a time. The floor governs only
        // allocation. Lower numbers can still have unacknowledged data.
        index.finish(self, |_| {})?;
        index.highest_retired = index.highest_retired.max(request);
        index.last = Some(target);
        // The lock excludes live writers. A staged acknowledgement never
        // authorizes deletion. Rebuild it from the committed index only.
        self.stage_replacement("requests.json", "requests.json.pending", true)
            .map_err(|_| Refusal)?
            .publish(&index, false, |point| match point {
                PublicationPoint::FileSynced => cut("staged"),
                PublicationPoint::Renamed => cut("confirmed"),
                _ => (),
            })
            .map_err(|_| Refusal)?;
        index.finish(self, cut)
    }
}
