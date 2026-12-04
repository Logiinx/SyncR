// The phone's notifications on the PC (phase 3), sent over the link (link_session.rs). The phone
// keeps every notification its reader sees (LinkReader.kt, through link_android.rs) and sends
// only the apps the PC's filter lets through: the PC sends the filter at each connection, the
// phone answers with everything it shows now, then each change. A dismiss on either side is told
// to the other. Nothing is stored on disk on either side: memory only.
//
// Messages (first byte, then JSON or text), next to the link's own (link_session.rs):
// PC → phone: FILTER, DISMISS, APPS · phone → PC: START, POSTED…, DONE (a full list), POSTED,
// REMOVED, APP (an app's name and icon, before its first notification), APP_LIST.

use crate::link_session::{Links, Listener};
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "android", test))]
use std::collections::HashSet;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
#[cfg(any(target_os = "android", test))]
use std::time::{SystemTime, UNIX_EPOCH};

const FILTER: u8 = b'N'; // JSON Filter
const DISMISS: u8 = b'X'; // JSON [key]
const APPS: u8 = b'L'; // "send your app list"
const START: u8 = b'R'; // a full list follows (the ones on the PC not in it are gone)
const POSTED: u8 = b'n'; // JSON Notice: new or updated
const DONE: u8 = b'D'; // the full list ended
const REMOVED: u8 = b'x'; // the key, as text
const APP: u8 = b'i'; // JSON App
const APP_LIST: u8 = b'l'; // JSON [AppRow]

/// Notifications pop up on the PC only if they're this recent (no flood of pop-ups after an hour
/// away; user, 2026-12-02)
const FRESH_MS: u64 = 2 * 60 * 1000;

// Size limits (applied on the phone), so one message always fits in the link's frame (64 KB)
#[cfg(any(target_os = "android", test))]
const MAX_TITLE: usize = 200;
#[cfg(any(target_os = "android", test))]
const MAX_LINE: usize = 400;
#[cfg(any(target_os = "android", test))]
const MAX_LINES: usize = 3; // a chat: its last 3 messages
#[cfg(any(target_os = "android", test))]
const MAX_PICTURE: usize = 40 * 1024; // base64

/// Which apps are sent, set on the PC: only `apps`, or all except `apps`
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Filter {
  pub except: bool,
  pub apps: Vec<String>,
}

impl Filter {
  #[cfg(any(target_os = "android", test))]
  fn lets(&self, app: &str) -> bool {
    self.apps.iter().any(|picked| picked == app) != self.except
  }
}

/// One notification, as the PC gets it
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
  pub key: String,
  pub app: String, // the app's package name
  pub title: String,
  pub lines: Vec<String>,
  pub time: i64, // the time it shows (ms since 1970, the phone's clock)
  pub posted: i64, // when it was posted or last updated (the same clock)
  #[serde(default)]
  pub picture: Option<String>, // a contact's photo (base64 PNG), if the app gave one
  pub silent: bool, // in Android's "Silent" part: the list only, never a pop-up
  #[serde(default)]
  pub held: bool, // held back by the phone's Do Not Disturb: the list only, never a pop-up
  #[serde(default)]
  pub age: u64, // ms between `posted` and its sending (the two clocks may differ)
}

/// An app's name and icon (base64 PNG)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct App {
  pub app: String,
  pub name: String,
  #[serde(default)]
  pub icon: Option<String>,
}

/// A row of the phone's app list (for the PC's Settings): `last` = ms since its last
/// notification seen by the reader (since the phone started it)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AppRow {
  pub app: String,
  pub name: String,
  #[serde(default)]
  pub last: Option<u64>,
}

fn message(kind: u8, json: &impl Serialize) -> Vec<u8> {
  let mut bytes = vec![kind];
  bytes.extend(serde_json::to_vec(json).unwrap_or_default());
  bytes
}

fn read<T: for<'a> Deserialize<'a>>(bytes: &[u8]) -> Option<T> {
  serde_json::from_slice(bytes).ok()
}

#[cfg(any(target_os = "android", test))]
fn now_ms() -> i64 {
  SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as i64).unwrap_or(0)
}

#[cfg(any(target_os = "android", test))]
fn cut(text: &str, most: usize) -> String {
  match text.char_indices().nth(most) {
    Some((end, _)) => format!("{}…", &text[..end]),
    None => text.to_string(),
  }
}

