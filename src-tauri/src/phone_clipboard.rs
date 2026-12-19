// Copied text sent between the PC and the phone (phase 5, release 1), over the link
// (link_session.rs), the same in both apps. Sent by hand only: the PC's Ctrl+Alt+C, tray entry
// and 📋 icon; the phone's Share → Send to PC and its quick settings tile. The side that gets it
// puts it in its clipboard, or opens it in the browser when the whole text is one web address
// (`is_link`), then says it arrived: the sender shows "Sent" only once it's really there.
// Nothing is kept on either side.
//
// Messages (first byte), next to the link's own (link_session.rs: A a P p F) and the
// notifications' (phone_notifications.rs: N X L R n D x i r l B b C), never reuse those:
// TEXT (8 bytes: its number, then the text in UTF-8), both ways · TOOK (the number): it arrived.

use crate::link_session::{Links, Listener};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const TEXT: u8 = b'T';
const TOOK: u8 = b't';

/// The longest text (UTF-8 bytes): one message fits in the link's frame (64 KB)
pub const MAX_TEXT: usize = 60 * 1024;
/// How long the sender waits for TOOK
const ANSWER_TIME: Duration = if cfg!(test) { Duration::from_millis(500) } else { Duration::from_secs(5) };

/// Why a text wasn't sent (the page and Android show their own words for each)
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum NotSent {
  /// Nothing (or only spaces) to send
  Empty,
  TooLong,
  NotConnected,
  /// Sent, but the other side didn't say it arrived
  NoAnswer,
}

impl NotSent {
  /// The name the page and Android get
  pub fn name(self) -> &'static str {
    match self {
      NotSent::Empty => "empty",
      NotSent::TooLong => "too-long",
      NotSent::NotConnected => "not-connected",
      NotSent::NoAnswer => "no-answer",
    }
  }
}

/// What the app does with a text that arrived: `link` = open it in the browser, else put it in
/// the clipboard. Called on the link's thread, so it must be quick.
pub type Arrived = Arc<dyn Fn(String, bool) + Send + Sync>;

pub struct Clipboard {
  links: Links,
  arrived: Mutex<Option<Arrived>>,
  waiting: Mutex<HashMap<u64, mpsc::Sender<()>>>,
  next: AtomicU64,
}

impl Clipboard {
  /// Made once per process, listening on the link
  pub fn start(links: Links) -> Arc<Clipboard> {
    let clipboard =
      Arc::new(Clipboard { links: links.clone(), arrived: Mutex::default(), waiting: Mutex::default(), next: AtomicU64::new(1) });
    links.listen(clipboard.clone());
    clipboard
  }

  /// What to do with the texts that arrive (none until set: they're dropped, unanswered)
  pub fn on_arrived(&self, arrived: Arrived) {
    *self.arrived.lock().unwrap() = Some(arrived);
  }

  /// Sends the text and waits until the other side says it arrived (5 s at most)
  pub fn send(&self, text: &str) -> Result<(), NotSent> {
    if text.trim().is_empty() {
      return Err(NotSent::Empty);
    }
    if text.len() > MAX_TEXT {
      return Err(NotSent::TooLong);
    }
    let number = self.next.fetch_add(1, Ordering::Relaxed);
    let (took, answer) = mpsc::channel();
    self.waiting.lock().unwrap().insert(number, took);
    let mut message = Vec::with_capacity(9 + text.len());
    message.push(TEXT);
    message.extend_from_slice(&number.to_be_bytes());
    message.extend_from_slice(text.as_bytes());
    let result = if !self.links.send(&message) {
      Err(NotSent::NotConnected)
    } else if answer.recv_timeout(ANSWER_TIME).is_ok() {
      Ok(())
    } else {
      Err(NotSent::NoAnswer)
    };
    self.waiting.lock().unwrap().remove(&number);
    result
  }

  /// Like `send`, but first waits up to `wait` for the link to connect (the phone sending from
  /// Share or the tile, the link just asked for)
  #[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))] // the phone app only
  pub fn send_when_connected(&self, text: &str, wait: Duration) -> Result<(), NotSent> {
    let until = Instant::now() + wait;
    while !self.links.connected() && Instant::now() < until {
      std::thread::sleep(Duration::from_millis(100));
    }
    self.send(text)
  }
}

impl Listener for Clipboard {
  fn connected(&self) {}

