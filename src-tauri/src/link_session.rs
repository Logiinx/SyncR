// The PC <-> phone link once connected (phase 2, step 3), the same in both apps: one connection
// at a time (a newer one replaces it), a small check from the PC every 15 s that the phone
// answers, lost after 45 s without any message; Ping; Forget told to the other side. The PC sends
// the checks because the phone's own timers may wait in deep sleep, but a message coming in
// always wakes it (phase 3's background test). The connection itself is made by
// phone_service.rs (the phone connects, the PC accepts) with phone_link.rs. The page hears about
// it through events: "link-status" (true / false), "link-pinged", "link-forgotten". Other
// messages (the phone's notifications, phone_notifications.rs) go to a `Listener`.

use crate::phone_link::{Receiver, Sender};
use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// Shorter in tests, so they don't wait 45 s
const CHECK: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(15) };
const LOST: Duration = if cfg!(test) { Duration::from_millis(1000) } else { Duration::from_secs(45) };
const PING_TIME: Duration = Duration::from_secs(5);

// A message's first byte says what it is; unknown ones are skipped (a newer version's)
const CHECK_PC: u8 = b'A'; // the PC's check
const ANSWER: u8 = b'a'; // the phone's answer to it
const PING: u8 = b'P'; // + 8 bytes: the ping's number, sent back with PONG
const PONG: u8 = b'p';
const FORGET: u8 = b'F';

/// What the page is told
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Event {
  Connected,
  Lost,
  Pinged,
  Forgotten,
}

pub type Tell = Arc<dyn Fn(Event) + Send + Sync>;

/// Hears the link's other messages (any first byte not used here), and when a connection starts
/// or ends; set once per app with `Links::listen`. Called on the link's own threads.
pub trait Listener: Send + Sync {
  fn connected(&self);
  fn message(&self, message: &[u8]);
  fn ended(&self);
}

/// Which end of the link this app is: the PC sends the checks, the phone answers them
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Side {
  Pc,
  #[cfg_attr(desktop, allow(dead_code))] // made by the phone app only
  Phone,
}

struct Session {
  id: u64,
  sender: Mutex<Sender>,
  closed: AtomicBool,
  pings: Mutex<HashMap<u64, mpsc::Sender<()>>>,
}

impl Session {
  fn send(&self, message: &[u8]) -> io::Result<()> {
    if self.closed.load(Ordering::Relaxed) {
      return Err(io::Error::new(io::ErrorKind::NotConnected, "link: closed"));
    }
    self.sender.lock().unwrap().send(message)
  }

  // Ends the connection (both threads stop) and any Ping waiting for an answer
  fn close(&self) {
    self.closed.store(true, Ordering::Relaxed);
    self.sender.lock().unwrap().close();
    self.pings.lock().unwrap().clear();
  }
}

#[derive(Default)]
struct Inner {
  current: Mutex<Option<Arc<Session>>>,
  next: AtomicU64,
  listener: Mutex<Option<Arc<dyn Listener>>>,
}

/// The link, kept by the app (one per app); cheap to clone for threads
#[derive(Default, Clone)]
pub struct Links(Arc<Inner>);

impl Links {
  /// Who hears the other messages (one per app)
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // set by phone_notifications.rs
  pub fn listen(&self, listener: Arc<dyn Listener>) {
    *self.0.listener.lock().unwrap() = Some(listener);
  }

  fn listener(&self) -> Option<Arc<dyn Listener>> {
    self.0.listener.lock().unwrap().clone()
  }

  /// Sends a message to the other side; false if not connected
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
  pub fn send(&self, message: &[u8]) -> bool {
    let Some(session) = self.0.current.lock().unwrap().clone() else { return false };
    session.send(message).is_ok()
  }

