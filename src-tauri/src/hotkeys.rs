// SyncR's shortcuts that work anywhere in Windows: one thread holds them all and starts what each
// one does. The page says which keys each has (shortcuts.ts, Settings → Shortcuts), each module
// whether it's on: a shortcut takes its keys from every other app, so only those of a module that's
// on are held. The ones another app already has are sent to the page (Settings shows them), and tried again
// each time the page or a module says something.
// While Settings waits for new keys, none is held: pressing one would run it instead of choosing it.
// Keys another app has never reach the page (Windows gives them to that app), so for that moment
// only, and with SyncR in front, a keyboard hook looks at each key press: another app's shortcut
// is stopped, and the page told. It keeps nothing, and every other key goes on as usual.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::performance_overlay::Press;
use std::collections::{BTreeMap, BTreeSet};
use std::ptr::{null, null_mut};
use std::sync::{mpsc, Mutex, MutexGuard, OnceLock};
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::Foundation::{GetLastError, ERROR_HOTKEY_ALREADY_REGISTERED, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
  GetAsyncKeyState, RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, VK_CONTROL, VK_ESCAPE, VK_F1, VK_F24, VK_LWIN, VK_MENU,
  VK_RWIN, VK_SHIFT, VK_TAB,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, PeekMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
  HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_APP, WM_HOTKEY, WM_KEYDOWN, WM_SYSKEYDOWN,
};

// The names shortcuts.ts gives them
#[derive(serde::Deserialize, serde::Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Shortcut {
  QuickCard,
  Lock,
  SaveWindow,
  RestoreWindow,
  RestoreAll,
  TopLeft,
  TopRight,
  BottomLeft,
  BottomRight,
  BlackScreen,
  VideoLink,
  SendToPhone,
  SwitchLanguage,
  UnfoldOverlay,
  HideOverlay,
  GameCoach,
  MarkMoment,
}

impl Shortcut {
  // Its number for Windows
  fn id(self) -> i32 {
    self as i32 + 1
  }
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Keys {
  ctrl: bool,
  alt: bool,
  shift: bool,
  code: u32, // Windows' number for the key
}

impl Keys {
  // False: another app has them
  fn register(&self, id: i32) -> bool {
    let held = |on, key| if on { key } else { 0 };
    let modifiers = held(self.ctrl, MOD_CONTROL) | held(self.alt, MOD_ALT) | held(self.shift, MOD_SHIFT);
    unsafe { RegisterHotKey(null_mut(), id, modifiers | MOD_NOREPEAT, self.code) != 0 }
  }
}

// What the page and the modules last said
struct Wanted {
  keys: BTreeMap<Shortcut, Keys>, // the ones turned off aren't in it
  on: BTreeSet<Shortcut>, // the language's isn't in it: no module, it works once it has keys
  waiting: bool, // Settings waits for new keys
}

impl Wanted {
  fn to_hold(&self) -> BTreeMap<Shortcut, Keys> {
    if self.waiting {
      return BTreeMap::new();
    }
    let on = |shortcut: &Shortcut| *shortcut == Shortcut::SwitchLanguage || self.on.contains(shortcut);
    self.keys.iter().filter(|(shortcut, _)| on(shortcut)).map(|(shortcut, keys)| (*shortcut, *keys)).collect()
  }
}

const WM_CHANGED: u32 = WM_APP + 1;
const WM_REFUSED: u32 = WM_APP + 2; // keys pressed for Settings are another app's
const TRY: i32 = 100; // a number for keys only tried
static WANTED: Mutex<Wanted> = Mutex::new(Wanted { keys: BTreeMap::new(), on: BTreeSet::new(), waiting: false });
static THREAD: OnceLock<u32> = OnceLock::new();

fn wanted() -> MutexGuard<'static, Wanted> {
  WANTED.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// From the page: at start, when keys change, when Settings starts or stops waiting for new ones,
/// and when a page showing them opens (the ones another app had are tried again). Gives the keys
/// that change place with the language, refused for the one that switches it.
#[tauri::command]
pub fn shortcut_keys(app: AppHandle, keys: BTreeMap<Shortcut, Keys>, waiting: bool) -> Vec<u32> {
  {
    let mut wanted = wanted();
    wanted.keys = keys;
    wanted.waiting = waiting;
  }
  changed(&app);
  crate::keyboard_language::moving_keys()
}

/// From the modules: these work from now on, or their keys go back to the other apps
pub fn set_on(app: &AppHandle, shortcuts: &[Shortcut], on: bool) {
  {
    let mut wanted = wanted();
    for shortcut in shortcuts {
      if on {
        wanted.on.insert(*shortcut);
      } else {
        wanted.on.remove(shortcut);
      }
    }
  }
  changed(app);
}

fn changed(app: &AppHandle) {
  let thread = *THREAD.get_or_init(|| {
    let (started, id) = mpsc::channel();
    let app = app.clone();
    std::thread::spawn(move || listen(app, started));
    id.recv().unwrap_or(0)
  });
  if thread != 0 {
    unsafe { PostThreadMessageW(thread, WM_CHANGED, 0, 0) };
  }
}

// Windows sends a key press to the thread that asked for the keys
fn listen(app: AppHandle, started: mpsc::Sender<u32>) {
  unsafe {
    let mut message: MSG = std::mem::zeroed();
    // Makes the thread's message queue, so the messages posted to it aren't lost
    PeekMessageW(&mut message, null_mut(), 0, 0, PM_NOREMOVE);
    let _ = started.send(GetCurrentThreadId());
    let mut held: BTreeMap<Shortcut, Keys> = BTreeMap::new();
    let mut hook: HHOOK = null_mut();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      match message.message {
        WM_CHANGED => {
          let (to_hold, waiting) = {
            let wanted = wanted();
            (wanted.to_hold(), wanted.waiting)
          };
          let taken = hold(&mut held, &to_hold);
          if waiting && hook.is_null() {
            hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(key_pressed), GetModuleHandleW(null()), 0);
          } else if !waiting {
            if !hook.is_null() {
              UnhookWindowsHookEx(hook);
              hook = null_mut();
            }
            if !taken.is_empty() {
              log::warn!("Shortcuts already taken by another app: {taken:?}");
            }
            let _ = app.emit_to("main", "shortcuts-taken", taken);
          }
        }
        WM_REFUSED => {
          let _ = app.emit_to("main", "shortcut-refused", ());
        }
        // Not held: let go just now
        WM_HOTKEY => {
          if let Some(shortcut) = held.keys().find(|shortcut| shortcut.id() == message.wParam as i32) {
            run(&app, *shortcut);
          }
        }
        _ => {}
      }
    }
  }
}

