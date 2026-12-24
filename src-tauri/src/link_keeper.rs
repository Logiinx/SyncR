// The phone keeping its link with the PC (phase 3, step 1): connecting, trying again, finding
// the PC at a new address, forgetting when the PC no longer knows this phone. It needs no page:
// it's wanted while the app's page shows (link_wanted in phone_service.rs) or while Android runs
// SyncR's notification reader (LinkReader.kt, through link_android.rs), which keeps it going with
// SyncR closed. The pairing is kept by Android (PairingStore.kt); every save of it goes through
// here, so a save from the page and one from here can't cross. The live connection itself is
// link_session.rs.
//
// When it tries: as soon as it's wanted (and paired), then every 30 s while not connected and
// the page shows, every 2 min in the background (counted while the phone is awake: its timers
// wait in deep sleep). Also at once when something may have brought the PC back in reach (a
// notification, the screen turned on, the Wi-Fi back, the PC knocking: nudge), at most once every
// 10 s.
// "Refused" (the PC answered but doesn't know this key) twice in a row, 3 s apart = forgotten on
// the PC (once could be a broken connection). "Unreachable": the PC may have another address on
// the Wi-Fi, so the PCs found are tried with the key (only ours accepts it) and the new address
// is kept.

use crate::link_session::{Event, Links, Side, Tell};
use crate::phone_link::{self, Key, Receiver, Sender};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::io;
use std::net::SocketAddr;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime};

// Shorter in tests, so they don't wait 30 s
const RETRY: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(30) };
const REFUSED_RETRY: Duration = if cfg!(test) { Duration::from_millis(100) } else { Duration::from_secs(3) };
const BACKGROUND_RETRY: Duration = if cfg!(test) { Duration::from_millis(1500) } else { Duration::from_secs(120) };
const NUDGE_GAP: Duration = if cfg!(test) { Duration::from_millis(200) } else { Duration::from_secs(10) };

/// Who wants the link up: the page while it shows, the notification reader while Android runs it,
/// a text being sent from Share or the tile (phone_clipboard.rs; counted: several can overlap)
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum By {
  Page,
  #[cfg_attr(not(target_os = "android"), allow(dead_code))] // Android's reader only
  Reader,
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone app only
  Sender,
}

/// What the keeper needs from around it: Android's storage, the Wi-Fi, the page
pub trait Outside: Send + Sync + 'static {
  /// The stored pairing (JSON, as phoneLink.ts writes it), None if not paired
  fn load(&self) -> Result<Option<String>, String>;
  /// Saves it (None removes it)
  fn save(&self, pairing: Option<&str>) -> Result<(), String>;
  /// The PCs answering on the Wi-Fi: (address, name)
  fn find(&self) -> Vec<(SocketAddr, String)>;
  /// The link's events, for the page (if there is one)
  fn tell(&self, event: Event);
  /// The PC answered at another address: the new pairing (JSON), for the page
  fn moved(&self, pairing: &str);
}

// The pairing as stored (phoneLink.ts' Pairing)
#[derive(Serialize, Deserialize, Clone)]
struct Stored {
  key: String,
  name: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  address: Option<String>,
}

// ... and ready to connect with
#[derive(Clone)]
struct Paired {
  stored: Stored,
  key: Key,
  address: SocketAddr,
}

fn parse(text: Option<&str>) -> Option<Paired> {
  let stored: Stored = serde_json::from_str(text?).map_err(|error| log::info!("phone link: pairing unreadable: {error}")).ok()?;
  let key = STANDARD.decode(&stored.key).ok().and_then(|bytes| Key::try_from(bytes.as_slice()).ok())?;
  let address = stored.address.as_deref()?.parse().ok()?;
  Some(Paired { stored, key, address })
}