  /// A new connection: replaces the one before (ended without a "lost" for it), tells
  /// `Connected`, then `Lost` or `Forgotten` when it ends by itself
  pub fn start(&self, side: Side, sender: Sender, mut receiver: Receiver, tell: Tell) -> io::Result<()> {
    receiver.set_timeout(Some(LOST))?;
    let id = self.0.next.fetch_add(1, Ordering::Relaxed);
    let session = Arc::new(Session { id, sender: Mutex::new(sender), closed: AtomicBool::new(false), pings: Mutex::default() });
    if let Some(old) = self.0.current.lock().unwrap().replace(session.clone()) {
      old.close();
    }
    tell(Event::Connected);
    if let Some(listener) = self.listener() {
      listener.connected();
    }

    let alive = session.clone();
    let checks = side == Side::Pc;
    std::thread::spawn(move || {
      if !checks {
        return;
      }
      let step = Duration::from_millis(if cfg!(test) { 50 } else { 250 });
      loop {
        let since = Instant::now();
        while since.elapsed() < CHECK {
          if alive.closed.load(Ordering::Relaxed) {
            return;
          }
          std::thread::sleep(step);
        }
        if alive.send(&[CHECK_PC]).is_err() {
          return alive.close();
        }
      }
    });

    let links = self.clone();
    std::thread::spawn(move || {
      let mut forgotten = false;
      while let Ok(message) = receiver.receive() {
        match message.first() {
          Some(&PING) if message.len() == 9 => {
            let mut answer = message.clone();
            answer[0] = PONG;
            let _ = session.send(&answer);
            tell(Event::Pinged);
          }
          Some(&PONG) if message.len() == 9 => {
            let number = u64::from_be_bytes(message[1..].try_into().unwrap());
            if let Some(waiting) = session.pings.lock().unwrap().remove(&number) {
              let _ = waiting.send(());
            }
          }
          Some(&CHECK_PC) => {
            let _ = session.send(&[ANSWER]);
          }
          Some(&FORGET) => {
            forgotten = true;
            break;
          }
          Some(&ANSWER) => {}
          _ => {
            // Not the link's own: the listener's (or a newer version's, skipped)
            if let Some(listener) = links.listener() {
              listener.message(&message);
            }
          }
        }
      }
      session.close();
      if links.take(Some(session.id)).is_some() {
        links.ended();
        tell(if forgotten { Event::Forgotten } else { Event::Lost });
      }
    });
    Ok(())
  }

  fn ended(&self) {
    if let Some(listener) = self.listener() {
      listener.ended();
    }
  }

  // The current connection, taken out (only if it's `id`, when given): no more events from it
  fn take(&self, id: Option<u64>) -> Option<Arc<Session>> {
    let mut current = self.0.current.lock().unwrap();
    if id.is_some() && current.as_ref().map(|session| session.id) != id {
      return None;
    }
    current.take()
  }

  pub fn connected(&self) -> bool {
    self.0.current.lock().unwrap().is_some()
  }

  /// Ping: the time the other side took to answer. Errors: "not-connected", "no-answer" (5 s).
  pub fn ping(&self) -> Result<u64, String> {
    let session = self.0.current.lock().unwrap().clone().ok_or("not-connected")?;
    let number = self.0.next.fetch_add(1, Ordering::Relaxed);
    let (answered, answer) = mpsc::channel();
    session.pings.lock().unwrap().insert(number, answered);
    let mut message = vec![PING];
    message.extend_from_slice(&number.to_be_bytes());
    let started = Instant::now();
    if session.send(&message).is_err() {
      return Err("not-connected".to_string());
    }
    match answer.recv_timeout(PING_TIME) {
      Ok(()) => Ok(started.elapsed().as_millis() as u64),
      Err(mpsc::RecvTimeoutError::Disconnected) => Err("not-connected".to_string()),
      Err(mpsc::RecvTimeoutError::Timeout) => {
        session.pings.lock().unwrap().remove(&number);
        Err("no-answer".to_string())
      }
    }
  }

  /// Forget: the other side is told (if connected) and the connection ends, without events.
  /// True if it was told.
  pub fn forget(&self) -> bool {
    let Some(session) = self.take(None) else { return false };
    let told = session.send(&[FORGET]).is_ok();
    session.close();
    self.ended();
    told
  }

  /// Ends the connection without telling anything (the phone going to the background, the PC
  /// pairing another phone): the page is told `Lost`
  pub fn end(&self, tell: &Tell) {
    if let Some(session) = self.take(None) {
      session.close();
      self.ended();
      tell(Event::Lost);
    }
  }
}

#[cfg(test)]
pub(crate) mod tests {
  use super::*;
  use crate::phone_link::{accept, connect, read_mode, Key, LINK};
  use std::net::TcpListener;
  use std::thread;

  const KEY: Key = [7; 32];

  fn recorder() -> (Tell, mpsc::Receiver<Event>) {
    let (to, from) = mpsc::channel();
    let to = Mutex::new(to);
    (Arc::new(move |event| to.lock().unwrap().send(event).unwrap()), from)
  }

  fn next(events: &mpsc::Receiver<Event>) -> Event {
    events.recv_timeout(Duration::from_secs(5)).unwrap()
  }

