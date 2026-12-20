//! Bind a destination once, then check each call and each observation against
//! the original evidence. A replacement instance only gets a read route.
use crate::{
    Result,
    contract::{Delegation, Reservation, Restore},
    pipe::{Boundary, Call, Command, Inputs, Pipe},
    programs::Programs,
    store::{Mode, Store},
};
use leselang_vm::{embedding::ScalarValue, logging::SessionLog};
use serde_json::{Value, json};
use std::{collections::HashMap, rc::Rc};

fn rejected(reason: &str) -> Value {
    json!({"status":"rejected","error":reason,"possiblePartialEffects":false})
}

struct Binding {
    contract: Delegation,
    evidence: String,
}

pub struct Authority<'a> {
    store: &'a Store,
    bindings: HashMap<String, Rc<Binding>>,
    reads: u64,
}

impl<'a> Authority<'a> {
    pub fn new(store: &'a Store) -> Self {
        Self {
            store,
            bindings: HashMap::new(),
            reads: 0,
        }
    }

    pub fn ready(&self) -> Value {
        let mut tasks = Vec::new();
        if self.store.mode != Mode::Recover {
            tasks.push(json!({"id":"submit","inputs":["value"],"effect":"write"}));
        }
        tasks.push(json!({"id":"recover","inputs":[],"effect":"read"}));
        let objects: Vec<_> = self
            .store
            .objects
            .iter()
            .map(|object| json!({"object":object,"tasks":tasks}))
            .collect();
        json!({"type":"ready","executor":"rust","manifest":{"host":"jobs","objects":objects}})
    }

    fn bind(&mut self, request: Reservation) -> Value {
        if self.store.mode == Mode::Recover {
            return rejected("unknown_task");
        }
        let Some((contract, record, exclusive)) = request.unpack() else {
            return rejected("invalid_delegation");
        };
        if exclusive && self.store.mode != Mode::Create {
            return rejected("restart_not_eligible");
        }
        if contract.recovery.proof.is_some() && self.store.mode == Mode::Memory {
            return rejected("recovery_requires_store");
        }
        let key = &contract.authority.object;
        if !self.store.objects.contains(key) {
            return rejected("invalid_delegation");
        }
        if self.bindings.contains_key(key) {
            return rejected("delegation_bound");
        }
        if self
            .store
            .record(key, &record, exclusive, contract.recovery.proof.as_ref())
            .is_err()
        {
            return rejected("job_store_unavailable");
        }
        self.bindings.insert(
            key.clone(),
            Rc::new(Binding {
                contract,
                evidence: record,
            }),
        );
        json!({"status":"bound"})
    }

    fn restore(&mut self, request: Restore) -> Value {
        let Some((contract, evidence)) = request.route() else {
            return rejected("evidence_mismatch");
        };
        let key = &contract.authority.object;
        if self.store.mode != Mode::Recover
            || !self.store.objects.contains(key)
            || !self.store.matches(key, &evidence)
            || (contract
                .recovery
                .proof
                .as_ref()
                .is_some_and(|p| p.goal.is_some())
                && !self.store.can_read_goal())
        {
            return rejected("evidence_mismatch");
        }
        if self.bindings.get(key).is_some_and(|other| {
            other.contract.authority != contract.authority
                || other.contract.recovery.reader != contract.recovery.reader
                || other.evidence != evidence
        }) {
            return rejected("delegation_bound");
        }
        self.store
            .admit(key, &evidence, contract.recovery.proof.as_ref());
        self.bindings
            .insert(key.clone(), Rc::new(Binding { contract, evidence }));
        json!({"status":"bound"})
    }

    pub fn snapshot(&self) -> Result<Value> {
        Ok(
            json!({"submissions":self.store.submissions.get(),"jobs":self.store.count()?,"reads":self.reads}),
        )
    }

    pub fn control(&mut self, command: Command) -> Result<Value> {
        Ok(match command {
            Command::Bind { id, request } => {
                json!({"type":"result","id":id,"outcome":self.bind(*request)})
            }
            Command::Restore { id, request } => {
                json!({"type":"result","id":id,"outcome":self.restore(*request)})
            }
            Command::Finish { id, request } => {
                let key = &request.reference.object;
                let finished = self
                    .bindings
                    .get(key)
                    .filter(|binding| binding.contract.authority == request.reference)
                    .and_then(|_| {
                        self.store
                            .finish(key, &request.status, request.result.as_deref())
                    });
                let outcome = finished.unwrap_or_else(|| json!({"error":"invalid_completion"}));
                json!({"type":"result","id":id,"outcome":outcome})
            }
            Command::Snapshot { id } => json!({"type":"snapshot","id":id,"state":self.snapshot()?}),
            _ => return Err("unexpected job control".into()),
        })
    }

