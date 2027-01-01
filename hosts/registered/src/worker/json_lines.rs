//! Private shared framing for the two portable example carriers.
use serde::{
    Deserialize, Deserializer,
    de::{self, MapAccess, SeqAccess, Visitor},
};
use serde_json::{Map, Number, Value};
use std::{fmt, io::BufRead};

/// JSON objects must not contain duplicate fields, including nested objects.
/// Parsing Value directly would discard that evidence before gateway validation.
struct StrictValue(Value);
impl<'de> Deserialize<'de> for StrictValue {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Json;
        impl<'de> Visitor<'de> for Json {
            type Value = StrictValue;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("unambiguous JSON")
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(StrictValue(Value::Bool(v)))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(StrictValue(Value::Number(v.into())))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(StrictValue(Value::Number(v.into())))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Number::from_f64(v)
                    .map(|v| StrictValue(Value::Number(v)))
                    .ok_or_else(|| E::custom("invalid number"))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(StrictValue(Value::String(v.into())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(StrictValue(Value::String(v)))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(StrictValue(Value::Null))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut items = Vec::new();
                while let Some(StrictValue(value)) = a.next_element()? {
                    items.push(value);
                }
                Ok(StrictValue(Value::Array(items)))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Self::Value, A::Error> {
                let mut fields = Map::new();
                while let Some(key) = a.next_key::<String>()? {
                    let serde_json::map::Entry::Vacant(field) = fields.entry(key) else {
                        return Err(de::Error::custom("duplicate JSON field"));
                    };
                    field.insert(a.next_value::<StrictValue>()?.0);
                }
                Ok(StrictValue(Value::Object(fields)))
            }
        }
        d.deserialize_any(Json)
    }
}

pub(super) fn parse_record(bytes: &[u8]) -> Result<Value, String> {
    serde_json::from_slice::<StrictValue>(bytes)
        .map(|value| value.0)
        .map_err(|_| "malformed JSON record".into())
}

pub fn read_record(reader: &mut impl BufRead, limit: usize) -> Result<Value, String> {
    read_with(reader, limit, parse_record)
}

pub(super) fn read_with(
    reader: &mut impl BufRead,
    limit: usize,
    decode: impl FnOnce(&[u8]) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut bytes = Vec::new();
    loop {
        let available = match reader.fill_buf() {
            Ok(buffer) => buffer,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(format!("read JSON record: {error}")),
        };
        if available.is_empty() {
            return Err("JSON record closed or truncated".into());
        }
        let length = available
            .iter()
            .position(|b| *b == b'\n')
            .map_or(available.len(), |i| i + 1);
        if bytes.len() + length > limit {
            return Err("JSON record exceeds wire limit".into());
        }
        let complete = available[length - 1] == b'\n';
        if complete && bytes.is_empty() {
            // Decode the complete line before releasing the reader's buffer.
            // The next frame stays buffered even when this one is malformed.
            let result = decode(&available[..length]);
            reader.consume(length);
            return result;
        }
        bytes.extend_from_slice(&available[..length]);
        reader.consume(length);
        if complete {
            return decode(&bytes);
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Correlation<S = String> {
    version: u64,
    window: S,
    epoch: S,
    session: S,
    serial: u64,
}
impl<S> Correlation<S> {
    pub fn read<'a>(value: &'a Value) -> Option<Self>
    where
        S: From<&'a str>,
    {
        Some(Self {
            version: value["transport_version"].as_u64()?,
            window: value["window"].as_str()?.into(),
            epoch: value["epoch"].as_str()?.into(),
            session: value["session"].as_str()?.into(),
            serial: value["request_id"].as_u64()?,
        })
    }
}

impl Correlation {
    // Only the pending request crosses threads. A reply is compared in place.
    pub fn borrowed(&self) -> Correlation<&str> {
        Correlation {
            version: self.version,
            window: &self.window,
            epoch: &self.epoch,
            session: &self.session,
            serial: self.serial,
        }
    }
}

pub fn challenge() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    fill_challenge(&mut bytes)?;
    Ok(encode_challenge(&bytes))
}

fn encode_challenge(bytes: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(2 * bytes.len());
    for &byte in bytes {
        text.push(HEX[usize::from(byte >> 4)] as char);
        text.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    text
}

#[cfg(target_os = "macos")]
fn fill_challenge(bytes: &mut [u8; 32]) -> Result<(), &'static str> {
    // The standalone worker and Tauri's node_host example include this
    // module separately. Keep the Darwin declaration local to both.
    unsafe extern "C" {
        fn getentropy(buffer: *mut std::ffi::c_void, size: usize) -> std::ffi::c_int;
    }

    // SAFETY: getentropy fills the entire writable buffer synchronously on
    // success. The fixed 32-byte request is within Darwin's 256-byte limit.
    let status = unsafe { getentropy(bytes.as_mut_ptr().cast(), bytes.len()) };
    if status == 0 {
        Ok(())
    } else {
        Err("cannot obtain operating-system request randomness")
    }
}

#[cfg(target_os = "linux")]
fn fill_challenge(bytes: &mut [u8; 32]) -> Result<(), &'static str> {
    use std::{fs::File, io::Read, sync::OnceLock};

    static DEVICE: OnceLock<File> = OnceLock::new();
    const ERROR: &str = "cannot obtain operating-system request randomness";
    let mut device = match DEVICE.get() {
        Some(file) => file,
        None => {
            let file = File::open("/dev/urandom").map_err(|_| ERROR)?;
            DEVICE.get_or_init(|| file)
        }
    };
    device.read_exact(bytes).map_err(|_| ERROR)
}

#[cfg(windows)]
fn fill_challenge(bytes: &mut [u8; 32]) -> Result<(), &'static str> {
    use std::ffi::c_void;

    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    #[link(name = "bcrypt")]
    unsafe extern "system" {
        fn BCryptGenRandom(algorithm: *mut c_void, buffer: *mut u8, length: u32, flags: u32)
        -> i32;
    }