// All the old keys go first: two shortcuts may have swapped theirs. Gives the ones another app has.
fn hold(held: &mut BTreeMap<Shortcut, Keys>, to_hold: &BTreeMap<Shortcut, Keys>) -> Vec<Shortcut> {
  held.retain(|shortcut, keys| {
    let keep = to_hold.get(shortcut) == Some(keys);
    if !keep {
      unsafe { UnregisterHotKey(null_mut(), shortcut.id()) };
    }
    keep
  });
  let mut taken = Vec::new();
  for (shortcut, keys) in to_hold {
    if held.contains_key(shortcut) {
      continue;
    }
    if keys.register(shortcut.id()) {
      held.insert(*shortcut, *keys);
    } else {
      taken.push(*shortcut);
    }
  }
  taken
}

// Nothing here may take long: the other shortcuts wait meanwhile
fn run(app: &AppHandle, shortcut: Shortcut) {
  match shortcut {
    Shortcut::QuickCard => {
      // Making its window waits for the main thread
      let app = app.clone();
      std::thread::spawn(move || crate::quick_card::pressed(&app));
    }
    Shortcut::Lock => crate::app_lock::lock_now(app),
    Shortcut::SaveWindow
    | Shortcut::RestoreWindow
    | Shortcut::RestoreAll
    | Shortcut::TopLeft
    | Shortcut::TopRight
    | Shortcut::BottomLeft
    | Shortcut::BottomRight => crate::window_layout::pressed(shortcut),
    Shortcut::BlackScreen => crate::black_screen::pressed(),
    Shortcut::VideoLink => crate::link_shortcut::pressed(app),
    Shortcut::SendToPhone => crate::phone_clipboard::pc::send_copied(app),
    Shortcut::SwitchLanguage => crate::keyboard_language::switch_to_next(),
    Shortcut::UnfoldOverlay => crate::performance_overlay::pressed(Press::Unfold),
    Shortcut::HideOverlay => crate::performance_overlay::pressed(Press::Hide),
    Shortcut::GameCoach => crate::performance_overlay::pressed(Press::Coach),
    Shortcut::MarkMoment => crate::performance_overlay::pressed(Press::Mark),
  }
}

// ---------- While Settings waits for new keys ----------

// On the thread above, before Windows gives the key to anyone
unsafe extern "system" fn key_pressed(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  unsafe {
    if code == HC_ACTION as i32 && matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
      let key = (*(lparam as *const KBDLLHOOKSTRUCT)).vkCode;
      if another_apps(key) {
        PostThreadMessageW(GetCurrentThreadId(), WM_REFUSED, 0, 0);
        return 1; // stops here: its app doesn't get it
      }
    }
    CallNextHookEx(null_mut(), code, wparam, lparam)
  }
}

