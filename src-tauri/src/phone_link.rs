// The link between the PC and the phone on the home Wi-Fi (Android app, phase 2). The PC waits,
// the phone finds it and connects. Every connection is encrypted with the Noise protocol and the
// key both sides got at pairing: a device without the key can't get past the first message, and
// each connection gets fresh keys (an old recording can't be read even if the key leaks later).
// Pairing: the phone proves it knows the 6-digit code shown on the PC (SPAKE2: someone listening
// learns nothing to try codes with offline, and each guess needs a new connection, which the PC
// counts), then the PC hands it the long pairing key over a connection encrypted with the key
// both got from the code. Here: the network parts. The app's commands (phone_service.rs) use them.

use std::io::{self, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// One fixed port, UDP for finding and TCP for the link: a single Fort Firewall rule
pub const PORT: u16 = 47613;

/// The pairing key: 32 random bytes both sides keep (secrets.ts)
pub type Key = [u8; 32];

// NNpsk0: no long-term key pairs, only the shared key, mixed in from the first message on
const NOISE: &str = "Noise_NNpsk0_25519_ChaChaPoly_BLAKE2s";
// Mixed into the handshake: a connection made by another program or version fails at once
const PROLOGUE: &[u8] = b"SyncR link 1";
// Finding: the phone calls on the Wi-Fi, each PC answers with its name
const ASK: &[u8] = b"SyncR? 1";
const ANSWER: &[u8] = b"SyncR! 1 ";
const MAX_NAME: usize = 64;
// The PC's knock: "connect now" (knock)
const KNOCK: &[u8] = b"SyncR knock 1";
// The first byte of each connection says what it's for
pub const LINK: u8 = b'L';
pub const PAIR: u8 = b'P';
/// A connection for one file transfer (file_transfer.rs), checked with the link's key
pub const FILES: u8 = b'S';
const FILES_PROLOGUE: &[u8] = b"SyncR files 1";
// A file connection waits this long for the other side (a phone writing to its storage, a busy
// Wi-Fi) before it counts as lost
const FILES_WAIT: Duration = Duration::from_secs(30);
// Pairing: its own prologue (a key from a code is never taken for a pairing key), the two sides'
// names in SPAKE2 (fixed: the phone's and the PC's halves can't be swapped), and the PC's two
// plain answers, as frames shorter than any real message
const PAIR_PROLOGUE: &[u8] = b"SyncR pair 1";
const PHONE_SIDE: &[u8] = b"SyncR phone";
const PC_SIDE: &[u8] = b"SyncR PC";
const NOT_PAIRING: &[u8] = b"not pairing";
const WRONG: &[u8] = b"wrong "; // + one byte: tries left with this code (0: the PC made a new one; STOPPED)
// The phone's last word at pairing: it has the key (the PC keeps it only then, or at its first link)
const GOT_IT: &[u8] = b"got it";
/// Tries left = this: too many wrong codes, the PC stopped pairing
pub const STOPPED: u8 = u8::MAX;
// A device that connects and then says nothing (or too slowly) is dropped after this
const HANDSHAKE_TIME: Duration = Duration::from_secs(5);
const CONNECT_TIME: Duration = Duration::from_secs(3);
// A frame's length is two bytes, so a Noise message is at most 65535 bytes; 16 are its seal
const MAX_FRAME: usize = 65535;
const SEAL: usize = 16;
/// The largest message `Sender::send` takes (bigger things are cut into pieces by the caller)
pub const MAX_MESSAGE: usize = MAX_FRAME - SEAL;

fn bad(what: &str) -> io::Error {
  io::Error::new(io::ErrorKind::InvalidData, what.to_string())
}

fn noise_error(error: snow::Error) -> io::Error {
  // Decrypt = the other side has another key (or the bytes were changed on the way)
  bad(&format!("link: {error}"))
}

/// Only devices on the home network get an answer (private, link-local or this PC's own
/// addresses), never one from the internet even if a router let it through
pub fn is_local(ip: IpAddr) -> bool {
  match ip {
    IpAddr::V4(ip) => ip.is_private() || ip.is_link_local() || ip.is_loopback(),
    IpAddr::V6(ip) => {
      ip.is_loopback() || (ip.segments()[0] & 0xffc0) == 0xfe80 || (ip.segments()[0] & 0xfe00) == 0xfc00
    }
  }
}

// --- Finding the PC -------------------------------------------------------------------------

/// The PC's side: answers every "SyncR?" call that reaches `socket` with the PC's name. Runs
/// (a thread of its own) until `stop` is set, seen within half a second.
pub fn answer_finders(socket: &UdpSocket, name: &str, stop: &AtomicBool) {
  let mut answer = ANSWER.to_vec();
  answer.extend_from_slice(short_name(name).as_bytes());
  let mut buffer = [0u8; 64];
  let _ = socket.set_read_timeout(Some(Duration::from_millis(500)));
  while !stop.load(Ordering::Relaxed) {
    match socket.recv_from(&mut buffer) {
      Ok((length, from)) => {
        if &buffer[..length] == ASK && is_local(from.ip()) {
          let _ = socket.send_to(&answer, from);
        }
      }
      // Windows reports an earlier answer that couldn't be delivered as an error here: not a
      // reason to stop. The pause keeps a broken socket from using a whole core.
      Err(_) => std::thread::sleep(Duration::from_millis(50)),
    }
  }
}

fn short_name(name: &str) -> &str {
  let mut end = name.len().min(MAX_NAME);
  while !name.is_char_boundary(end) {
    end -= 1;
  }
  &name[..end]
}

/// The phone's side: calls `to` (the Wi-Fi's broadcast address, so every device hears it) and
/// collects the PCs that answer within `wait`: their address (connect to the same port) and
/// name. The call is repeated a few times, as Wi-Fi may drop one.
pub fn find_pcs(to: SocketAddr, wait: Duration) -> io::Result<Vec<(SocketAddr, String)>> {
  let socket = UdpSocket::bind(("0.0.0.0", 0))?;
  socket.set_broadcast(true)?;
  let start = Instant::now();
  let mut next_call = start;
  let mut found: Vec<(SocketAddr, String)> = Vec::new();
  let mut buffer = [0u8; 128];
  while start.elapsed() < wait {
    if Instant::now() >= next_call {
      socket.send_to(ASK, to)?;
      next_call += wait / 3;
    }
    let until = next_call.min(start + wait);
    let left = until.saturating_duration_since(Instant::now()).max(Duration::from_millis(1));
    socket.set_read_timeout(Some(left))?;
    let (length, from) = match socket.recv_from(&mut buffer) {
      Ok(got) => got,
      Err(error) => {
        // A timeout has waited already; another error comes back at once, so pause a moment
        // instead of spinning until `wait` is up.
        if !matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) {
          std::thread::sleep(left.min(Duration::from_millis(50)));
        }
        continue;
      }
    };
    let Some(name) = buffer[..length].strip_prefix(ANSWER) else { continue };
    let Ok(name) = std::str::from_utf8(name) else { continue };
    if !found.iter().any(|(address, _)| *address == from) {
      found.push((from, short_name(name.trim()).to_string()));
    }
  }
  Ok(found)
}

