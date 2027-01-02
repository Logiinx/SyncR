// The phone's notifications on the PC (phase 3), sent over the link (link_session.rs). The phone
// keeps every notification its reader sees (LinkReader.kt, through link_android.rs) and sends
// only the apps the PC's filter lets through: the PC sends the filter at each connection, the
// phone answers with everything it shows now, then each change. A dismiss on either side is told
// to the other. Nothing is stored on disk on either side: memory only.
//
// Messages (first byte, then JSON or text), next to the link's own (link_session.rs: A a P p F,
// never reuse those: the link would take them as its own):
// PC → phone: FILTER, DISMISS, APPS, ACT, CALENDAR_DONE, MAIL_DONE · phone → PC: START, POSTED…, DONE (a full list), POSTED,
// REMOVED, APP (an app's name and icon, before its first notification or the app list), APP_ROWS…
// (a long app list's first rows), APP_LIST, ACTED.

use crate::link_session::{Links, Listener};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

const FILTER: u8 = b'N'; // JSON Filter
const DISMISS: u8 = b'X'; // JSON [key]
const APPS: u8 = b'L'; // "send your app list"
const START: u8 = b'R'; // a full list follows (the ones on the PC not in it are gone)
const POSTED: u8 = b'n'; // JSON Notice: new or updated
const DONE: u8 = b'D'; // the full list ended
const REMOVED: u8 = b'x'; // the key, as text
const APP: u8 = b'i'; // JSON App
const APP_ROWS: u8 = b'r'; // JSON [AppRow]: the list's first rows, when they don't all fit in one message
const APP_LIST: u8 = b'l'; // JSON AppList: its (last) rows (the icons came before, as APP)
const ACT: u8 = b'B'; // JSON Act: press one of a notification's buttons (Reply: with the text)
const ACTED: u8 = b'b'; // JSON Acted: pressed or not
const CALENDAR_DONE: u8 = b'C'; // JSON CalendarDone: a reminder done or postponed on the PC
const MAIL_DONE: u8 = b'M'; // JSON MailDone: an email read, archived or deleted on the PC

/// How long the PC waits for the phone to say a button was pressed
const ACT_WAIT: Duration = Duration::from_secs(10);
/// A reply's longest text (fits in the link's frame)
const MAX_REPLY: usize = 4000;

/// Notifications pop up on the PC only if they're this recent (no flood of pop-ups after an hour
/// away; user, 2026-12-02)
const FRESH_MS: u64 = 2 * 60 * 1000;

/// The phone's Gmail app: its notifications for an address SyncR's Mail checks never pop up on
/// the PC (the mail's own card does), and one appearing or going makes Mail check at once
/// (user, 2026-12-04)
const GMAIL: &str = "com.google.android.gm";

/// The phone's calendar apps: a reminder done or postponed on SyncR PC clears their notification
/// for that event on the phone, whatever the filter (user, 2026-12-14)
#[cfg(any(target_os = "android", test))]
const CALENDARS: [&str; 2] = ["com.google.android.calendar", "com.samsung.android.calendar"];
/// The longest the PC keeps a reminder's "clear it on the phone" while the link is down
const CALENDAR_KEEP_MS: u64 = 6 * 60 * 60 * 1000;
/// The phone also clears a matching notification arriving this long after (the reminder done on
/// the PC before the phone's alert showed)
#[cfg(any(target_os = "android", test))]
const CALENDAR_LATE_MS: u64 = 2 * 60 * 1000;

/// An email read, archived or deleted on SyncR PC clears its Gmail notification on the phone, whatever
/// the filter (user, 2027-01-02): Gmail does it too, but late when the phone sleeps. How long the PC
/// keeps it while the link is down, and the phone for a notification coming (back) after: Gmail posts
/// all of an account's again with each new email, and may not know yet that this one was read.
const MAIL_KEEP_MS: i64 = 6 * 60 * 60 * 1000;
/// The most kept (the oldest go)
const MAX_MAIL_DONE: usize = 300;
/// Gmail's notification shows when its email came: the PC has the same time, give or take this. So a
/// newer email that looks the same (a second sign-in code) stays.
#[cfg(any(target_os = "android", test))]
const MAIL_APART_MS: i64 = 20 * 1000;
/// This close, another sender's name is the same one (Gmail may show the name from your contacts)
#[cfg(any(target_os = "android", test))]
const MAIL_SAME_MS: i64 = 1500;

// Size limits (applied on the phone), so one message always fits in the link's frame (64 KB)
#[cfg(any(target_os = "android", test))]
const MAX_TITLE: usize = 200;
#[cfg(any(target_os = "android", test))]
const MAX_LINE: usize = 400;
#[cfg(any(target_os = "android", test))]
const MAX_LINES: usize = 3; // a chat: its last 3 messages
#[cfg(any(target_os = "android", test))]
const MAX_PICTURE: usize = 40 * 1024; // base64
#[cfg(any(target_os = "android", test))]
const MAX_BUTTONS: usize = 3; // like Android
#[cfg(any(target_os = "android", test))]
const MAX_BUTTON: usize = 40; // a button's words
#[cfg(any(target_os = "android", test))]
const MAX_MESSAGE: usize = 1000; // one chat message
/// A chat's messages, all together (JSON bytes): the newest that fit are kept. With the rest of
/// a notice at its largest (picture, title, lines…, ~52 KB) it still fits in a frame.
#[cfg(any(target_os = "android", test))]
const MAX_CHAT: usize = 10 * 1024;
/// The app list's rows in one message (JSON bytes); more go in the next message (a phone with
/// hundreds of apps). The rest of the message (`access`…) fits in what's left.
#[cfg(any(target_os = "android", test))]
const ROWS_ROOM: usize = crate::phone_link::MAX_MESSAGE - 1024;

/// Which apps are sent, set on the PC: only `apps`, or all except `apps`
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Filter {
  pub except: bool,
  pub apps: Vec<String>,
  /// Ringing calls too: the phone's own whatever `apps` says (the app showing them isn't in the
  /// phone's app list), another app's (WhatsApp…) if it's let through. Off for a PC before calls.
  #[serde(default)]
  pub calls: bool,
}

impl Filter {
  fn lets(&self, app: &str) -> bool {
    self.apps.iter().any(|picked| picked == app) != self.except
  }

  fn passes(&self, notice: &Notice) -> bool {
    match &notice.call {
      Some(call) => self.calls && (call.own || self.lets(&notice.app)),
      None => self.lets(&notice.app),
    }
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
  #[serde(default)]
  pub sub: Option<String>, // the small line at the top (Gmail: the account's address)
  pub time: i64, // the time it shows (ms since 1970, the phone's clock)
  pub posted: i64, // when it was posted or last updated (the same clock)
  #[serde(default)]
  pub picture: Option<String>, // a contact's photo (base64 PNG), if the app gave one
  pub silent: bool, // in Android's "Silent" part: the list only, never a pop-up
  #[serde(default)]
  pub held: bool, // held back by the phone's Do Not Disturb: the list only, never a pop-up
  #[serde(default)]
  pub age: u64, // ms between `posted` and its sending (the two clocks may differ)
  #[serde(default)]
  pub buttons: Vec<Button>, // its own buttons the PC can press (none opening an app on the phone)
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub chat: Option<Chat>, // a chat notification's messages (`lines` stays for older PCs)
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub call: Option<Call>, // a call ringing now; its only button, if any, is Decline
}

/// A call ringing on the phone. Answered, declined or missed: the phone says it's gone.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Call {
  #[serde(default)]
  pub own: bool, // the phone's own call, not another app's (WhatsApp…)
}

/// A chat notification (Android's messaging kind: Google Messages, WhatsApp…): what it holds
/// now, usually the unread messages and your replies since
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Chat {
  pub id: String, // the conversation, the same across notifications (Android's shortcut id)
  #[serde(default)]
  pub group: bool,
  pub messages: Vec<ChatMessage>, // oldest first
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ChatMessage {
  #[serde(default)]
  pub from: Option<String>, // who wrote it; none = you
  pub text: String,
  pub time: i64, // ms since 1970, the phone's clock
}

/// A chat kept on the PC (phase 4, step 2): every message its notifications showed since the PC
/// app opened, also once read or dismissed on the phone and while the link is down. Memory only.
#[cfg_attr(target_os = "android", allow(dead_code))] // the PC's half
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct KeptChat {
  pub app: String,
  pub id: String,
  pub title: String, // from its latest notification (the contact or group name)
  pub group: bool,
  pub picture: Option<String>, // from its latest notification that had one
  pub messages: Vec<ChatMessage>, // oldest first
  pub key: Option<String>, // its notification on the phone now (unread, Reply possible); none once gone
  // Messages may be missing just before the first one at each of these times: a notification that
  // shared no message with the kept ones (read on the phone in between, where you may have written)
  pub gaps: Vec<i64>,
}

/// The most kept per chat (the oldest go) and chats in all (the one quiet the longest goes)
const MAX_KEPT_MESSAGES: usize = 500;
const MAX_KEPT_CHATS: usize = 50;

/// One of a notification's own buttons: `index` = its place in Android's list, `reply` = it takes
/// a text (Reply)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Button {
  pub index: u32,
  pub title: String,
  #[serde(default)]
  pub reply: bool,
}

/// The PC asks the phone to press a button (`id` = the PC's number for the answer)
#[derive(Serialize, Deserialize)]
struct Act {
  id: u64,
  key: String,
  index: u32,
  title: String,
  #[serde(default)]
  text: Option<String>,
}

/// A reminder done or postponed on the PC: its event's title, and for how long a matching
/// notification still counts (a postponed one: until its new alert, which must stay)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct CalendarDone {
  title: String,
  #[serde(rename = "for")]
  for_ms: u64,
}

