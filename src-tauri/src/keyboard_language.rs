// Keyboard language (Settings → Keyboard language, PC), two separate things:
// - each time the keyboard language changes, a "FR" / "EN" badge (badge.rs) shows for a moment. A
//   click on it switches to the next language.
// - a language for each app: turned on when one of the list's apps comes to the front; leaving it
//   brings back the language from before. Changed by hand in between: left alone until the app is left.
// Its own thread checks the language of the window in front 10 times a second (Windows sends no
// signal to other apps when it changes); Windows does tell it when another window comes to the front.
// Nothing shows when SyncR starts, only on a change.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::background_apps::background_apps;
use crate::badge::{self, Badge, Click, Look};
use crate::window_layout::{self, AppRule, Icon};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Globalization::LCIDToLocaleName;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, GetKeyboardLayoutList, MapVirtualKeyExW, HKL, MAPVK_VK_TO_VSC_EX};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetAncestor, GetForegroundWindow, GetGUIThreadInfo, GetMessageW,
  GetWindowThreadProcessId, IsWindowVisible, KillTimer, PostMessageW, PostQuitMessage, SendMessageTimeoutW, SetTimer, SystemParametersInfoW,
  TranslateMessage, EVENT_SYSTEM_FOREGROUND, GA_ROOTOWNER, GUITHREADINFO, MSG, SMTO_ABORTIFHUNG, SMTO_BLOCK, SPI_GETTHREADLOCALINPUTSETTINGS,
  WINEVENT_OUTOFCONTEXT, WM_APP, WM_CLOSE, WM_DESTROY, WM_INPUTLANGCHANGEREQUEST, WM_NULL, WM_TIMER, WS_EX_TOOLWINDOW, WS_POPUP,
};

const WATCH_TIMER: usize = 1;
const WATCH_MS: u32 = 100;
const FRONT_TIMER: usize = 2;
const FRONT_MS: u32 = 30; // after a window comes to the front: Windows first brings the shared language to it (2–8 ms measured), asking before that is undone
// A game takes a moment to wake up when you come back to it. Until then its language reads as the
// old one, and Windows only brings the shared one over once it's awake: so the language is held
// until the app has answered, with the right language, this many times in a row, 100 ms apart.
const STEADY: u32 = 5;
const ASK_AGAIN: u32 = 10; // an awake app that keeps another language is asked this many times more, then left alone
const HOLD: u32 = 150; // looks at most, for an app that never answers (15 s or a little more)
const ANSWER_MS: u32 = 30; // how long an app has to answer
const LIST_CHANGED: u32 = WM_APP + 1;
const CONTROLLER_CLASS: &str = "SyncRKeyboardLanguageControl";

// Settings → Keyboard language (keyboardLanguage.ts)
#[derive(serde::Deserialize, Clone)]
pub struct Config {
  badge: bool, // where and how big: badge.rs
  apps: Vec<App>, // empty while "A language for each app" is off
}

impl Config {
  fn on(&self) -> bool {
    self.badge || !self.apps.is_empty()
  }
}

// One app of the list (unknown fields are left out)
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct App {
  id: String,
  exe: String, // the program's file name, "Discord.exe"
  title: String, // the title to match
  match_title: bool, // off: any title
  exact_title: bool,
  on: bool, // off: treated as an app that isn't in the list
  layout: u32, // the language: Windows' number for it (its last 4 digits: the language, the first 4: the keys)
}