  fn message(&self, message: &[u8]) {
    let Some((&kind, rest)) = message.split_first() else { return };
    if rest.len() < 8 {
      return;
    }
    let (number, rest) = rest.split_at(8);
    match kind {
      TEXT => {
        let arrived = self.arrived.lock().unwrap().clone();
        let Some(arrived) = arrived else { return };
        let text = String::from_utf8_lossy(rest).into_owned();
        let link = is_link(&text);
        arrived(if link { text.trim().to_string() } else { text }, link);
        self.links.send(&[&[TOOK], number].concat());
      }
      TOOK => {
        let number = u64::from_be_bytes(number.try_into().unwrap());
        if let Some(took) = self.waiting.lock().unwrap().get(&number) {
          let _ = took.send(());
        }
      }
      _ => {}
    }
  }

  // What waits for an answer stops at once: it can't come any more
  fn ended(&self) {
    self.waiting.lock().unwrap().clear();
  }
}

/// The whole text (spaces around it aside) is one web address
pub fn is_link(text: &str) -> bool {
  let text = text.trim();
  let rest = text.strip_prefix("https://").or_else(|| text.strip_prefix("http://"));
  rest.is_some_and(|rest| !rest.is_empty() && !rest.starts_with('/') && !text.chars().any(char::is_whitespace))
}