    pub fn call(
        &mut self,
        id: u64,
        request: Call,
        caller: Option<String>,
        programs: &Programs,
        pipe: &mut Pipe,
        log: Option<SessionLog>,
    ) -> Result<Value> {
        let key = &request.reference.object;
        let Some(bound) = self.bindings.get(key) else {
            return Ok(rejected("delegation_required"));
        };
        let contract = &bound.contract;
        if request.reference != contract.authority {
            return Ok(rejected("delegation_mismatch"));
        }
        if request.task == contract.recovery.task
            && caller.as_ref() == Some(&contract.recovery.reader)
        {
            if !matches!(request.arguments, Inputs::Recover {}) {
                return Ok(rejected("invalid_arguments"));
            }
            let binding = Rc::clone(bound);
            return self.query(id, &binding, programs, pipe, log);
        }
        if self.store.mode == Mode::Recover
            || caller.as_ref() != Some(&contract.caller)
            || request.task != contract.submit_task
        {
            return Ok(rejected("delegation_mismatch"));
        }
        if self.store.lookup(key)?.is_some() {
            return Ok(rejected("already_submitted"));
        }
        let Inputs::Submit { ref value } = request.arguments else {
            return Ok(rejected("invalid_arguments"));
        };
        if let Some(goal) = contract
            .recovery
            .proof
            .as_ref()
            .and_then(|proof| proof.goal.as_ref())
            && !value.is_empty()
            && value != &goal.postcondition
        {
            return Ok(rejected("intent_mismatch"));
        }
        let ScalarValue::String(receipt) = programs.run(
            programs.submit.as_ref().ok_or("read-only")?,
            "jobs.submit",
            &[("key", key), ("value", value)],
            log,
            |boundary| pipe.check(self, id, boundary),
        )?
        else {
            return Err("unexpected submit result".into());
        };
        pipe.check(self, id, Boundary::Hold("after-submit"))?;
        if self.store.lookup(key)?.as_ref() != Some(&receipt) {
            return Err("unconfirmed job".into());
        }
        Ok(
            json!({"status":"verified","possiblePartialEffects":false,"effects":1,"receipt":receipt}),
        )
    }

    fn query(
        &mut self,
        id: u64,
        binding: &Binding,
        programs: &Programs,
        pipe: &mut Pipe,
        log: Option<SessionLog>,
    ) -> Result<Value> {
        let key = binding.contract.authority.object.as_str();
        let evidence = &binding.evidence;
        let lookup = programs.run(
            &programs.lookup,
            "jobs.read",
            &[("key", key)],
            log.clone(),
            |boundary| pipe.check(self, id, boundary),
        )?;
        let ScalarValue::OptionalString(receipt) = lookup else {
            return Err("invalid lookup".into());
        };
        self.reads += 1;
        pipe.check(self, id, Boundary::Hold("after-lookup"))?;
        let receipt = receipt.0.as_deref();
        if !self.store.confirms(key, evidence, receipt, None, None) {
            return Ok(rejected("evidence_mismatch"));
        }
        let rule = binding.contract.recovery.proof.as_ref();
        let snapshot: Option<Value> = if rule.is_some_and(|p| p.goal.is_some()) {
            let Some(program) = &programs.goal else {
                return Ok(rejected("evidence_mismatch"));
            };
            let value = programs.run(
                program,
                "jobs.read",
                &[("key", key)],
                log.clone(),
                |boundary| pipe.check(self, id, boundary),
            )?;
            self.reads += 1;
            pipe.check(self, id, Boundary::Hold("after-goal"))?;
            Some(serde_json::from_str(value.text().ok_or("missing goal")?)?)
        } else {
            None
        };
        let observation = if let Some(ticket) = receipt {
            let observed = programs.run(
                &programs.observe,
                "jobs.read",
                &[("receipt", ticket)],
                log,
                |boundary| pipe.check(self, id, boundary),
            )?;
            self.reads += 1;
            serde_json::from_str(observed.text().ok_or("missing observation")?)?
        } else {
            json!({"receipt":null,"status":"unknown","result":null})
        };
        pipe.check(self, id, Boundary::Hold("after-observe"))?;
        if !self.store.confirms(
            key,
            evidence,
            receipt,
            Some(&observation),
            snapshot.as_ref(),
        ) {
            return Ok(rejected("evidence_mismatch"));
        }
        let effects = 1 + usize::from(receipt.is_some()) + usize::from(snapshot.is_some());
        let mut outcome = json!({"status":"verified","possiblePartialEffects":false,
            "effects":effects, "observation":observation});
        if let Some(proof) = rule {
            let status = observation["status"]
                .as_str()
                .ok_or("invalid observation")?;
            outcome["proof"] = proof.report(key, status, snapshot.unwrap_or(Value::Null));
        }
        Ok(outcome)
    }
}