  // A connection between a PC and a phone on this machine: (PC's halves, phone's halves)
  pub(crate) fn halves() -> ((Sender, Receiver), (Sender, Receiver)) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let pc = thread::spawn(move || {
      let mut stream = listener.accept().unwrap().0;
      assert_eq!(read_mode(&mut stream).unwrap(), LINK);
      accept(stream, &KEY).unwrap()
    });
    let phone = connect(address, &KEY).unwrap();
    (pc.join().unwrap(), phone)
  }

  // Both sides linked; their links and what each was told
  fn linked() -> (Links, mpsc::Receiver<Event>, Links, mpsc::Receiver<Event>) {
    let ((pc_out, pc_in), (phone_out, phone_in)) = halves();
    let (pc_tell, pc_events) = recorder();
    let (phone_tell, phone_events) = recorder();
    let (pc_links, phone_links) = (Links::default(), Links::default());
    pc_links.start(Side::Pc, pc_out, pc_in, pc_tell).unwrap();
    phone_links.start(Side::Phone, phone_out, phone_in, phone_tell).unwrap();
    assert_eq!(next(&pc_events), Event::Connected);
    assert_eq!(next(&phone_events), Event::Connected);
    (pc_links, pc_events, phone_links, phone_events)
  }

  #[test]
  fn ping_both_ways() {
    let (pc, pc_events, phone, phone_events) = linked();
    assert!(phone.ping().unwrap() < 1000);
    assert_eq!(next(&pc_events), Event::Pinged);
    assert!(pc.ping().is_ok());
    assert_eq!(next(&phone_events), Event::Pinged);
  }

  #[test]
  fn forget_is_told_to_the_other_side() {
    let (pc, pc_events, phone, phone_events) = linked();
    assert!(phone.forget());
    assert_eq!(next(&pc_events), Event::Forgotten);
    assert!(!pc.connected() && !phone.connected());
    // The side that forgot hears nothing more
    assert!(phone_events.recv_timeout(Duration::from_millis(300)).is_err());
    assert_eq!(phone.ping(), Err("not-connected".to_string()));
  }

  #[test]
  fn end_is_lost_on_both_sides() {
    let (pc, pc_events, phone, phone_events) = linked();
    let (tell, told) = recorder();
    phone.end(&tell);
    assert_eq!(next(&told), Event::Lost);
    assert_eq!(next(&pc_events), Event::Lost);
    assert!(!pc.connected());
    assert!(phone_events.recv_timeout(Duration::from_millis(300)).is_err());
  }

  #[test]
  fn a_quiet_link_stays_up() {
    let (pc, _pc_events, phone, phone_events) = linked();
    thread::sleep(LOST * 2);
    assert!(pc.connected() && phone.connected());
    assert!(phone_events.try_recv().is_err());
  }

  #[test]
  fn silence_is_lost() {
    // The phone's halves are kept but never send anything (a phone frozen in the background)
    let ((pc_out, pc_in), _silent_phone) = halves();
    let (tell, told) = recorder();
    let pc = Links::default();
    pc.start(Side::Pc, pc_out, pc_in, tell).unwrap();
    assert_eq!(next(&told), Event::Connected);
    let started = Instant::now();
    assert_eq!(next(&told), Event::Lost);
    assert!(started.elapsed() >= LOST - Duration::from_millis(100));
    assert!(!pc.connected());
  }

  #[test]
  fn the_phone_only_answers() {
    // The PC's halves are kept but never send anything (a PC gone to sleep): the phone sends
    // nothing of its own, and loses the link once no check came for a while
    let ((_pc_out, mut pc_in), (phone_out, phone_in)) = halves();
    let (tell, told) = recorder();
    let phone = Links::default();
    phone.start(Side::Phone, phone_out, phone_in, tell).unwrap();
    assert_eq!(next(&told), Event::Connected);
    let started = Instant::now();
    pc_in.set_timeout(Some(LOST / 2)).unwrap();
    assert!(pc_in.receive().is_err());
    assert_eq!(next(&told), Event::Lost);
    assert!(started.elapsed() >= LOST - Duration::from_millis(100));
  }

  #[test]
  fn a_newer_connection_replaces_the_old_one() {
    let (pc, pc_events, _phone, phone_events) = linked();
    let ((pc_out, pc_in), (_phone_out, _phone_in)) = halves();
    let (tell, told) = recorder();
    pc.start(Side::Pc, pc_out, pc_in, tell).unwrap();
    assert_eq!(next(&told), Event::Connected);
    // The old connection ends quietly on the PC, as lost on its phone
    assert!(pc_events.recv_timeout(Duration::from_millis(300)).is_err());
    assert_eq!(next(&phone_events), Event::Lost);
    assert!(pc.connected());
  }
}