#[derive(Default)]
struct State {
  loaded: bool,
  pairing: Option<Paired>,
  page: bool,   // the page shows
  reader: bool, // the notification reader runs
  senders: u32, // texts being sent
  due: Option<Instant>, // the next try (None: none planned)
  // The last try's start, by the clock (it goes on in deep sleep; Instant doesn't): the nudges' gap
  tried: Option<SystemTime>,
  refused: u8,
  version: u64, // a change of the pairing or of "wanted": a try started before it is dropped
}

impl State {
  fn wanted(&self) -> bool {
    self.page || self.reader || self.senders > 0
  }

  // How long until the next try while not connected
  fn pace(&self) -> Duration {
    if self.page { RETRY } else { BACKGROUND_RETRY }
  }
}

pub struct Keeper {
  state: Mutex<State>,
  wake: Condvar,
  // Held while a change of the pairing or of "wanted" is made, and from a try's last check to
  // its link starting: a try can't start a link right after it stopped being wanted
  turn: Mutex<()>,
  links: Links,
  outside: Box<dyn Outside>,
  tell: Tell, // for link_session.rs: its events come here first
}

impl Keeper {
  /// The keeper and its thread, for the whole life of the app
  pub fn start(links: Links, outside: impl Outside) -> Arc<Keeper> {
    let keeper = Arc::new_cyclic(|me: &Weak<Keeper>| {
      let me = me.clone();
      Keeper {
        state: Mutex::default(),
        wake: Condvar::new(),
        turn: Mutex::new(()),
        links,
        outside: Box::new(outside),
        tell: Arc::new(move |event| {
          if let Some(keeper) = me.upgrade() {
            keeper.heard(event);
          }
        }),
      }
    });
    let running = keeper.clone();
    std::thread::spawn(move || running.run());
    keeper
  }

  /// The link, for the app's commands (Ping, Forget, connected?)
  #[cfg_attr(not(target_os = "android"), allow(dead_code))] // the phone app only
  pub fn links(&self) -> Links {
    self.links.clone()
  }

  /// The PC's address and the pairing's key, for a file connection (phone_files.rs); None if not
  /// paired
  #[cfg_attr(not(target_os = "android"), allow(dead_code))] // the phone app only
  pub fn target(&self) -> Option<(SocketAddr, Key)> {
    self.load_once();
    let state = self.state.lock().unwrap();
    state.pairing.as_ref().map(|paired| (paired.address, paired.key))
  }

  /// Should the link be up, for the page (it shows) or the reader (Android runs it)? Wanted by
  /// neither: the link ends, no more tries. The page showing again tries at once.
  pub fn want(&self, by: By, on: bool) {
    if on {
      self.load_once();
    }
    let _turn = self.turn.lock().unwrap();
    let mut state = self.state.lock().unwrap();
    let was = state.wanted();
    // The page showing again or a send starting: tries at once, even while the reader keeps the
    // link wanted (it tries only every 2 min in the background)
    let shown = on && match by {
      By::Page => !state.page,
      By::Reader => false,
      By::Sender => true,
    };
    match by {
      By::Page => state.page = on,
      By::Reader => state.reader = on,
      By::Sender if on => state.senders += 1,
      By::Sender => state.senders = state.senders.saturating_sub(1),
    }
    let wanted = state.wanted();
    if was == wanted {
      if shown && state.pairing.is_some() && !self.links.connected() {
        state.due = Some(Instant::now());
        self.wake.notify_all();
      }
      return;
    }
    state.version += 1;
    state.refused = 0;
    if wanted {
      state.due = Some(Instant::now());
      self.wake.notify_all();
    } else {
      state.due = None;
      drop(state);
      self.links.end(&self.tell);
    }
  }

  /// Something may have brought the PC back in reach (a notification, the screen turned on, the
  /// Wi-Fi back): tries at once if wanted and not connected, unless a try started less than 10 s
  /// ago
  #[cfg_attr(not(target_os = "android"), allow(dead_code))] // Android's reader only
  pub fn nudge(&self) {
    let mut state = self.state.lock().unwrap();
    let recent = state.tried.and_then(|tried| tried.elapsed().ok()).is_some_and(|since| since < NUDGE_GAP);
    if state.wanted() && state.pairing.is_some() && !recent && !self.links.connected() {
      state.due = Some(Instant::now());
      self.wake.notify_all();
    }
  }

