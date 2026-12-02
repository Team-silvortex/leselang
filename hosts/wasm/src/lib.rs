//! One module instance per registered GUI run. The host suspends `exchange`
//! with WebAssembly JS Promise Integration while the page handles one request.
//! The original Rust compiler, VM stack, Fuel and pending authority stay live.
#![cfg(target_arch = "wasm32")]

use leselang_registered_host::{
    Transport, describe_registered,
    log_output::LogLines,
    logging::{LogLevel, SessionLog},
    run_registered_v3_logged,
};
use serde_json::Value;
use std::cell::RefCell;

const START_LIMIT: usize = 128 * 1024;
const REPLY_LIMIT: usize = 32 * 1024;

#[link(wasm_import_module = "lese")]
unsafe extern "C" {
    fn is_live() -> i32;
    fn exchange(request: *const u8, len: usize, reply: *mut u8, capacity: usize) -> i32;
}

struct Page {
    reply: Vec<u8>,
    open: bool,
}

impl Transport for Page {
    fn is_live(&self) -> bool {
        // SAFETY: the import takes no pointers and reads this run's JS scope.
        self.open && unsafe { is_live() == 1 }
    }

    fn exchange(&mut self, request: Value) -> Result<Value, String> {
        let bytes = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
        // SAFETY: request and reply use disjoint allocations which remain live
        // during suspension. The trusted JS import may write at most capacity
        // bytes into reply and may only read request. It retains no pointers.
        let len = unsafe {
            exchange(
                bytes.as_ptr(),
                bytes.len(),
                self.reply.as_mut_ptr(),
                self.reply.len(),
            )
        };
        let reply = usize::try_from(len)
            .ok()
            .filter(|&n| n > 0)
            .and_then(|n| self.reply.get(..n))
            .and_then(|slice| serde_json::from_slice(slice).ok());
        if let Some(value) = reply {
            Ok(value)
        } else {
            self.open = false;
            Err("invalid or interrupted browser exchange".into())
        }
    }
}

thread_local! {
    static INPUT: RefCell<[u8; START_LIMIT]> = const { RefCell::new([0; START_LIMIT]) };
    static LOG: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<String> = const { RefCell::new(String::new()) };
}

/// The host may write its UTF-8 start record here before calling lese_run.
#[unsafe(no_mangle)]
pub extern "C" fn lese_input_ptr() -> *mut u8 {
    INPUT.with_borrow_mut(|input| input.as_mut_ptr())
}

/// Output is readable after describe/run and lasts until the next such call.
#[unsafe(no_mangle)]
pub extern "C" fn lese_output_ptr() -> *const u8 {
    OUTPUT.with_borrow(|text| text.as_ptr())
}

fn publish(result: Result<String, String>) -> i32 {
    let (text, sign) = match result {
        Ok(text) => (text, 1),
        Err(error) => (error, -1),
    };
    let length = i32::try_from(text.len()).expect("bounded registered output");
    OUTPUT.with_borrow_mut(|output| *output = text);
    sign * length
}

/// Positive length denotes raw catalog JSON, negative length an error message.
#[unsafe(no_mangle)]
pub extern "C" fn lese_describe() -> i32 {
    publish(describe_registered())
}

/// Accept one v3 start record; return the exact native report JSON on success.
/// Transport or admission errors return a negative UTF-8 error-message length.
#[unsafe(no_mangle)]
pub extern "C" fn lese_run(length: usize) -> i32 {
    LOG.with_borrow_mut(Vec::clear);
    run(length, None)
}

/// Opt-in ABI. A single per-run instance owns the bounded UTF-8 JSON Lines.
/// Keeping the existing imports lets older page hosts use the ordinary entry.
#[unsafe(no_mangle)]
pub extern "C" fn lese_run_logged(length: usize, level: u32) -> i32 {
    LOG.with_borrow_mut(Vec::clear);
    let minimum = match level {
        1 => LogLevel::Debug,
        2 => LogLevel::Info,
        3 => LogLevel::Warn,
        4 => LogLevel::Error,
        _ => return publish(Err("invalid log level".into())),
    };
    let lines = LogLines::default();
    let sink = |record: leselang_registered_host::logging::LogRecord<'_>| {
        LOG.with_borrow_mut(|bytes| lines.write(record, bytes))
    };
    let log = SessionLog::new("wasm", minimum, &sink).expect("fixed instance label");
    run(length, Some(&log))
}

#[unsafe(no_mangle)]
pub extern "C" fn lese_log_ptr() -> *const u8 {
    LOG.with_borrow(|bytes| bytes.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn lese_log_len() -> usize {
    LOG.with_borrow(Vec::len)
}

fn run(length: usize, log: Option<&SessionLog<'_>>) -> i32 {
    if length >= START_LIMIT {
        return publish(Err("registered start record exceeds 128 KiB".into()));
    }
    // End the input borrow before the imported function can suspend.
    let start = INPUT.with_borrow(|input| input[..length].to_vec());
    let mut page = Page {
        reply: vec![0; REPLY_LIMIT],
        open: true,
    };
    publish(run_registered_v3_logged(&mut page, &start, log))
}
