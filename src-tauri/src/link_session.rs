// The PC <-> phone link once connected (phase 2, step 3), the same in both apps: one connection
// at a time (a newer one replaces it), a small check from the PC every 15 s that the phone
// answers; nothing heard for 19 s (an answer 4 s late) = shown not connected ("quiet") until the
// next message; ended after 45 s without any message; Ping; Forget told to the other side.
// Quiet only changes what the page shows: the connection stays, so a phone answering late
// doesn't lose it (in the background it would wait 2 min to try again). The PC sends
// the checks because the phone's own timers may wait in deep sleep, but a message coming in
// always wakes it (phase 3's background test). The connection itself is made by
// phone_service.rs (the phone connects, the PC accepts) with phone_link.rs. The page hears about
// it through events: "link-status" (true / false), "link-pinged", "link-forgotten". Other
// messages go to the `Listener`s (the phone's notifications, phone_notifications.rs; the
// clipboard, phone_clipboard.rs), each skipping the kinds that aren't its own.

use crate::phone_link::{Closer, Receiver, Sender};
use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

// Shorter in tests, so they don't wait 45 s
const CHECK: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(15) };
const QUIET: Duration = if cfg!(test) { Duration::from_millis(500) } else { Duration::from_secs(19) };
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
  /// Nothing heard for a while: shown not connected, the connection kept
  Quiet,
  /// Heard again after Quiet
  Back,
}

pub type Tell = Arc<dyn Fn(Event) + Send + Sync>;

/// Hears the link's other messages (any first byte not used here), and when a connection starts
/// or ends; each added once per app with `Links::listen`. Called on the link's own threads.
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
  // Ends the connection without waiting for a send stuck on it
  closer: Closer,
  closed: AtomicBool,
  // Wakes the watch thread at once when the connection closes (`closed` is set under its lock)
  stop: (Mutex<()>, Condvar),
  pings: Mutex<HashMap<u64, mpsc::Sender<()>>>,
  heard: Mutex<Heard>,
}

// When the other side was last heard, and whether the page was told it's quiet; changed and told
// under its lock, so a Quiet and a Back can't cross
struct Heard {
  at: Instant,
  quiet: bool,
}

impl Session {
  fn send(&self, message: &[u8]) -> io::Result<()> {
    if self.closed.load(Ordering::Relaxed) {
      return Err(io::Error::new(io::ErrorKind::NotConnected, "link: closed"));
    }
    let sent = self.sender.lock().unwrap().send(message);
    // Failed halfway, the other side can't read what comes next: over now, so it connects again
    // (a message too long wasn't sent at all)
    if sent.as_ref().is_err_and(|error| error.kind() != io::ErrorKind::InvalidInput) {
      self.close();
    }
    sent
  }

  // Ends the connection (both threads stop) and any Ping waiting for an answer
  fn close(&self) {
    {
      let _gate = self.stop.0.lock().unwrap();
      self.closed.store(true, Ordering::Relaxed);
    }
    self.stop.1.notify_all();
    self.closer.close();
    self.pings.lock().unwrap().clear();
  }

  // A message came: Back if it was quiet
  fn on_message(&self, tell: &Tell) {
    let mut heard = self.heard.lock().unwrap();
    heard.at = Instant::now();
    if heard.quiet && !self.closed.load(Ordering::Relaxed) {
      heard.quiet = false;
      tell(Event::Back);
    }
  }

  // Quiet once nothing came for QUIET
  fn check_quiet(&self, tell: &Tell) {
    let mut heard = self.heard.lock().unwrap();
    if !heard.quiet && heard.at.elapsed() >= QUIET && !self.closed.load(Ordering::Relaxed) {
      heard.quiet = true;
      tell(Event::Quiet);
    }
  }

  fn quiet(&self) -> bool {
    self.heard.lock().unwrap().quiet
  }

  // When Quiet may be due: QUIET after the last message (once quiet, simply QUIET from now: a
  // message meanwhile starts the count again)
  fn quiet_due(&self) -> Instant {
    let heard = self.heard.lock().unwrap();
    if heard.quiet { Instant::now() + QUIET } else { heard.at + QUIET }
  }