    // SAFETY: CNG requires a null handle for the system-preferred RNG. The
    // writable 32-byte array stays alive for the entire synchronous call.
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status == 0 {
        Ok(())
    } else {
        Err("cannot obtain operating-system request randomness")
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn fill_challenge(_: &mut [u8; 32]) -> Result<(), &'static str> {
    Err("request challenges require Linux, macOS or Windows")
}

#[cfg(all(test, any(windows, target_os = "linux", target_os = "macos")))]
mod tests {
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_challenges_leave_the_first_free_descriptor_available() {
        use std::{fs::File, os::fd::AsRawFd, process::Command};

        // Isolate the first request from earlier challenges and concurrent file opens.
        const CHILD: &str = "LESELANG_TEST_FIRST_CHALLENGE";
        if std::env::var_os(CHILD).is_none() {
            let run = Command::new(std::env::current_exe().unwrap())
                .arg("macos_challenges_leave_the_first_free_descriptor_available")
                .env(CHILD, "1")
                .output()
                .unwrap();
            let log = String::from_utf8_lossy(&run.stdout);
            assert!(
                run.status.success() && log.contains("1 passed"),
                "{log}\n{}",
                String::from_utf8_lossy(&run.stderr)
            );
            return;
        }

        let next_fd = || File::open("/dev/null").unwrap().as_raw_fd();
        let before = next_fd();
        super::challenge().unwrap();
        assert_eq!(next_fd(), before);
    }

    #[test]
    fn challenge_encoding_preserves_each_nibble_including_leading_zeroes() {
        let bytes = std::array::from_fn(|index| (index as u8).wrapping_mul(17));
        assert_eq!(
            super::encode_challenge(&bytes),
            "00112233445566778899aabbccddeeff102132435465768798a9bacbdcedfe0f"
        );
    }

    #[test]
    fn os_challenges_are_fresh_and_match_the_wire_format() {
        let first = super::challenge().unwrap();
        let second = super::challenge().unwrap();
        for value in [&first, &second] {
            assert_eq!(value.len(), 64);
            assert!(
                value
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            );
        }
        assert_ne!(first, second);
    }
}

#[cfg(test)]
mod framing_tests {
    use super::read_record;
    use std::io::{self, BufReader, Read};

    #[test]
    fn reply_correlation_borrows_all_three_decoded_identifiers() {
        let reply = serde_json::json!({
            "transport_version": 1, "window": "inventory", "epoch": "visit-2",
            "session": "read-back", "request_id": 2
        });
        let view = super::Correlation::<&str>::read(&reply).unwrap();
        for (key, actual) in [
            ("window", view.window.as_ptr()),
            ("epoch", view.epoch.as_ptr()),
            ("session", view.session.as_ptr()),
        ] {
            assert!(
                std::ptr::eq(actual, reply[key].as_str().unwrap().as_ptr()),
                "copied reply {key}"
            );
        }
    }

    #[test]
    fn contiguous_frame_is_decoded_in_place_and_consumed_even_on_error() {
        let mut input = b"{\"a\":1,\"\\u0061\":2}\ntrue\n".as_slice();
        let first = input.as_ptr();
        let result = super::read_with(&mut input, 19, |bytes| {
            assert!(
                std::ptr::eq(first, bytes.as_ptr()),
                "copied a buffered frame"
            );
            assert_eq!(bytes, b"{\"a\":1,\"\\u0061\":2}\n");
            super::parse_record(bytes)
        });
        assert_eq!(result.unwrap_err(), "malformed JSON record");
        assert_eq!(input, b"true\n");
        assert_eq!(read_record(&mut input, 5).unwrap(), true);
        assert!(input.is_empty());
    }

    #[test]
    fn every_buffer_size_preserves_byte_limits_and_duplicate_checks() {
        let line = "{\"text\":\"中\"}\n";
        let duplicate = "{\"nested\":{\"a\":0,\"\\u0061\":1}}\n";
        for capacity in 1..=duplicate.len() + line.len() {
            let mut short = BufReader::with_capacity(capacity, line.as_bytes());
            assert_eq!(
                read_record(&mut short, line.len() - 1).unwrap_err(),
                "JSON record exceeds wire limit"
            );
            let input = format!("{duplicate}{line}");
            let mut reader = BufReader::with_capacity(capacity, input.as_bytes());
            assert_eq!(
                read_record(&mut reader, duplicate.len()).unwrap_err(),
                "malformed JSON record"
            );
            assert_eq!(read_record(&mut reader, line.len()).unwrap()["text"], "中");
        }
    }

    struct InterruptOnce(bool);

    impl Read for InterruptOnce {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            if std::mem::take(&mut self.0) {
                Err(io::ErrorKind::Interrupted.into())
            } else {
                Ok(0)
            }
        }
    }

    #[test]
    fn interrupted_read_preserves_the_partial_reply_and_the_following_frame() {
        let stream = b"{\"id\":"
            .as_slice()
            .chain(InterruptOnce(true))
            .chain(b"1}\n{\"id\":2}\n".as_slice());
        let mut reader = BufReader::new(stream);
        for id in [1, 2] {
            assert_eq!(
                read_record(&mut reader, 9).unwrap(),
                serde_json::json!({"id": id})
            );
        }
    }
}
