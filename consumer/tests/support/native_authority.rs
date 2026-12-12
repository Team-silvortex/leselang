use super::*;

// The controller changes this execution's grant independently of the
// checkpoint, worker launch arguments, and application receipt ledger.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    execution: String,
    generation: u64,
    granted: bool,
}

// Only a newly admitted host operation can bind a generation. A revoked
// request cannot borrow a later grant, even if both snapshots say "yes".
#[derive(Clone, Copy)]
pub(crate) struct LiveGrant<'a> {
    pub(crate) store: &'a Store,
    generation: u64,
}

impl LiveGrant<'_> {
    pub(crate) fn generation(self) -> u64 {
        self.generation
    }

    // Keep this short guard through the actual application call. Recording
    // its receipt remains mandatory if authority changes after the call.
    pub(crate) fn enter(&self) -> Result<FileGuard, Refusal> {
        self.check(self.store.claim_file("grant.lock")?)
    }

    // Only a completed operation may wait, after dropping all other locks.
    // Another reader can briefly own this file without changing authority.
    pub(crate) fn enter_for_delivery(&self, on_busy: impl FnOnce()) -> Result<FileGuard, Refusal> {
        let file = self.store.open_lock("grant.lock")?;
        match file.try_lock() {
            Ok(()) => (),
            Err(fs::TryLockError::WouldBlock) => {
                on_busy();
                file.lock().map_err(|_| Refusal)?;
            }
            Err(fs::TryLockError::Error(_)) => return Err(Refusal),
        }
        self.check(FileGuard(file))
    }

    fn check(&self, guard: FileGuard) -> Result<FileGuard, Refusal> {
        let current = self.store.read_grant()?;
        if !current.granted || current.generation != self.generation {
            return Err(Refusal);
        }
        Ok(guard)
    }
}

impl Store {
    pub(super) fn initialize_grant(&self) {
        self.write(
            "grant.json",
            &Grant {
                execution: self.execution_id().into(),
                generation: 1,
                granted: true,
            },
        );
    }

    pub(crate) fn execution_id(&self) -> &str {
        self.path().file_name().unwrap().to_str().unwrap()
    }

    fn read_grant(&self) -> Result<Grant, Refusal> {
        self.require_published("grant.json").map_err(|_| Refusal)?;
        let bytes = self.try_read("grant.json").map_err(|_| Refusal)?;
        let grant: Grant = serde_json::from_slice(&bytes).map_err(|_| Refusal)?;
        if grant.execution != self.execution_id() || grant.generation == 0 {
            return Err(Refusal);
        }
        Ok(grant)
    }

    pub(crate) fn live_grant(&self) -> Result<LiveGrant<'_>, Refusal> {
        let _guard = self.claim_file("grant.lock")?;
        let grant = self.read_grant()?;
        if !grant.granted {
            return Err(Refusal);
        }
        Ok(LiveGrant {
            store: self,
            generation: grant.generation,
        })
    }

    pub(crate) fn set_granted(&self, granted: bool) -> Result<(), Refusal> {
        let _guard = self.claim_file("grant.lock")?;
        let mut grant = self.read_grant()?;
        grant.generation = grant.generation.checked_add(1).ok_or(Refusal)?;
        grant.granted = granted;
        self.replace("grant.json", &grant, false)
            .map_err(|_| Refusal)
    }
}