#[cfg(any(target_os = "android", test))]
fn small(picture: Option<String>) -> Option<String> {
  picture.filter(|picture| !picture.is_empty() && picture.len() <= MAX_PICTURE)
}

// ---------- On the phone ----------

/// What the phone's reader hands over for each notification (JSON from LinkReader.kt): the
/// notification, plus its app's name and icon
#[cfg(any(target_os = "android", test))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Posted {
  #[serde(flatten)]
  notice: Notice,
  app_name: String,
  #[serde(default)]
  icon: Option<String>,
}

/// What the phone side needs from Android (LinkReader.kt)
#[cfg(any(target_os = "android", test))]
pub trait Android: Send + Sync {
  /// Removes these notifications from the phone (dismissed on the PC)
  fn dismiss(&self, keys: &[String]);
  /// The phone's apps that have a launcher icon: (package, name)
  fn apps(&self) -> Vec<(String, String)>;
}

#[cfg(any(target_os = "android", test))]
#[derive(Default)]
struct OnPhone {
  all: BTreeMap<String, Notice>, // everything the reader sees now, by key
  apps: HashMap<String, App>,
  last: HashMap<String, i64>, // per app: its last notification (ms, the phone's clock)
  filter: Option<Filter>,     // none until the PC sent it on this connection
  sent: HashSet<String>,      // keys on the PC now
  sent_apps: HashSet<String>, // apps whose name and icon the PC has (this connection)
}

#[cfg(any(target_os = "android", test))]
pub struct PhoneSide {
  state: Mutex<OnPhone>,
  links: Links,
  android: Box<dyn Android>,
}

#[cfg(any(target_os = "android", test))]
impl PhoneSide {
  /// Made once per process, listening on the link
  pub fn start(links: Links, android: impl Android + 'static) -> Arc<PhoneSide> {
    let side = Arc::new(PhoneSide { state: Mutex::default(), links: links.clone(), android: Box::new(android) });
    links.listen(side.clone());
    side
  }

  /// A notification posted or updated on the phone (JSON from the reader). Skipped if it
  /// doesn't read.
  pub fn posted(&self, json: &str) {
    let Ok(posted) = serde_json::from_str::<Posted>(json) else {
      return log::info!("phone notifications: a notification didn't read");
    };
    let mut notice = posted.notice;
    notice.title = cut(&notice.title, MAX_TITLE);
    let skip = notice.lines.len().saturating_sub(MAX_LINES);
    notice.lines = notice.lines.iter().skip(skip).map(|line| cut(line, MAX_LINE)).collect();
    notice.picture = small(notice.picture);
    let app = App { app: notice.app.clone(), name: cut(&posted.app_name, MAX_TITLE), icon: small(posted.icon) };

    let mut state = self.state.lock().unwrap();
    state.last.insert(notice.app.clone(), notice.posted);
    state.apps.insert(app.app.clone(), app);
    state.all.insert(notice.key.clone(), notice.clone());
    if state.filter.as_ref().is_some_and(|filter| filter.lets(&notice.app)) {
      self.send(&mut state, &notice);
    }
  }

  /// A notification gone from the phone (swiped, opened, or dismissed from the PC)
  pub fn removed(&self, key: &str) {
    let mut state = self.state.lock().unwrap();
    state.all.remove(key);
    if state.sent.remove(key) {
      self.links.send(&[&[REMOVED], key.as_bytes()].concat());
    }
  }

  /// The reader stopped (notification access turned off): nothing is known any more
  pub fn cleared(&self) {
    let mut state = self.state.lock().unwrap();
    state.all.clear();
    for key in std::mem::take(&mut state.sent) {
      self.links.send(&[&[REMOVED], key.as_bytes()].concat());
    }
  }

  // Sends one notification, its app's name and icon first if the PC doesn't have them yet
  fn send(&self, state: &mut OnPhone, notice: &Notice) {
    if !state.sent_apps.contains(&notice.app) {
      if let Some(app) = state.apps.get(&notice.app) {
        if self.links.send(&message(APP, app)) {
          state.sent_apps.insert(notice.app.clone());
        }
      }
    }
    let mut notice = notice.clone();
    notice.age = (now_ms() - notice.posted).max(0) as u64;
    if self.links.send(&message(POSTED, &notice)) {
      state.sent.insert(notice.key);
    }
  }