impl AppRule for App {
  fn exe(&self) -> &str {
    &self.exe
  }
  fn wanted_title(&self) -> Option<&str> {
    Some(self.title.trim()).filter(|text| self.match_title && !text.is_empty())
  }
  fn exact_title(&self) -> bool {
    self.exact_title
  }
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None); // None: off
// The running thread's hidden window (0: none), and the number of the latest start or stop (an
// older thread that comes up late closes itself)
static CONTROLLER: Mutex<isize> = Mutex::new(0);
static STARTS: AtomicU64 = AtomicU64::new(0);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// Called at start and on every settings change
#[tauri::command]
pub fn keyboard_language_config(config: Config) {
  let was_on = {
    let mut now = lock(&CONFIG);
    let was_on = now.is_some();
    *now = config.on().then_some(config);
    was_on
  };
  let on = lock(&CONFIG).is_some();
  if on && !was_on {
    let start = STARTS.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || run(start));
  } else if on {
    let controller = *lock(&CONTROLLER);
    if controller != 0 {
      unsafe { PostMessageW(controller as HWND, LIST_CHANGED, 0, 0) };
    }
  } else if was_on {
    STARTS.fetch_add(1, Ordering::SeqCst);
    let controller = std::mem::take(&mut *lock(&CONTROLLER));
    if controller != 0 {
      unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
    }
  }
}

// The languages and the running apps, for Settings
#[derive(serde::Serialize)]
pub struct Open {
  languages: Vec<Language>, // in Windows' order (the usual one first)
  apps: Vec<OpenApp>,
  wanted: Vec<u32>, // every icon size needed now
}

#[derive(serde::Serialize)]
struct Language {
  layout: u32,
  name: String, // "fr-FR"
}

#[derive(serde::Serialize)]
pub struct OpenApp {
  exe: String,
  name: String, // the program's own name, "Brave Browser"
  title: String, // its front window's (empty: background)
  background: bool, // no window on screen
  icons: Vec<Icon>,
}

// sizes: the ones Settings draws icons at, in the page's pixels times SyncR's scale. Off the main
// thread (async): it reads every open app's file.
impl OpenApp {
  // From its program's file: for one that isn't open
  pub fn from_file(path: &std::path::Path, sizes: &[f64]) -> Option<OpenApp> {
    use std::os::windows::ffi::OsStrExt;
    let exe = path.file_name()?.to_string_lossy().into_owned();
    let path: Vec<u16> = path.as_os_str().encode_wide().collect();
    let name = window_layout::shown_name(null_mut(), &exe, &path);
    Some(OpenApp { icons: window_layout::icons(&path, &window_layout::sizes_on_screens(sizes)), exe, name, title: String::new(), background: false })
  }
}

// Also for the Performance overlay's list of apps
#[tauri::command(async)]
pub fn keyboard_language_apps(sizes: Vec<f64>) -> Open {
  let languages = layouts().into_iter().filter_map(|layout| Some(Language { layout: number(layout), name: locale_name(layout)? })).collect();
  let wanted = window_layout::sizes_on_screens(&sizes);
  let mut apps: Vec<OpenApp> = Vec::new();
  for window in window_layout::shown_windows() {
    if window_layout::hidden_by_windows(window) {
      continue;
    }
    let Some((root, exe, path)) = app_of(window) else { continue };
    let (name, title) = (window_layout::shown_name(root, &exe, &path), window_layout::title(root));
    if title.is_empty() || apps.iter().any(|app| app.exe == exe && app.name == name) {
      continue; // no title: not a window you'd type in. Its other windows: one line per app
    }
    apps.push(OpenApp { icons: window_layout::icons(&path, &wanted), exe, name, title, background: false });
  }
  let shown: Vec<String> = apps.iter().map(|app| app.exe.clone()).collect();
  for (exe, path) in background_apps(&shown) {
    let name = window_layout::shown_name(null_mut(), &exe, &path);
    apps.push(OpenApp { icons: window_layout::icons(&path, &wanted), exe, name, title: String::new(), background: true });
  }
  Open { languages, apps, wanted }
}

// The app a window belongs to: its main window (a dialog counts as its app's), file name and path.
// None for what isn't an app: the desktop, the taskbar, Start, Alt+Tab, SyncR's own small windows.
pub fn app_of(window: HWND) -> Option<(HWND, String, Vec<u16>)> {
  let owner = unsafe { GetAncestor(window, GA_ROOTOWNER) };
  // Some apps hide the window that owns their real one
  let window = if !owner.is_null() && unsafe { IsWindowVisible(owner) } != 0 { owner } else { window };
  if window_layout::side_window(window) || window_layout::class_name(window) == window_layout::STORE_APP_CLASS {
    return None;
  }
  let (exe, path) = window_layout::app_program(window)?;
  Some((window, exe, path))
}