  // Sleeps until `until`, or less if the connection closes; false once closed. Like the
  // phone's other timers, the wait doesn't count while the phone is in deep sleep.
  fn wait(&self, until: Instant) -> bool {
    let mut gate = self.stop.0.lock().unwrap();
    while !self.closed.load(Ordering::Relaxed) {
      let now = Instant::now();
      if now >= until {
        return true;
      }
      gate = self.stop.1.wait_timeout(gate, until - now).unwrap().0;
    }
    false
  }
}

#[derive(Default)]
struct Inner {
  current: Mutex<Option<Arc<Session>>>,
  // Held while a start or an end is told, so a phone back at once can't be told connected, then
  // lost. Not for `Forgotten`: the phone's keeper waits there for a save that may be ending a link.
  telling: Mutex<()>,
  next: AtomicU64,
  listeners: Mutex<Vec<Arc<dyn Listener>>>,
}

/// The link, kept by the app (one per app); cheap to clone for threads
#[derive(Default, Clone)]
pub struct Links(Arc<Inner>);

impl Links {
  /// One more who hears the other messages (each part once per app)
  pub fn listen(&self, listener: Arc<dyn Listener>) {
    self.0.listeners.lock().unwrap().push(listener);
  }

  fn listeners(&self) -> Vec<Arc<dyn Listener>> {
    self.0.listeners.lock().unwrap().clone()
  }

  /// Sends a message to the other side; false if not connected
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
  pub fn send(&self, message: &[u8]) -> bool {
    let Some(session) = self.0.current.lock().unwrap().clone() else { return false };
    session.send(message).is_ok()
  }