  /// The PC knocked (phone_link::knock: it just started, was unlocked or woke up): like a nudge,
  /// and a link gone quiet is ended first, as the PC isn't on it any more. A live one stays (a
  /// knock carries no proof it's from our PC).
  #[cfg_attr(not(target_os = "android"), allow(dead_code))] // Android's knock listener only
  pub fn knocked(&self) {
    if self.links.connected() && !self.links.answering() {
      self.links.end(&self.tell);
    }
    self.nudge();
  }

  /// Saves the pairing (JSON; None: forgotten), then connects with it if wanted. A new key ends
  /// the link with the old one.
  pub fn save(&self, pairing: Option<String>) -> Result<(), String> {
    let _turn = self.turn.lock().unwrap();
    self.outside.save(pairing.as_deref())?;
    let pairing = parse(pairing.as_deref());
    let old_key = self.state.lock().unwrap().pairing.as_ref().map(|old| old.key);
    if old_key != pairing.as_ref().map(|new| new.key) {
      self.links.end(&self.tell);
    }
    let mut state = self.state.lock().unwrap();
    state.loaded = true;
    state.version += 1;
    state.refused = 0;
    state.due = (state.wanted() && pairing.is_some() && !self.links.connected()).then(Instant::now);
    state.pairing = pairing;
    self.wake.notify_all();
    Ok(())
  }

  // The stored pairing, read the first time the link is wanted (the page has moved an old one
  // by then). Failed: tried again the next time.
  fn load_once(&self) {
    if self.state.lock().unwrap().loaded {
      return;
    }
    match self.outside.load() {
      Ok(text) => {
        let _turn = self.turn.lock().unwrap();
        let mut state = self.state.lock().unwrap();
        if !state.loaded {
          state.pairing = parse(text.as_deref());
          state.loaded = true;
        }
      }
      Err(error) => log::info!("phone link: pairing could not be read: {error}"),
    }
  }

  fn run(&self) {
    loop {
      let (paired, version) = self.next_try();
      match phone_link::connect(paired.address, &paired.key) {
        Ok((sender, receiver)) => self.connected(version, None, sender, receiver),
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => self.refused(version),
        Err(_) => self.elsewhere(&paired, version),
      }
    }
  }

  // Waits until a try is due: wanted, paired, not connected, its time come
  fn next_try(&self) -> (Paired, u64) {
    let mut state = self.state.lock().unwrap();
    loop {
      let ready = state.wanted() && state.pairing.is_some() && !self.links.connected();
      match state.due {
        Some(due) if ready => {
          let now = Instant::now();
          if now >= due {
            state.due = None;
            state.tried = Some(SystemTime::now());
            return (state.pairing.clone().unwrap(), state.version);
          }
          state = self.wake.wait_timeout(state, due - now).unwrap().0;
        }
        _ => state = self.wake.wait(state).unwrap(),
      }
    }
  }

  // A try worked: the link starts, unless it stopped being wanted meanwhile (or the pairing
  // changed). `moved`: found at another address, kept from now on.
  fn connected(&self, version: u64, moved: Option<Paired>, sender: Sender, receiver: Receiver) {
    let _turn = self.turn.lock().unwrap();
    {
      let mut state = self.state.lock().unwrap();
      if state.version != version || !state.wanted() {
        return; // dropping the halves closes the connection
      }
      if let Some(moved) = moved {
        let text = serde_json::to_string(&moved.stored).unwrap_or_default();
        if let Err(error) = self.outside.save(Some(&text)) {
          log::info!("phone link: new address not saved: {error}");
        }
        self.outside.moved(&text);
        state.pairing = Some(moved);
      }
    }
    if let Err(error) = self.links.start(Side::Phone, sender, receiver, self.tell.clone()) {
      log::info!("phone link failed: {error}");
      self.later(version, None);
    }
  }

