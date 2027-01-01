//! Only the standalone worker owns this end of the local stream.
use std::{io, mem::size_of, os::fd::AsRawFd};

pub(in crate::worker) fn is_local_stream(socket: &impl AsRawFd) -> bool {
    let fd = socket.as_raw_fd();
    let mut kind: libc::c_int = 0;
    let mut len = size_of::<libc::c_int>() as libc::socklen_t;
    // SAFETY: Both calls borrow the descriptor. The lengths describe the
    // writable local objects, and only initialized fields are inspected.
    unsafe {
        if libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_TYPE,
            (&raw mut kind).cast(),
            &mut len,
        ) != 0
            || kind != libc::SOCK_STREAM
        {
            return false;
        }
        let mut address: libc::sockaddr_storage = std::mem::zeroed();
        len = size_of::<libc::sockaddr_storage>() as libc::socklen_t;
        libc::getpeername(fd, (&raw mut address).cast(), &mut len) == 0
            && i32::from(address.ss_family) == libc::AF_UNIX
    }
}

#[cfg(target_os = "macos")]
fn nonblocking(fd: libc::c_int, enabled: bool) -> bool {
    let mut mode = libc::c_int::from(enabled);
    // SAFETY: FIONBIO takes a pointer to a live integer and only changes
    // the nonblocking flag of the worker's output endpoint.
    unsafe { libc::ioctl(fd, libc::FIONBIO, &raw mut mode) == 0 }
}

pub(super) fn send(socket: &impl AsRawFd, bytes: &[u8]) -> io::Result<usize> {
    let fd = socket.as_raw_fd();
    // On Darwin MSG_DONTWAIT alone can wait on a full local stream. Scope
    // nonblocking mode to this syscall and restore it before any handoff.
    #[cfg(target_os = "macos")]
    let restore = {
        // SAFETY: F_GETFL has no argument and reads the live socket's flags.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        let blocking = flags & libc::O_NONBLOCK == 0;
        if flags < 0 || (blocking && !nonblocking(fd, true)) {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        blocking
    };
    // SAFETY: The slice is alive for this call and send only reads it.
    let n = unsafe {
        libc::send(
            fd,
            bytes.as_ptr().cast(),
            bytes.len(),
            libc::MSG_DONTWAIT | libc::MSG_NOSIGNAL,
        )
    };
    let result = if n < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(n as usize)
    };
    #[cfg(target_os = "macos")]
    if restore && !nonblocking(fd, false) {
        // Some bytes may already have left. Never enqueue the frame again.
        return Err(io::Error::other("cannot restore worker stdout mode"));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::Write,
        os::unix::net::{UnixDatagram, UnixStream},
        time::{Duration, Instant},
    };

    fn flags(s: &UnixStream) -> libc::c_int {
        // SAFETY: F_GETFL reads the flags of the live test socket.
        let result = unsafe { libc::fcntl(s.as_raw_fd(), libc::F_GETFL) };
        assert!(result >= 0);
        result
    }

    #[test]
    fn full_socket_does_not_wait_for_the_write_timeout_or_change_modes() {
        let (mut sink, _peer) = UnixStream::pair().unwrap();
        sink.set_nonblocking(true).unwrap();
        let initial = flags(&sink);
        assert_eq!(send(&sink, b"first").unwrap(), 5);
        assert_eq!(flags(&sink), initial);
        let mut fill = |bytes: &[u8]| loop {
            match sink.write(bytes) {
                Ok(n) if n > 0 => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
                other => panic!("failed to fill test socket: {other:?}"),
            }
        };
        fill(&[0; 8192]);
        fill(&[0]);
        sink.set_nonblocking(false).unwrap();
        sink.set_write_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let blocking = flags(&sink);
        let start = Instant::now();
        assert_eq!(
            send(&sink, b"x").unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "send waited for socket timeout"
        );
        assert_eq!(flags(&sink), blocking);
    }

    #[test]
    fn only_connected_local_streams_qualify_and_peer_exit_fails_the_write() {
        let (socket, peer) = UnixStream::pair().unwrap();
        let (datagram, _other) = UnixDatagram::pair().unwrap();
        assert!(is_local_stream(&socket));
        assert!(!is_local_stream(&datagram));
        assert!(!is_local_stream(&std::fs::File::open("/dev/null").unwrap()));
        let original = flags(&socket);
        drop(peer);
        assert!(send(&socket, b"closed").is_err());
        assert_eq!(flags(&socket), original);
    }
}