  /// A new connection: replaces the one before (ended without a "lost" for it, nor the
  /// listener's `ended`: the other side answers through the newer one, so what waits for an
  /// answer keeps waiting), tells `Connected`, then `Lost` or `Forgotten` when it ends by itself
  pub fn start(&self, side: Side, sender: Sender, mut receiver: Receiver, tell: Tell) -> io::Result<()> {
    receiver.set_timeout(Some(LOST))?;
    let id = self.0.next.fetch_add(1, Ordering::Relaxed);
    let session = Arc::new(Session {
      id,
      closer: sender.closer()?,
      sender: Mutex::new(sender),
      closed: AtomicBool::new(false),
      stop: Default::default(),
      pings: Mutex::default(),
      heard: Mutex::new(Heard { at: Instant::now(), quiet: false }),
    });
    {
      let _telling = self.0.telling.lock().unwrap();
      let old = self.0.current.lock().unwrap().replace(session.clone());
      if let Some(old) = old {
        old.close();
      }
      tell(Event::Connected);
      for listener in self.listeners() {
        listener.connected();
      }
    }

    // The PC's checks, and on both sides Quiet: sleeps until the next one is due (or the
    // connection closes), instead of looking several times a second
    let alive = session.clone();
    let checks = side == Side::Pc;
    let watch_tell = tell.clone();
    std::thread::spawn(move || {
      let mut checked = Instant::now();
      loop {
        let due = if checks { alive.quiet_due().min(checked + CHECK) } else { alive.quiet_due() };
        if !alive.wait(due) {
          return;
        }
        if checks && checked.elapsed() >= CHECK {
          if alive.send(&[CHECK_PC]).is_err() {
            return alive.close();
          }
          checked = Instant::now();
        }
        alive.check_quiet(&watch_tell);
      }
    });

    let links = self.clone();
    std::thread::spawn(move || {
      let mut forgotten = false;
      while let Ok(message) = receiver.receive() {
        session.on_message(&tell);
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
            // Not the link's own: the listeners' (or a newer version's, skipped by all)
            for listener in links.listeners() {
              listener.message(&message);
            }
          }
        }
      }
      session.close();
      let telling = links.0.telling.lock().unwrap();
      if links.take(Some(session.id)).is_some() {
        links.ended();
        if forgotten {
          drop(telling);
          tell(Event::Forgotten);
        } else {
          tell(Event::Lost);
        }
      }
    });
    Ok(())
  }

  fn ended(&self) {
    for listener in self.listeners() {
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

  /// A connection is up (maybe quiet): no need to make another
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone's keeper
  pub fn connected(&self) -> bool {
    self.0.current.lock().unwrap().is_some()
  }

  /// Up and not quiet: what the page shows as connected
  pub fn answering(&self) -> bool {
    self.0.current.lock().unwrap().as_ref().is_some_and(|session| !session.quiet())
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
    let _telling = self.0.telling.lock().unwrap();
    let Some(session) = self.take(None) else { return false };
    let told = session.send(&[FORGET]).is_ok();
    session.close();
    self.ended();
    told
  }

  /// Ends the connection without telling anything (the phone going to the background, the PC
  /// pairing another phone): the page is told `Lost`
  pub fn end(&self, tell: &Tell) {
    let _telling = self.0.telling.lock().unwrap();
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
      let (_, sender, receiver) = accept(stream, &[KEY]).unwrap();
      (sender, receiver)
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
    assert_eq!(next(&told), Event::Quiet);
    assert!(started.elapsed() >= QUIET - Duration::from_millis(100));
    assert!(pc.connected() && !pc.answering());
    assert_eq!(next(&told), Event::Lost);
    assert!(started.elapsed() >= LOST - Duration::from_millis(100));
    assert!(!pc.connected());
  }

  #[test]
  fn a_late_answer_comes_back() {
    // The phone's halves answer the PC's first check only once the PC has gone quiet
    let ((pc_out, pc_in), (mut phone_out, mut phone_in)) = halves();
    let (tell, told) = recorder();
    let pc = Links::default();
    pc.start(Side::Pc, pc_out, pc_in, tell).unwrap();
    assert_eq!(next(&told), Event::Connected);
    assert_eq!(phone_in.receive().unwrap(), vec![CHECK_PC]);
    assert_eq!(next(&told), Event::Quiet);
    assert!(!pc.answering());
    phone_out.send(&[ANSWER]).unwrap();
    assert_eq!(next(&told), Event::Back);
    assert!(pc.answering());
    // Then answering in time: no more Quiet
    let answering = thread::spawn(move || {
      while let Ok(message) = phone_in.receive() {
        if message == [CHECK_PC] && phone_out.send(&[ANSWER]).is_err() {
          break;
        }
      }
    });
    assert!(told.recv_timeout(LOST * 2).is_err());
    assert!(pc.answering());
    pc.forget();
    answering.join().unwrap();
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
    assert_eq!(next(&told), Event::Quiet);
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

  // A part slow to hear about the end (the notifications' windows being told), and a phone back at
  // once: what's told last must be that it's connected
  #[test]
  fn back_at_once_ends_connected() {
    struct Slow(Mutex<mpsc::Sender<&'static str>>);
    impl Listener for Slow {
      fn connected(&self) {
        self.0.lock().unwrap().send("connected").unwrap();
      }
      fn message(&self, _: &[u8]) {}
      fn ended(&self) {
        thread::sleep(Duration::from_millis(300));
        self.0.lock().unwrap().send("ended").unwrap();
      }
    }
    let (heard, parts) = mpsc::channel();
    let ((pc_out, pc_in), (phone_out, _phone_in)) = halves();
    let (tell, told) = recorder();
    let pc = Links::default();
    pc.listen(Arc::new(Slow(Mutex::new(heard))));
    pc.start(Side::Pc, pc_out, pc_in, tell.clone()).unwrap();
    phone_out.close();
    while pc.connected() {
      thread::sleep(Duration::from_millis(5));
    }
    let ((pc_out, pc_in), _phone) = halves();
    pc.start(Side::Pc, pc_out, pc_in, tell).unwrap();
    thread::sleep(Duration::from_millis(400));
    assert_eq!(parts.try_iter().collect::<Vec<_>>(), vec!["connected", "ended", "connected"]);
    assert_eq!(told.try_iter().take(3).collect::<Vec<_>>(), vec![Event::Connected, Event::Lost, Event::Connected]);
  }
}
