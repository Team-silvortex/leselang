use leselang_interface_schema::handoff::ObjectReference;
use serde::{Deserialize, Serialize, de};
use serde_json::{Value, json};
use std::{fmt, marker::PhantomData};

// Serde structs may also decode positional sequences. These contracts and
// task arguments require named fields even when nested inside a command.
pub fn object<'de, T: Deserialize<'de>, D: de::Deserializer<'de>>(input: D) -> Result<T, D::Error> {
    struct Map<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> de::Visitor<'de> for Map<T> {
        type Value = T;
        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a named record")
        }
        fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
            T::deserialize(de::value::MapAccessDeserializer::new(map))
        }
    }
    input.deserialize_map(Map(PhantomData))
}

// An omitted field selects the older shape. Explicit null never downgrades it.
fn optional_object<'de, T: Deserialize<'de>, D: de::Deserializer<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    object(input).map(Some)
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Goal {
    pub target: String,
    pub environment: String,
    pub postcondition: String,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case", try_from = "String")]
pub enum Basis {
    GoalState,
    PerRequest,
}

// A unit variant's externally tagged object form is not a protocol string.
impl TryFrom<String> for Basis {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        match value.as_str() {
            "goal_state" => Ok(Self::GoalState),
            "per_request" => Ok(Self::PerRequest),
            _ => Err("invalid proof basis"),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Proof {
    pub basis: Basis,
    #[serde(
        default,
        deserialize_with = "optional_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub goal: Option<Goal>,
}

impl Proof {
    // The application has already checked the request and live snapshot.
    // A state predicate never establishes who produced that state.
    pub fn report(&self, intent: &str, request_status: &str, goal: Value) -> Value {
        let conclusion = match self.basis {
            Basis::GoalState => match goal["state"].as_str() {
                Some("met") => "goal_met",
                Some("not_met") => "goal_not_met",
                _ => "unresolved",
            },
            Basis::PerRequest => match request_status {
                "succeeded" => "request_succeeded",
                "failed" => "request_failed",
                _ => "unresolved",
            },
        };
        json!({"basis":self.basis,"intent":intent,"conclusion":conclusion,"goal":goal})
    }

    fn valid(&self) -> bool {
        match &self.goal {
            None => matches!(self.basis, Basis::PerRequest),
            Some(goal) => {
                identifier(&goal.target)
                    && identifier(&goal.environment)
                    && identifier(&goal.postcondition)
            }
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Recovery {
    pub reader: String,
    mode: String,
    pub task: String,
    #[serde(
        default,
        deserialize_with = "optional_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub proof: Option<Proof>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Delegation {
    profile: String,
    schema_version: u8,
    pub caller: String,
    pub authority: ObjectReference,
    pub submit_task: String,
    #[serde(deserialize_with = "object")]
    pub recovery: Recovery,
}

pub fn identifier(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

impl Delegation {
    pub fn valid(&self) -> bool {
        let reader = &self.recovery.reader;
        self.profile == "lese.delegation"
            && match (self.schema_version, &self.recovery.proof) {
                (1, None) => true,
                (2, Some(proof)) => proof.valid(),
                _ => false,
            }
            && self.authority.host == "jobs"
            && self.submit_task == "submit"
            && self.recovery.mode == "query_only"
            && self.recovery.task == "recover"
            && identifier(&self.caller)
            && identifier(reader)
            && self.caller != self.authority.instance
            && reader != &self.authority.instance
            && reader != &self.caller
    }
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Principal {
    issuer: String,
    subject: String,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum ReaderSubject {
    Fixed(String),
    Account(#[serde(deserialize_with = "object")] Principal),
}

// Keep the original declaration for evidence comparisons even when the live
// destination and the paired reader have both been replaced.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Restart {
    profile: String,
    schema_version: u8,
    #[serde(deserialize_with = "object")]
    origin: Delegation,
    reader_subject: ReaderSubject,
}

impl Restart {
    fn valid(&self) -> bool {
        self.profile == "lese.restart"
            && match &self.reader_subject {
                ReaderSubject::Fixed(subject) => {
                    self.schema_version == self.origin.schema_version && identifier(subject)
                }
                ReaderSubject::Account(identity) => {
                    self.schema_version == 3
                        && identifier(&identity.issuer)
                        && identifier(&identity.subject)
                }
            }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub enum Reservation {
    Local(Delegation),
    Restart(Restart),
}

impl Reservation {
    pub fn unpack(self) -> Option<(Delegation, String, bool)> {
        let serialized = serde_json::to_string(&self).ok()?;
        let (original, exclusive) = match self {
            Self::Local(contract) => (contract, false),
            Self::Restart(record) if record.valid() => (record.origin, true),
            _ => return None,
        };
        original
            .valid()
            .then_some((original, serialized, exclusive))
    }
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Restore {
    Original {
        #[serde(deserialize_with = "object")]
        origin: Delegation,
        reference: ObjectReference,
    },
    Successor {
        #[serde(deserialize_with = "object")]
        record: Restart,
        reader: String,
        subject: ReaderSubject,
        reference: ObjectReference,
    },
}

impl Restore {
    pub fn route(self) -> Option<(Delegation, String)> {
        let (declaration, destination, successor) = match self {
            Self::Original { origin, reference } => (Reservation::Local(origin), reference, None),
            Self::Successor {
                record,
                reader,
                subject,
                reference,
            } if subject == record.reader_subject => {
                (Reservation::Restart(record), reference, Some(reader))
            }
            _ => return None,
        };
        let (mut contract, evidence, _) = declaration.unpack()?;
        if destination.host != contract.authority.host
            || destination.object != contract.authority.object
        {
            return None;
        }
        contract.authority = destination;
        if let Some(reader) = successor {
            contract.recovery.reader = reader;
        }
        contract.valid().then_some((contract, evidence))
    }
}