// --- The knock ------------------------------------------------------------------------------

/// The PC's side: a small packet to the phone's last address (start, unlock, wake), so it
/// connects at once instead of at its next try. It carries nothing: anyone could send it, and
/// all it can do is make the phone try (at most once per 10 s, link_keeper.rs).
#[cfg_attr(not(any(desktop, test)), allow(dead_code))] // the PC only
pub fn knock(to: SocketAddr) -> io::Result<()> {
  let socket = UdpSocket::bind(if to.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" })?;
  socket.send_to(KNOCK, to)?;
  Ok(())
}

/// The phone's side: calls `knocked` for each knock reaching `socket` from the home network.
/// Runs for the life of the app (a thread of its own).
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone only
pub fn hear_knocks(socket: &UdpSocket, knocked: impl Fn()) {
  let mut buffer = [0u8; 32];
  loop {
    match socket.recv_from(&mut buffer) {
      Ok((length, from)) => {
        if &buffer[..length] == KNOCK && is_local(from.ip()) {
          knocked();
        }
      }
      // The pause keeps a broken socket from using a whole core
      Err(_) => std::thread::sleep(Duration::from_millis(50)),
    }
  }
}

// --- The encrypted connection ---------------------------------------------------------------

fn write_frame(stream: &mut TcpStream, frame: &[u8]) -> io::Result<()> {
  let mut bytes = Vec::with_capacity(2 + frame.len());
  bytes.extend_from_slice(&(frame.len() as u16).to_be_bytes());
  bytes.extend_from_slice(frame);
  stream.write_all(&bytes)
}

fn read_frame(stream: &mut TcpStream) -> io::Result<Vec<u8>> {
  read_frame_from(stream, SEAL)
}

fn read_frame_from(stream: &mut TcpStream, shortest: usize) -> io::Result<Vec<u8>> {
  let mut length = [0u8; 2];
  stream.read_exact(&mut length)?;
  let length = u16::from_be_bytes(length) as usize;
  if length < shortest {
    return Err(bad("link: frame too short"));
  }
  let mut frame = vec![0u8; length];
  stream.read_exact(&mut frame)?;
  Ok(frame)
}

fn builder<'a>(key: &'a Key, prologue: &'a [u8]) -> io::Result<snow::Builder<'a>> {
  let params = NOISE.parse().map_err(noise_error)?;
  snow::Builder::new(params).prologue(prologue).map_err(noise_error)?.psk(0, key).map_err(noise_error)
}

fn open(address: SocketAddr, mode: u8) -> io::Result<TcpStream> {
  let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIME)?;
  stream.set_read_timeout(Some(HANDSHAKE_TIME))?;
  stream.set_write_timeout(Some(HANDSHAKE_TIME))?;
  stream.write_all(&[mode])?;
  Ok(stream)
}