  fn refused(&self, version: u64) {
    let mut state = self.state.lock().unwrap();
    if state.version != version {
      return;
    }
    state.refused += 1;
    if state.refused < 2 {
      drop(state);
      return self.later(version, Some(REFUSED_RETRY));
    }
    drop(state);
    if self.forgotten(Some(version)) {
      self.outside.tell(Event::Forgotten);
    }
  }

  // Not reachable where it was: another PC found on the Wi-Fi that takes the key is ours
  fn elsewhere(&self, paired: &Paired, version: u64) {
    self.state.lock().unwrap().refused = 0;
    for (address, name) in self.outside.find() {
      if address == paired.address || self.state.lock().unwrap().version != version {
        continue;
      }
      let Ok((sender, receiver)) = phone_link::connect(address, &paired.key) else { continue };
      let mut moved = paired.clone();
      moved.address = address;
      moved.stored.address = Some(address.to_string());
      moved.stored.name = name;
      return self.connected(version, Some(moved), sender, receiver);
    }
    self.later(version, None);
  }

  // The next try in `wait` (None: at the usual pace, or at once if asked for during this try: a send
  // starting, the page showing)
  fn later(&self, version: u64, wait: Option<Duration>) {
    let mut state = self.state.lock().unwrap();
    if state.version == version && state.wanted() && (wait.is_some() || state.due.is_none()) {
      state.due = Some(Instant::now() + wait.unwrap_or(state.pace()));
      self.wake.notify_all();
    }
  }

  // The PC forgot this phone: the pairing goes. Only if still `version`, when given. True if it
  // was there.
  fn forgotten(&self, version: Option<u64>) -> bool {
    let _turn = self.turn.lock().unwrap();
    {
      let mut state = self.state.lock().unwrap();
      if version.is_some_and(|version| version != state.version) || state.pairing.is_none() {
        return false;
      }
      state.pairing = None;
      state.version += 1;
      state.refused = 0;
      state.due = None;
    }
    if let Err(error) = self.outside.save(None) {
      log::info!("phone link: forgotten pairing not removed: {error}");
    }
    true
  }

