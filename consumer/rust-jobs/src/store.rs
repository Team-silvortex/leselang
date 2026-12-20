//! Private application storage. The schema is shared with the Node example.
use crate::contract::{Proof, identifier};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Result, params};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    fs::OpenOptions,
    path::Path,
    time::Duration,
};

const APPLICATION: i32 = 0x4c534a31; // LSJ1
const EVIDENCE: &str = "
    SELECT d.contract, j.receipt, j.status, j.result, doc.receipt, doc.value
    FROM delegations d LEFT JOIN jobs j ON j.intent = d.intent
    LEFT JOIN documents doc ON doc.intent = d.intent WHERE d.intent = ?";
const PUBLICATION: &str = "SELECT environment, target, edition, revision FROM active_documents
    WHERE environment=? AND target=?";

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Memory,
    Create,
    Recover,
}

pub struct Store {
    db: Connection,
    // The callback needs the admitted rule even if the durable record changes
    // while the owner is authorizing the request. Only v2 slots use it.
    admitted: RefCell<HashMap<String, (String, Proof)>>,
    pub objects: Vec<String>,
    pub submissions: Cell<u64>,
    pub mode: Mode,
}

impl Store {
    pub fn create(path: &Path, slots: usize) -> Result<Self, &'static str> {
        let mut file = OpenOptions::new();
        file.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.mode(0o600);
        }
        file.open(path).map_err(|err| match err.kind() {
            std::io::ErrorKind::AlreadyExists => "job_store_exists",
            _ => "job_store_unavailable",
        })?;
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .and_then(|db| Self::initialize(db, slots, Mode::Create))
            .map_err(|_| "job_store_unavailable")
    }

    pub fn memory(slots: usize) -> Result<Self, &'static str> {
        Connection::open_in_memory()
            .and_then(|db| Self::initialize(db, slots, Mode::Memory))
            .map_err(|_| "job_store_unavailable")
    }

    fn initialize(db: Connection, slots: usize, mode: Mode) -> Result<Self> {
        db.busy_timeout(Duration::ZERO)?;
        db.pragma_update(None, "application_id", APPLICATION)?;
        db.execute_batch(
            "
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = FULL;
            PRAGMA user_version = 1;
            CREATE TABLE delegations(intent TEXT PRIMARY KEY, contract TEXT NOT NULL) STRICT;
            CREATE TABLE jobs(intent TEXT PRIMARY KEY REFERENCES delegations,
                receipt TEXT UNIQUE NOT NULL, status TEXT NOT NULL, result TEXT) STRICT;
            CREATE TABLE documents(intent TEXT PRIMARY KEY REFERENCES jobs,
                receipt TEXT UNIQUE NOT NULL, value TEXT NOT NULL) STRICT;
        ",
        )?;
        if mode == Mode::Memory {
            db.execute_batch(
                "CREATE TEMP TABLE pending(intent TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT",
            )?;
        }
        let objects = (0..slots).map(|_| new_id(&db)).collect::<Result<_>>()?;
        Ok(Self {
            db,
            admitted: RefCell::default(),
            objects,
            submissions: Cell::new(0),
            mode,
        })
    }

    pub fn recover(path: &Path) -> Result<Self, &'static str> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| "job_store_unavailable")?;
        Self::read_existing(db).map_err(|error| match error.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => {
                "job_store_busy"
            }
            _ => "incompatible_job_store",
        })
    }

    fn read_existing(db: Connection) -> Result<Self> {
        db.busy_timeout(Duration::ZERO)?;
        let id: i32 = db.query_row("PRAGMA application_id", [], |row| row.get(0))?;
        let version: i32 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if id != APPLICATION || version != 1 {
            return Err(rusqlite::Error::InvalidQuery);
        }
        // Resolve all evidence columns before advertising an address.
        db.prepare(EVIDENCE)?;
        let objects = db
            .prepare("SELECT intent FROM delegations ORDER BY intent LIMIT 65")?
            .query_map([], |row| row.get(0))?
            .collect::<Result<Vec<String>>>()?;
        if !(1..=64).contains(&objects.len()) || objects.iter().any(|key| !identifier(key)) {
            return Err(rusqlite::Error::InvalidQuery);
        }
        Ok(Self {
            db,
            admitted: RefCell::default(),
            objects,
            submissions: Cell::new(0),
            mode: Mode::Recover,
        })
    }

    pub fn matches(&self, key: &str, record: &str) -> bool {
        self.db
            .query_row(
                "SELECT contract FROM delegations WHERE intent = ?",
                [key],
                |row| row.get::<_, String>(0),
            )
            .is_ok_and(|stored| stored == record)
    }

    pub fn record(
        &self,
        key: &str,
        record: &str,
        exclusive: bool,
        proof: Option<&Proof>,
    ) -> Result<()> {
        if exclusive {
            // A different launcher cannot consult the original process table.
            let mode: String = self
                .db
                .query_row("PRAGMA locking_mode = EXCLUSIVE", [], |row| row.get(0))?;
            if mode != "exclusive" {
                return Err(rusqlite::Error::InvalidQuery);
            }
        }
        if proof.is_some_and(|p| p.goal.is_some()) {
            self.db.execute_batch(
                "CREATE TABLE IF NOT EXISTS active_documents (
                    environment TEXT NOT NULL, target TEXT NOT NULL, edition TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK (revision > 0), PRIMARY KEY (environment, target)
                ) STRICT"
            )?;
        }
        self.db
            .execute("INSERT INTO delegations VALUES (?, ?)", [key, record])?;
        self.admit(key, record, proof);
        Ok(())
    }

    pub fn admit(&self, key: &str, record: &str, proof: Option<&Proof>) {
        if let Some(proof) = proof {
            self.admitted
                .borrow_mut()
                .insert(key.to_owned(), (record.to_owned(), proof.clone()));
        }
    }

    pub fn supports_goal(&self) -> Result<bool> {
        Ok(self.mode == Mode::Create || self.db.table_exists(None, "active_documents")?)
    }

    pub fn can_read_goal(&self) -> bool {
        self.db.prepare(PUBLICATION).is_ok()
    }

    pub fn goal(&self, key: &str) -> Result<Value> {
        let admitted = self.admitted.borrow();
        let rule = admitted
            .get(key)
            .and_then(|(_, p)| p.goal.as_ref())
            .ok_or(rusqlite::Error::InvalidQuery)?;
        let row = self
            .db
            .query_row(PUBLICATION, params![rule.environment, rule.target], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .optional()?;
        let (state, revision) = match row {
            None => ("unknown", None),
            Some((environment, target, edition, revision))
                if environment == rule.environment
                    && target == rule.target
                    && identifier(&edition)
                    && revision > 0 =>
            {
                let state = if rule.postcondition == edition {
                    "met"
                } else {
                    "not_met"
                };
                (state, Some(revision.to_string()))
            }
            _ => return Err(rusqlite::Error::InvalidQuery),
        };
        Ok(
            json!({"environment":rule.environment,"target":rule.target,"postcondition":rule.postcondition,
                  "state":state,"revision":revision}),
        )
    }

    pub fn observe(&self, receipt: &str) -> Result<Option<Value>> {
        self.db.query_row("SELECT receipt, status, result FROM jobs WHERE receipt = ?", [receipt],
            |row| Ok(json!({"receipt":row.get::<_, String>(0)?, "status":row.get::<_, String>(1)?,
                            "result":row.get::<_, Option<String>>(2)?}))).optional()
    }

    // Keep the outer SELECT active while comparing the current goal. Both
    // reads on this connection see the same SQLite snapshot.
    pub fn confirms(
        &self,
        key: &str,
        record: &str,
        receipt: Option<&str>,
        observed: Option<&Value>,
        snapshot: Option<&Value>,
    ) -> bool {
        self.db
            .query_row(EVIDENCE, [key], |row| {
                let stored = row.get::<_, String>(0)?;
                let current = row.get::<_, Option<String>>(1)?;
                let applied = row.get::<_, Option<String>>(4)?;
                if stored != record || current.as_deref() != receipt {
                    return Ok(false);
                }
                if let Some(goal) = snapshot
                    && self.goal(key)? != *goal
                {
                    return Ok(false);
                }
                let Some(receipt) = receipt else {
                    return Ok(applied.is_none());
                };
                if !identifier(receipt) {
                    return Ok(false);
                }
                let status = row.get::<_, String>(2)?;
                let result = row.get::<_, Option<String>>(3)?;
                let consistent = match status.as_str() {
                    "queued" if self.mode == Mode::Memory => result.is_none() && applied.is_none(),
                    "succeeded" if self.mode == Mode::Memory => {
                        result.is_some() && applied.is_none()
                    }
                    "failed" => applied.is_none() && result.is_none(),
                    "succeeded" if applied.as_deref() == Some(receipt) => {
                        let value = row.get::<_, String>(5)?;
                        !value.is_empty()
                            && self
                                .admitted
                                .borrow()
                                .get(key)
                                .and_then(|(_, p)| p.goal.as_ref())
                                .is_none_or(|goal| goal.postcondition == value)
                            && value.len() <= 4096
                            && !value.contains('\0')
                            && result.as_deref() == Some(&format!("validated-{value}"))
                    }
                    _ => false,
                };
                Ok(consistent
                    && observed.is_none_or(|data| {
                        *data == json!({"receipt":receipt, "status":status, "result":result})
                    }))
            })
            .unwrap_or(false)
    }

    pub fn count(&self) -> Result<i64> {
        self.db
            .query_row("SELECT count(*) FROM jobs", [], |row| row.get(0))
    }

    pub fn lookup(&self, key: &str) -> Result<Option<String>> {
        self.db
            .query_row("SELECT receipt FROM jobs WHERE intent = ?", [key], |row| {
                row.get(0)
            })
            .optional()
    }

    pub fn finish(&self, key: &str, status: &str, result: Option<&str>) -> Option<Value> {
        if self.mode != Mode::Memory
            || !matches!((status, result), ("succeeded", Some(_)) | ("failed", None))
            || result.is_some_and(|value| value.contains('\0'))
        {
            return None;
        }
        let receipt = self.lookup(key).ok()??;
        let snapshot = json!({"receipt":receipt,"status":status,"result":result});
        if snapshot.to_string().len() > 4096 {
            return None;
        }
        let tx = self.db.unchecked_transaction().ok()?;
        let changed = tx
            .execute(
                "UPDATE jobs SET status=?,result=? WHERE intent=? AND status='queued'",
                params![status, result, key],
            )
            .ok()?;
        if changed != 1 {
            return None;
        }
        tx.execute("DELETE FROM pending WHERE intent=?", [key])
            .ok()?;
        tx.commit().ok()?;
        Some(snapshot)
    }

    pub fn submit(&self, key: &str, value: &str) -> Result<String> {
        self.submissions.set(self.submissions.get() + 1);
        let receipt = new_id(&self.db)?;
        if self.mode == Mode::Memory {
            let tx = self.db.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO jobs VALUES (?, ?, 'queued', NULL)",
                [key, &receipt],
            )?;
            tx.execute("INSERT INTO pending VALUES (?, ?)", [key, value])?;
            tx.commit()?;
            return Ok(receipt);
        }
        let result = (!value.is_empty()).then(|| format!("validated-{value}"));
        let status = if result.is_some() {
            "succeeded"
        } else {
            "failed"
        };
        let snapshot = json!({"receipt":receipt,"status":status,"result":result});
        if snapshot.to_string().len() > 4096 || value.contains('\0') {
            return Err(rusqlite::Error::InvalidParameterName("value".into()));
        }
        // One transaction, including the domain write. Any early return rolls back.
        let tx = self.db.unchecked_transaction()?;
        let records = self.admitted.borrow();
        let rule = records.get(key);
        if rule.is_some_and(|(record, _)| !self.matches(key, record)) {
            return Err(rusqlite::Error::InvalidQuery);
        }
        tx.execute(
            "INSERT INTO jobs VALUES (?, ?, ?, ?)",
            params![key, receipt, status, result],
        )?;
        if result.is_some() {
            tx.execute(
                "INSERT INTO documents VALUES (?, ?, ?)",
                [key, &receipt, value],
            )?;
            if let Some(goal) = rule.and_then(|(_, proof)| proof.goal.as_ref()) {
                if goal.postcondition != value {
                    return Err(rusqlite::Error::InvalidQuery);
                }
                tx.execute(
                    "INSERT INTO active_documents VALUES (?, ?, ?, 1)
                    ON CONFLICT(environment, target) DO UPDATE SET edition=excluded.edition, revision=revision+1",
                    params![goal.environment, goal.target, value],
                )?;
            }
        }
        tx.commit()?;
        Ok(receipt)
    }
}

// Identifiers are opaque and confer no authority. Match the 36-byte receipt
// budget used by the JavaScript host.
fn new_id(db: &Connection) -> Result<String> {
    db.query_row("SELECT lower(hex(randomblob(18)))", [], |row| row.get(0))
}