/// The phone's side: connects to the PC at `address` and proves both have `key`. Error kind
/// `PermissionDenied`: the PC answered but refused the key (it forgot this phone, or paired
/// another); any other: the PC couldn't be reached (or was too slow: never a refusal, since two
/// refusals make the phone forget the pairing).
pub fn connect(address: SocketAddr, key: &Key) -> io::Result<(Sender, Receiver)> {
  let (stream, noise) = call(address, key, LINK, PROLOGUE)?;
  halves(stream, noise, None, HANDSHAKE_TIME)
}

/// The phone's side of a `FILES` connection (same errors as `connect`)
pub fn connect_files(address: SocketAddr, key: &Key) -> io::Result<(Sender, Receiver)> {
  let (stream, noise) = call(address, key, FILES, FILES_PROLOGUE)?;
  halves(stream, noise, Some(FILES_WAIT), FILES_WAIT)
}

fn call(address: SocketAddr, key: &Key, mode: u8, prologue: &[u8]) -> io::Result<(TcpStream, snow::StatelessTransportState)> {
  let mut stream = open(address, mode)?;
  let mut handshake = builder(key, prologue)?.build_initiator().map_err(noise_error)?;
  let mut buffer = [0u8; 256];
  let length = handshake.write_message(&[], &mut buffer).map_err(noise_error)?;
  write_frame(&mut stream, &buffer[..length])?;
  // The PC closes a connection with another key without a word: a clean close is a refusal.
  // A timeout, a reset or a garbled answer isn't (a suspended or busy PC, bad Wi-Fi, another program).
  let answer = read_frame(&mut stream).map_err(|error| match error.kind() {
    io::ErrorKind::UnexpectedEof => io::Error::new(io::ErrorKind::PermissionDenied, "link: key refused"),
    _ => error,
  })?;
  handshake.read_message(&answer, &mut buffer).map_err(noise_error)?;
  let noise = handshake.into_stateless_transport_mode().map_err(noise_error)?;
  Ok((stream, noise))
}

/// The PC's side, first: what a new connection is for (`LINK`, `PAIR`, `FILES`, or anything
/// else: drop it)
pub fn read_mode(stream: &mut TcpStream) -> io::Result<u8> {
  stream.set_read_timeout(Some(HANDSHAKE_TIME))?;
  stream.set_write_timeout(Some(HANDSHAKE_TIME))?;
  let mut mode = [0u8; 1];
  stream.read_exact(&mut mode)?;
  Ok(mode[0])
}

/// The PC's side of a `LINK` connection: checks that the phone has one of `keys` and gives which.
/// Fails (and the connection should be dropped) for anything else: another key, another
/// program, silence.
pub fn accept(stream: TcpStream, keys: &[Key]) -> io::Result<(Key, Sender, Receiver)> {
  let (key, stream, noise) = answer(stream, keys, PROLOGUE)?;
  let (sender, receiver) = halves(stream, noise, None, HANDSHAKE_TIME)?;
  Ok((key, sender, receiver))
}

/// The PC's side of a `FILES` connection, like `accept`
pub fn accept_files(stream: TcpStream, keys: &[Key]) -> io::Result<(Sender, Receiver)> {
  let (_, stream, noise) = answer(stream, keys, FILES_PROLOGUE)?;
  halves(stream, noise, Some(FILES_WAIT), FILES_WAIT)
}