/// An email read, archived or deleted on the PC, as Gmail's notification shows it
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MailDone {
  pub account: String, // the Gmail address
  pub from: String,    // the sender's name
  pub subject: String,
  pub at: i64, // when it came (ms since 1970, Google's clock)
}

// Emails done lately, each with until when it counts (ms): one more, the ones past it or too many gone
fn keep_mail(kept: &mut Vec<(MailDone, i64)>, done: MailDone, until: i64) {
  let now = now_ms();
  kept.retain(|(mail, until)| *until > now && *mail != done);
  kept.push((done, until));
  let extra = kept.len().saturating_sub(MAX_MAIL_DONE);
  kept.drain(..extra);
}

#[cfg(any(target_os = "android", test))]
impl MailDone {
  // Its Gmail notification: the address in the small line, the sender as title, the subject as the
  // text's first line (the email's start below), the time it came
  fn shown_by(&self, notice: &Notice) -> bool {
    let same = |a: &str, b: &str| {
      let words = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
      words(a).chars().take(MAX_TITLE - 1).eq(words(b).chars().take(MAX_TITLE - 1)) // before any cut
    };
    let subject = notice.lines.first().and_then(|text| text.lines().next()).unwrap_or_default();
    let apart = (notice.time - self.at).abs();
    notice.app == GMAIL
      && apart <= MAIL_APART_MS
      && notice.sub.as_ref().is_some_and(|sub| same(sub, &self.account))
      && (apart <= MAIL_SAME_MS || same(&notice.title, &self.from))
      && same(subject, &self.subject)
  }
}

// A title as both sides compare it: cut like the phone's notifications, spaces and case aside
#[cfg(any(target_os = "android", test))]
fn same_title(title: &str) -> String {
  cut(title.trim(), MAX_TITLE).trim().to_lowercase()
}

/// The phone's answer: pressed or not
#[derive(Serialize, Deserialize)]
struct Acted {
  id: u64,
  done: bool,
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
/// notification seen by the reader (since the phone started it). The icon is added by the PC
/// (it came as APP: one message can't hold them all).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AppRow {
  pub app: String,
  pub name: String,
  #[serde(default)]
  pub last: Option<u64>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub icon: Option<String>,
}

/// The phone's app list, and whether SyncR has notification access there (none = nothing read)
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AppList {
  pub access: bool,
  pub apps: Vec<AppRow>,
}

fn message(kind: u8, json: &impl Serialize) -> Vec<u8> {
  let mut bytes = vec![kind];
  bytes.extend(serde_json::to_vec(json).unwrap_or_default());
  bytes
}

fn read<T: for<'a> Deserialize<'a>>(bytes: &[u8]) -> Option<T> {
  serde_json::from_slice(bytes).ok()
}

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

/// A chat cut to fit: each message to MAX_MESSAGE, then the newest ones within MAX_CHAT
#[cfg(any(target_os = "android", test))]
fn fit(mut chat: Chat) -> Chat {
  chat.id = cut(&chat.id, MAX_TITLE);
  let mut room = MAX_CHAT;
  let mut kept = Vec::new();
  for mut message in chat.messages.into_iter().rev() {
    message.text = cut(&message.text, MAX_MESSAGE);
    message.from = message.from.map(|from| cut(&from, MAX_TITLE));
    let size = serde_json::to_vec(&message).map_or(usize::MAX, |bytes| bytes.len());
    if size > room {
      break;
    }
    room -= size;
    kept.push(message);
  }
  kept.reverse();
  chat.messages = kept;
  chat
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
  /// The phone's apps that have a launcher icon, with their icons, by name
  fn apps(&self) -> Vec<App>;
  /// SyncR has notification access (its reader may run)
  fn access(&self) -> bool;
  /// Presses the button at `index` of this notification (Reply: with `text`); false if it's gone
  /// or refused
  fn act(&self, key: &str, index: u32, text: Option<&str>) -> bool;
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
  calendar_done: Vec<(String, i64)>, // reminders done on the PC: title (same_title), until (ms)
  mail_done: Vec<(MailDone, i64)>, // emails done on the PC: until (ms)
}

#[cfg(any(target_os = "android", test))]
impl OnPhone {
  // A calendar app's notification for a reminder done on the PC lately
  fn calendar_done(&mut self, notice: &Notice) -> bool {
    let now = now_ms();
    self.calendar_done.retain(|(_, until)| *until > now);
    let title = same_title(&notice.title);
    CALENDARS.contains(&notice.app.as_str()) && self.calendar_done.iter().any(|(done, _)| *done == title)
  }

  // A Gmail notification for an email done on the PC lately
  fn mail_done(&self, notice: &Notice) -> bool {
    let now = now_ms();
    self.mail_done.iter().any(|(done, until)| *until > now && done.shown_by(notice))
  }
}

#[cfg(any(target_os = "android", test))]
pub struct PhoneSide {
  state: Mutex<OnPhone>,
  links: Links,
  android: Box<dyn Android>,
  lists: mpsc::Sender<()>, // asks the app list's thread for a list
}