  // The link's events (link_session.rs), then passed on to the page
  fn heard(&self, event: Event) {
    match event {
      Event::Connected => {
        let mut state = self.state.lock().unwrap();
        state.due = None;
        state.refused = 0;
      }
      Event::Lost => {
        let mut state = self.state.lock().unwrap();
        if state.wanted() {
          state.due = Some(Instant::now() + state.pace());
          self.wake.notify_all();
        }
      }
      Event::Forgotten => {
        self.forgotten(None);
      }
      Event::Pinged | Event::Quiet | Event::Back => {}
    }
    self.outside.tell(event);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::phone_link::{accept, read_mode, LINK};
  use std::net::TcpListener;
  use std::sync::atomic::{AtomicUsize, Ordering};
  use std::sync::mpsc;
  use std::thread;

  const KEY: Key = [7; 32];

  #[derive(Debug, PartialEq)]
  enum Told {
    Event(Event),
    Saved(Option<String>),
    Moved(String),
  }

  struct Fake {
    stored: Mutex<Option<String>>,
    found: Mutex<Vec<(SocketAddr, String)>>,
    finds: AtomicUsize,
    find_time: Mutex<Duration>, // how long looking takes
    told: Mutex<mpsc::Sender<Told>>,
  }

  #[derive(Clone)]
  struct Around(Arc<Fake>);

  impl Outside for Around {
    fn load(&self) -> Result<Option<String>, String> {
      Ok(self.0.stored.lock().unwrap().clone())
    }
    fn save(&self, pairing: Option<&str>) -> Result<(), String> {
      *self.0.stored.lock().unwrap() = pairing.map(str::to_string);
      self.0.told.lock().unwrap().send(Told::Saved(pairing.map(str::to_string))).unwrap();
      Ok(())
    }
    fn find(&self) -> Vec<(SocketAddr, String)> {
      self.0.finds.fetch_add(1, Ordering::SeqCst);
      let found = self.0.found.lock().unwrap().clone();
      thread::sleep(*self.0.find_time.lock().unwrap());
      found
    }
    fn tell(&self, event: Event) {
      self.0.told.lock().unwrap().send(Told::Event(event)).unwrap();
    }
    fn moved(&self, pairing: &str) {
      self.0.told.lock().unwrap().send(Told::Moved(pairing.to_string())).unwrap();
    }
  }

  fn pairing(address: SocketAddr, name: &str) -> String {
    let stored = Stored { key: STANDARD.encode(KEY), name: name.to_string(), address: Some(address.to_string()) };
    serde_json::to_string(&stored).unwrap()
  }

  // A keeper with `stored` as the saved pairing, and what it tells
  fn keeper(stored: Option<String>, found: Vec<(SocketAddr, String)>) -> (Arc<Keeper>, Around, mpsc::Receiver<Told>) {
    let (to, told) = mpsc::channel();
    let around = Around(Arc::new(Fake {
      stored: Mutex::new(stored),
      found: Mutex::new(found),
      finds: AtomicUsize::new(0),
      find_time: Mutex::default(),
      told: Mutex::new(to),
    }));
    (Keeper::start(Links::default(), around.clone()), around, told)
  }

  fn next(told: &mpsc::Receiver<Told>) -> Told {
    told.recv_timeout(Duration::from_secs(10)).unwrap()
  }

  fn quiet(told: &mpsc::Receiver<Told>, wait: Duration) {
    assert_eq!(told.recv_timeout(wait).ok(), None);
  }

  // A PC on this machine that knows `key`: its address, its link, how many connections came
  struct Pc {
    address: SocketAddr,
    links: Links,
    tries: Arc<AtomicUsize>,
  }

  fn pc(key: Key) -> Pc {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let links = Links::default();
    let tries = Arc::new(AtomicUsize::new(0));
    let (pc_links, pc_tries) = (links.clone(), tries.clone());
    thread::spawn(move || {
      for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        pc_tries.fetch_add(1, Ordering::SeqCst);
        if read_mode(&mut stream).ok() != Some(LINK) {
          continue;
        }
        if let Ok((_, sender, receiver)) = accept(stream, &[key]) {
          pc_links.start(Side::Pc, sender, receiver, Arc::new(|_| {})).unwrap();
        }
      }
    });
    Pc { address, links, tries }
  }

  impl Pc {
    // Its link once up: the phone says Connected when its half is done, the PC starts its own a
    // moment later
    fn up(&self) -> &Links {
      let started = Instant::now();
      while !self.links.connected() {
        assert!(started.elapsed() < Duration::from_secs(5), "the PC's link never started");
        thread::sleep(Duration::from_millis(10));
      }
      &self.links
    }
  }