fn answer(mut stream: TcpStream, keys: &[Key], prologue: &[u8]) -> io::Result<(Key, TcpStream, snow::StatelessTransportState)> {
  let call = read_frame(&mut stream)?;
  let mut buffer = [0u8; 256];
  for key in keys {
    let mut handshake = builder(key, prologue)?.build_responder().map_err(noise_error)?;
    if handshake.read_message(&call, &mut buffer).is_err() {
      continue;
    }
    let length = handshake.write_message(&[], &mut buffer).map_err(noise_error)?;
    write_frame(&mut stream, &buffer[..length])?;
    let noise = handshake.into_stateless_transport_mode().map_err(noise_error)?;
    return Ok((*key, stream, noise));
  }
  Err(bad("link: key refused"))
}

// --- Pairing ---------------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
pub enum PairError {
  /// The PC isn't showing a code (Pair… not clicked, or the code ran out)
  NotPairing,
  /// Wrong code; tries left with this code (0: the PC shows a new one; STOPPED: pairing ended)
  Wrong(u8),
  /// Anything else: not reachable, cut off, another program
  Failed(String),
}

impl From<io::Error> for PairError {
  fn from(error: io::Error) -> Self {
    PairError::Failed(error.to_string())
  }
}

/// What the phone gets from pairing: the key both keep, and the PC's name
#[derive(Debug, PartialEq)]
pub struct Paired {
  pub key: Key,
  pub name: String,
}

fn spake(code: &str, phone: bool) -> (spake2::Spake2<spake2::Ed25519Group>, Vec<u8>) {
  let password = spake2::Password::new(code);
  let (phone_side, pc_side) = (spake2::Identity::new(PHONE_SIDE), spake2::Identity::new(PC_SIDE));
  if phone {
    spake2::Spake2::start_a(&password, &phone_side, &pc_side)
  } else {
    spake2::Spake2::start_b(&password, &phone_side, &pc_side)
  }
}

fn code_key(shared: spake2::Result<Vec<u8>>) -> Result<Key, PairError> {
  let shared = shared.map_err(|error| PairError::Failed(format!("pairing: {error}")))?;
  shared.try_into().map_err(|_| PairError::Failed("pairing: odd key".to_string()))
}

fn text(bytes: &[u8]) -> Result<String, PairError> {
  let name = std::str::from_utf8(bytes).map_err(|_| PairError::Failed("pairing: bad name".to_string()))?;
  Ok(short_name(name.trim()).to_string())
}

/// A new pairing code: 6 digits, each number as likely (numbers past the last full million of
/// a u32 are drawn again)
pub fn new_code() -> io::Result<String> {
  loop {
    let number = getrandom::u32().map_err(|error| io::Error::other(error.to_string()))?;
    if number < u32::MAX - u32::MAX % 1_000_000 {
      return Ok(format!("{:06}", number % 1_000_000));
    }
  }
}

/// A new pairing key (the PC makes it, the phone gets it at pairing)
pub fn new_key() -> io::Result<Key> {
  let mut key = [0u8; 32];
  getrandom::fill(&mut key).map_err(|error| io::Error::other(error.to_string()))?;
  Ok(key)
}

/// The phone's side: pairs with the PC at `address` using the `code` shown on it, sending the
/// phone's `name`
pub fn pair(address: SocketAddr, code: &str, name: &str) -> Result<Paired, PairError> {
  let (paired, mut sender) = take_key(address, code, name)?;
  sender.send(GOT_IT)?;
  sender.close();
  Ok(paired)
}

// Pairing up to the key: what an older phone did (it closed without a "got it")
fn take_key(address: SocketAddr, code: &str, name: &str) -> Result<(Paired, Sender), PairError> {
  // Port closed: the PC stopped showing its code (Cancel, ran out) or SyncR closed there
  let mut stream = open(address, PAIR).map_err(|error| match error.kind() {
    io::ErrorKind::ConnectionRefused => PairError::NotPairing,
    _ => error.into(),
  })?;
  let (spake, ours) = spake(code, true);
  write_frame(&mut stream, &ours)?;
  let theirs = read_frame_from(&mut stream, 0)?;
  if theirs == NOT_PAIRING {
    return Err(PairError::NotPairing);
  }
  let psk = code_key(spake.finish(&theirs))?;
  let mut handshake = builder(&psk, PAIR_PROLOGUE)?.build_initiator().map_err(noise_error)?;
  let mut buffer = [0u8; 256];
  let length = handshake.write_message(&[], &mut buffer).map_err(noise_error)?;
  write_frame(&mut stream, &buffer[..length])?;
  let answer = read_frame_from(&mut stream, 0)?;
  if answer.len() == WRONG.len() + 1 && answer.starts_with(WRONG) {
    return Err(PairError::Wrong(answer[WRONG.len()]));
  }
  handshake.read_message(&answer, &mut buffer).map_err(noise_error)?;
  let noise = handshake.into_stateless_transport_mode().map_err(noise_error)?;
  let (mut sender, mut receiver) = halves(stream, noise, Some(HANDSHAKE_TIME), HANDSHAKE_TIME)?;
  sender.send(short_name(name).as_bytes())?;
  let reply = receiver.receive()?;
  if reply.len() < 32 {
    return Err(PairError::Failed("pairing: short answer".to_string()));
  }
  let (key, name) = reply.split_at(32);
  Ok((Paired { key: key.try_into().expect("32 bytes"), name: text(name)? }, sender))
}