fn another_apps(code: u32) -> bool {
  let down = |key: u16| unsafe { GetAsyncKeyState(i32::from(key)) } < 0;
  let keys = Keys { ctrl: down(VK_CONTROL), alt: down(VK_MENU), shift: down(VK_SHIFT), code };
  if !could_be_chosen(&keys) || down(VK_LWIN) || down(VK_RWIN) || !in_front() {
    return false;
  }
  if keys.register(TRY) {
    unsafe { UnregisterHotKey(null_mut(), TRY) };
    return false;
  }
  unsafe { GetLastError() == ERROR_HOTKEY_ALREADY_REGISTERED }
}

// Not what someone types, nor Alt+Tab and the like
fn could_be_chosen(keys: &Keys) -> bool {
  const MODIFIERS: [std::ops::RangeInclusive<u32>; 3] = [0x10..=0x12, 0x5B..=0x5C, 0xA0..=0xA5]; // Shift, Ctrl, Alt; Windows; left and right ones
  let function_key = (u32::from(VK_F1)..=u32::from(VK_F24)).contains(&keys.code);
  (function_key || keys.ctrl || keys.alt)
    && keys.code != u32::from(VK_TAB)
    && keys.code != u32::from(VK_ESCAPE)
    && !MODIFIERS.iter().any(|range| range.contains(&keys.code))
}

fn in_front() -> bool {
  let mut process = 0;
  unsafe {
    GetWindowThreadProcessId(GetForegroundWindow(), &mut process);
    process == GetCurrentProcessId()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const fn keys(ctrl: bool, alt: bool, shift: bool, code: u32) -> Keys {
    Keys { ctrl, alt, shift, code }
  }

  #[test]
  fn reads_what_the_page_sends() {
    let sent = serde_json::json!({
      "quickCard": { "ctrl": true, "alt": true, "shift": false, "code": 78, "name": "N" },
      "topLeft": { "ctrl": true, "alt": true, "shift": false, "code": 36, "name": "Home" },
    });
    let read: BTreeMap<Shortcut, Keys> = serde_json::from_value(sent).unwrap();
    assert_eq!(read[&Shortcut::QuickCard], keys(true, true, false, 78));
    assert_eq!(read[&Shortcut::TopLeft].code, 36);
    assert_eq!(serde_json::to_value(vec![Shortcut::SendToPhone]).unwrap(), serde_json::json!(["sendToPhone"]));
  }

  #[test]
  fn holds_only_what_is_on_and_nothing_while_waiting() {
    let mut wanted = Wanted {
      keys: BTreeMap::from([(Shortcut::Lock, keys(true, true, false, 76)), (Shortcut::QuickCard, keys(true, true, false, 78))]),
      on: BTreeSet::from([Shortcut::Lock, Shortcut::BlackScreen]), // the black screen's keys are turned off
      waiting: false,
    };
    assert_eq!(wanted.to_hold().into_keys().collect::<Vec<_>>(), [Shortcut::Lock]);
    wanted.keys.insert(Shortcut::SwitchLanguage, keys(false, false, false, 120));
    assert!(wanted.to_hold().contains_key(&Shortcut::SwitchLanguage)); // no module to turn on
    wanted.waiting = true;
    assert!(wanted.to_hold().is_empty());
  }

  #[test]
  fn only_shortcuts_are_looked_at() {
    assert!(could_be_chosen(&keys(true, true, false, 78)));
    assert!(could_be_chosen(&keys(false, false, false, 120))); // F9
    assert!(!could_be_chosen(&keys(false, false, false, 78))); // typing
    assert!(!could_be_chosen(&keys(false, false, true, 78)));
    assert!(!could_be_chosen(&keys(false, true, false, 9))); // Alt+Tab
    assert!(!could_be_chosen(&keys(true, false, true, 27))); // Ctrl+Shift+Esc
    assert!(!could_be_chosen(&keys(true, true, false, 0xA4))); // Alt itself
  }

  // Real Windows shortcuts, on keys nobody has: Ctrl+Alt+Shift+F22 and F23
  #[test]
  fn swaps_keys_and_finds_the_taken_ones() {
    let (a, b) = (keys(true, true, true, 0x85), keys(true, true, true, 0x86));
    let mut held = BTreeMap::new();
    let first = BTreeMap::from([(Shortcut::Lock, a), (Shortcut::VideoLink, b)]);
    assert!(hold(&mut held, &first).is_empty());
    let swapped = BTreeMap::from([(Shortcut::Lock, b), (Shortcut::VideoLink, a)]);
    assert!(hold(&mut held, &swapped).is_empty());
    assert_eq!(held, swapped);
    // Another thread stands for another app
    let taken = std::thread::spawn(move || hold(&mut BTreeMap::new(), &BTreeMap::from([(Shortcut::QuickCard, a)]))).join().unwrap();
    assert_eq!(taken, [Shortcut::QuickCard]);
    assert!(hold(&mut held, &BTreeMap::new()).is_empty());
    assert!(held.is_empty());
    assert!(a.register(TRY));
    unsafe { UnregisterHotKey(null_mut(), TRY) };
  }
}