  // A PC that takes the key, then says nothing: the phone's link goes quiet. Its address and
  // how many connections came.
  fn silent_pc() -> (SocketAddr, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let tries = Arc::new(AtomicUsize::new(0));
    let counted = tries.clone();
    thread::spawn(move || {
      let mut held = Vec::new();
      for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        counted.fetch_add(1, Ordering::SeqCst);
        if read_mode(&mut stream).ok() == Some(LINK) {
          held.extend(accept(stream, &[KEY]).ok());
        }
      }
    });
    (address, tries)
  }

  // An address where nothing answers (a port opened, then closed)
  fn nobody() -> SocketAddr {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap()
  }

  #[test]
  fn connects_only_while_wanted() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    quiet(&told, RETRY);
    assert_eq!(pc.tries.load(Ordering::SeqCst), 0);
    keeper.want(By::Page, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    keeper.want(By::Page, false);
    assert_eq!(next(&told), Told::Event(Event::Lost));
    quiet(&told, RETRY * 2);
    assert_eq!(pc.tries.load(Ordering::SeqCst), 1);
    assert!(!keeper.links.connected());
  }

  #[test]
  fn tries_again_after_a_lost_link() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Page, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    let lost = Instant::now();
    pc.up().end(&(Arc::new(|_| {}) as Tell));
    assert_eq!(next(&told), Told::Event(Event::Lost));
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert!(lost.elapsed() >= RETRY);
  }

  #[test]
  fn refused_twice_forgets() {
    let pc = pc([8; 32]); // paired with another phone since
    let (keeper, around, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Page, true);
    assert_eq!(next(&told), Told::Saved(None));
    assert_eq!(next(&told), Told::Event(Event::Forgotten));
    quiet(&told, RETRY * 2);
    assert_eq!(pc.tries.load(Ordering::SeqCst), 2);
    assert_eq!(*around.0.stored.lock().unwrap(), None);
  }

  #[test]
  fn finds_the_pc_at_its_new_address() {
    let pc = pc(KEY);
    let other = self::pc([8; 32]); // another PC with SyncR on the Wi-Fi
    let old = nobody();
    let found = vec![(old, "Desk".to_string()), (other.address, "Laptop".to_string()), (pc.address, "Desk 2".to_string())];
    let (keeper, around, told) = keeper(Some(pairing(old, "Desk")), found);
    keeper.want(By::Page, true);
    let moved = pairing(pc.address, "Desk 2");
    assert_eq!(next(&told), Told::Saved(Some(moved.clone())));
    assert_eq!(next(&told), Told::Moved(moved.clone()));
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert_eq!(*around.0.stored.lock().unwrap(), Some(moved));
    assert_eq!(other.tries.load(Ordering::SeqCst), 1);
  }

  #[test]
  fn keeps_looking_while_unreachable() {
    let (keeper, around, told) = keeper(Some(pairing(nobody(), "Desk")), vec![]);
    keeper.want(By::Page, true);
    let started = Instant::now();
    while around.0.finds.load(Ordering::SeqCst) < 2 {
      assert!(started.elapsed() < Duration::from_secs(20));
      thread::sleep(Duration::from_millis(50));
    }
    assert!(started.elapsed() >= RETRY);
    assert!(told.try_recv().is_err());
  }

  #[test]
  fn forgotten_on_the_pc() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Page, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert!(pc.up().forget());
    assert_eq!(next(&told), Told::Saved(None));
    assert_eq!(next(&told), Told::Event(Event::Forgotten));
    quiet(&told, RETRY * 2);
    assert!(!keeper.links.connected());
  }

  #[test]
  fn a_new_pairing_connects_at_once() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(None, vec![]);
    keeper.want(By::Page, true);
    quiet(&told, RETRY);
    let text = pairing(pc.address, "Desk");
    keeper.save(Some(text.clone())).unwrap();
    assert_eq!(next(&told), Told::Saved(Some(text)));
    assert_eq!(next(&told), Told::Event(Event::Connected));
    // Forgotten here (Settings): no more tries
    keeper.links.forget();
    keeper.save(None).unwrap();
    assert_eq!(next(&told), Told::Saved(None));
    quiet(&told, RETRY * 2);
    assert_eq!(pc.tries.load(Ordering::SeqCst), 1);
  }

  #[test]
  fn the_reader_keeps_it_when_the_page_hides() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Page, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    keeper.want(By::Reader, true);
    keeper.want(By::Page, false);
    quiet(&told, RETRY * 2);
    assert!(keeper.links.connected());
    keeper.want(By::Reader, false);
    assert_eq!(next(&told), Told::Event(Event::Lost));
    assert_eq!(pc.tries.load(Ordering::SeqCst), 1);
  }

  #[test]
  fn the_background_tries_less_often() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Reader, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    let lost = Instant::now();
    pc.up().end(&(Arc::new(|_| {}) as Tell));
    assert_eq!(next(&told), Told::Event(Event::Lost));
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert!(lost.elapsed() >= BACKGROUND_RETRY);
  }

  #[test]
  fn a_nudge_tries_at_once() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Reader, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    thread::sleep(NUDGE_GAP);
    pc.up().end(&(Arc::new(|_| {}) as Tell));
    assert_eq!(next(&told), Told::Event(Event::Lost));
    let lost = Instant::now();
    keeper.nudge();
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert!(lost.elapsed() < BACKGROUND_RETRY / 2);
  }

  #[test]
  fn a_knock_keeps_a_live_link() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Reader, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    thread::sleep(NUDGE_GAP);
    keeper.knocked();
    quiet(&told, RETRY);
    assert_eq!(pc.tries.load(Ordering::SeqCst), 1);
  }

  #[test]
  fn a_knock_replaces_a_quiet_link() {
    let (address, tries) = silent_pc();
    let (keeper, _, told) = keeper(Some(pairing(address, "Desk")), vec![]);
    keeper.want(By::Reader, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert_eq!(next(&told), Told::Event(Event::Quiet)); // the last try is older than the gap by now
    keeper.knocked();
    assert_eq!(next(&told), Told::Event(Event::Lost));
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert_eq!(tries.load(Ordering::SeqCst), 2);
  }

  #[test]
  fn a_send_tries_at_once_and_ends_the_link_after() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Sender, true);
    keeper.want(By::Sender, true); // a second one overlapping
    assert_eq!(next(&told), Told::Event(Event::Connected));
    keeper.want(By::Sender, false);
    quiet(&told, RETRY);
    assert!(keeper.links.connected());
    keeper.want(By::Sender, false);
    assert_eq!(next(&told), Told::Event(Event::Lost));
  }

  #[test]
  fn a_send_doesnt_wait_for_the_background_pace() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Reader, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    pc.up().end(&(Arc::new(|_| {}) as Tell));
    assert_eq!(next(&told), Told::Event(Event::Lost));
    let lost = Instant::now();
    keeper.want(By::Sender, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert!(lost.elapsed() < BACKGROUND_RETRY / 2);
    keeper.want(By::Sender, false);
    quiet(&told, RETRY);
    assert!(keeper.links.connected()); // the reader still wants it
  }

  #[test]
  fn nudges_right_after_a_try_wait() {
    let pc = pc(KEY);
    let (keeper, _, told) = keeper(Some(pairing(pc.address, "Desk")), vec![]);
    keeper.want(By::Reader, true);
    assert_eq!(next(&told), Told::Event(Event::Connected));
    let lost = Instant::now();
    pc.up().end(&(Arc::new(|_| {}) as Tell));
    assert_eq!(next(&told), Told::Event(Event::Lost));
    keeper.nudge(); // the last try just started: not again yet, the usual pace
    assert_eq!(next(&told), Told::Event(Event::Connected));
    assert!(lost.elapsed() >= BACKGROUND_RETRY);
  }

  #[test]
  fn a_send_during_a_failing_try_tries_again_at_once() {
    // The PC's old address fails at once (port 0), then looking for it takes a moment: the send
    // comes meanwhile, and the PC is back on the Wi-Fi right after
    let pc = pc(KEY);
    let (keeper, around, told) = keeper(Some(pairing("127.0.0.1:0".parse().unwrap(), "Desk")), vec![]);
    *around.0.find_time.lock().unwrap() = Duration::from_millis(300);
    keeper.want(By::Reader, true);
    while around.0.finds.load(Ordering::SeqCst) == 0 {
      thread::sleep(Duration::from_millis(5));
    }
    thread::sleep(Duration::from_millis(50));
    around.0.found.lock().unwrap().push((pc.address, "Desk".to_string()));
    let asked = Instant::now();
    keeper.want(By::Sender, true);
    while next(&told) != Told::Event(Event::Connected) {}
    assert!(asked.elapsed() < BACKGROUND_RETRY, "{:?}", asked.elapsed());
  }
}