struct Local {
  controller: isize,
  hook: HWINEVENTHOOK,
  settling: bool, // another window just came to the front: nothing is read until FRONT_MS later
  front: isize, // the window in front, once settled
  title: String, // its title when last looked at
  unread: bool, // the front window's language couldn't be read when it came
  held: Option<(HKL, Hold)>, // the language the front window should have, until it's sure to stay
  last: Option<HKL>, // the language seen last (None: not read yet)
  apps: Switcher,
}

thread_local! {
  static LOCAL: RefCell<Local> = const {
    RefCell::new(Local { controller: 0, hook: null_mut(), settling: false, front: 0, title: String::new(), unread: false, held: None, last: None, apps: Switcher { bound: None, before: None } })
  };
}

// Keeps the language of a window that just came to the front, until it's sure to stay
struct Hold {
  steady: u32,
  asks: u32,
  looks: u32,
}

#[derive(Debug, PartialEq)]
enum Next {
  Wait,
  Ask,
  Done, // from now on, a change is one made by hand
}

impl Hold {
  fn new() -> Hold {
    Hold { steady: 0, asks: 0, looks: 0 }
  }

  // right: it has its language now. awake: it answers.
  fn look(&mut self, right: bool, awake: bool) -> Next {
    self.looks += 1;
    self.steady = if right && awake { self.steady + 1 } else { 0 };
    if self.steady >= STEADY || self.looks >= HOLD {
      return Next::Done;
    }
    if right || !awake {
      return Next::Wait; // asleep: what was asked already waits for it
    }
    self.asks += 1;
    if self.asks > ASK_AGAIN { Next::Done } else { Next::Ask }
  }
}

// Which language to ask for as you go from app to app
struct Switcher {
  bound: Option<(String, isize)>, // the list's app you're in and its language
  before: Option<isize>, // the language from before the first of them, to bring back
}

impl Switcher {
  // rule: the list's app now in front and its language (None: another app).
  // last: the language from before this window came. own: Windows keeps one language per window, so
  // there's nothing to bring back, and another window of the same app needs its own change.
  // The language is given even when it's already in use: that may be an old reading (Hold).
  fn next(&mut self, rule: Option<(&str, isize)>, last: isize, own: bool, new_window: bool) -> Option<isize> {
    let Some((id, layout)) = rule else {
      self.bound = None;
      return self.before; // kept until it could be asked for (asked_before)
    };
    if self.bound.as_ref().is_some_and(|(known, its)| known == id && *its == layout) && !(own && new_window) {
      return None; // still in it: a change by hand stays
    }
    if self.bound.is_none() && self.before.is_none() && !own {
      self.before = Some(last);
    }
    self.bound = Some((id.to_string(), layout));
    Some(layout)
  }

  // The language from before was asked for (or is there already)
  fn asked_before(&mut self) {
    if self.bound.is_none() {
      self.before = None;
    }
  }
}