  // The PC's filter (at each connection, and when changed there): the full list, again
  fn filtered(&self, filter: Filter) {
    let mut state = self.state.lock().unwrap();
    state.filter = Some(filter.clone());
    state.sent.clear();
    self.links.send(&[START]);
    let shown: Vec<Notice> = state.all.values().filter(|notice| filter.lets(&notice.app)).cloned().collect();
    for notice in shown {
      self.send(&mut state, &notice);
    }
    self.links.send(&[DONE]);
  }

  fn app_list(&self) {
    let found = self.android.apps();
    let state = self.state.lock().unwrap();
    let now = now_ms();
    let rows: Vec<AppRow> = found
      .into_iter()
      .map(|(app, name)| {
        let last = state.last.get(&app).map(|time| (now - time).max(0) as u64);
        AppRow { app, name, last }
      })
      .collect();
    self.links.send(&message(APP_LIST, &rows));
  }
}

#[cfg(any(target_os = "android", test))]
impl Listener for PhoneSide {
  fn connected(&self) {
    // Nothing is sent until the PC says which apps
    let mut state = self.state.lock().unwrap();
    state.filter = None;
    state.sent.clear();
    state.sent_apps.clear();
  }

  fn message(&self, message: &[u8]) {
    let Some((&kind, rest)) = message.split_first() else { return };
    match kind {
      FILTER => {
        if let Some(filter) = read::<Filter>(rest) {
          self.filtered(filter);
        }
      }
      DISMISS => {
        if let Some(keys) = read::<Vec<String>>(rest) {
          self.android.dismiss(&keys);
        }
      }
      APPS => self.app_list(),
      _ => {}
    }
  }

  fn ended(&self) {
    // Nothing to do: sending fails until the next connection, which starts afresh
  }
}

// ---------- On the PC ----------

/// What the PC's side tells the page
#[derive(Debug, PartialEq, Clone)]
pub enum Told {
  /// The list or an app's name/icon changed
  Changed,
  /// A notification to pop up (new, not silent or held, and recent if it waited for the link):
  /// it joins the pop-up's cards
  New(String),
  /// The pop-up's cards changed otherwise (one closed, updated or gone from the phone)
  Popped,
  /// The phone's app list arrived
  Apps(Vec<AppRow>),
}

pub type TellPc = Arc<dyn Fn(Told) + Send + Sync>;

#[derive(Default)]
struct OnPc {
  list: BTreeMap<String, Notice>,
  incoming: Option<BTreeMap<String, Notice>>, // a full list being received
  apps: HashMap<String, App>,
  seen: HashMap<String, i64>, // key → its `posted`: popped up (or skipped) already
  // The PC pop-up's cards: copies, kept while the link is down (user, 2026-12-04) until closed
  // there or, once linked again, gone from the phone
  popped: BTreeMap<String, Notice>,
  filter: Filter,
}

/// The PC's list of the phone's notifications (memory only), for the page
#[cfg_attr(target_os = "android", allow(dead_code))] // the PC's half
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Shown {
  pub notices: Vec<Notice>,
  pub apps: Vec<App>, // the apps of these notices
}

pub struct PcSide {
  state: Mutex<OnPc>,
  links: Links,
  tell: Mutex<Option<TellPc>>,
}

#[cfg_attr(target_os = "android", allow(dead_code))] // the PC's half
impl PcSide {
  /// Made once, listening on the link. Until step 6's Settings, the release app lets no app
  /// through ("only the apps I pick", none picked yet), a dev build and the test app all (the
  /// test app at start, `pc::tell_page`).
  pub fn start(links: Links) -> Arc<PcSide> {
    let filter = Filter { except: cfg!(debug_assertions), apps: vec![] };
    let state = OnPc { filter, ..OnPc::default() };
    let side = Arc::new(PcSide { state: Mutex::new(state), links: links.clone(), tell: Mutex::default() });
    links.listen(side.clone());
    side
  }

  /// Who hears the changes (the page's events)
  pub fn tell_to(&self, tell: TellPc) {
    *self.tell.lock().unwrap() = Some(tell);
  }

