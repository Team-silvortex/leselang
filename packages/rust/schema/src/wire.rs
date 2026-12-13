//! JSON restrictions beyond the default Serde representation.
use super::Scalar;
use serde::de::{self, Deserialize, Deserializer, IntoDeserializer, value::MapAccessDeserializer};
use std::{collections::BTreeMap, fmt, marker::PhantomData};

// Serde also supports positional arrays for structs. Require object keys on
// the wire while retaining the derived field checks, including duplicate keys.
pub(super) struct Object<T>(pub T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        struct Record<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> de::Visitor<'de> for Record<T> {
            type Value = Object<T>;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a JSON object")
            }

            fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }
        input.deserialize_map(Record(PhantomData))
    }
}

pub(super) fn records<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Vec<T>, D::Error> {
    let objects = Vec::<Object<T>>::deserialize(input)?;
    Ok(objects.into_iter().map(|Object(row)| row).collect())
}

// Only string tokens are legal for enums, including unit variants.
pub(super) fn token<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<T, D::Error> {
    T::deserialize(String::deserialize(input)?.into_deserializer())
}

pub(super) fn parameters<'de, D: Deserializer<'de>>(
    input: D,
) -> Result<BTreeMap<String, Scalar>, D::Error> {
    struct Parameters;
    impl<'de> de::Visitor<'de> for Parameters {
        type Value = BTreeMap<String, Scalar>;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("an object with distinct parameter names")
        }

        fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut values = BTreeMap::new();
            while let Some((name, ty)) = map.next_entry::<String, String>()? {
                let ty = Scalar::deserialize(ty.into_deserializer())?;
                if values.insert(name, ty).is_some() {
                    return Err(de::Error::custom("duplicate parameter"));
                }
                if values.len() > 8 {
                    return Err(de::Error::custom("too many parameters"));
                }
            }
            Ok(values)
        }
    }
    input.deserialize_map(Parameters)
}