/// The PC's side of a `PAIR` connection. `code`: the one shown, or None when not pairing (the
/// phone is told so). `wrong` is called when the phone's code was wrong and returns the tries
/// left, which the phone is told. Success hands `key` and the PC's `name` to the phone and gives
/// the phone's name, and whether the phone said it got them (if not, the answer may have been
/// lost, or the phone has an older app: it may have the key all the same).
pub fn pair_accept(
  stream: &mut TcpStream,
  code: Option<&str>,
  key: &Key,
  name: &str,
  wrong: impl FnOnce() -> u8,
) -> Result<(String, bool), PairError> {
  let theirs = read_frame_from(stream, 0)?;
  let Some(code) = code else {
    write_frame(stream, NOT_PAIRING)?;
    return Err(PairError::NotPairing);
  };
  let (spake, ours) = spake(code, false);
  write_frame(stream, &ours)?;
  let psk = code_key(spake.finish(&theirs))?;
  let mut handshake = builder(&psk, PAIR_PROLOGUE)?.build_responder().map_err(noise_error)?;
  // The phone's first message only opens with the key from the right code. A phone that hangs
  // up before sending it learned nothing (SPAKE2), so only a message that fails counts as a try.
  let call = read_frame(stream)?;
  let mut buffer = [0u8; 256];
  if handshake.read_message(&call, &mut buffer).is_err() {
    let left = wrong();
    let mut answer = WRONG.to_vec();
    answer.push(left);
    write_frame(stream, &answer)?;
    return Err(PairError::Wrong(left));
  }
  let length = handshake.write_message(&[], &mut buffer).map_err(noise_error)?;
  write_frame(stream, &buffer[..length])?;
  let noise = handshake.into_stateless_transport_mode().map_err(noise_error)?;
  let (mut sender, mut receiver) = halves(stream.try_clone()?, noise, Some(HANDSHAKE_TIME), HANDSHAKE_TIME)?;
  let phone = text(&receiver.receive()?)?;
  let mut reply = key.to_vec();
  reply.extend_from_slice(short_name(name).as_bytes());
  sender.send(&reply)?;
  let got_it = receiver.receive().is_ok_and(|answer| answer == GOT_IT);
  Ok((phone, got_it))
}

// Two halves, so one thread can wait for messages while another sends. Each keeps its own
// counter (the Noise nonce): messages arrive in order over TCP, so both sides count alike.
// `read`: how long `receive` waits (None: for ever, until set_timeout), `write`: how long a send may block.
fn halves(stream: TcpStream, noise: snow::StatelessTransportState, read: Option<Duration>, write: Duration) -> io::Result<(Sender, Receiver)> {
  stream.set_read_timeout(read)?;
  stream.set_write_timeout(Some(write))?;
  stream.set_nodelay(true)?;
  let noise = Arc::new(noise);
  let sender = Sender { stream: stream.try_clone()?, noise: noise.clone(), nonce: 0 };
  Ok((sender, Receiver { stream, noise, nonce: 0 }))
}

pub struct Sender {
  stream: TcpStream,
  noise: Arc<snow::StatelessTransportState>,
  nonce: u64,
}

impl Sender {
  pub fn send(&mut self, message: &[u8]) -> io::Result<()> {
    if message.len() > MAX_MESSAGE {
      return Err(io::Error::new(io::ErrorKind::InvalidInput, "link: message too long"));
    }
    let mut frame = vec![0u8; message.len() + SEAL];
    let length = self.noise.write_message(self.nonce, message, &mut frame).map_err(noise_error)?;
    self.nonce += 1;
    write_frame(&mut self.stream, &frame[..length])
  }