#[cfg(any(target_os = "android", test))]
impl PhoneSide {
  /// Made once per process, listening on the link
  pub fn start(links: Links, android: impl Android + 'static) -> Arc<PhoneSide> {
    let (lists, asked) = mpsc::channel();
    let side = Arc::new(PhoneSide { state: Mutex::default(), links: links.clone(), android: Box::new(android), lists });
    // The app list is made on its own thread: drawing every icon (the first time) can take
    // seconds, and the link's thread must keep answering the PC's checks meanwhile. Asked again
    // while one is made: one more list answers them all (two lists' pieces never mix).
    let side_ref = Arc::downgrade(&side);
    std::thread::spawn(move || {
      while asked.recv().is_ok() {
        while asked.try_recv().is_ok() {}
        let Some(side) = side_ref.upgrade() else { return };
        side.app_list();
      }
    });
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
    notice.sub = notice.sub.map(|sub| cut(&sub, MAX_TITLE));
    let skip = notice.lines.len().saturating_sub(MAX_LINES);
    notice.lines = notice.lines.iter().skip(skip).map(|line| cut(line, MAX_LINE)).collect();
    notice.picture = small(notice.picture);
    notice.chat = notice.chat.map(fit);
    notice.buttons.truncate(MAX_BUTTONS);
    for button in &mut notice.buttons {
      button.title = cut(&button.title, MAX_BUTTON);
    }
    let app = App { app: notice.app.clone(), name: cut(&posted.app_name, MAX_TITLE), icon: small(posted.icon) };

    let done = {
      let mut state = self.state.lock().unwrap();
      // The newest: a starting reader hands them over in any order
      let last = state.last.entry(notice.app.clone()).or_insert(notice.posted);
      *last = notice.posted.max(*last);
      state.apps.insert(app.app.clone(), app);
      state.all.insert(notice.key.clone(), notice.clone());
      let done = state.calendar_done(&notice) || state.mail_done(&notice);
      if !done && state.filter.as_ref().is_some_and(|filter| filter.passes(&notice)) {
        self.send(&mut state, &notice);
      } else if !done && state.sent.remove(&notice.key) {
        // Sent before, not any more (a call that stopped ringing, its app not let through): gone there
        self.links.send(&[&[REMOVED], notice.key.as_bytes()].concat());
      }
      done
    };
    if done {
      self.android.dismiss(&[notice.key]); // outside the lock: Android tells `removed` back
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
    let shown: Vec<Notice> = state.all.values().filter(|notice| filter.passes(notice)).cloned().collect();
    for notice in shown {
      self.send(&mut state, &notice);
    }
    self.links.send(&[DONE]);
  }

  // The app list: each icon the PC doesn't have yet first (one message each), then the rows, in
  // pieces that each fit in a message (APP_ROWS…, the last in APP_LIST)
  fn app_list(&self) {
    let found = self.android.apps();
    let access = self.android.access();
    let mut state = self.state.lock().unwrap();
    let now = now_ms();
    let (mut rows, mut size) = (vec![], 0);
    for app in found {
      let app = App { name: cut(&app.name, MAX_TITLE), icon: small(app.icon), ..app };
      let app = state.apps.entry(app.app.clone()).or_insert(app).clone();
      if !state.sent_apps.contains(&app.app) && self.links.send(&message(APP, &app)) {
        state.sent_apps.insert(app.app.clone());
      }
      let last = state.last.get(&app.app).map(|time| (now - time).max(0) as u64);
      let row = AppRow { app: app.app, name: app.name, last, icon: None };
      let row_size = serde_json::to_vec(&row).map_or(usize::MAX, |bytes| bytes.len()) + 1; // + its comma
      if row_size > ROWS_ROOM {
        continue; // could never be sent (a huge package name)
      }
      if size + row_size > ROWS_ROOM {
        self.links.send(&message(APP_ROWS, &std::mem::take(&mut rows)));
        size = 0;
      }
      size += row_size;
      rows.push(row);
    }
    self.links.send(&message(APP_LIST, &AppList { access, apps: rows }));
  }

  // The PC pressed a button: only one the PC was sent, still the same (checked against the copy
  // here: an update could have moved the buttons)
  fn act(&self, act: Act) {
    let same = {
      let state = self.state.lock().unwrap();
      let notice = state.all.get(&act.key).filter(|_| state.sent.contains(&act.key));
      notice.is_some_and(|notice| {
        let reply = act.text.is_some();
        notice.buttons.iter().any(|button| button.index == act.index && button.title == act.title && button.reply == reply)
      })
    };
    let done = same && self.android.act(&act.key, act.index, act.text.as_deref());
    self.links.send(&message(ACTED, &Acted { id: act.id, done }));
  }

  // A reminder done or postponed on the PC: its calendar notifications go now, and one arriving
  // soon after too (kept at most CALENDAR_LATE_MS, never past what the PC allows)
  fn calendar_done(&self, done: CalendarDone) {
    let keys: Vec<String> = {
      let mut state = self.state.lock().unwrap();
      let until = now_ms() + done.for_ms.min(CALENDAR_LATE_MS) as i64;
      state.calendar_done.push((same_title(&done.title), until));
      let all: Vec<Notice> = state.all.values().cloned().collect();
      all.iter().filter(|notice| state.calendar_done(notice)).map(|notice| notice.key.clone()).collect()
    };
    if !keys.is_empty() {
      self.android.dismiss(&keys);
    }
  }

  // An email read, archived or deleted on the PC: its Gmail notification goes now, and one coming
  // (back) later too
  fn mail_done(&self, done: MailDone) {
    let keys: Vec<String> = {
      let mut state = self.state.lock().unwrap();
      let keys = state.all.values().filter(|notice| done.shown_by(notice)).map(|notice| notice.key.clone()).collect();
      keep_mail(&mut state.mail_done, done, now_ms() + MAIL_KEEP_MS);
      keys
    };
    if !keys.is_empty() {
      self.android.dismiss(&keys);
    }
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
      APPS => {
        let _ = self.lists.send(());
      }
      ACT => {
        if let Some(act) = read::<Act>(rest) {
          self.act(act);
        }
      }
      CALENDAR_DONE => {
        if let Some(done) = read::<CalendarDone>(rest) {
          self.calendar_done(done);
        }
      }
      MAIL_DONE => {
        if let Some(done) = read::<MailDone>(rest) {
          self.mail_done(done);
        }
      }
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
  Apps(AppList),
  /// A Gmail notification for an address Mail checks appeared or went: check the mail now
  Mail,
}

pub type TellPc = Arc<dyn Fn(Told) + Send + Sync>;

#[derive(Default)]
struct OnPc {
  list: BTreeMap<String, Notice>,
  incoming: Option<BTreeMap<String, Notice>>, // a full list being received
  apps: HashMap<String, App>,
  app_rows: Vec<AppRow>, // the app list's first rows, until its last part (APP_LIST)
  seen: HashMap<String, i64>, // key → its `posted`: popped up (or skipped) already
  // The PC pop-up's cards: copies, kept while the link is down (user, 2026-12-04) until closed
  // there or, once linked again, gone from the phone
  popped: BTreeMap<String, Notice>,
  filter: Filter,
  quiet_apps: HashSet<String>, // apps whose bell is off in Settings: the 📱 list only
  mail: HashSet<String>,       // the addresses SyncR's Mail checks (lower case), from the page
  chats: BTreeMap<(String, String), KeptChat>, // by app and chat id (`key` filled when read)
  calendar_waiting: Vec<(String, i64)>, // reminders done while the link was down: title, until (ms)
  mail_waiting: Vec<(MailDone, i64)>, // emails done while the link was down: until (ms)
}

impl OnPc {
  // A chat notification's messages join the ones kept: new ones added (the same sender, text and
  // time = already there), in time order, the oldest dropped past the limit
  fn keep_chat(&mut self, notice: &Notice) {
    let Some(chat) = notice.chat.as_ref().filter(|chat| !chat.messages.is_empty()) else { return };
    let here = (notice.app.clone(), chat.id.clone());
    let kept = self.chats.entry(here.clone()).or_insert_with(|| KeptChat {
      app: notice.app.clone(),
      id: chat.id.clone(),
      title: String::new(),
      group: false,
      picture: None,
      messages: vec![],
      key: None,
      gaps: vec![],
    });
    kept.title = notice.title.clone();
    kept.group = chat.group;
    if notice.picture.is_some() {
      kept.picture = notice.picture.clone();
    }
    let apart = !kept.messages.is_empty() && !chat.messages.iter().any(|message| kept.messages.contains(message));
    if let (true, Some(first)) = (apart, chat.messages.iter().map(|message| message.time).min()) {
      kept.gaps.push(first);
    }
    for message in &chat.messages {
      if !kept.messages.contains(message) {
        kept.messages.push(message.clone());
      }
    }
    kept.messages.sort_by_key(|message| message.time); // stable: same time keeps its order
    let extra = kept.messages.len().saturating_sub(MAX_KEPT_MESSAGES);
    kept.messages.drain(..extra);
    let oldest = kept.messages.first().map_or(i64::MAX, |message| message.time);
    kept.gaps.retain(|&time| time > oldest); // a gap before the oldest kept says nothing
    if self.chats.len() > MAX_KEPT_CHATS {
      let others = self.chats.iter().filter(|(at, _)| **at != here);
      let quietest = others.min_by_key(|(_, chat)| last_time(chat)).map(|(at, _)| at.clone());
      if let Some(at) = quietest {
        self.chats.remove(&at);
      }
    }
  }

  // A Gmail notification for an address SyncR's Mail checks (Gmail puts the address in `sub`)
  fn is_mail(&self, notice: &Notice) -> bool {
    notice.app == GMAIL && notice.sub.as_ref().is_some_and(|sub| self.mail.contains(&sub.trim().to_lowercase()))
  }

  // Its watched Gmail notifications, to tell whether any appeared or went
  fn mail_in(&self, list: &BTreeMap<String, Notice>) -> HashSet<(String, i64)> {
    list.values().filter(|notice| self.is_mail(notice)).map(|notice| (notice.key.clone(), notice.posted)).collect()
  }
}

// A kept chat's newest message time (none yet: never)
fn last_time(chat: &KeptChat) -> i64 {
  chat.messages.last().map_or(i64::MIN, |message| message.time)
}

/// The PC's list of the phone's notifications (memory only), for the page
#[cfg_attr(target_os = "android", allow(dead_code))] // the PC's half
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Shown {
  pub notices: Vec<Notice>,
  pub apps: Vec<App>, // the apps of these notices
}

/// The chats kept on the PC, for the page
#[cfg_attr(target_os = "android", allow(dead_code))] // the PC's half
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Chats {
  pub chats: Vec<KeptChat>, // newest message first
  pub apps: Vec<App>,       // the apps of these chats
}

pub struct PcSide {
  state: Mutex<OnPc>,
  links: Links,
  tell: Mutex<Option<TellPc>>,
  // Buttons pressed, waiting for the phone's answer (by number); dropped when the link ends
  acting: Mutex<HashMap<u64, mpsc::Sender<bool>>>,
  next: AtomicU64,
}

#[cfg_attr(target_os = "android", allow(dead_code))] // the PC's half
impl PcSide {
  /// Made once, listening on the link. No app is let through until the page sets the filter
  /// (Settings → Phone's picks, at start before the link).
  pub fn start(links: Links) -> Arc<PcSide> {
    let side = Arc::new(PcSide {
      state: Mutex::default(),
      links: links.clone(),
      tell: Mutex::default(),
      acting: Mutex::default(),
      next: AtomicU64::new(1),
    });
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

  /// The chats kept, newest message first, each with its notification on the phone now (if any)
  pub fn chats(&self) -> Chats {
    let state = self.state.lock().unwrap();
    let mut chats: Vec<KeptChat> = state.chats.values().cloned().collect();
    for chat in &mut chats {
      let on_phone = state.list.values().filter(|notice| {
        notice.app == chat.app && notice.chat.as_ref().is_some_and(|its| its.id == chat.id)
      });
      chat.key = on_phone.max_by_key(|notice| notice.posted).map(|notice| notice.key.clone());
    }
    chats.sort_by(|a, b| last_time(b).cmp(&last_time(a)).then_with(|| a.id.cmp(&b.id)));
    let mut apps: Vec<App> = vec![];
    for chat in &chats {
      if !apps.iter().any(|app| app.app == chat.app) {
        if let Some(app) = state.apps.get(&chat.app) {
          apps.push(app.clone());
        }
      }
    }
    Chats { chats, apps }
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
  /// (not connected: from the PC only). Never a ringing call: only Decline ends it.
  pub fn dismiss(&self, mut keys: Vec<String>) {
    let popped = {
      let mut state = self.state.lock().unwrap();
      keys.retain(|key| !state.list.get(key).or_else(|| state.popped.get(key)).is_some_and(|notice| notice.call.is_some()));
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

  /// Presses a notification's button on the phone (Reply: with `text`) and waits for the answer:
  /// false if not connected, the button or notification is gone, or the phone refused
  pub fn act(&self, key: &str, index: u32, text: Option<String>) -> bool {
    if text.as_ref().is_some_and(|text| text.trim().is_empty() || text.chars().count() > MAX_REPLY) {
      return false;
    }
    let title = {
      let state = self.state.lock().unwrap();
      let notice = state.list.get(key).or_else(|| state.popped.get(key));
      let button = notice.and_then(|notice| notice.buttons.iter().find(|button| button.index == index));
      match button {
        Some(button) if button.reply == text.is_some() => button.title.clone(),
        _ => return false,
      }
    };
    let id = self.next.fetch_add(1, Ordering::Relaxed);
    let (to, answer) = mpsc::channel();
    self.acting.lock().unwrap().insert(id, to);
    let act = Act { id, key: key.to_string(), index, title, text };
    let done = self.links.send(&message(ACT, &act)) && answer.recv_timeout(ACT_WAIT).unwrap_or(false);
    self.acting.lock().unwrap().remove(&id);
    done
  }

  /// A reminder done or postponed on the PC: its calendar notification on the phone goes too.
  /// Link down: sent once linked again, if still within `for_ms` (at most CALENDAR_KEEP_MS).
  pub fn calendar_done(&self, title: String, for_ms: u64) {
    let for_ms = for_ms.min(CALENDAR_KEEP_MS);
    if title.trim().is_empty() || for_ms == 0 {
      return;
    }
    if !self.links.send(&message(CALENDAR_DONE, &CalendarDone { title: title.clone(), for_ms })) {
      let now = now_ms();
      let mut state = self.state.lock().unwrap();
      state.calendar_waiting.retain(|(_, until)| *until > now); // no phone for long: none piles up
      state.calendar_waiting.push((title, now + for_ms as i64));
    }
  }

  /// An email read, archived or deleted on the PC: its Gmail notification on the phone goes too. Link
  /// down: sent once linked again, within MAIL_KEEP_MS.
  pub fn mail_done(&self, done: MailDone) {
    if !self.links.send(&message(MAIL_DONE, &done)) {
      keep_mail(&mut self.state.lock().unwrap().mail_waiting, done, now_ms() + MAIL_KEEP_MS);
    }
  }

  /// The pairing was forgotten: nothing of that phone stays (its cards, its chats, what waited to
  /// be sent to it), so none of it shows under, or goes to, a phone paired next. The page's choices
  /// (apps, bells, Mail's addresses) stay.
  pub fn forget(&self) {
    {
      let mut state = self.state.lock().unwrap();
      let OnPc { filter, quiet_apps, mail, .. } = std::mem::take(&mut *state);
      *state = OnPc { filter, quiet_apps, mail, ..OnPc::default() };
    }
    self.tell(Told::Changed);
    self.tell(Told::Popped);
  }

  /// Asks the phone for its app list (answered with `Told::Apps`); false if not connected
  pub fn ask_apps(&self) -> bool {
    self.links.send(&[APPS])
  }

  /// The addresses SyncR's Mail checks (the page, when they change): their Gmail notifications
  /// stay in the 📱 list but never pop up
  pub fn set_mail(&self, emails: Vec<String>) {
    self.state.lock().unwrap().mail = emails.iter().map(|email| email.trim().to_lowercase()).collect();
  }

  /// Settings → Phone's apps: the filter (sent to the phone if it changed, which answers with its
  /// full list) and the apps that never pop up (bell off)
  pub fn set_apps(&self, filter: Filter, quiet: Vec<String>) {
    let (changed, chats_gone) = {
      let mut state = self.state.lock().unwrap();
      state.quiet_apps = quiet.into_iter().collect();
      let changed = state.filter != filter;
      state.filter = filter.clone();
      let chats = state.chats.len();
      state.chats.retain(|(app, _), _| filter.lets(app)); // an app no longer sent: its chats go
      (changed, state.chats.len() < chats)
    };
    if changed {
      self.links.send(&message(FILTER, &filter));
    }
    if chats_gone {
      self.tell(Told::Changed);
    }
  }

  // One notification arrived. True if it should pop up: not silent or held by Do Not Disturb,
  // not mail SyncR's Mail already shows, not popped up before in this version, and recent. Also
  // for one sent live: the phone's reader may start while the link is up (access just allowed)
  // and hand over all it shows, old ones included. A new one joins the pop-up's cards; one
  // already there is updated. A ringing call pops up once: closed with ✕, its updates don't bring it
  // back. Its importance on the phone doesn't count (it rings by itself), nor the bell for the
  // phone's own. A chat whose last message is yours (your reply, the app updates its notification
  // with it) only updates its card.
  fn arrived(state: &mut OnPc, notice: Notice) -> bool {
    let before = state.seen.insert(notice.key.clone(), notice.posted);
    let bell_off = state.quiet_apps.contains(&notice.app);
    // Ringing in the place of another notification (an app's "Missed call", the same key): a new call
    let was_other = state.list.get(&notice.key).is_some_and(|old| old.call.is_none());
    let answered = notice.chat.as_ref().and_then(|chat| chat.messages.last()).is_some_and(|last| last.from.is_none());
    let new = notice.age < FRESH_MS
      && !notice.held
      && match &notice.call {
        Some(call) => (before.is_none() || was_other) && (call.own || !bell_off),
        None => before != Some(notice.posted) && !notice.silent && !bell_off && !answered && !state.is_mail(&notice),
      };
    if new || state.popped.contains_key(&notice.key) {
      state.popped.insert(notice.key.clone(), notice.clone());
    }
    state.keep_chat(&notice);
    match state.incoming.as_mut() {
      Some(incoming) => incoming.insert(notice.key.clone(), notice),
      None => state.list.insert(notice.key.clone(), notice),
    };
    new
  }
}

impl Listener for PcSide {
  fn connected(&self) {
    let (filter, waiting, mails) = {
      let mut state = self.state.lock().unwrap();
      state.app_rows.clear(); // a list cut short by the connection before
      (state.filter.clone(), std::mem::take(&mut state.calendar_waiting), std::mem::take(&mut state.mail_waiting))
    };
    self.links.send(&message(FILTER, &filter));
    let now = now_ms();
    for (title, until) in waiting.into_iter().filter(|(_, until)| *until > now) {
      self.calendar_done(title, (until - now) as u64);
    }
    for (done, _) in mails.into_iter().filter(|(_, until)| *until > now) {
      self.mail_done(done);
    }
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
          let mail_changed = state.mail_in(&state.list) != state.mail_in(&incoming);
          state.list = incoming;
          // Forget what's no longer on the phone (it may come back as new); its card goes
          let OnPc { list, seen, popped, .. } = &mut *state;
          seen.retain(|key, _| list.contains_key(key));
          let cards = popped.len();
          popped.retain(|key, _| list.contains_key(key));
          let mut told = if popped.len() < cards { vec![Told::Popped, Told::Changed] } else { vec![Told::Changed] };
          if mail_changed {
            told.push(Told::Mail);
          }
          told
        }
        POSTED => {
          let Some(notice) = read::<Notice>(rest) else { return };
          if !state.filter.passes(&notice) {
            return; // on its way when its app was unticked: the new full list follows
          }
          let key = notice.key.clone();
          let live = state.incoming.is_none();
          let mail = live && state.is_mail(&notice);
          let new = Self::arrived(&mut state, notice);
          // A full list is shown once complete (at DONE)
          let mut told = if live { vec![Told::Changed] } else { vec![] };
          if new {
            told.push(Told::New(key));
          } else if state.popped.contains_key(&key) {
            told.push(Told::Popped); // updated
          }
          if mail {
            told.push(Told::Mail);
          }
          told
        }
        REMOVED => {
          let Ok(key) = std::str::from_utf8(rest) else { return };
          state.seen.remove(key);
          if let Some(incoming) = state.incoming.as_mut() {
            incoming.remove(key);
          }
          let mut told = vec![];
          if let Some(notice) = state.list.remove(key) {
            told.push(Told::Changed);
            if state.is_mail(&notice) {
              told.push(Told::Mail); // read, archived or deleted from the phone's notification
            }
          }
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
        APP_ROWS => {
          let Some(rows) = read::<Vec<AppRow>>(rest) else { return };
          state.app_rows.extend(rows);
          vec![]
        }
        APP_LIST => {
          let Some(mut list) = read::<AppList>(rest) else { return };
          let mut rows = std::mem::take(&mut state.app_rows);
          rows.append(&mut list.apps);
          list.apps = rows;
          for row in &mut list.apps {
            row.icon = state.apps.get(&row.app).and_then(|app| app.icon.clone());
          }
          vec![Told::Apps(list)]
        }
        ACTED => {
          let Some(acted) = read::<Acted>(rest) else { return };
          if let Some(to) = self.acting.lock().unwrap().remove(&acted.id) {
            let _ = to.send(acted.done);
          }
          vec![]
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
    // pop-up's cards stay). Not a call's card: nobody could say when it stops ringing. Still
    // ringing once linked again: it pops up again.
    let calls = {
      let mut state = self.state.lock().unwrap();
      state.list.clear();
      state.incoming = None;
      let OnPc { seen, popped, .. } = &mut *state;
      let cards = popped.len();
      popped.retain(|key, notice| {
        if notice.call.is_some() {
          seen.remove(key);
        }
        notice.call.is_none()
      });
      popped.len() < cards
    };
    self.acting.lock().unwrap().clear(); // the ones waiting: not pressed
    self.tell(Told::Changed);
    if calls {
      self.tell(Told::Popped);
    }
  }
}

// ---------- The PC's commands and events (phoneNotices.ts) ----------

#[cfg(desktop)]
pub mod pc {
  use super::*;
  use tauri::{AppHandle, Emitter, Manager, State};

  /// The page hears the changes from now on (at start, lib.rs): "phone-notices" (the list
  /// changed: ask phone_notices), "phone-popped" (the pop-up's cards changed, to every window:
  /// ask phone_popped), "phone-apps" (the phone's app list), "phone-mail" (check the mail now)
  pub fn tell_page(app: &AppHandle) {
    let page = app.clone();
    app.state::<Arc<PcSide>>().tell_to(Arc::new(move |told| {
      let _ = match told {
        Told::Changed => page.emit_to("main", "phone-notices", ()),
        Told::New(_) | Told::Popped => page.emit("phone-popped", ()),
        Told::Apps(list) => page.emit_to("main", "phone-apps", list),
        Told::Mail => page.emit_to("main", "phone-mail", ()),
      };
    }));
  }

  /// The phone's notifications now, newest first, with their apps
  #[tauri::command]
  pub fn phone_notices(side: State<'_, Arc<PcSide>>) -> Shown {
    side.shown()
  }

  /// The chats kept on the PC, newest first, with their apps (they change with "phone-notices")
  #[tauri::command]
  pub fn phone_chats(side: State<'_, Arc<PcSide>>) -> Chats {
    side.chats()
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

  /// Presses a notification's button on the phone (Reply: with `text`): true once the phone did
  #[tauri::command]
  pub async fn phone_notice_act(side: State<'_, Arc<PcSide>>, key: String, index: u32, text: Option<String>) -> Result<bool, String> {
    let side = side.inner().clone();
    tauri::async_runtime::spawn_blocking(move || side.act(&key, index, text)).await.map_err(|error| error.to_string())
  }

  /// The addresses SyncR's Mail checks: their phone Gmail notifications never pop up, and
  /// "phone-mail" says when one appeared or went
  #[tauri::command]
  pub fn phone_mail_accounts(side: State<'_, Arc<PcSide>>, emails: Vec<String>) {
    side.set_mail(emails);
  }

  /// A reminder done or postponed on the PC: its calendar notification on the phone goes too
  /// (`for_ms`: how long it may wait for the link, and a late notification still counts)
  #[tauri::command]
  pub fn phone_calendar_done(side: State<'_, Arc<PcSide>>, title: String, for_ms: u64) {
    side.calendar_done(title, for_ms);
  }

  /// An email read, archived or deleted on the PC: its Gmail notification on the phone goes too
  #[tauri::command]
  pub fn phone_mail_done(side: State<'_, Arc<PcSide>>, mail: MailDone) {
    side.mail_done(mail);
  }

  /// Asks the phone for its app list ("phone-apps" answers); false if not connected
  #[tauri::command]
  pub fn phone_apps(side: State<'_, Arc<PcSide>>) -> bool {
    side.ask_apps()
  }

  /// Settings → Phone: which apps are sent (`filter`) and which never pop up (`quiet`, bell off)
  #[tauri::command]
  pub fn phone_notice_apps(side: State<'_, Arc<PcSide>>, filter: Filter, quiet: Vec<String>) {
    side.set_apps(filter, quiet);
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
    pressed: Arc<Mutex<Vec<(String, u32, Option<String>)>>>,
    more_apps: Arc<Mutex<usize>>, // apps after Bank and Chat (long names)
    slow: Arc<Mutex<Duration>>,   // how long the app list takes
    slow_press: Arc<Mutex<Duration>>,
  }

  impl Android for FakeAndroid {
    fn dismiss(&self, keys: &[String]) {
      self.dismissed.lock().unwrap().extend(keys.iter().cloned());
    }
    fn apps(&self) -> Vec<App> {
      std::thread::sleep(*self.slow.lock().unwrap());
      let app = |app: &str, name: &str| App { app: app.into(), name: name.into(), icon: Some(format!("{name}-icon")) };
      let mut apps = vec![app("bank.app", "Bank"), app("chat.app", "Chat")];
      for count in 0..*self.more_apps.lock().unwrap() {
        apps.push(app(&format!("app{count:04}.example"), &format!("App {count:04} {}", "é".repeat(190))));
      }
      apps
    }
    fn access(&self) -> bool {
      true
    }
    fn act(&self, key: &str, index: u32, text: Option<&str>) -> bool {
      std::thread::sleep(*self.slow_press.lock().unwrap());
      self.pressed.lock().unwrap().push((key.into(), index, text.map(String::from)));
      key != "refused"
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
    pc.state.lock().unwrap().filter = Filter { except: true, apps: vec![], calls: false };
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
    pair.pc.set_apps(Filter { except: false, apps: vec!["chat.app".into()], calls: false }, vec![]);
    assert_eq!(changed(&pair), vec!["a"]);
    pair.phone.posted(&posted("c", "bank.app", "Bank", 0, false));
    pair.phone.removed("b");
    assert!(quiet(&pair).is_empty());
    assert!(!pair.phone.state.lock().unwrap().sent.contains("c"));
    // All except Chat
    pair.pc.set_apps(Filter { except: true, apps: vec!["chat.app".into()], calls: false }, vec![]);
    assert_eq!(changed(&pair), vec!["c"]);
  }

  #[test]
  fn nothing_is_sent_before_the_filter() {
    let filter = Filter::default(); // "only the apps I pick", none picked
    assert!(!filter.lets("chat.app"));
    assert!(Filter { except: true, apps: vec![], calls: false }.lets("chat.app"));
    let pc = PcSide::start(Links::default());
    assert_eq!(pc.state.lock().unwrap().filter, Filter::default());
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

  const DIALER: &str = "com.samsung.android.incallui";

  // A ringing call, as LinkReader.kt hands it over (never "clearable", often in the Silent part)
  fn ringing(key: &str, app: &str, who: &str, own: bool) -> String {
    let mut json: serde_json::Value = serde_json::from_str(&posted(key, app, who, 0, true)).unwrap();
    json["lines"] = serde_json::json!([]);
    json["buttons"] = serde_json::json!([{ "index": 1000, "title": "Decline", "reply": false }]);
    json["call"] = serde_json::json!({ "own": own });
    json.to_string()
  }

  fn new_ones(told: Vec<Told>) -> Vec<String> {
    told.into_iter().filter_map(|told| if let Told::New(key) = told { Some(key) } else { None }).collect()
  }

  fn only(apps: &[&str], calls: bool) -> Filter {
    Filter { except: false, apps: apps.iter().map(|app| app.to_string()).collect(), calls }
  }

  #[test]
  fn a_call_pops_up_until_it_stops_ringing() {
    let pair = pair(|_| {});
    pair.pc.set_apps(only(&[], true), vec![DIALER.into()]); // no app picked, even its bell off
    quiet(&pair);
    pair.phone.posted(&ringing("call", DIALER, "Léa", true));
    assert_eq!(new_ones(quiet(&pair)), vec!["call"]);
    let card = pair.pc.popped().notices.remove(0);
    assert_eq!((card.title.as_str(), card.call), ("Léa", Some(Call { own: true })));
    // Closed with ✕, still ringing: an update doesn't bring it back
    pair.pc.close_popped(vec!["call".into()]);
    std::thread::sleep(Duration::from_millis(5)); // a later `posted`
    pair.phone.posted(&ringing("call", DIALER, "Léa Martin", true));
    assert!(new_ones(quiet(&pair)).is_empty());
    assert!(popped(&pair).is_empty());
    // Over, then the same number again: a new card, gone once answered
    pair.phone.removed("call");
    pair.phone.posted(&ringing("call", DIALER, "Léa", true));
    assert_eq!(new_ones(quiet(&pair)), vec!["call"]);
    pair.phone.removed("call");
    quiet(&pair);
    assert!(popped(&pair).is_empty());
    assert!(pair.pc.shown().notices.is_empty());
  }

  #[test]
  fn a_calls_card_goes_when_its_notification_turns_into_another() {
    let pair = pair(|_| {});
    pair.pc.set_apps(only(&[], true), vec![]);
    pair.phone.posted(&ringing("call", DIALER, "Léa", true));
    wait(&pair, |told| matches!(told, Told::New(_)).then_some(()));
    // The same notification now says "Missed call", and its app isn't sent
    pair.phone.posted(&posted("call", DIALER, "Missed call", 0, false));
    wait(&pair, |told| (told == Told::Popped).then_some(()));
    assert!(pair.pc.popped().notices.is_empty());
    assert!(pair.pc.shown().notices.is_empty());
  }

  #[test]
  fn a_forgotten_phone_leaves_nothing() {
    let pair = pair(|phone| phone.posted(&posted("a", "chat.app", "Léa", 0, false)));
    assert_eq!(changed(&pair), vec!["a"]);
    pair.pc.state.lock().unwrap().chats.insert(
      ("chat.app".into(), "lea".into()),
      KeptChat { app: "chat.app".into(), id: "lea".into(), title: "Léa".into(), group: false, picture: None, messages: vec![], key: None, gaps: vec![] },
    );
    let filter = pair.pc.state.lock().unwrap().filter.clone();
    pair.pc_links.forget();
    pair.pc.calendar_done("Dentist".into(), 60_000); // waits for the link
    pair.pc.mail_done(code());
    assert_eq!(pair.pc.popped().notices.len(), 1); // a link only lost keeps the card
    pair.pc.forget();
    assert!(pair.pc.popped().notices.is_empty() && pair.pc.chats().chats.is_empty());
    let state = pair.pc.state.lock().unwrap();
    assert!(state.calendar_waiting.is_empty() && state.mail_waiting.is_empty());
    assert_eq!(state.filter, filter);
  }

  #[test]
  fn which_calls_are_sent() {
    let pair = pair(|phone| {
      phone.posted(&ringing("own", DIALER, "Léa", true));
      phone.posted(&ringing("wa", "whatsapp.app", "Tom", false));
    });
    // A PC from before calls (it doesn't ask for them): none, even with every app let through
    assert!(changed(&pair).is_empty());
    let shown = |filter: Filter, quiet_apps: Vec<String>| {
      pair.pc.set_apps(filter, quiet_apps);
      let mut keys = changed(&pair);
      keys.sort();
      keys
    };
    assert_eq!(shown(only(&[], true), vec![]), vec!["own"]);
    assert_eq!(shown(only(&["whatsapp.app"], true), vec![]), vec!["own", "wa"]);
    assert!(shown(only(&["whatsapp.app"], false), vec![]).is_empty());
    // Another app's bell off: in the 📱 list only
    quiet(&pair);
    pair.pc.set_apps(only(&["whatsapp.app"], true), vec!["whatsapp.app".into()]);
    quiet(&pair);
    pair.phone.posted(&ringing("wa2", "whatsapp.app", "Tom", false));
    assert!(new_ones(quiet(&pair)).is_empty());
    assert!(pair.pc.shown().notices.iter().any(|notice| notice.key == "wa2"));
  }

  #[test]
  fn a_call_is_declined_but_never_dismissed() {
    let pair = pair(|_| {});
    pair.pc.set_apps(only(&[], true), vec![]);
    quiet(&pair);
    pair.phone.posted(&ringing("call", DIALER, "Léa", true));
    quiet(&pair);
    pair.pc.dismiss(vec!["call".into()]);
    quiet(&pair);
    assert!(pair.android.dismissed.lock().unwrap().is_empty());
    assert_eq!(popped(&pair), vec!["call"]);
    assert!(pair.pc.act("call", 1000, None));
    assert_eq!(*pair.android.pressed.lock().unwrap(), vec![("call".to_string(), 1000, None)]);
  }

  #[test]
  fn a_calls_card_goes_with_the_link() {
    let pair = pair(|_| {});
    pair.pc.set_apps(only(&["chat.app"], true), vec![]);
    quiet(&pair);
    pair.phone.posted(&ringing("call", DIALER, "Léa", true));
    pair.phone.posted(&posted("a", "chat.app", "Tom", 0, false));
    quiet(&pair);
    assert_eq!(popped(&pair).len(), 2);
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    quiet(&pair);
    assert_eq!(popped(&pair), vec!["a"]); // the others stay
    // Still ringing once linked again: back, once
    link(&pair);
    assert_eq!(new_ones(quiet(&pair)), vec!["call"]);
  }

  const GOOGLE_CALENDAR: &str = "com.google.android.calendar";

  fn dismissed(pair: &Pair) -> Vec<String> {
    std::thread::sleep(Duration::from_millis(300));
    std::mem::take(&mut *pair.android.dismissed.lock().unwrap())
  }

  #[test]
  fn a_reminder_done_on_the_pc_clears_the_phones_calendar_notification() {
    let pair = pair(|phone| {
      phone.posted(&posted("cal", GOOGLE_CALENDAR, "Dentist ", 0, false));
      phone.posted(&posted("other", GOOGLE_CALENDAR, "Gym", 0, false));
      phone.posted(&posted("chat", "chat.app", "Dentist", 0, false)); // not a calendar app
      phone.posted(&posted("samsung", "com.samsung.android.calendar", "dentist", 0, false));
    });
    pair.pc.set_apps(Filter::default(), vec![]); // no app picked: the phone still looks itself
    std::thread::sleep(Duration::from_millis(300));
    pair.pc.calendar_done(" Dentist".into(), CALENDAR_KEEP_MS);
    let mut gone = dismissed(&pair);
    gone.sort();
    assert_eq!(gone, vec!["cal", "samsung"]);
    // Its alert arriving just after (Done pressed first): cleared too, never sent to the PC
    pair.pc.set_apps(Filter { except: true, apps: vec![], calls: false }, vec![]);
    std::thread::sleep(Duration::from_millis(300));
    pair.phone.posted(&posted("late", GOOGLE_CALENDAR, "Dentist", 0, false));
    assert_eq!(dismissed(&pair), vec!["late"]);
    assert!(!pair.phone.state.lock().unwrap().sent.contains("late"));
    // Nothing for an empty title or no time left
    pair.pc.calendar_done("  ".into(), CALENDAR_KEEP_MS);
    pair.pc.calendar_done("Gym".into(), 0);
    assert!(dismissed(&pair).is_empty());
  }

  #[test]
  fn a_late_calendar_notification_counts_only_for_a_short_time() {
    let pair = pair(|_| {});
    // Postponed: the new alert comes in 100 ms and must stay
    pair.pc.calendar_done("Dentist".into(), 100);
    std::thread::sleep(Duration::from_millis(300));
    pair.phone.posted(&posted("again", GOOGLE_CALENDAR, "Dentist", 0, false));
    assert!(dismissed(&pair).is_empty());
    // Done: at most CALENDAR_LATE_MS on the phone
    pair.pc.calendar_done("Gym".into(), CALENDAR_KEEP_MS);
    std::thread::sleep(Duration::from_millis(300));
    let until = pair.phone.state.lock().unwrap().calendar_done.iter().find(|(title, _)| title == "gym").unwrap().1;
    assert!(until <= now_ms() + CALENDAR_LATE_MS as i64);
  }

  #[test]
  fn a_reminder_done_while_not_connected_waits_for_the_link() {
    let pair = pair(|phone| phone.posted(&posted("cal", GOOGLE_CALENDAR, "Dentist", 0, false)));
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    std::thread::sleep(Duration::from_millis(300));
    pair.pc.calendar_done("Dentist".into(), CALENDAR_KEEP_MS);
    pair.pc.calendar_done("Gym".into(), 1); // postponed: its time is over before the link is back
    assert!(dismissed(&pair).is_empty());
    pair.phone.posted(&posted("gym", GOOGLE_CALENDAR, "Gym", 0, false));
    std::thread::sleep(Duration::from_millis(100));
    link(&pair);
    assert_eq!(dismissed(&pair), vec!["cal"]);
    assert!(pair.pc.state.lock().unwrap().calendar_waiting.is_empty()); // sent once only
  }

  // As the Fold7 showed it (2027-01-02): the subject, then the email's start, in one text
  fn gmail_for(key: &str, mail: &MailDone) -> String {
    let mut notice: serde_json::Value = serde_json::from_str(&posted(key, GMAIL, &mail.from, 0, false)).unwrap();
    notice["sub"] = mail.account.as_str().into();
    notice["lines"] = vec![format!("{}\nHello, here is your code", mail.subject)].into();
    notice["time"] = (mail.at + 900).into();
    notice.to_string()
  }

  fn code() -> MailDone {
    MailDone { account: "me@gmail.com".into(), from: "Shop".into(), subject: "Your  code".into(), at: now_ms() - 60_000 }
  }

  #[test]
  fn an_email_done_on_the_pc_clears_the_phones_gmail_notification() {
    let mail = code();
    let like = |change: &dyn Fn(&mut MailDone)| {
      let mut other = mail.clone();
      change(&mut other);
      other
    };
    let long = like(&|mail| mail.subject = "é".repeat(500));
    let pair = pair(|phone| {
      phone.posted(&gmail_for("mail", &mail));
      phone.posted(&gmail_for("newer", &like(&|mail| mail.at += 40_000))); // a second code
      phone.posted(&gmail_for("account", &like(&|mail| mail.account = "other@gmail.com".into())));
      phone.posted(&gmail_for("sender", &like(&|mail| (mail.from, mail.at) = ("Bank".into(), mail.at + 5_000))));
      phone.posted(&gmail_for("subject", &like(&|mail| mail.subject = "Your code is here".into())));
      phone.posted(&gmail_for("app", &mail).replace(GMAIL, "other.app"));
      phone.posted(&gmail_for("long", &long));
    });
    pair.pc.set_apps(Filter::default(), vec![]); // Gmail not picked: the phone still looks itself
    std::thread::sleep(Duration::from_millis(300));
    pair.pc.mail_done(like(&|mail| mail.subject = "your code ".into()));
    assert_eq!(dismissed(&pair), vec!["mail"]);
    pair.pc.mail_done(long);
    assert_eq!(dismissed(&pair), vec!["long"]);
    // The name it has in your contacts
    pair.pc.mail_done(like(&|mail| (mail.from, mail.subject) = ("Shop Ltd".into(), "Your code is here".into())));
    assert_eq!(dismissed(&pair), vec!["subject"]);
    // Posted again by Gmail, which doesn't know yet: cleared again, never sent to the PC
    pair.pc.set_apps(Filter { except: true, apps: vec![], calls: false }, vec![]);
    std::thread::sleep(Duration::from_millis(300));
    pair.phone.posted(&gmail_for("again", &mail));
    assert_eq!(dismissed(&pair), vec!["again"]);
    assert!(!pair.phone.state.lock().unwrap().sent.contains("again"));
  }

  #[test]
  fn emails_done_while_not_connected_wait_for_the_link() {
    let mail = code();
    let pair = pair(|phone| phone.posted(&gmail_for("mail", &mail)));
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    std::thread::sleep(Duration::from_millis(300));
    pair.pc.mail_done(mail.clone());
    pair.pc.mail_done(mail.clone()); // opened, then Done: once
    assert_eq!(pair.pc.state.lock().unwrap().mail_waiting.len(), 1);
    assert!(dismissed(&pair).is_empty());
    link(&pair);
    assert_eq!(dismissed(&pair), vec!["mail"]);
    assert!(pair.pc.state.lock().unwrap().mail_waiting.is_empty());
  }

  #[test]
  fn emails_done_are_kept_for_a_time_and_not_too_many() {
    let mut kept = vec![];
    keep_mail(&mut kept, code(), now_ms() - 1); // its time is over
    for at in 0..MAX_MAIL_DONE as i64 + 5 {
      keep_mail(&mut kept, MailDone { at, ..code() }, now_ms() + 60_000);
    }
    assert_eq!((kept.len(), kept[0].0.at), (MAX_MAIL_DONE, 5));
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

  fn gmail(key: &str, account: &str) -> String {
    let mut notice: serde_json::Value = serde_json::from_str(&posted(key, GMAIL, "Shop", 0, false)).unwrap();
    notice["sub"] = account.into();
    notice.to_string()
  }

  #[test]
  fn gmail_for_a_checked_address_never_pops_up() {
    let pair = pair(|_| {});
    changed(&pair);
    pair.pc.set_mail(vec!["Me@Gmail.com".into()]);
    // A checked address (any case): in the list, no pop-up, the mail checked now
    pair.phone.posted(&gmail("m", " me@gmail.com"));
    assert_eq!(changed(&pair), vec!["m"]);
    let told = quiet(&pair);
    assert!(told.contains(&Told::Mail), "{told:?}");
    assert!(!told.iter().any(|told| matches!(told, Told::New(_))), "{told:?}");
    assert!(popped(&pair).is_empty());
    // Another address, or no address: pops up as usual, no check
    pair.phone.posted(&gmail("o", "other@gmail.com"));
    wait(&pair, |told| (told == Told::New("o".into())).then_some(()));
    pair.phone.posted(&posted("n", GMAIL, "Shop", 0, false));
    wait(&pair, |told| (told == Told::New("n".into())).then_some(()));
    assert!(!quiet(&pair).contains(&Told::Mail));
    // Gone from the phone (read or deleted there): checked again; another one gone: not
    pair.phone.removed("m");
    assert!(quiet(&pair).contains(&Told::Mail));
    pair.phone.removed("o");
    assert!(!quiet(&pair).contains(&Told::Mail));
    // Linked again with it on the phone: checked once the full list is in
    pair.phone.posted(&gmail("m2", "me@gmail.com"));
    quiet(&pair);
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    changed(&pair);
    link(&pair);
    assert!(quiet(&pair).contains(&Told::Mail));
    assert!(!popped(&pair).contains(&"m2".to_string()));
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
    let list = wait(&pair, |told| if let Told::Apps(list) = told { Some(list) } else { None });
    assert!(list.access);
    let rows = list.apps;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].last, None);
    assert!(rows[1].last.is_some_and(|last| (5000..60_000).contains(&last)));
    // Each icon came before the list; Chat's kept from its notification
    assert_eq!(rows[0].icon.as_deref(), Some("Bank-icon"));
    assert_eq!(rows[1].icon.as_deref(), Some("aWNvbg=="));
    // Asked again: no icon sent twice, still there
    assert_eq!(pair.phone.state.lock().unwrap().sent_apps.len(), 2);
    assert!(pair.pc.ask_apps());
    let again = wait(&pair, |told| if let Told::Apps(list) = told { Some(list) } else { None });
    assert_eq!(again.apps[0].icon.as_deref(), Some("Bank-icon"));
  }

  #[test]
  fn a_long_app_list_comes_in_pieces() {
    // 1000 apps with long names: ~400 KB of rows, far over one message
    let pair = pair(|_| {});
    *pair.android.more_apps.lock().unwrap() = 1000;
    let expected: Vec<String> = pair.android.apps().into_iter().map(|app| app.app).collect();
    let rows = |list: &AppList| list.apps.iter().map(|row| row.app.clone()).collect::<Vec<_>>();
    assert!(pair.pc.ask_apps());
    let list = wait(&pair, |told| if let Told::Apps(list) = told { Some(list) } else { None });
    // All there, in the phone's order, each with its name and icon
    assert_eq!(rows(&list), expected);
    let last = &list.apps[1001];
    assert!(last.name.starts_with("App 0999 é") && last.name.chars().count() == 199);
    assert_eq!(last.icon.as_deref(), Some(format!("{}-icon", last.name).as_str()));
    // Asked again: the same list, no rows left over from the first one
    assert!(pair.pc.ask_apps());
    let again = wait(&pair, |told| if let Told::Apps(list) = told { Some(list) } else { None });
    assert_eq!(rows(&again), expected);
  }

  #[test]
  fn a_slow_app_list_keeps_the_link_answering() {
    // The icons take longer to draw than the PC waits for any word (LOST): the phone still
    // answers meanwhile, and the list comes after
    let pair = pair(|_| {});
    *pair.android.slow.lock().unwrap() = Duration::from_millis(1500);
    assert!(pair.pc.ask_apps());
    std::thread::sleep(Duration::from_millis(100));
    assert!(pair.pc_links.ping().is_ok_and(|time| time < 300));
    let list = wait(&pair, |told| if let Told::Apps(list) = told { Some(list) } else { None });
    assert_eq!(list.apps.len(), 2);
    assert!(pair.pc_links.connected());
  }

  #[test]
  fn a_bell_off_lists_without_popping_up() {
    let pair = pair(|_| {});
    assert_eq!(changed(&pair), Vec::<String>::new());
    pair.pc.set_apps(Filter { except: true, apps: vec![], calls: false }, vec!["bank.app".into()]);
    pair.phone.posted(&posted("b", "bank.app", "Bank", 0, false));
    assert_eq!(changed(&pair), vec!["b"]);
    pair.phone.posted(&posted("a", "chat.app", "Léa", 0, false));
    wait(&pair, |told| (told == Told::New("a".into())).then_some(()));
    assert_eq!(popped(&pair), vec!["a"]);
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

  #[test]
  fn a_chat_keeps_its_newest_messages_that_fit() {
    let pair = pair(|_| {});
    assert_eq!(changed(&pair), Vec::<String>::new());
    let mut messages: Vec<_> = (0..100)
      .map(|n| serde_json::json!({ "from": "Léa", "text": format!("{n} {}", "x".repeat(500)), "time": n }))
      .collect();
    messages.push(serde_json::json!({ "text": "y".repeat(5000), "time": 100 })); // yours, very long
    let mut json: serde_json::Value = serde_json::from_str(&posted("a", "chat.app", "Léa", 0, false)).unwrap();
    json["chat"] = serde_json::json!({ "id": "7", "group": false, "messages": messages });
    pair.phone.posted(&json.to_string());
    assert_eq!(changed(&pair), vec!["a"]);
    let chat = pair.pc.shown().notices[0].chat.clone().unwrap();
    assert_eq!(chat.id, "7");
    let last = chat.messages.last().unwrap();
    assert_eq!((last.from.clone(), last.text.chars().count(), last.time), (None, MAX_MESSAGE + 1, 100));
    let size: usize = chat.messages.iter().map(|message| serde_json::to_vec(message).unwrap().len()).sum();
    assert!(size <= MAX_CHAT && size > MAX_CHAT - 600);
    // Oldest first, none skipped in between
    let first = chat.messages[0].time;
    assert!(first > 0);
    assert!(chat.messages.iter().zip(first..).all(|(message, time)| message.time == time));
  }

  #[test]
  fn the_largest_notice_fits_in_a_frame() {
    // Control characters take 6 bytes each in JSON: the worst case
    let worst = |count: usize| "\u{1}".repeat(count);
    let messages: Vec<_> = (0..50).map(|n| serde_json::json!({ "from": worst(1000), "text": worst(5000), "time": n })).collect();
    let json = serde_json::json!({
      "key": worst(150), "app": "chat.app", "title": worst(1000), "sub": worst(1000),
      "lines": [worst(1000), worst(1000), worst(1000)], "time": 0, "posted": now_ms(), "silent": false,
      "picture": "p".repeat(MAX_PICTURE), "appName": "Chat",
      "buttons": [{ "index": 0, "title": worst(100), "reply": true }, { "index": 1, "title": worst(100) }, { "index": 2, "title": worst(100) }],
      "chat": { "id": worst(1000), "group": true, "messages": messages }
    });
    let pair = pair(|_| {});
    assert_eq!(changed(&pair), Vec::<String>::new());
    pair.phone.posted(&json.to_string());
    assert_eq!(changed(&pair).len(), 1);
    let notice = pair.pc.shown().notices[0].clone();
    assert!(message(POSTED, &notice).len() < 65535 - 16 - 1000);
  }

  #[test]
  fn an_apps_last_notification_is_its_newest() {
    // The reader starting hands over what the phone shows, in any order
    let pair = pair(|phone| {
      phone.posted(&posted("new", "chat.app", "Léa", 5000, false));
      phone.posted(&posted("old", "chat.app", "Tom", 60 * 60 * 1000, false));
    });
    assert!(pair.pc.ask_apps());
    let list = wait(&pair, |told| if let Told::Apps(list) = told { Some(list) } else { None });
    assert!(list.apps[1].last.is_some_and(|last| last < 60_000), "{:?}", list.apps[1].last);
  }

  #[test]
  fn a_call_after_a_missed_one_pops_up() {
    // Another app's "Missed call", still there, turns into a new call (the same key)
    let pair = pair(|_| {});
    pair.phone.posted(&posted("call", "whatsapp.app", "Missed call", 0, false));
    assert_eq!(new_ones(quiet(&pair)), vec!["call"]);
    pair.pc.set_apps(Filter { except: true, apps: vec![], calls: true }, vec![]);
    pair.pc.close_popped(vec!["call".into()]);
    quiet(&pair);
    pair.phone.posted(&ringing("call", "whatsapp.app", "Tom", false));
    assert_eq!(new_ones(quiet(&pair)), vec!["call"]);
  }

  // A Google Messages-like chat notification: `messages` = (from, text, time), none = you
  fn chat_posted(key: &str, app: &str, id: &str, title: &str, messages: &[(Option<&str>, &str, i64)]) -> String {
    let mut json: serde_json::Value = serde_json::from_str(&posted(key, app, title, 0, false)).unwrap();
    let messages: Vec<_> = messages.iter().map(|(from, text, time)| serde_json::json!({ "from": from, "text": text, "time": time })).collect();
    json["chat"] = serde_json::json!({ "id": id, "group": false, "messages": messages });
    json.to_string()
  }

  // The chats kept: (id, key on the phone, messages as "from:text", you = "me")
  fn chats(pair: &Pair) -> Vec<(String, Option<String>, Vec<String>)> {
    let said = |message: &ChatMessage| format!("{}:{}", message.from.as_deref().unwrap_or("me"), message.text);
    let chats = pair.pc.chats().chats;
    chats.into_iter().map(|chat| (chat.id, chat.key, chat.messages.iter().map(said).collect())).collect()
  }

  #[test]
  fn chats_are_kept_after_their_notification() {
    let pair = pair(|phone| phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1), (Some("Léa"), "there?", 2)])));
    assert_eq!(changed(&pair), vec!["a"]);
    let both = vec!["Léa:hi".to_string(), "Léa:there?".into()];
    assert_eq!(chats(&pair), vec![("7".into(), Some("a".into()), both.clone())]);
    // Your reply updates the notification: added once, nothing doubled
    pair.phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1), (Some("Léa"), "there?", 2), (None, "yes", 3)]));
    changed(&pair);
    let three = vec!["Léa:hi".to_string(), "Léa:there?".into(), "me:yes".into()];
    assert_eq!(chats(&pair), vec![("7".into(), Some("a".into()), three.clone())]);
    // Read on the phone: the chat stays, without a notification (no Reply)
    pair.phone.removed("a");
    changed(&pair);
    assert_eq!(chats(&pair), vec![("7".into(), None, three.clone())]);
    // The next notification holds only the new message: added after the others
    pair.phone.posted(&chat_posted("b", "chat.app", "7", "Léa", &[(Some("Léa"), "ok", 4)]));
    changed(&pair);
    let four = [three.clone(), vec!["Léa:ok".into()]].concat();
    assert_eq!(chats(&pair), vec![("7".into(), Some("b".into()), four.clone())]);
    // Also dismissed from the PC and while the link is down
    pair.pc.dismiss(vec!["b".into()]);
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    changed(&pair);
    assert_eq!(chats(&pair), vec![("7".into(), None, four)]);
  }

  #[test]
  fn your_own_reply_never_pops_up() {
    let pair = pair(|phone| phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1)])));
    assert_eq!(new_ones(quiet(&pair)), vec!["a"]);
    // Its card still there: it shows your reply
    std::thread::sleep(Duration::from_millis(5)); // a later `posted`
    pair.phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1), (None, "yes", 2)]));
    assert!(new_ones(quiet(&pair)).is_empty());
    assert_eq!(pair.pc.popped().notices[0].chat.as_ref().unwrap().messages.len(), 2);
    // Its card closed: your next reply doesn't bring it back, their answer does
    pair.pc.close_popped(vec!["a".into()]);
    pair.phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1), (None, "yes", 2), (None, "or no", 3)]));
    assert!(new_ones(quiet(&pair)).is_empty());
    assert!(popped(&pair).is_empty());
    std::thread::sleep(Duration::from_millis(5));
    pair.phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(None, "or no", 3), (Some("Léa"), "ok", 4)]));
    assert_eq!(new_ones(quiet(&pair)), vec!["a"]);
  }

  #[test]
  fn an_app_just_unticked_leaves_no_chat() {
    let pair = pair(|_| {});
    quiet(&pair);
    // Its message was already on its way when the app was unticked
    pair.pc.set_apps(Filter::default(), vec![]);
    let late: Posted = serde_json::from_str(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1)])).unwrap();
    pair.pc.message(&message(POSTED, &late.notice));
    assert!(new_ones(quiet(&pair)).is_empty());
    assert!(chats(&pair).is_empty() && popped(&pair).is_empty());
  }

  #[test]
  fn a_chat_without_any_text_is_not_kept() {
    let pair = pair(|phone| phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[]))); // only a picture
    assert_eq!(changed(&pair), vec!["a"]);
    assert!(chats(&pair).is_empty());
  }

  #[test]
  fn kept_chats_mark_where_messages_may_be_missing() {
    let gaps = |pair: &Pair| pair.pc.chats().chats[0].gaps.clone();
    let pair = pair(|phone| phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "hi", 1), (Some("Léa"), "there?", 2)])));
    changed(&pair);
    assert_eq!(gaps(&pair), Vec::<i64>::new()); // the first one: nothing before it to miss
    // An update sharing a message: nothing missing
    pair.phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "there?", 2), (None, "yes", 3)]));
    changed(&pair);
    assert_eq!(gaps(&pair), Vec::<i64>::new());
    // Read on the phone, then a notification with only new messages: maybe some missing before them
    pair.phone.removed("a");
    changed(&pair);
    pair.phone.posted(&chat_posted("b", "chat.app", "7", "Léa", &[(Some("Léa"), "ok", 6), (Some("Léa"), "and?", 7)]));
    changed(&pair);
    assert_eq!(gaps(&pair), vec![6]);
    // The same notification again: nothing new, no new gap
    pair.phone.posted(&chat_posted("b", "chat.app", "7", "Léa", &[(Some("Léa"), "ok", 6), (Some("Léa"), "and?", 7)]));
    changed(&pair);
    assert_eq!(gaps(&pair), vec![6]);
  }

  #[test]
  fn chats_are_apart_by_app_and_id_newest_first() {
    let pair = pair(|phone| {
      phone.posted(&chat_posted("a", "chat.app", "7", "Léa", &[(Some("Léa"), "old", 10)]));
      phone.posted(&chat_posted("b", "chat.app", "8", "Tom", &[(Some("Tom"), "new", 20)]));
      phone.posted(&chat_posted("c", "other.app", "7", "Zoé", &[(Some("Zoé"), "newest", 30)]));
      phone.posted(&posted("d", "chat.app", "Not a chat", 0, false));
    });
    changed(&pair);
    let ids: Vec<_> = pair.pc.chats().chats.into_iter().map(|chat| (chat.app, chat.id, chat.title)).collect();
    let expected = [("other.app", "7", "Zoé"), ("chat.app", "8", "Tom"), ("chat.app", "7", "Léa")];
    assert_eq!(ids, expected.map(|(app, id, title)| (app.to_string(), id.to_string(), title.to_string())));
    // An app no longer sent: its chats go, the others stay
    pair.pc.set_apps(Filter { except: true, apps: vec!["other.app".into()], calls: false }, vec![]);
    let ids: Vec<_> = pair.pc.chats().chats.into_iter().map(|chat| chat.id).collect();
    assert_eq!(ids, vec!["8", "7"]);
  }

  #[test]
  fn kept_chats_have_limits() {
    let mut state = OnPc::default();
    let notice = |id: &str, from: i64, count: i64| -> Notice {
      let messages: Vec<_> = (from..from + count).map(|time| (Some("Léa"), "x", time)).collect();
      serde_json::from_str(&chat_posted("a", "chat.app", id, "Léa", &messages)).unwrap()
    };
    // The oldest messages go past the limit
    for part in 0..6 {
      state.keep_chat(&notice("7", part * 100, 100));
    }
    let messages = &state.chats[&("chat.app".to_string(), "7".to_string())].messages;
    assert_eq!(messages.len(), MAX_KEPT_MESSAGES);
    assert_eq!((messages[0].time, messages.last().unwrap().time), (100, 599));
    // The chat quiet the longest goes past the limit, never the one just added
    for n in 0..MAX_KEPT_CHATS as i64 {
      state.keep_chat(&notice(&format!("c{n}"), 1000 + n, 1));
    }
    assert_eq!(state.chats.len(), MAX_KEPT_CHATS);
    assert!(!state.chats.contains_key(&("chat.app".to_string(), "7".to_string())));
    state.keep_chat(&notice("older", 0, 1));
    assert!(state.chats.contains_key(&("chat.app".to_string(), "older".to_string())));
    assert!(!state.chats.contains_key(&("chat.app".to_string(), "c0".to_string())));
  }

  fn with_buttons(key: &str) -> String {
    let mut json: serde_json::Value = serde_json::from_str(&posted(key, "chat.app", "Léa", 0, false)).unwrap();
    json["buttons"] = serde_json::json!([
      { "index": 0, "title": "Reply", "reply": true },
      { "index": 2, "title": "Mark as read" },
      { "index": 3, "title": "Archive" },
      { "index": 4, "title": "One too many" }
    ]);
    json.to_string()
  }

  #[test]
  fn buttons_pressed_from_the_pc() {
    let pair = pair(|phone| {
      phone.posted(&with_buttons("a"));
      phone.posted(&with_buttons("refused"));
    });
    changed(&pair);
    assert_eq!(pair.pc.shown().notices[0].buttons.len(), MAX_BUTTONS); // at most 3, like Android
    assert!(pair.pc.act("a", 0, Some("On my way".into())));
    assert!(pair.pc.act("a", 2, None));
    let pressed = vec![("a".to_string(), 0, Some("On my way".to_string())), ("a".to_string(), 2, None)];
    assert_eq!(*pair.android.pressed.lock().unwrap(), pressed);
    // Not pressed: the phone refused, a reply without text (or a text for a plain button), an
    // empty or too long text, a button or notification the PC doesn't have
    assert!(!pair.pc.act("refused", 2, None));
    assert!(!pair.pc.act("a", 0, None));
    assert!(!pair.pc.act("a", 2, Some("text".into())));
    assert!(!pair.pc.act("a", 0, Some("  ".into())));
    assert!(!pair.pc.act("a", 0, Some("x".repeat(MAX_REPLY + 1))));
    assert!(!pair.pc.act("a", 4, None));
    assert!(!pair.pc.act("gone", 2, None));
    assert_eq!(pair.android.pressed.lock().unwrap().len(), 3);
    // The phone's copy changed (an update moved the buttons): refused there
    let mut moved: serde_json::Value = serde_json::from_str(&with_buttons("a")).unwrap();
    moved["buttons"][1]["title"] = "Delete".into();
    let moved = serde_json::from_value::<Posted>(moved).unwrap().notice;
    pair.phone.state.lock().unwrap().all.insert("a".into(), moved);
    assert!(!pair.pc.act("a", 2, None));
    assert_eq!(pair.android.pressed.lock().unwrap().len(), 3);
  }

  #[test]
  fn a_button_while_not_connected_is_not_pressed() {
    let pair = pair(|phone| phone.posted(&with_buttons("a")));
    changed(&pair);
    pair.phone_links.end(&(Arc::new(|_| {}) as crate::link_session::Tell));
    changed(&pair);
    // The pop-up's card stays, its buttons don't reach the phone
    assert_eq!(popped(&pair), vec!["a"]);
    assert!(!pair.pc.act("a", 2, None));
    assert!(pair.android.pressed.lock().unwrap().is_empty());
  }

  #[test]
  fn a_press_answered_over_the_next_connection() {
    // The phone answers through whichever connection is current: a press still waiting when a
    // newer connection replaces the old one keeps waiting, its answer may come that way
    let pair = pair(|phone| phone.posted(&with_buttons("a")));
    changed(&pair);
    *pair.android.slow_press.lock().unwrap() = Duration::from_millis(500);
    let pc = pair.pc.clone();
    let press = std::thread::spawn(move || pc.act("a", 2, None));
    std::thread::sleep(Duration::from_millis(200)); // the phone is pressing
    // The PC takes the new connection before it heard the old one end (Wi-Fi dropped)
    let ((pc_out, pc_in), (phone_out, phone_in)) = halves();
    pair.pc_links.start(Side::Pc, pc_out, pc_in, Arc::new(|_| {})).unwrap();
    pair.phone_links.start(Side::Phone, phone_out, phone_in, Arc::new(|_| {})).unwrap();
    assert!(press.join().unwrap());
    assert_eq!(pair.android.pressed.lock().unwrap().len(), 1);
  }
}
