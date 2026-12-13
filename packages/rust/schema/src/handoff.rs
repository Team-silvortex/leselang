//! Portable `lese.handoff` v1 data. Use `from_json` at the transport boundary
//! to bound the input before decoding. Compare against independent evidence
//! and check live grants in the receiving application.

use crate::wire::Object;
use serde::{Deserialize, Deserializer, Serialize, de};

const MAX_BYTES: usize = 32 * 1024;

// Keep a single field list for both directions. Object<Fields> forces map
// decoding even for references nested inside another host's request.
macro_rules! record {
    ($(#[$attr:meta])* pub struct $name:ident { $($field:ident: $ty:ty,)* }) => {
        $(#[$attr])*
        #[derive(Clone, Debug, Eq, PartialEq, Serialize)]
        pub struct $name {
            $(pub $field: $ty,)*
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Fields {
                    $($field: $ty,)*
                }
                let Object(fields) = Object::<Fields>::deserialize(input)?;
                let value = Self { $($field: fields.$field,)* };
                value.validate().map_err(de::Error::custom)?;
                Ok(value)
            }
        }

        impl $name {
            pub fn from_json(raw: &str) -> Result<Self, String> {
                if raw.len() > MAX_BYTES {
                    return Err("handoff exceeds 32 KiB".into());
                }
                serde_json::from_str(raw).map_err(|error| error.to_string())
            }
        }
    };
}

record! {
    /// Host-local object identity at a particular visit and revision.
    pub struct ObjectReference {
        host: String,
        instance: String,
        object: String,
        visit: String,
        revision: String,
    }
}

record! {
    /// One verified string routed to a named input on the receiving task.
    pub struct Handoff {
        schema_version: u8,
        profile: String,
        id: String,
        source: ObjectReference,
        target: ObjectReference,
        source_task: String,
        target_task: String,
        input: String,
        value: String,
    }
}

fn identifiers(names: &[&str]) -> Result<(), String> {
    for name in names {
        if !(1..=64).contains(&name.len())
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            return Err("invalid handoff identifier".into());
        }
    }
    Ok(())
}

impl ObjectReference {
    pub fn validate(&self) -> Result<(), String> {
        identifiers(&[
            &self.host,
            &self.instance,
            &self.object,
            &self.visit,
            &self.revision,
        ])
    }
}

impl Handoff {
    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1 || self.profile != "lese.handoff" {
            return Err("expected lese.handoff version 1".into());
        }
        self.source.validate()?;
        self.target.validate()?;
        identifiers(&[&self.id, &self.source_task, &self.target_task, &self.input])?;
        if self.value.len() > 4096 || self.value.contains('\0') {
            return Err("invalid handoff value".into());
        }
        Ok(())
    }

    /// Validate a locally constructed envelope before emitting compact JSON.
    pub fn to_json(&self) -> Result<String, String> {
        self.validate()?;
        serde_json::to_string(self).map_err(|error| error.to_string())
    }
}