fn run(start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let controller_class = wide(CONTROLLER_CLASS);
    crate::taskbar::register(instance, &controller_class, Some(controller_proc));
    let controller =
      CreateWindowExW(WS_EX_TOOLWINDOW, controller_class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
    if controller.is_null() {
      return;
    }
    {
      let mut registered = lock(&CONTROLLER);
      if STARTS.load(Ordering::SeqCst) != start {
        drop(registered);
        DestroyWindow(controller);
        return;
      }
      *registered = controller as isize;
    }
    // Another window in front, from every app; called on this thread while it reads its messages
    let hook = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, null_mut(), Some(front_changed), 0, 0, WINEVENT_OUTOFCONTEXT);
    LOCAL.with_borrow_mut(|local| (local.controller, local.hook) = (controller as isize, hook));
    SetTimer(controller, WATCH_TIMER, WATCH_MS, None);
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_TIMER if wparam == WATCH_TIMER => {
      LOCAL.with_borrow_mut(watch);
      0
    }
    WM_TIMER if wparam == FRONT_TIMER => {
      unsafe { KillTimer(window, FRONT_TIMER) };
      LOCAL.with_borrow_mut(settled);
      0
    }
    LIST_CHANGED => {
      LOCAL.with_borrow_mut(|local| {
        if !local.settling {
          look(local, false);
        }
      });
      0
    }
    WM_CLOSE => {
      let hook = LOCAL.with_borrow_mut(|local| {
        // Turned off inside one of the list's apps
        if let Some(before) = local.apps.before.take() {
          ask(before as HKL);
        }
        std::mem::replace(&mut local.hook, null_mut())
      });
      unsafe {
        if !hook.is_null() {
          UnhookWinEvent(hook);
        }
        DestroyWindow(window);
      }
      0
    }
    WM_DESTROY => {
      unsafe { PostQuitMessage(0) };
      0
    }
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

// The part of the window in front that has the keyboard (None: no window in front, e.g. while
// switching). Not the window itself: in many apps the part you type in runs apart from the frame
// (SyncR's page in its own Edge process, Windows' newer apps), and only that part's language changes.
fn typing_window() -> Option<HWND> {
  unsafe {
    let window = GetForegroundWindow();
    if window.is_null() {
      return None;
    }
    let mut info: GUITHREADINFO = std::mem::zeroed();
    info.cbSize = size_of::<GUITHREADINFO>() as u32;
    let focus = GetGUIThreadInfo(GetWindowThreadProcessId(window, null_mut()), &mut info) != 0 && !info.hwndFocus.is_null();
    Some(if focus { info.hwndFocus } else { window })
  }
}

// The language of the part you type in
fn language_now() -> Option<HKL> {
  let window = typing_window()?;
  let layout = unsafe { GetKeyboardLayout(GetWindowThreadProcessId(window, null_mut())) };
  (!layout.is_null()).then_some(layout)
}

unsafe extern "system" fn front_changed(_hook: HWINEVENTHOOK, _event: u32, _window: HWND, _object: i32, _child: i32, _thread: u32, _time: u32) {
  LOCAL.with(|local| {
    if let Ok(mut local) = local.try_borrow_mut() {
      settle(&mut local);
    }
  });
}

// Another window came to the front: looked at in FRONT_MS
fn settle(local: &mut Local) {
  local.settling = true;
  if let (Some((wanted, _)), None) = (local.held.take(), &local.apps.bound) {
    local.last = Some(wanted); // gone before the language from before was back: still the one to keep
  }
  unsafe { SetTimer(local.controller as HWND, FRONT_TIMER, FRONT_MS, None) };
}

fn settled(local: &mut Local) {
  local.settling = false;
  let front = unsafe { GetForegroundWindow() } as isize;
  let new_window = front != local.front;
  local.front = front;
  if front != 0 {
    look(local, new_window);
  }
}

// The window in front, against the list: asks for the language it should have
fn look(local: &mut Local, new_window: bool) {
  let front = local.front as HWND;
  local.title = window_layout::title(front);
  local.unread = false;
  let apps = lock(&CONFIG).as_ref().map(|config| config.apps.clone()).unwrap_or_default();
  if apps.is_empty() && local.apps.bound.is_none() && local.apps.before.is_none() {
    return;
  }
  let Some((root, exe, _)) = app_of(front) else { return };
  let Some(now) = language_now() else {
    local.unread = true; // looked at again once it can be read (watch)
    return;
  };
  let rule = window_layout::saved_app(&apps, &exe, &window_layout::title(root))
    .filter(|app| app.on)
    .and_then(|app| Some((app.id.as_str(), installed(app.layout)? as isize)));
  let last = local.last.unwrap_or(now) as isize;
  let Some(layout) = local.apps.next(rule, last, one_per_window(), new_window) else {
    if local.apps.bound.is_none() {
      local.held = None;
    }
    return; // still in the same app, under another title: held as before
  };
  if layout == now as isize || ask(layout as HKL) {
    local.apps.asked_before();
    local.held = Some((layout as HKL, Hold::new()));
  }
}

// Asks the part you type in to change its language. False when Windows refuses (an app run as
// administrator).
fn ask(layout: HKL) -> bool {
  typing_window().is_some_and(|window| unsafe { PostMessageW(window, WM_INPUTLANGCHANGEREQUEST, 0, layout as LPARAM) } != 0)
}

// Whether the part you type in handles its messages (not while a game is waking up)
fn awake() -> bool {
  // Nothing else is handled on this thread while it waits (SMTO_BLOCK), so LOCAL isn't borrowed twice
  typing_window().is_some_and(|window| unsafe { SendMessageTimeoutW(window, WM_NULL, 0, 0, SMTO_ABORTIFHUNG | SMTO_BLOCK, ANSWER_MS, null_mut()) } != 0)
}

// Every 100 ms: a new language shows the badge (not the first one read)
fn watch(local: &mut Local) {
  let front = unsafe { GetForegroundWindow() };
  if local.settling || front.is_null() {
    return;
  }
  if front as isize != local.front {
    return settle(local);
  }
  if local.unread {
    look(local, true);
  } else if window_layout::title(front) != local.title {
    look(local, false); // a browser's other tab, a file saved under another name
  }
  let Some(layout) = language_now() else { return };
  if let Some((wanted, hold)) = local.held.as_mut() {
    let (wanted, right) = (*wanted, layout == *wanted);
    let next = hold.look(right, awake());
    if next == Next::Ask {
      ask(wanted);
    }
    if next == Next::Done {
      local.held = None;
    } else if !right {
      return; // no badge for the language in between
    }
  }
  let before = local.last.replace(layout);
  if let Some(before) = before.filter(|&before| before != layout) {
    if local.apps.bound.is_none() {
      local.apps.before = None; // changed by hand outside the list's apps: that's the one to keep
    }
    if lock(&CONFIG).as_ref().is_some_and(|config| config.badge) {
      let on = side(&layouts(), before, layout);
      let names = if on == 0 { [layout, before] } else { [before, layout] }.map(short_name);
      badge::show(Badge { look: Look::Switch { names, on }, click: Click::NextLanguage });
    }
  }
}

// Windows' own option "a different input method for each app window"
fn one_per_window() -> bool {
  let mut on = 0i32;
  // on has room for the BOOL Windows writes
  unsafe { SystemParametersInfoW(SPI_GETTHREADLOCALINPUTSETTINGS, 0, &mut on as *mut i32 as *mut _, 0) != 0 && on != 0 }
}

// The languages set up in Windows, in its order
fn layouts() -> Vec<HKL> {
  unsafe {
    let count = GetKeyboardLayoutList(0, null_mut());
    if count < 1 {
      return Vec::new();
    }
    let mut list: Vec<HKL> = vec![null_mut(); count as usize];
    let count = GetKeyboardLayoutList(count, list.as_mut_ptr()).clamp(0, list.len() as i32) as usize;
    list.truncate(count);
    list
  }
}

fn number(layout: HKL) -> u32 {
  layout as usize as u32
}

// A list's language on this PC: the same keys, else the same language with other keys
fn installed(wanted: u32) -> Option<HKL> {
  let list = layouts();
  let same = list.iter().find(|&&layout| number(layout) == wanted);
  same.or_else(|| list.iter().find(|&&layout| number(layout) & 0xFFFF == wanted & 0xFFFF)).copied()
}

// The side of the badge the new language is on (0: left, 1: right): both in Windows' order, so each
// one keeps its side
fn side(list: &[HKL], before: HKL, now: HKL) -> usize {
  let place = |layout: HKL| list.iter().position(|&one| one == layout).unwrap_or(list.len());
  usize::from(place(now) > place(before))
}

// "FR", "EN"…: the language part of Windows' name for it, else its number
fn short_name(layout: HKL) -> String {
  let name = locale_name(layout).unwrap_or_default();
  match name.split('-').next() {
    Some(part) if !part.is_empty() => part.to_uppercase(),
    _ => format!("{:04X}", number(layout) & 0xFFFF),
  }
}

// Windows' name for a language, "fr-FR"
fn locale_name(layout: HKL) -> Option<String> {
  let mut name = [0u16; 85];
  let length = unsafe { LCIDToLocaleName(number(layout) & 0xFFFF, name.as_mut_ptr(), name.len() as i32, 0) };
  let name = name.get(..(length - 1).max(0) as usize)?;
  (!name.is_empty()).then(|| String::from_utf16_lossy(name))
}

// The keys (Windows' numbers) that aren't in the same place in every language set up, like A and Q
// between French and English
pub fn moving_keys() -> Vec<u32> {
  moving(&layouts())
}

fn moving(layouts: &[HKL]) -> Vec<u32> {
  let place = |code, layout: HKL| unsafe { MapVirtualKeyExW(code, MAPVK_VK_TO_VSC_EX, layout) };
  (1..255).filter(|&code| layouts.windows(2).any(|pair| place(code, pair[0]) != place(code, pair[1]))).collect()
}

// A click on the badge (badge.rs), or the shortcut (hotkeys.rs): the next language in Windows' list,
// for the part you type in (as Windows' own shortcut does). It changes, so the badge shows the new one.
pub fn switch_to_next() {
  let list = layouts();
  let (Some(current), true) = (language_now(), list.len() > 1) else { return };
  let next = list.iter().position(|&layout| layout == current).map_or(0, |index| (index + 1) % list.len());
  if let Some(&layout) = list.get(next) {
    ask(layout);
  }
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  const FR: isize = 0x040C_040C;
  const EN: isize = 0x0409_0409;

  fn switcher() -> Switcher {
    Switcher { bound: None, before: None }
  }

  #[test]
  fn each_language_keeps_its_side_of_the_badge() {
    let (fr, en, de) = (FR as HKL, EN as HKL, 0x0407_0407 as HKL);
    let list = [fr, en, de];
    assert_eq!([side(&list, fr, en), side(&list, en, fr)], [1, 0]);
    assert_eq!([side(&list, en, de), side(&list, de, fr)], [1, 0]);
    assert_eq!(side(&list, fr, 0x0410_0410 as HKL), 1); // just added in Windows, not listed yet
  }

  #[test]
  fn an_app_gets_its_language_and_leaving_brings_the_old_one_back() {
    let mut apps = switcher();
    assert_eq!(apps.next(Some(("a", EN)), FR, false, true), Some(EN));
    // Changed by hand inside it: left alone
    assert_eq!(apps.next(Some(("a", EN)), FR, false, true), None);
    assert_eq!(apps.next(None, EN, false, true), Some(FR));
    apps.asked_before();
    assert_eq!(apps.next(None, FR, false, true), None);
  }

  #[test]
  fn a_language_that_is_there_already_is_still_held() {
    let mut apps = switcher();
    assert_eq!(apps.next(Some(("a", EN)), EN, false, true), Some(EN));
  }

  #[test]
  fn held_until_the_app_is_awake_with_its_language() {
    let mut hold = Hold::new();
    for _ in 0..20 {
      assert_eq!(hold.look(true, false), Next::Wait); // asleep, an old reading
    }
    assert_eq!(hold.look(false, true), Next::Ask); // awake: Windows brought the shared one over
    for _ in 1..STEADY {
      assert_eq!(hold.look(true, true), Next::Wait);
    }
    assert_eq!(hold.look(true, true), Next::Done);
  }

  #[test]
  fn a_second_pause_starts_the_count_again() {
    let mut hold = Hold::new();
    hold.look(true, true);
    assert_eq!(hold.look(true, false), Next::Wait);
    for _ in 1..STEADY {
      assert_eq!(hold.look(true, true), Next::Wait);
    }
    assert_eq!(hold.look(true, true), Next::Done);
  }

  #[test]
  fn an_app_that_refuses_or_never_answers_is_left_alone() {
    let mut hold = Hold::new();
    for _ in 0..ASK_AGAIN {
      assert_eq!(hold.look(false, true), Next::Ask);
    }
    assert_eq!(hold.look(false, true), Next::Done);
    let mut hold = Hold::new();
    for _ in 1..HOLD {
      assert_eq!(hold.look(false, false), Next::Wait);
    }
    assert_eq!(hold.look(false, false), Next::Done);
  }

  #[test]
  fn from_one_app_to_another_keeps_the_first_language() {
    let mut apps = switcher();
    apps.next(Some(("a", EN)), FR, false, true);
    assert_eq!(apps.next(Some(("b", EN)), EN, false, true), Some(EN)); // the same one, held
    assert_eq!(apps.next(Some(("c", FR)), EN, false, true), Some(FR));
    assert_eq!(apps.next(Some(("a", EN)), FR, false, true), Some(EN));
    assert_eq!(apps.next(None, EN, false, true), Some(FR));
  }

  #[test]
  fn refused_by_an_administrator_app_it_comes_back_in_the_next_one() {
    let mut apps = switcher();
    apps.next(Some(("a", EN)), FR, false, true);
    assert_eq!(apps.next(None, EN, false, true), Some(FR)); // refused: asked_before not called
    assert_eq!(apps.next(None, EN, false, true), Some(FR));
    // Or back in the first app: French is still the one to bring back
    assert_eq!(apps.next(Some(("a", EN)), EN, false, true), Some(EN));
    assert_eq!(apps.next(None, EN, false, true), Some(FR));
  }

  #[test]
  fn with_one_language_per_window_nothing_is_brought_back() {
    let mut apps = switcher();
    assert_eq!(apps.next(Some(("a", EN)), FR, true, true), Some(EN));
    assert_eq!(apps.next(Some(("a", EN)), EN, true, true), Some(EN)); // its second window
    assert_eq!(apps.next(Some(("a", EN)), EN, true, false), None); // a new title, same window
    assert_eq!(apps.next(None, EN, true, true), None);
  }

  #[test]
  fn a_language_changed_in_the_list_counts_as_new() {
    let mut apps = switcher();
    apps.next(Some(("a", EN)), FR, false, true);
    assert_eq!(apps.next(Some(("a", FR)), EN, false, false), Some(FR));
  }

  // With this PC's own languages: only what's true of any of them
  #[test]
  fn keys_that_never_move_can_be_chosen() {
    let moving = moving_keys();
    assert!(!moving.contains(&0x78)); // F9
    assert!(!moving.contains(&0x20)); // Space
    let (french, english) = (0x040C_040C as HKL, 0x0409_0409 as HKL);
    let list = layouts();
    if list.contains(&french) && list.contains(&english) {
      assert!(moving.contains(&0x41) && moving.contains(&0x51)); // A, Q
      assert!(!moving.contains(&0x4B) && !moving.contains(&0x31)); // K, 1
    }
    assert!(super::moving(&list[..list.len().min(1)]).is_empty());
  }

  #[test]
  fn a_matching_title_wins_over_any_title() {
    let app = |id: &str, title: &str, exact_title| App {
      id: id.into(), exe: "Brave.exe".into(), title: title.into(), match_title: !title.is_empty(), exact_title, on: true, layout: 0,
    };
    let apps = [app("any", "", false), app("docs", "google docs", false), app("exact", "Mail", true)];
    let found = |exe: &str, title: &str| window_layout::saved_app(&apps, exe, title).map(|app| app.id.clone());
    assert_eq!(found("brave.exe", "Plan - Google Docs").as_deref(), Some("docs"));
    assert_eq!(found("brave.exe", "Mail").as_deref(), Some("exact"));
    assert_eq!(found("brave.exe", "Mail (2)").as_deref(), Some("any"));
    assert_eq!(found("other.exe", "Mail"), None);
  }
}