  fn tell(&self, told: Told) {
    let tell = self.tell.lock().unwrap().clone();
    if let Some(tell) = tell {
      tell(told);
    }
  }

  /// The notifications now, newest first, with their apps
  pub fn shown(&self) -> Shown {
    let state = self.state.lock().unwrap();
    Self::with_apps(&state, state.list.values())
  }

  /// The pop-up's cards now, newest first, with their apps
  pub fn popped(&self) -> Shown {
    let state = self.state.lock().unwrap();
    Self::with_apps(&state, state.popped.values())
  }

  fn with_apps<'a>(state: &OnPc, notices: impl Iterator<Item = &'a Notice>) -> Shown {
    let mut notices: Vec<Notice> = notices.cloned().collect();
    notices.sort_by(|a, b| b.posted.cmp(&a.posted).then_with(|| a.key.cmp(&b.key)));
    let mut apps: Vec<App> = vec![];
    for notice in &notices {
      if !apps.iter().any(|app| app.app == notice.app) {
        if let Some(app) = state.apps.get(&notice.app) {
          apps.push(app.clone());
        }
      }
    }
    Shown { notices, apps }
  }

  /// Dismissed on the PC (the 📱 list or the pop-up): gone from both at once, and from the phone
  /// (not connected: from the PC only)
  pub fn dismiss(&self, keys: Vec<String>) {
    let popped = {
      let mut state = self.state.lock().unwrap();
      let mut popped = false;
      for key in &keys {
        state.list.remove(key);
        popped |= state.popped.remove(key).is_some();
      }
      popped
    };
    self.links.send(&message(DISMISS, &keys));
    self.tell(Told::Changed);
    if popped {
      self.tell(Told::Popped);
    }
  }

  /// Faded in the pop-up: gone from it, still on the phone and in the 📱 list
  pub fn close_popped(&self, keys: Vec<String>) {
    let closed = {
      let mut state = self.state.lock().unwrap();
      keys.iter().filter(|key| state.popped.remove(*key).is_some()).count() > 0
    };
    if closed {
      self.tell(Told::Popped);
    }
  }

  /// Asks the phone for its app list (answered with `Told::Apps`); false if not connected
  pub fn ask_apps(&self) -> bool {
    self.links.send(&[APPS])
  }

  /// A new filter (step 6's Settings): sent to the phone, which answers with its full list
  pub fn set_filter(&self, filter: Filter) {
    self.state.lock().unwrap().filter = filter.clone();
    self.links.send(&message(FILTER, &filter));
  }

  // One notification arrived. True if it should pop up: not silent or held by Do Not Disturb,
  // not popped up before in this version, and recent. Also for one sent live: the phone's reader
  // may start while the link is up (access just allowed) and hand over all it shows, old ones
  // included. A new one joins the pop-up's cards; one already there is updated.
  fn arrived(state: &mut OnPc, notice: Notice) -> bool {
    let before = state.seen.insert(notice.key.clone(), notice.posted);
    let new = !notice.silent && !notice.held && before != Some(notice.posted) && notice.age < FRESH_MS;
    if new || state.popped.contains_key(&notice.key) {
      state.popped.insert(notice.key.clone(), notice.clone());
    }
    match state.incoming.as_mut() {
      Some(incoming) => incoming.insert(notice.key.clone(), notice),
      None => state.list.insert(notice.key.clone(), notice),
    };
    new
  }
}

impl Listener for PcSide {
  fn connected(&self) {
    let filter = self.state.lock().unwrap().filter.clone();
    self.links.send(&message(FILTER, &filter));
  }