  /// Ends the connection: the other side's `receive` fails, and so does this side's
  pub fn close(&self) {
    let _ = self.stream.shutdown(std::net::Shutdown::Both);
  }

  /// Says this side won't send any more (the other side's `receive` ends once it read
  /// everything), while this side can still receive: a close with unread messages may make them
  /// lost on the way
  pub fn finish(&self) {
    let _ = self.stream.shutdown(std::net::Shutdown::Write);
  }

  /// Something that can end the connection from another thread (a send or receive waiting there
  /// fails at once)
  pub fn closer(&self) -> io::Result<Closer> {
    Ok(Closer(self.stream.try_clone()?))
  }
}

pub struct Closer(TcpStream);

impl Closer {
  pub fn close(&self) {
    let _ = self.0.shutdown(std::net::Shutdown::Both);
  }
}

pub struct Receiver {
  stream: TcpStream,
  noise: Arc<snow::StatelessTransportState>,
  nonce: u64,
}

impl Receiver {
  /// `receive` fails after this long without a message (None: waits for ever)
  pub fn set_timeout(&self, wait: Option<Duration>) -> io::Result<()> {
    self.stream.set_read_timeout(wait)
  }

  /// Waits for the next message. An error means the connection is over (closed, broken, or a
  /// message that wasn't sealed with this connection's keys): drop both halves.
  pub fn receive(&mut self) -> io::Result<Vec<u8>> {
    let frame = read_frame(&mut self.stream)?;
    let mut message = vec![0u8; frame.len()];
    let length = self.noise.read_message(self.nonce, &frame, &mut message).map_err(noise_error)?;
    self.nonce += 1;
    message.truncate(length);
    Ok(message)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::net::TcpListener;
  use std::sync::mpsc;
  use std::thread;

  const KEY: Key = [7; 32];

  // A PC on this machine: accepts one connection with `key`, hands back its result
  fn pc(key: Key) -> (SocketAddr, thread::JoinHandle<io::Result<(Sender, Receiver)>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
      let mut stream = listener.accept()?.0;
      assert_eq!(read_mode(&mut stream)?, LINK);
      accept(stream, &[key]).map(|(_, sender, receiver)| (sender, receiver))
    });
    (address, handle)
  }

  // A PC showing `code` (or none): handles one pairing, gives the phone's name and "got it" or
  // the error, and how many times its `wrong` was called
  type PairResult = (Result<(String, bool), PairError>, u8);
  fn pairing_pc(code: Option<&'static str>) -> (SocketAddr, thread::JoinHandle<PairResult>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
      let mut stream = listener.accept().unwrap().0;
      assert_eq!(read_mode(&mut stream).unwrap(), PAIR);
      let mut wrongs = 0;
      let result = pair_accept(&mut stream, code, &KEY, "DESKTOP-1", || {
        wrongs += 1;
        2
      });
      (result, wrongs)
    });
    (address, handle)
  }

  #[test]
  fn right_code_hands_over_the_key_and_names() {
    let (address, handle) = pairing_pc(Some("042917"));
    let paired = pair(address, "042917", "Galaxy Z Fold7").unwrap();
    assert_eq!(paired, Paired { key: KEY, name: "DESKTOP-1".to_string() });
    assert_eq!(handle.join().unwrap(), (Ok(("Galaxy Z Fold7".to_string(), true)), 0));
  }

  #[test]
  fn a_phone_that_doesnt_say_got_it_is_told_apart() {
    // An older phone (or its answer lost): the PC knows the key went out, not that it arrived
    let (address, handle) = pairing_pc(Some("042917"));
    let (paired, sender) = take_key(address, "042917", "Old phone").unwrap();
    sender.close();
    assert_eq!(paired.key, KEY);
    assert_eq!(handle.join().unwrap(), (Ok(("Old phone".to_string(), false)), 0));
  }

  #[test]
  fn wrong_code_is_counted_and_told() {
    let (address, handle) = pairing_pc(Some("042917"));
    assert_eq!(pair(address, "042918", "Phone"), Err(PairError::Wrong(2)));
    assert_eq!(handle.join().unwrap(), (Err(PairError::Wrong(2)), 1));
  }

  #[test]
  fn no_code_shown_is_told() {
    let (address, handle) = pairing_pc(None);
    assert_eq!(pair(address, "042917", "Phone"), Err(PairError::NotPairing));
    assert_eq!(handle.join().unwrap(), (Err(PairError::NotPairing), 0));
  }

  #[test]
  fn closed_port_is_not_pairing() {
    let address = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap(); // closed at once
    assert_eq!(pair(address, "042917", "Phone"), Err(PairError::NotPairing));
  }

  #[test]
  fn a_phone_that_hangs_up_is_not_a_try() {
    // Sends its SPAKE2 half, reads the PC's, then leaves without guessing
    let (address, handle) = pairing_pc(Some("042917"));
    let mut stream = open(address, PAIR).unwrap();
    write_frame(&mut stream, &spake("000000", true).1).unwrap();
    read_frame_from(&mut stream, 0).unwrap();
    drop(stream);
    let (result, wrongs) = handle.join().unwrap();
    assert!(matches!(result, Err(PairError::Failed(_))));
    assert_eq!(wrongs, 0);
  }

  #[test]
  fn a_pairing_key_is_not_a_link_key() {
    // The key from the code can't open a link connection (other prologue)
    let (address, handle) = pc(KEY);
    let mut stream = open(address, LINK).unwrap();
    let mut handshake = builder(&KEY, PAIR_PROLOGUE).unwrap().build_initiator().unwrap();
    let mut buffer = [0u8; 256];
    let length = handshake.write_message(&[], &mut buffer).unwrap();
    write_frame(&mut stream, &buffer[..length]).unwrap();
    assert!(handle.join().unwrap().is_err());
  }

  #[test]
  fn codes_are_six_digits_and_vary() {
    let codes: Vec<String> = (0..50).map(|_| new_code().unwrap()).collect();
    assert!(codes.iter().all(|code| code.len() == 6 && code.bytes().all(|digit| digit.is_ascii_digit())));
    assert!(codes.iter().any(|code| code != &codes[0]));
    assert_ne!(new_key().unwrap(), new_key().unwrap());
  }

  #[test]
  fn same_key_talks_both_ways() {
    let (address, handle) = pc(KEY);
    let (mut phone_out, mut phone_in) = connect(address, &KEY).unwrap();
    let (mut pc_out, mut pc_in) = handle.join().unwrap().unwrap();
    let big = vec![42u8; MAX_MESSAGE];
    for message in [&b"ping"[..], &[], &big] {
      phone_out.send(message).unwrap();
      assert_eq!(pc_in.receive().unwrap(), message);
    }
    for count in 0..100u32 {
      pc_out.send(&count.to_be_bytes()).unwrap();
    }
    for count in 0..100u32 {
      assert_eq!(phone_in.receive().unwrap(), count.to_be_bytes());
    }
  }

  #[test]
  fn other_key_is_refused_on_both_sides() {
    let (address, handle) = pc(KEY);
    let phone = connect(address, &[8; 32]);
    assert!(handle.join().unwrap().is_err());
    assert_eq!(phone.err().unwrap().kind(), io::ErrorKind::PermissionDenied);
  }

  #[test]
  fn the_pc_tells_which_key_the_phone_has() {
    // Paired with one phone, a new pairing's key handed out: either may link
    for key in [KEY, [9; 32]] {
      let listener = TcpListener::bind("127.0.0.1:0").unwrap();
      let address = listener.local_addr().unwrap();
      let handle = thread::spawn(move || {
        let mut stream = listener.accept().unwrap().0;
        assert_eq!(read_mode(&mut stream).unwrap(), LINK);
        accept(stream, &[KEY, [9; 32]]).map(|(key, _, _)| key)
      });
      let _phone = connect(address, &key).unwrap();
      assert_eq!(handle.join().unwrap().unwrap(), key);
    }
  }

  // A PC that takes the connection but doesn't answer in time (suspended, busy with another
  // connection), or answers garbage (another program): unreachable, never refused
  #[test]
  fn silent_or_garbled_pc_is_not_a_refusal() {
    for answer in [None, Some(&b"\x00\x20not a noise answer at all, sorry"[..])] {
      let listener = TcpListener::bind("127.0.0.1:0").unwrap();
      let address = listener.local_addr().unwrap();
      let handle = thread::spawn(move || {
        let mut stream = listener.accept().unwrap().0;
        assert_eq!(read_mode(&mut stream).unwrap(), LINK);
        read_frame(&mut stream).unwrap();
        if let Some(answer) = answer {
          stream.write_all(answer).unwrap();
        }
        thread::sleep(HANDSHAKE_TIME + Duration::from_secs(1));
      });
      let error = connect(address, &KEY).err().unwrap();
      assert_ne!(error.kind(), io::ErrorKind::PermissionDenied, "{answer:?}: {error}");
      handle.join().unwrap();
    }
  }

  #[test]
  fn another_program_is_refused() {
    let (address, handle) = pc(KEY);
    let mut stranger = TcpStream::connect(address).unwrap();
    stranger.write_all(&[LINK]).unwrap();
    // 32 bytes, as the first two say: refused for its content, not for being slow
    stranger.write_all(b"\x00\x20GET / HTTP/1.1\r\nHost: x\r\n\r\n12345").unwrap();
    assert!(handle.join().unwrap().is_err());
  }

  #[test]
  fn too_long_message_is_refused() {
    let (address, handle) = pc(KEY);
    let (mut phone_out, _phone_in) = connect(address, &KEY).unwrap();
    let _pc = handle.join().unwrap().unwrap();
    assert!(phone_out.send(&vec![0; MAX_MESSAGE + 1]).is_err());
  }

  #[test]
  fn closing_ends_the_other_side() {
    let (address, handle) = pc(KEY);
    let (phone_out, _phone_in) = connect(address, &KEY).unwrap();
    let (_pc_out, mut pc_in) = handle.join().unwrap().unwrap();
    phone_out.close();
    assert!(pc_in.receive().is_err());
  }

  #[test]
  fn a_message_changed_on_the_way_is_refused() {
    // A relay between phone and PC that flips one bit of the first message after the handshake
    let (pc_address, handle) = pc(KEY);
    let relay = TcpListener::bind("127.0.0.1:0").unwrap();
    let relay_address = relay.local_addr().unwrap();
    thread::spawn(move || {
      let (mut from_phone, _) = relay.accept().unwrap();
      let mut to_pc = TcpStream::connect(pc_address).unwrap();
      let mut back = to_pc.try_clone().unwrap();
      let mut to_phone = from_phone.try_clone().unwrap();
      thread::spawn(move || io::copy(&mut back, &mut to_phone));
      to_pc.write_all(&[read_mode(&mut from_phone).unwrap()]).unwrap();
      let call = read_frame(&mut from_phone).unwrap();
      write_frame(&mut to_pc, &call).unwrap();
      let mut message = read_frame(&mut from_phone).unwrap();
      message[0] ^= 1;
      write_frame(&mut to_pc, &message).unwrap();
    });
    let (mut phone_out, _phone_in) = connect(relay_address, &KEY).unwrap();
    let (_pc_out, mut pc_in) = handle.join().unwrap().unwrap();
    phone_out.send(b"hello").unwrap();
    assert!(pc_in.receive().is_err());
  }

  #[test]
  fn phone_finds_the_pc_by_name() {
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    thread::spawn(move || answer_finders(&socket, "DESKTOP-1", &AtomicBool::new(false)));
    let found = find_pcs(address, Duration::from_millis(600)).unwrap();
    assert_eq!(found, vec![(address, "DESKTOP-1".to_string())]);
  }

  #[test]
  fn other_calls_get_no_answer() {
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    thread::spawn(move || answer_finders(&socket, "DESKTOP-1", &AtomicBool::new(false)));
    let asker = UdpSocket::bind("127.0.0.1:0").unwrap();
    asker.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
    asker.send_to(b"SyncR? 2", address).unwrap();
    assert!(asker.recv_from(&mut [0; 64]).is_err());
  }

  #[test]
  fn the_phone_hears_only_knocks() {
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    let (heard, knocks) = mpsc::channel();
    thread::spawn(move || hear_knocks(&socket, move || heard.send(()).unwrap()));
    let other = UdpSocket::bind("127.0.0.1:0").unwrap();
    other.send_to(b"SyncR knock 2", address).unwrap();
    other.send_to(ASK, address).unwrap();
    assert!(knocks.recv_timeout(Duration::from_millis(300)).is_err());
    knock(address).unwrap();
    knocks.recv_timeout(Duration::from_secs(1)).unwrap();
  }

  #[test]
  fn long_names_are_cut_on_a_letter() {
    let name = "é".repeat(40);
    assert_eq!(short_name(&name).len(), 64);
    assert!(short_name(&name).chars().all(|letter| letter == 'é'));
  }

  #[test]
  fn only_home_network_addresses_count() {
    for ip in ["192.168.1.20", "10.0.0.2", "172.16.5.1", "169.254.1.1", "127.0.0.1", "fe80::1", "fd00::1"] {
      assert!(is_local(ip.parse().unwrap()), "{ip}");
    }
    for ip in ["8.8.8.8", "172.32.0.1", "2001:db8::1"] {
      assert!(!is_local(ip.parse().unwrap()), "{ip}");
    }
  }
}
