//! Sequential workers alone have a strict turn-taking protocol. A local
//! stream can wait on the VM thread without changing shared descriptor flags.
use super::{Incoming, Reader, output};
use std::{
    io::{self, BufReader, Read, Stdin},
    os::fd::AsRawFd,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

pub(super) fn supported(stdin: &Stdin) -> bool {
    (stdin.as_raw_fd() as usize) < libc::FD_SETSIZE && output::socket::is_local_stream(stdin)
}

pub(super) struct Direct {
    reader: Reader,
    input: BufReader<Source>,
}

impl Direct {
    pub(super) fn new(reader: Reader, stdin: Stdin) -> Self {
        Self {
            reader,
            input: BufReader::new(Source {
                stdin,
                deadline: None,
            }),
        }
    }

    pub(super) fn receive(&mut self, remaining: Duration, timeout: &'static str) -> Incoming {
        let end = Instant::now() + remaining;
        self.input.get_mut().deadline = Some(end);
        let record = self.reader.next(&mut self.input);
        if Instant::now() >= end {
            return Err(timeout.into());
        }
        record
    }

    pub(super) fn is_quiet(&self) -> bool {
        // Outside a receive the host has no turn. Check both read-ahead and
        // kernel readiness (including EOF) at the existing liveness gates.
        if self.input.buffer().is_empty()
            && matches!(self.input.get_ref().ready(Duration::ZERO), Ok(false))
        {
            return true;
        }
        self.reader.live.store(false, Ordering::Release);
        false
    }

    pub(super) fn spawn(mut self) {
        self.input.get_mut().deadline = None;
        self.reader.spawn(self.input);
    }
}

struct Source {
    stdin: Stdin,
    deadline: Option<Instant>,
}

impl Source {
    fn ready(&self, remaining: Duration) -> io::Result<bool> {
        let fd = self.stdin.as_raw_fd();
        let mut wait = libc::timeval {
            tv_sec: remaining.as_secs() as _,
            tv_usec: remaining.subsec_micros() as _,
        };
        // SAFETY: stdin stays open and supported() checked the fd_set bound.
        // The initialized bit set and timeout are local to this call.
        let count = unsafe {
            let mut set: libc::fd_set = std::mem::zeroed();
            libc::FD_SET(fd, &mut set);
            libc::select(
                fd + 1,
                &raw mut set,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &raw mut wait,
            )
        };
        if count < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(count > 0)
        }
    }
}

impl Read for Source {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let Some(end) = self.deadline else {
            return self.stdin.read(bytes);
        };
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::ErrorKind::TimedOut.into());
            }
            if !self.ready(left)? {
                continue;
            }
            // SAFETY: recv borrows stdin and writes at most bytes.len() bytes.
            // Readiness can change. Never block on a second wait after select.
            let n = unsafe {
                libc::recv(
                    self.stdin.as_raw_fd(),
                    bytes.as_mut_ptr().cast(),
                    bytes.len(),
                    libc::MSG_DONTWAIT,
                )
            };
            if n >= 0 {
                return Ok(n as usize);
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::WouldBlock {
                return Err(error);
            }
        }
    }
}