  fn message(&self, message: &[u8]) {
    let Some((&kind, rest)) = message.split_first() else { return };
    let told = {
      let mut state = self.state.lock().unwrap();
      match kind {
        START => {
          state.incoming = Some(BTreeMap::new());
          vec![]
        }
        DONE => {
          let Some(incoming) = state.incoming.take() else { return };
          state.list = incoming;
          // Forget what's no longer on the phone (it may come back as new); its card goes
          let OnPc { list, seen, popped, .. } = &mut *state;
          seen.retain(|key, _| list.contains_key(key));
          let cards = popped.len();
          popped.retain(|key, _| list.contains_key(key));
          if popped.len() < cards { vec![Told::Popped, Told::Changed] } else { vec![Told::Changed] }
        }
        POSTED => {
          let Some(notice) = read::<Notice>(rest) else { return };
          let key = notice.key.clone();
          let live = state.incoming.is_none();
          let new = Self::arrived(&mut state, notice);
          // A full list is shown once complete (at DONE)
          let mut told = if live { vec![Told::Changed] } else { vec![] };
          if new {
            told.push(Told::New(key));
          } else if state.popped.contains_key(&key) {
            told.push(Told::Popped); // updated
          }
          told
        }
        REMOVED => {
          let Ok(key) = std::str::from_utf8(rest) else { return };
          state.seen.remove(key);
          if let Some(incoming) = state.incoming.as_mut() {
            incoming.remove(key);
          }
          let mut told = match state.list.remove(key) {
            Some(_) => vec![Told::Changed],
            None => vec![],
          };
          if state.popped.remove(key).is_some() {
            told.push(Told::Popped);
          }
          told
        }
        APP => {
          let Some(app) = read::<App>(rest) else { return };
          state.apps.insert(app.app.clone(), app);
          vec![]
        }
        APP_LIST => {
          let Some(rows) = read::<Vec<AppRow>>(rest) else { return };
          vec![Told::Apps(rows)]
        }
        _ => vec![],
      }
    };
    for told in told {
      self.tell(told);
    }
  }

  fn ended(&self) {
    // Unknown while not connected: the list empties (what popped up stays remembered, and the
    // pop-up's cards stay)
    {
      let mut state = self.state.lock().unwrap();
      state.list.clear();
      state.incoming = None;
    }
    self.tell(Told::Changed);
  }
}

// ---------- The PC's commands and events (phoneNotices.ts) ----------

#[cfg(desktop)]
pub mod pc {
  use super::*;
  use tauri::{AppHandle, Emitter, Manager, State};

  /// The page hears the changes from now on (at start, lib.rs): "phone-notices" (the list
  /// changed: ask phone_notices), "phone-popped" (the pop-up's cards changed, to every window:
  /// ask phone_popped), "phone-apps" (the phone's app list)
  pub fn tell_page(app: &AppHandle) {
    // TEMPORARY until step 6's Settings: the test app ("SyncR Test", a release build) lets
    // every app through, like a dev build
    if app.config().identifier.ends_with(".test") {
      app.state::<Arc<PcSide>>().set_filter(Filter { except: true, apps: vec![] });
    }
    let page = app.clone();
    app.state::<Arc<PcSide>>().tell_to(Arc::new(move |told| {
      let _ = match told {
        Told::Changed => page.emit_to("main", "phone-notices", ()),
        Told::New(_) | Told::Popped => page.emit("phone-popped", ()),
        Told::Apps(rows) => page.emit_to("main", "phone-apps", rows),
      };
    }));
  }

  /// The phone's notifications now, newest first, with their apps
  #[tauri::command]
  pub fn phone_notices(side: State<'_, Arc<PcSide>>) -> Shown {
    side.shown()
  }

  /// Dismissed on the PC: gone here and on the phone
  #[tauri::command]
  pub fn phone_notices_dismiss(side: State<'_, Arc<PcSide>>, keys: Vec<String>) {
    side.dismiss(keys);
  }

  /// The pop-up's cards now, newest first, with their apps
  #[tauri::command]
  pub fn phone_popped(side: State<'_, Arc<PcSide>>) -> Shown {
    side.popped()
  }

  /// Faded in the pop-up: gone from it, still on the phone
  #[tauri::command]
  pub fn phone_popped_close(side: State<'_, Arc<PcSide>>, keys: Vec<String>) {
    side.close_popped(keys);
  }