/// The PC's side: Ctrl+Alt+C, the tray entry and the 📋 icon send what's copied; a text from the
/// phone goes in the clipboard, a link opens in the browser. Each outcome goes to the page
/// ("phone-clipboard"), which shows its short line in the pop-up corner.
#[cfg(windows)]
pub mod pc {
  use super::*;
  use crate::win_clipboard::{self, Clip};
  use std::sync::OnceLock;
  use tauri::{AppHandle, Emitter, Manager};
  use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT};
  use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY};

  /// What the page shows: `what` = sent, not-sent (with `reason`), copied, not-copied, link,
  /// link-failed
  #[derive(serde::Serialize, Clone)]
  struct Outcome {
    what: &'static str,
    reason: Option<&'static str>,
  }

  fn tell(app: &AppHandle, what: &'static str, reason: Option<&'static str>) {
    let _ = app.emit_to("main", "phone-clipboard", Outcome { what, reason });
  }

  /// Set once at start: what to do with the phone's texts
  pub fn init(app: &AppHandle) {
    let page = app.clone();
    app.state::<Arc<Clipboard>>().on_arrived(Arc::new(move |text, link| {
      if link {
        use tauri_plugin_opener::OpenerExt;
        match page.opener().open_url(&text, None::<&str>) {
          Ok(()) => tell(&page, "link", None),
          Err(e) => {
            log::warn!("Phone clipboard: link not opened: {e}");
            tell(&page, "link-failed", None);
          }
        }
      } else {
        tell(&page, if win_clipboard::write_text(&text) { "copied" } else { "not-copied" }, None);
      }
    }));
  }

  /// Sends what's copied (on its own thread: it waits for the phone's answer)
  pub fn send_copied(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
      // In UTF-16 units: never more than the UTF-8 bytes, so past this it's too long anyway
      let result = match win_clipboard::read_text(MAX_TEXT) {
        Clip::NoText => Err(NotSent::Empty),
        Clip::TooLong => Err(NotSent::TooLong),
        Clip::Text(text) => app.state::<Arc<Clipboard>>().send(&text),
      };
      match result {
        Ok(()) => tell(&app, "sent", None),
        Err(why) => tell(&app, "not-sent", Some(why.name())),
      }
    });
  }

  /// The 📋 icon in the 📱 list
  #[tauri::command]
  pub fn phone_clipboard_send(app: AppHandle) {
    send_copied(&app);
  }

  // Ctrl+Alt+C anywhere in Windows, only while a phone is paired (the page says: at start and when
  // pairing or forgetting), so the keys go back to other apps otherwise. Its own thread, which
  // gets the key press and the page's on/off as messages.
  const SHORTCUT: i32 = 1;
  const WM_ON: u32 = WM_APP + 1;
  const WM_OFF: u32 = WM_APP + 2;
  static SHORTCUT_THREAD: OnceLock<u32> = OnceLock::new();

  #[tauri::command]
  pub fn phone_clipboard_shortcut(app: AppHandle, on: bool) {
    let thread = *SHORTCUT_THREAD.get_or_init(|| {
      let (started, id) = mpsc::channel();
      std::thread::spawn(move || listen(app, started));
      id.recv().unwrap_or(0)
    });
    if thread != 0 {
      unsafe { PostThreadMessageW(thread, if on { WM_ON } else { WM_OFF }, 0, 0) };
    }
  }

  fn listen(app: AppHandle, started: mpsc::Sender<u32>) {
    unsafe {
      let mut message: MSG = std::mem::zeroed();
      // Makes the thread's message queue, so the on/off messages posted to it aren't lost
      PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
      let _ = started.send(windows_sys::Win32::System::Threading::GetCurrentThreadId());
      let mut on = false;
      while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
        match message.message {
          WM_ON if !on => {
            on = RegisterHotKey(std::ptr::null_mut(), SHORTCUT, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, u32::from(b'C')) != 0;
            if !on {
              log::warn!("Phone clipboard: Ctrl+Alt+C is already taken by another app");
            }
          }
          WM_OFF if on => {
            UnregisterHotKey(std::ptr::null_mut(), SHORTCUT);
            on = false;
          }
          WM_HOTKEY => send_copied(&app),
          _ => {}
        }
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::link_session::tests::halves;
  use crate::link_session::{Event, Side};

  #[test]
  fn links_are_one_address_only() {
    assert!(is_link("https://example.com/a?b=c#d"));
    assert!(is_link("  http://example.com\n"));
    assert!(!is_link("see https://example.com"));
    assert!(!is_link("https://example.com and more"));
    assert!(!is_link("https://"));
    assert!(!is_link("https:///path"));
    assert!(!is_link("ftp://example.com"));
    assert!(!is_link("example.com"));
    assert!(!is_link(""));
  }

  // Two linked sides on this computer, each with its clipboard part
  fn pair() -> (Links, Arc<Clipboard>, Links, Arc<Clipboard>) {
    let ((pc_out, pc_in), (phone_out, phone_in)) = halves();
    let (pc_links, phone_links) = (Links::default(), Links::default());
    let (pc_clip, phone_clip) = (Clipboard::start(pc_links.clone()), Clipboard::start(phone_links.clone()));
    let quiet: Arc<dyn Fn(Event) + Send + Sync> = Arc::new(|_| {});
    pc_links.start(Side::Pc, pc_out, pc_in, quiet.clone()).unwrap();
    phone_links.start(Side::Phone, phone_out, phone_in, quiet).unwrap();
    (pc_links, pc_clip, phone_links, phone_clip)
  }

  fn catch(clipboard: &Clipboard) -> mpsc::Receiver<(String, bool)> {
    let (got, caught) = mpsc::channel();
    let got = Mutex::new(got);
    clipboard.on_arrived(Arc::new(move |text, link| {
      let _ = got.lock().unwrap().send((text, link));
    }));
    caught
  }

  #[test]
  fn text_and_links_arrive_both_ways() {
    let (_pc_links, pc, _phone_links, phone) = pair();
    let on_phone = catch(&phone);
    let on_pc = catch(&pc);
    assert_eq!(pc.send("Hello, ünïcode 👋\nline 2"), Ok(()));
    assert_eq!(on_phone.try_recv().unwrap(), ("Hello, ünïcode 👋\nline 2".to_string(), false));
    assert_eq!(phone.send(" https://example.com/x \n"), Ok(()));
    assert_eq!(on_pc.try_recv().unwrap(), ("https://example.com/x".to_string(), true));
  }

  #[test]
  fn the_longest_text_fits_and_longer_is_refused() {
    let (_pc_links, pc, _phone_links, phone) = pair();
    let on_phone = catch(&phone);
    let longest = "é".repeat(MAX_TEXT / 2);
    assert_eq!(pc.send(&longest), Ok(()));
    assert_eq!(on_phone.try_recv().unwrap().0, longest);
    assert_eq!(pc.send(&format!("{longest}x")), Err(NotSent::TooLong));
    assert_eq!(pc.send(" \n\t"), Err(NotSent::Empty));
  }

  #[test]
  fn no_answer_without_a_receiver_and_not_connected_once_ended() {
    let (pc_links, pc, _phone_links, _phone) = pair();
    let started = Instant::now();
    assert_eq!(pc.send("nobody takes it"), Err(NotSent::NoAnswer));
    assert!(started.elapsed() >= ANSWER_TIME);
    pc_links.end(&(Arc::new(|_| {}) as Arc<dyn Fn(Event) + Send + Sync>));
    assert_eq!(pc.send("hello"), Err(NotSent::NotConnected));
  }

  #[test]
  fn waits_for_the_link_before_sending() {
    let lone = Clipboard::start(Links::default());
    let started = Instant::now();
    assert_eq!(lone.send_when_connected("hello", Duration::from_millis(300)), Err(NotSent::NotConnected));
    assert!(started.elapsed() >= Duration::from_millis(300));
  }
}