  /// Asks the phone for its app list ("phone-apps" answers); false if not connected
  #[tauri::command]
  pub fn phone_apps(side: State<'_, Arc<PcSide>>) -> bool {
    side.ask_apps()
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::link_session::tests::halves;
  use crate::link_session::Side;
  use std::sync::mpsc;
  use std::time::Duration;

  #[derive(Clone, Default)]
  struct FakeAndroid {
    dismissed: Arc<Mutex<Vec<String>>>,
  }

  impl Android for FakeAndroid {
    fn dismiss(&self, keys: &[String]) {
      self.dismissed.lock().unwrap().extend(keys.iter().cloned());
    }
    fn apps(&self) -> Vec<(String, String)> {
      vec![("chat.app".into(), "Chat".into()), ("bank.app".into(), "Bank".into())]
    }
  }

  struct Pair {
    pc: Arc<PcSide>,
    phone: Arc<PhoneSide>,
    pc_links: Links,
    phone_links: Links,
    told: mpsc::Receiver<Told>,
    android: FakeAndroid,
  }

  fn posted(key: &str, app: &str, title: &str, age_ms: i64, silent: bool) -> String {
    let now = now_ms();
    serde_json::json!({
      "key": key, "app": app, "title": title, "lines": ["hello"], "time": now - age_ms,
      "posted": now - age_ms, "silent": silent, "appName": app.to_uppercase(), "icon": "aWNvbg=="
    })
    .to_string()
  }

  // Both sides made; `before` runs on the phone before the link starts (notifications already
  // there); the PC's filter lets everything through
  fn pair(before: impl FnOnce(&PhoneSide)) -> Pair {
    let (pc_links, phone_links) = (Links::default(), Links::default());
    let pc = PcSide::start(pc_links.clone());
    pc.state.lock().unwrap().filter = Filter { except: true, apps: vec![] };
    let (to, told) = mpsc::channel();
    let to = Mutex::new(to);
    pc.tell_to(Arc::new(move |told| {
      let _ = to.lock().unwrap().send(told);
    }));
    let android = FakeAndroid::default();
    let phone = PhoneSide::start(phone_links.clone(), android.clone());
    before(&phone);
    let pair = Pair { pc, phone, pc_links, phone_links, told, android };
    link(&pair);
    pair
  }

  fn link(pair: &Pair) {
    let ((pc_out, pc_in), (phone_out, phone_in)) = halves();
    pair.phone_links.start(Side::Phone, phone_out, phone_in, Arc::new(|_| {})).unwrap();
    pair.pc_links.start(Side::Pc, pc_out, pc_in, Arc::new(|_| {})).unwrap();
  }

  // Waits for the next `Told` that `pick` keeps
  fn wait<T>(pair: &Pair, mut pick: impl FnMut(Told) -> Option<T>) -> T {
    loop {
      let told = pair.told.recv_timeout(Duration::from_secs(5)).expect("nothing told");
      if let Some(found) = pick(told) {
        return found;
      }
    }
  }

  fn changed(pair: &Pair) -> Vec<String> {
    wait(pair, |told| (told == Told::Changed).then_some(()));
    pair.pc.shown().notices.into_iter().map(|notice| notice.key).collect()
  }

  fn quiet(pair: &Pair) -> Vec<Told> {
    std::thread::sleep(Duration::from_millis(300));
    pair.told.try_iter().collect()
  }

  #[test]
  fn the_full_list_comes_at_each_connection() {
    let pair = pair(|phone| {
      phone.posted(&posted("a", "chat.app", "Léa", 1000, false));
      phone.posted(&posted("b", "bank.app", "Bank", 2000, false));
    });
    assert_eq!(changed(&pair), vec!["a", "b"]); // newest first
    let shown = pair.pc.shown();
    assert_eq!(shown.apps.len(), 2);
    assert_eq!(shown.apps[0].name, "CHAT.APP");
    assert_eq!(shown.apps[0].icon.as_deref(), Some("aWNvbg=="));
  }

  #[test]
  fn changes_come_one_by_one() {
    let pair = pair(|_| {});
    assert_eq!(changed(&pair), Vec::<String>::new());
    pair.phone.posted(&posted("a", "chat.app", "Léa", 0, false));
    assert_eq!(changed(&pair), vec!["a"]);
    // Updated: the same card
    pair.phone.posted(&posted("a", "chat.app", "Léa (2)", 0, false));
    assert_eq!(changed(&pair), vec!["a"]);
    assert_eq!(pair.pc.shown().notices[0].title, "Léa (2)");
    pair.phone.removed("a");
    assert_eq!(changed(&pair), Vec::<String>::new());
  }

  #[test]
  fn the_filter_is_applied_on_the_phone() {
    let pair = pair(|phone| {
      phone.posted(&posted("a", "chat.app", "Léa", 0, false));
      phone.posted(&posted("b", "bank.app", "Bank", 0, false));
    });
    assert_eq!(changed(&pair).len(), 2);
    // Only Chat: the bank's never leaves the phone
    pair.pc.set_filter(Filter { except: false, apps: vec!["chat.app".into()] });
    assert_eq!(changed(&pair), vec!["a"]);
    pair.phone.posted(&posted("c", "bank.app", "Bank", 0, false));
    pair.phone.removed("b");
    assert!(quiet(&pair).is_empty());
    assert!(!pair.phone.state.lock().unwrap().sent.contains("c"));
    // All except Chat
    pair.pc.set_filter(Filter { except: true, apps: vec!["chat.app".into()] });
    assert_eq!(changed(&pair), vec!["c"]);
  }

  #[test]
  fn nothing_is_sent_before_the_filter() {
    let filter = Filter::default(); // "only the apps I pick", none picked
    assert!(!filter.lets("chat.app"));
    assert!(Filter { except: true, apps: vec![] }.lets("chat.app"));
    let pc = PcSide::start(Links::default());
    assert_eq!(pc.state.lock().unwrap().filter.except, cfg!(debug_assertions));
  }

  #[test]
  fn dismissed_on_the_pc_goes_from_the_phone() {
    let pair = pair(|phone| phone.posted(&posted("a", "chat.app", "Léa", 0, false)));
    assert_eq!(changed(&pair), vec!["a"]);
    pair.pc.dismiss(vec!["a".into()]);
    assert!(pair.pc.shown().notices.is_empty());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(*pair.android.dismissed.lock().unwrap(), vec!["a".to_string()]);
  }

  #[test]
  fn what_pops_up() {
    // Waiting for the link: only the recent ones; silent ones never
    let pair = pair(|phone| {
      phone.posted(&posted("old", "chat.app", "Old", 10 * 60 * 1000, false));
      phone.posted(&posted("recent", "chat.app", "Recent", 30 * 1000, false));
      phone.posted(&posted("quiet", "chat.app", "Quiet", 0, true));
    });
    let mut new = vec![];
    wait(&pair, |told| match told {
      Told::New(key) => {
        new.push(key);
        None
      }
      Told::Changed => Some(()),
      _ => None,
    });
    assert_eq!(new, vec!["recent"]);
    // Live: an old one (the reader starting while linked) doesn't pop up; a new one does, and
    // again when updated
    pair.phone.posted(&posted("live", "chat.app", "Live", 10 * 60 * 1000, false));
    assert!(quiet(&pair).iter().all(|told| !matches!(told, Told::New(_))));
    pair.phone.posted(&posted("live", "chat.app", "Live", 0, false));
    assert_eq!(wait(&pair, |told| if let Told::New(key) = told { Some(key) } else { None }), "live");
    std::thread::sleep(Duration::from_millis(5)); // a later `posted`
    pair.phone.posted(&posted("live", "chat.app", "Live", 0, false));
    assert_eq!(wait(&pair, |told| if let Told::New(key) = told { Some(key) } else { None }), "live");
    // Reconnected: nothing pops up again
    pair.pc_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    link(&pair);
    let after = quiet(&pair);
    assert!(after.iter().all(|told| !matches!(told, Told::New(_))), "{after:?}");
    assert_eq!(pair.pc.shown().notices.len(), 4);
  }

  #[test]
  fn the_list_empties_while_not_connected() {
    let pair = pair(|phone| phone.posted(&posted("a", "chat.app", "Léa", 0, false)));
    assert_eq!(changed(&pair), vec!["a"]);
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    assert_eq!(changed(&pair), Vec::<String>::new());
    // Meanwhile on the phone: one removed, one new; the PC gets the phone's list as it is now
    pair.phone.removed("a");
    pair.phone.posted(&posted("b", "chat.app", "Tom", 0, false));
    link(&pair);
    assert_eq!(changed(&pair), vec!["b"]);
  }

  fn popped(pair: &Pair) -> Vec<String> {
    pair.pc.popped().notices.into_iter().map(|notice| notice.key).collect()
  }

  #[test]
  fn the_pop_up_cards() {
    // One held back by Do Not Disturb: in the list, not in the pop-up
    let mut held: serde_json::Value = serde_json::from_str(&posted("held", "chat.app", "Held", 0, false)).unwrap();
    held["held"] = true.into();
    let pair = pair(|phone| {
      phone.posted(&posted("a", "chat.app", "Léa", 0, false));
      phone.posted(&held.to_string());
    });
    assert_eq!(changed(&pair), vec!["a", "held"]);
    assert_eq!(popped(&pair), vec!["a"]);
    // The link drops: the list empties, the cards stay
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    assert_eq!(changed(&pair), Vec::<String>::new());
    assert_eq!(popped(&pair), vec!["a"]);
    // Back: one new pops up too; then the phone removes "a": its card goes
    pair.phone.posted(&posted("b", "chat.app", "Tom", 0, false));
    link(&pair);
    changed(&pair);
    assert_eq!(popped(&pair), vec!["b", "a"]);
    pair.phone.removed("a");
    wait(&pair, |told| (told == Told::Popped).then_some(()));
    assert_eq!(popped(&pair), vec!["b"]);
    // Faded: gone from the pop-up, still in the list and on the phone
    pair.pc.close_popped(vec!["b".into()]);
    assert!(popped(&pair).is_empty());
    assert!(pair.pc.shown().notices.iter().any(|notice| notice.key == "b"));
    // ✕ in the pop-up: gone from both and from the phone
    pair.phone.posted(&posted("c", "chat.app", "Ana", 0, false));
    wait(&pair, |told| (told == Told::New("c".into())).then_some(()));
    pair.pc.dismiss(vec!["c".into()]);
    assert!(popped(&pair).is_empty());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(*pair.android.dismissed.lock().unwrap(), vec!["c".to_string()]);
  }

  #[test]
  fn a_card_gone_while_not_connected_goes_once_linked() {
    let pair = pair(|phone| phone.posted(&posted("a", "chat.app", "Léa", 0, false)));
    changed(&pair);
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    changed(&pair);
    pair.phone.removed("a");
    assert_eq!(popped(&pair), vec!["a"]);
    link(&pair);
    wait(&pair, |told| (told == Told::Popped).then_some(()));
    assert!(popped(&pair).is_empty());
  }

  #[test]
  fn access_turned_off_removes_all() {
    let pair = pair(|phone| phone.posted(&posted("a", "chat.app", "Léa", 0, false)));
    assert_eq!(changed(&pair), vec!["a"]);
    pair.phone.cleared();
    assert_eq!(changed(&pair), Vec::<String>::new());
  }

  #[test]
  fn the_app_list() {
    let pair = pair(|phone| phone.posted(&posted("a", "chat.app", "Léa", 5000, false)));
    assert!(pair.pc.ask_apps());
    let rows = wait(&pair, |told| if let Told::Apps(rows) = told { Some(rows) } else { None });
    assert_eq!(rows.len(), 2);
    assert!(rows[0].last.is_some_and(|last| (5000..60_000).contains(&last)));
    assert_eq!(rows[1].last, None);
  }

  #[test]
  fn long_ones_are_cut_to_fit() {
    let pair = pair(|_| {});
    assert_eq!(changed(&pair), Vec::<String>::new());
    let long = serde_json::json!({
      "key": "a", "app": "chat.app", "title": "t".repeat(1000),
      "lines": ["1", "2", "3", "4", "x".repeat(5000)], "time": 0, "posted": now_ms(), "silent": false,
      "picture": "p".repeat(MAX_PICTURE + 1), "appName": "Chat", "icon": "i".repeat(100_000)
    });
    pair.phone.posted(&long.to_string());
    assert_eq!(changed(&pair), vec!["a"]);
    let shown = pair.pc.shown();
    let notice = &shown.notices[0];
    assert_eq!(notice.title.chars().count(), MAX_TITLE + 1);
    assert_eq!(notice.lines.len(), 3);
    assert_eq!(notice.lines[0], "3");
    assert_eq!(notice.lines[2].chars().count(), MAX_LINE + 1);
    assert_eq!(notice.picture, None);
    assert_eq!(shown.apps[0].icon, None);
    // Something that doesn't read: skipped
    quiet(&pair);
    pair.phone.posted("{not json");
    assert!(quiet(&pair).is_empty());
  }
}
