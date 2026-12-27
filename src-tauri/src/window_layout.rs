// Window Layout module (Settings → Window Layout, PC; DECISIONS.md "App: window resizer in SyncR"):
// saved places for other apps' windows. Ctrl+Alt+S (these keys can be changed: hotkeys.rs) saves the window in front (sent to the page,
// windowLayout.ts, which keeps the list and syncs it), Ctrl+Alt+R puts it back, Ctrl+Alt+Shift+R
// puts back one window of each saved app. A saved app's first window goes back by itself when it
// shows; more windows of it stay where the app puts them. A "Where I left it" app's place is saved
// again each time the user moves or closes its window (see "Where I left it" below). One that opens
// minimized, or a Windows Store app, goes back once it's really on screen. SyncR's own main window can be saved
// too (not its other windows); it's already open when the module starts, so it's put back then.
// Places are the window's visible frame: most windows have invisible borders (~7 px at 100 %)
// around it, which made WindowResizer's windows spill onto the next screen. They're kept in screen
// pixels from the monitor's top left, the monitor named by its device path (screens.rs: stays the
// same when Windows renumbers the screens). A maximized window keeps its normal place (borders
// included, as Windows gives it) and is maximized there.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::badge::{Badge, Click, Look, Mark};
use crate::hardware::helper::shared::{Action, Move};
use crate::hotkeys::{self, Shortcut};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DwmFlush, DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows_sys::Win32::Graphics::Gdi::{
  BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, GetObjectW, MonitorFromPoint, MonitorFromRect, MonitorFromWindow, ReleaseDC, SelectObject, BITMAP, BITMAPINFO, SRCCOPY,
  BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL, MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::Shell::{SHDefExtractIconW, SHGetStockIconInfo, SHGSI_ICONLOCATION, SHSTOCKICONINFO, SIID_APPLICATION};
use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::{GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, GetClientRect, DestroyIcon, DestroyWindow, GetIconInfo, HICON, ICONINFO, DispatchMessageW, EnumWindows, FindWindowExW, GetAncestor, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetMessageW, GetWindow,
  GetWindowLongW, GetWindowPlacement, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
  IsZoomed, KillTimer, PostMessageW, PostQuitMessage, SetTimer, TranslateMessage, CHILDID_SELF,
  EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_SHOW, EVENT_OBJECT_UNCLOAKED, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZESTART, GA_ROOT, GUITHREADINFO, GUI_INMOVESIZE, GWL_EXSTYLE, GWL_STYLE, GW_OWNER, MSG, OBJID_WINDOW,
  MONITORINFOF_PRIMARY, WINDOWPLACEMENT, WINEVENT_OUTOFCONTEXT, WM_APP, WM_CLOSE, WM_DESTROY, WM_DISPLAYCHANGE, WM_TIMER, WS_CAPTION, WS_CHILD, WS_EX_TOOLWINDOW, WS_POPUP,
};

const CONTROLLER_CLASS: &str = "SyncRWindowLayoutControl";
// Its shortcuts (hotkeys.rs), held while the module is on
const SHORTCUTS: [Shortcut; 7] = [
  Shortcut::SaveWindow, Shortcut::RestoreWindow, Shortcut::RestoreAll, Shortcut::TopLeft, Shortcut::TopRight, Shortcut::BottomLeft, Shortcut::BottomRight,
];
const RECHECK_TIMER: usize = 1;
const RECHECK_MS: u32 = 250;
const RECHECKS: u32 = 4; // a window that just showed is checked again for 1 s: many apps put themselves back right after showing
const MIN_SIZE: i32 = 120; // smaller windows aren't app windows (splash bits, helpers)
const MOVED_TIMER: usize = 2;
const MOVED_MS: u32 = 1000; // a "Where I left it" window's place is sent this long after its moves stop
const QUIET: Duration = Duration::from_secs(5); // after a screen change, moves are Windows' (or a game's), not the user's
const RETRACK: u32 = WM_APP + 1; // the list changed: which windows are followed
const PRESSED: u32 = WM_APP + 2; // a shortcut: its place in SHORTCUTS

// One saved app (windowLayout.ts sends them; unknown fields are left out)
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct App {
  id: String,
  exe: String, // the program's file name, "Discord.exe"
  #[serde(default)]
  name: String, // its own name, "Discord" (shown on the badge)
  #[serde(default)]
  title: String, // the title to match
  #[serde(default)]
  match_title: bool, // off: any title
  #[serde(default)]
  exact_title: bool, // the whole title, else a part of it
  #[serde(default = "yes")]
  position: bool, // put back in its place
  #[serde(default = "yes")]
  size: bool, // given back its size (both off: turned off, its windows left alone)
  #[serde(default)]
  remember: bool, // "Where I left it": its place is saved each time the user moves or closes it
  place: Place,
  #[serde(default)]
  icon_sizes: Vec<u32>, // the pixel sizes its icon is saved at (the pictures stay in the page)
}

fn yes() -> bool {
  true
}

impl App {
  fn on(&self) -> bool {
    self.position || self.size
  }
}

// What names an app in a list of apps (here and keyboard_language.rs): its program's file name, and
// the title its window must have, if one is set
pub trait AppRule {
  fn exe(&self) -> &str;
  fn wanted_title(&self) -> Option<&str>; // None: any title
  fn exact_title(&self) -> bool; // the whole title, else a part of it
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

#[derive(serde::Deserialize, serde::Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Place {
  screen: String, // the monitor's device path (screens.rs)
  x: i32,         // from the monitor's top left, screen pixels
  y: i32,
  width: i32,
  height: i32,
  maximized: bool,
}

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  // Corner shortcuts: the strip between the visible frame and the app's content (its border,
  // hidden by a tool such as a Windhawk mod) goes past the screen edge, so no gap shows
  #[serde(default)]
  hide_borders: bool,
  #[serde(default)]
  apps: Vec<App>,
  #[serde(default)]
  words: Words,
  // The sizes app icons are drawn at in Settings, in the page's pixels times SyncR's scale
  // (windowLayout.ts). Each is saved at that times each screen's scale, so it's drawn 1:1.
  #[serde(default)]
  icon_sizes: Vec<f64>,
}

// The badge's words, in SyncR's language (windowLayout.ts). "{n}": the number of windows.
#[derive(serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Words {
  saved: String,
  put_back: String,
  not_saved: String,
  #[serde(default)]
  turned_off: String,
  screen_not_connected: String,
  none_open: String,
  one_window: String,
  windows: String,
  #[serde(default)]
  bottom_left: String,
  #[serde(default)]
  bottom_right: String,
  #[serde(default)]
  top_left: String,
  #[serde(default)]
  top_right: String,
  #[serde(default)]
  admin: String,
}

fn words() -> Words {
  lock(&CONFIG).as_ref().map(|config| config.words.clone()).unwrap_or_default()
}

// The badge (badge.rs): "✓ Saved · Discord"
fn badge(done: bool, text: &str, name: &str) {
  let text = if name.is_empty() { text.to_string() } else { format!("{text} · {name}") };
  let mark = if done { Mark::Done } else { Mark::NotDone };
  crate::badge::show(Badge { look: Look::Note { mark, text }, click: Click::Nothing });
}

// What Ctrl+Alt+S sends to the page
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Saved {
  id: Option<String>, // the saved app it updates; none: a new one
  exe: String,
  name: String, // the program's own name ("Brave Browser"), else its file name without .exe
  title: String,
  place: Place,
  icons: Vec<Icon>, // its icon at every size Settings needs now
}

// An app's icon at one size: its pixels, red green blue alpha, in base64 (the page makes a PNG)
#[derive(serde::Serialize, Clone)]
pub struct Icon {
  size: u32,
  pixels: String,
}

// A "Where I left it" window's new place (window-layout-moved)
#[derive(serde::Serialize, Clone)]
struct Moved {
  id: String,
  place: Place,
}

// Icons at sizes a saved app didn't have yet (window-layout-icons)
#[derive(serde::Serialize, Clone)]
struct MoreIcons {
  id: String,
  icons: Vec<Icon>,
  wanted: Vec<u32>, // every size needed now: the others are dropped (an old scale's)
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None); // None: off
static APP: OnceLock<AppHandle> = OnceLock::new();
// The running thread's hidden window (0: none), and the number of the latest start or stop (an
// older thread that comes up late closes itself)
static CONTROLLER: Mutex<isize> = Mutex::new(0);
static STARTS: AtomicU64 = AtomicU64::new(0);
static MAIN_WINDOW: AtomicIsize = AtomicIsize::new(0); // SyncR's main window (0: not known yet)

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn apps() -> Vec<App> {
  lock(&CONFIG).as_ref().map(|config| config.apps.clone()).unwrap_or_default()
}

// Called at start and on every change of the module or its list
#[tauri::command]
pub fn window_layout_config(app: AppHandle, config: Config) {
  if let Some(hwnd) = app.get_webview_window("main").and_then(|window| window.hwnd().ok()) {
    MAIN_WINDOW.store(hwnd.0 as isize, Ordering::SeqCst);
  }
  let _ = APP.set(app.clone());
  let was_on = {
    let mut now = lock(&CONFIG);
    let was_on = now.is_some();
    *now = config.on.then_some(config);
    was_on
  };
  let on = lock(&CONFIG).is_some();
  if on != was_on {
    hotkeys::set_on(&app, &SHORTCUTS, on);
  }
  if on && !was_on {
    let start = STARTS.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || run(start));
  } else if on {
    fill_open_icons(); // the list or the sizes may have changed
    let controller = *lock(&CONTROLLER);
    if controller != 0 {
      unsafe { PostMessageW(controller as HWND, RETRACK, 0, 0) };
    }
  } else if was_on {
    STARTS.fetch_add(1, Ordering::SeqCst);
    let controller = std::mem::take(&mut *lock(&CONTROLLER));
    if controller != 0 {
      unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
    }
  }
}

// The thread's own state: windows that just showed, checked again a few times, and the windows of
// "Where I left it" apps that are followed
struct Local {
  opening: Vec<HWINEVENTHOOK>, // windows that show, from every app
  waiting: Vec<(isize, bool)>, // windows that opened minimized or hidden: put back once they're on screen (true: known to be its app's first window)
  pending: Vec<(isize, String, u32)>, // window, saved app's id, checks left
  tracked: Vec<Tracked>,
  hooks: Vec<(u32, [HWINEVENTHOOK; 3])>, // a followed window's thread, and its moves, close and hide watched there only
  dragging: isize, // the followed window the user is moving or sizing (0: none)
  screens: Vec<(i32, i32, i32, i32)>, // every monitor's rectangle, to see when they change
  quiet_until: Option<Instant>, // right after a screen change: moves aren't saved until then
  cornered: Option<Cornered>, // the last window a corner shortcut moved
}

// A "Where I left it" app's window, followed
struct Tracked {
  window: isize,
  id: String,    // its saved app
  thread: u32,   // the app's thread that owns it
  place: Option<Place>, // its latest place, not sent yet
}

thread_local! {
  static LOCAL: RefCell<Local> = const {
    RefCell::new(Local { opening: Vec::new(), waiting: Vec::new(), pending: Vec::new(), tracked: Vec::new(), hooks: Vec::new(), dragging: 0, screens: Vec::new(), quiet_until: None, cornered: None })
  };
}

fn run(start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let class = wide(CONTROLLER_CLASS);
    crate::taskbar::register(instance, &class, Some(controller_proc));
    let controller = CreateWindowExW(WS_EX_TOOLWINDOW, class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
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
    // Windows that show, or are really on screen at last, from every app; called on this thread
    // while it reads its messages
    let opening = [EVENT_OBJECT_SHOW, EVENT_OBJECT_UNCLOAKED, EVENT_SYSTEM_MINIMIZEEND]
      .map(|event| SetWinEventHook(event, event, null_mut(), Some(window_shown), 0, 0, WINEVENT_OUTOFCONTEXT));
    LOCAL.with_borrow_mut(|local| local.opening = opening.to_vec());
    put_back_syncr();
    let screens = screens_now();
    LOCAL.with_borrow_mut(|local| local.screens = screens);
    retrack();
    fill_open_icons();
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    PRESSED => {
      match SHORTCUTS.get(wparam) {
        Some(Shortcut::SaveWindow) => save_front(),
        Some(Shortcut::RestoreWindow) => restore_front(),
        Some(Shortcut::RestoreAll) => restore_all(),
        Some(Shortcut::TopLeft) => to_corner(Corner::TopLeft),
        Some(Shortcut::TopRight) => to_corner(Corner::TopRight),
        Some(Shortcut::BottomLeft) => to_corner(Corner::BottomLeft),
        Some(Shortcut::BottomRight) => to_corner(Corner::BottomRight),
        _ => {}
      }
      0
    }
    WM_TIMER if wparam == RECHECK_TIMER => {
      recheck(window);
      0
    }
    WM_TIMER if wparam == MOVED_TIMER => {
      unsafe { KillTimer(window, MOVED_TIMER) };
      send_places();
      0
    }
    RETRACK => {
      retrack();
      0
    }
    WM_DISPLAYCHANGE => {
      *lock(&SCREEN_PATHS) = None;
      screens_changed();
      0
    }
    WM_CLOSE => {
      let followed: Vec<isize> = LOCAL.with_borrow(|local| local.tracked.iter().map(|tracked| tracked.window).collect());
      for window in followed {
        untrack(window, false);
      }
      let opening = LOCAL.with_borrow_mut(|local| {
        local.pending.clear();
        local.waiting.clear();
        std::mem::take(&mut local.opening)
      });
      unsafe {
        for hook in opening.into_iter().filter(|hook| !hook.is_null()) {
          UnhookWinEvent(hook);
        }
        KillTimer(window, RECHECK_TIMER);
        KillTimer(window, MOVED_TIMER);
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

/// One of its shortcuts (hotkeys.rs)
pub fn pressed(shortcut: Shortcut) {
  let controller = *lock(&CONTROLLER);
  if let (Some(which), true) = (SHORTCUTS.iter().position(|other| *other == shortcut), controller != 0) {
    unsafe { PostMessageW(controller as HWND, PRESSED, which, 0) };
  }
}

// ---------- Which windows ----------

// An app's own window, on screen: one of its_own, not minimized, big enough
fn app_window(window: HWND) -> bool {
  if !its_own(window) || unsafe { IsIconic(window) } != 0 || asleep(window) {
    return false;
  }
  frame(window).is_some_and(|frame| big_enough(&frame))
}

fn big_enough(rect: &RECT) -> bool {
  rect.right - rect.left >= MIN_SIZE && rect.bottom - rect.top >= MIN_SIZE
}

// Top level, not owned by another (dialogs, menus), not a tool window (floating toolbars,
// tooltips), not the desktop or the taskbar. Of SyncR's own windows, only the main one (the pop-up,
// widgets, menus and video player place themselves; the player still goes to a corner, see to_corner).
fn its_own(window: HWND) -> bool {
  unsafe {
    if window.is_null() || IsWindow(window) == 0 || GetAncestor(window, GA_ROOT) != window || !GetWindow(window, GW_OWNER).is_null() {
      return false;
    }
    if GetWindowLongW(window, GWL_STYLE) as u32 & WS_CHILD != 0 || GetWindowLongW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0 {
      return false;
    }
  }
  if side_window(window) {
    return false;
  }
  !matches!(class_name(window).as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

// A Windows Store app's frame that isn't on screen: still opening, or kept ready by Windows. (Other
// windows hidden the same way are on another virtual desktop: those are really open.)
fn asleep(window: HWND) -> bool {
  hidden_by_windows(window) && class_name(window) == STORE_FRAME_CLASS
}

// Not really on screen: a sleeping Windows app, or a window on another virtual desktop
pub fn hidden_by_windows(window: HWND) -> bool {
  let mut cloaked = 0u32;
  // cloaked has room for the u32 Windows writes
  let read = unsafe { DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as *mut _, size_of::<u32>() as u32) };
  read == 0 && cloaked != 0
}

// One of SyncR's own windows, but not the main one
pub fn side_window(window: HWND) -> bool {
  ours(window) && window as isize != MAIN_WINDOW.load(Ordering::SeqCst)
}

// One of SyncR's own windows
fn ours(window: HWND) -> bool {
  let mut process = 0u32;
  unsafe {
    GetWindowThreadProcessId(window, &mut process);
    process == GetCurrentProcessId()
  }
}

// False for a window that can't be moved: an app run as administrator (Windows refuses a normal
// app), without the admin helper. Asked with a move that changes nothing.
fn movable(window: HWND) -> bool {
  change(window, Action::Check, [0; 4])
}

// Every change to a window goes through here: by SyncR itself, or by the admin helper
// (hardware_helper.rs) when the app runs as administrator. The numbers: x, y, width, height.
fn change(window: HWND, action: Action, [x, y, width, height]: [i32; 4]) -> bool {
  let asked = |action| Move { window: window as isize, action, x, y, width, height };
  if asked(Action::Check).perform() {
    asked(action).perform()
  } else {
    crate::hardware::helper::move_window(&asked(action))
  }
}

// The saved app a window belongs to: same program, then one whose title matches the window's
// (all of it, or a part, as set), else the one for any title. Upper or lower case don't matter.
pub fn saved_app<'a, R: AppRule>(apps: &'a [R], exe: &str, title: &str) -> Option<&'a R> {
  let title = title.trim().to_lowercase();
  let exe = exe.to_lowercase();
  let same = || apps.iter().filter(|app| app.exe().to_lowercase() == exe);
  let matches = |app: &R, text: &str| {
    let text = text.to_lowercase();
    if app.exact_title() { title == text } else { title.contains(&text) }
  };
  same()
    .find(|app| app.wanted_title().is_some_and(|text| matches(app, text)))
    .or_else(|| same().find(|app| app.wanted_title().is_none()))
}

fn app_of(window: HWND, apps: &[App]) -> Option<App> {
  let (exe, _) = app_program(window)?;
  saved_app(apps, &exe, &title(window)).cloned()
}

// The app windows shown now, front to back
pub fn shown_windows() -> Vec<HWND> {
  visible_windows().into_iter().filter(|window| app_window(*window)).collect()
}

fn visible_windows() -> Vec<HWND> {
  unsafe extern "system" fn each(window: HWND, lparam: LPARAM) -> BOOL {
    // lparam is the Vec below, alive for the whole EnumWindows call
    let found = unsafe { &mut *(lparam as *mut Vec<HWND>) };
    if unsafe { IsWindowVisible(window) } != 0 {
      found.push(window);
    }
    1
  }
  let mut found: Vec<HWND> = Vec::new();
  unsafe { EnumWindows(Some(each), &mut found as *mut Vec<HWND> as LPARAM) };
  found
}

// An app window that's open but minimized
fn minimized_window(window: HWND) -> bool {
  its_own(window) && unsafe { IsIconic(window) } != 0 && !asleep(window) && normal_rect(window).is_some_and(|normal| big_enough(&normal))
}

// ---------- Shortcuts ----------

fn save_front() {
  let window = unsafe { GetForegroundWindow() };
  if !app_window(window) {
    return;
  }
  let Some((exe, path)) = app_program(window) else { return };
  let Some(place) = place_of(window) else { return };
  let title = title(window);
  let known = saved_app(&apps(), &exe, &title).cloned();
  placed_by_hand(window);
  let id = known.as_ref().map(|app| app.id.clone());
  let name = shown_name(window, &exe, &path);
  if let Some(app) = APP.get() {
    badge(true, &words().saved, &name);
    let icons = icons(&path, &wanted_sizes()); // taken again: the app may have a new icon
    let _ = app.emit("window-layout-saved", Saved { id, exe, name, title, place, icons });
  }
  // "Where I left it": the window just saved is the one followed (an older unsent place is dropped)
  if let Some(app) = known.filter(|app| app.remember && app.on()) {
    track(window, &app.id);
  }
}

// The program's own name ("Brave Browser"), else its file name without .exe. VSCodium inside
// another app's folder (Windhawk's window is one): that app's name, the title's last part
// ("file - Windhawk").
pub fn shown_name(window: HWND, exe: &str, path: &[u16]) -> String {
  let folder = String::from_utf16_lossy(path).to_lowercase();
  if exe.eq_ignore_ascii_case("VSCodium.exe") && !folder.contains("\\vscodium\\") {
    let title = title(window);
    let last = title.rsplit(" - ").next().unwrap_or("").trim();
    if !last.is_empty() {
      return last.to_string();
    }
  }
  program_name(path).unwrap_or_else(|| exe.trim_end_matches(".exe").trim_end_matches(".EXE").to_string())
}

fn name_of(window: HWND) -> String {
  app_program(window).map(|(exe, path)| shown_name(window, &exe, &path)).unwrap_or_default()
}

fn restore_front() {
  let window = unsafe { GetForegroundWindow() };
  if !app_window(window) {
    return;
  }
  let words = words();
  let app = app_of(window, &apps());
  if let Some(app) = &app {
    fill_icons(window, app);
  }
  match app {
    Some(app) if !app.on() => badge(false, &words.turned_off, &app.name),
    Some(app) if !movable(window) => badge(false, &words.admin, &app.name),
    Some(app) if put_back(window, &app) => badge(true, &words.put_back, &app.name),
    Some(app) => badge(false, &words.screen_not_connected, &app.name),
    None => badge(false, &words.not_saved, &name_of(window)),
  }
}

// One window per saved app: its frontmost one
fn restore_all() {
  let apps = apps();
  let windows = shown_windows();
  let mut done: Vec<String> = Vec::new();
  let (mut moved, mut no_screen, mut admin) = (0, 0, 0);
  for window in windows {
    let Some(app) = app_of(window, &apps) else { continue };
    fill_icons(window, &app);
    if !app.on() || done.contains(&app.id) {
      continue;
    }
    done.push(app.id.clone());
    if !movable(window) {
      admin += 1;
    } else if put_back(window, &app) {
      moved += 1;
    } else {
      no_screen += 1;
    }
  }
  // "✓ Put back · 3 windows"; none: why
  let words = words();
  if moved > 0 {
    let count = if moved == 1 { &words.one_window } else { &words.windows };
    badge(true, &words.put_back, &count.replace("{n}", &moved.to_string()));
  } else if no_screen > 0 {
    badge(false, &words.screen_not_connected, "");
  } else if admin > 0 {
    badge(false, &words.admin, "");
  } else {
    badge(false, &words.none_open, "");
  }
}

// ---------- Corners ----------

#[derive(Clone, Copy, PartialEq, Debug)]
enum Corner {
  BottomLeft,
  BottomRight,
  TopLeft,
  TopRight,
}

// Where a corner shortcut left a window
#[derive(Clone, Copy)]
struct Cornered {
  window: isize,
  corner: Corner,
  frame: RECT,      // its visible frame then
  size: (f64, f64), // its size at 100 % scale before any shrinking, so a trip round the screens gives it back
}

const SAME_PLACE: i32 = 24; // screen pixels: a window this close to where the shortcut left it hasn't been moved (some apps round their size a moment later)

// The window in front to a corner of the screen it's on; the same shortcut again: that corner of the
// next screen, all of them in turn (user, 2026-12-22). A window already in that corner counts as
// pressed there. Inside the free area (above the taskbar). It keeps its size (as it looks: screens
// can have different scales), shrunk only if bigger than that area; a maximized window goes back
// to its normal size first. Its visible frame touches the edges, so nothing spills onto the
// next screen. A "Where I left it" app remembers it there, like any move of the user's. The video
// player goes there too (out of full screen first); saving it stays with its own places (Ctrl+1…5).
fn to_corner(corner: Corner) {
  let window = unsafe { GetForegroundWindow() };
  let player = ours(window) && APP.get().is_some_and(|app| crate::video_places::ready_for_corner(app, window as isize));
  if !player && !app_window(window) {
    return;
  }
  if !movable(window) {
    badge(false, &words().admin, &name_of(window));
    return;
  }
  placed_by_hand(window);
  let zoomed = unsafe { IsZoomed(window) } != 0;
  if zoomed {
    change(window, Action::Restore, [0; 4]);
  }
  let here = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
  let screens = screens_in_order();
  let (Some(before), Some(at)) = (frame(window), screens.iter().position(|(monitor, _)| *monitor == here)) else { return };
  let last = LOCAL.with_borrow(|local| local.cornered).filter(|last| last.window == window as isize && !zoomed);
  let there = !zoomed && (in_corner(corner, &before, &screens[at].1) || last.is_some_and(|last| last.corner == corner && near(&last.frame, &before, SAME_PLACE)));
  let (monitor, free) = screens[if there { (at + 1) % screens.len() } else { at }];
  let size = match last {
    Some(last) if near(&last.frame, &before, 2) => last.size,
    _ => (f64::from(before.right - before.left) / scale_of(here), f64::from(before.bottom - before.top) / scale_of(here)),
  };
  let scale = scale_of(monitor);
  let now = RECT { left: 0, top: 0, right: (size.0 * scale).round() as i32, bottom: (size.1 * scale).round() as i32 }; // its size there
  if monitor != here {
    // On that screen first: its borders are measured there. Twice, as below: another scale makes
    // the app resize itself.
    let rough = corner_spot(corner, &now, &free, &RECT { left: 0, top: 0, right: 0, bottom: 0 });
    for _ in 0..2 {
      move_frame(window, &rough);
    }
  }
  let hide = lock(&CONFIG).as_ref().is_some_and(|config| config.hide_borders);
  let b = if hide { borders(window, &frame(window).unwrap_or(before)) } else { RECT { left: 0, top: 0, right: 0, bottom: 0 } };
  let spot = corner_spot(corner, &now, &free, &b);
  // Past an edge that another screen touches, a border may show on that screen: tested
  let next = [
    neighbor(monitor, RECT { left: free.left - b.left, right: free.left, ..spot }),
    neighbor(monitor, RECT { left: free.right, right: free.right + b.right, ..spot }),
    neighbor(monitor, RECT { top: free.top - b.top, bottom: free.top, ..spot }),
    neighbor(monitor, RECT { top: free.bottom, bottom: free.bottom + b.bottom, ..spot }),
  ];
  let target = if next.iter().all(Option::is_none) { spot } else { tested_spot(window, corner, &now, &free, &b, &next) };
  // Twice, as in put_back: the app may resize itself and its invisible borders change
  for _ in 0..2 {
    move_frame(window, &target);
  }
  let cornered = Cornered { window: window as isize, corner, frame: frame(window).unwrap_or(target), size };
  LOCAL.with_borrow_mut(|local| local.cornered = Some(cornered));
  let words = words();
  let text = match corner {
    Corner::BottomLeft => words.bottom_left,
    Corner::BottomRight => words.bottom_right,
    Corner::TopLeft => words.top_left,
    Corner::TopRight => words.top_right,
  };
  badge(true, &text, &name_of(window));
}

// The screens with their free area (without the taskbar), numbered as in Settings
// (ScreensDrawing.tsx): the main one, then the others from left to right
fn screens_in_order() -> Vec<(HMONITOR, RECT)> {
  let mut screens: Vec<(HMONITOR, MONITORINFO)> = monitor_handles()
    .into_iter()
    .filter_map(|monitor| {
      let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..unsafe { std::mem::zeroed() } };
      // info has its size set, as Windows asks
      (unsafe { GetMonitorInfoW(monitor, &mut info) } != 0).then_some((monitor, info))
    })
    .collect();
  screens.sort_by_key(|(_, info)| (info.dwFlags & MONITORINFOF_PRIMARY == 0, info.rcMonitor.left));
  screens.into_iter().map(|(monitor, info)| (monitor, info.rcWork)).collect()
}

// The two edges of that corner touch the free area's (a few pixels off with hidden borders)
fn in_corner(corner: Corner, frame: &RECT, free: &RECT) -> bool {
  let touch = |a: i32, b: i32| (a - b).abs() <= 8;
  let side = match corner {
    Corner::BottomLeft | Corner::TopLeft => touch(frame.left, free.left),
    Corner::BottomRight | Corner::TopRight => touch(frame.right, free.right),
  };
  side
    && match corner {
      Corner::TopLeft | Corner::TopRight => touch(frame.top, free.top),
      Corner::BottomLeft | Corner::BottomRight => touch(frame.bottom, free.bottom),
    }
}

// Every edge within this many pixels
fn near(a: &RECT, b: &RECT, most: i32) -> bool {
  [a.left - b.left, a.top - b.top, a.right - b.right, a.bottom - b.bottom].iter().all(|gap| gap.abs() <= most)
}

// Windows' scale of a screen (1.25 = 125 %)
fn scale_of(monitor: HMONITOR) -> f64 {
  let (mut dpi, mut dpi_y) = (96u32, 96u32);
  if unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y) } != 0 {
    dpi = 96;
  }
  f64::from(dpi) / 96.0
}

// Where the frame goes in that corner of the free area, its borders b past the edges:
// the content fits the free area, not the frame
fn corner_spot(corner: Corner, now: &RECT, free: &RECT, b: &RECT) -> RECT {
  let width = (now.right - now.left).min(free.right - free.left + b.left + b.right);
  let height = (now.bottom - now.top).min(free.bottom - free.top + b.top + b.bottom);
  let left = match corner {
    Corner::BottomLeft | Corner::TopLeft => free.left - b.left,
    Corner::BottomRight | Corner::TopRight => free.right + b.right - width,
  };
  let top = match corner {
    Corner::TopLeft | Corner::TopRight => free.top - b.top,
    Corner::BottomLeft | Corner::BottomRight => free.bottom + b.bottom - height,
  };
  RECT { left, top, right: left + width, bottom: top + height }
}

// The part of strip (past the free area's edge) that lies on another screen, if any
fn neighbor(monitor: HMONITOR, strip: RECT) -> Option<RECT> {
  if strip.right <= strip.left || strip.bottom <= strip.top {
    return None;
  }
  let other = unsafe { MonitorFromRect(&strip, MONITOR_DEFAULTTONULL) };
  if other.is_null() || other == monitor {
    return None;
  }
  let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..unsafe { std::mem::zeroed() } };
  // info has its size set, as Windows asks
  if unsafe { GetMonitorInfoW(other, &mut info) } == 0 {
    return None;
  }
  let screen = info.rcMonitor;
  let part = RECT {
    left: strip.left.max(screen.left),
    top: strip.top.max(screen.top),
    right: strip.right.min(screen.right),
    bottom: strip.bottom.min(screen.bottom),
  };
  (part.right > part.left && part.bottom > part.top).then_some(part)
}

// Borders that would go onto another screen (next, per side: left, right, top, bottom) are
// tested: the window sits inside, then pushed over, and SyncR looks at that screen. A border the
// app paints itself (Claude) shows there: it stays inside, where it looks like the window's own
// edge. A see-through one (hidden by a tool) shows nothing: past the edge, it leaves no gap.
fn tested_spot(window: HWND, corner: Corner, now: &RECT, free: &RECT, b: &RECT, next: &[Option<RECT>; 4]) -> RECT {
  let sizes = [b.left, b.right, b.top, b.bottom];
  let with = |kept: [bool; 4]| {
    let size = |side: usize| if kept[side] { sizes[side] } else { 0 };
    RECT { left: size(0), right: size(1), top: size(2), bottom: size(3) }
  };
  let outside = next.map(|strip| strip.is_none());
  let inner = corner_spot(corner, now, free, &with(outside));
  // Each strip, where the window is both inside and pushed over; and the border's own pixels
  // when inside (the strip moved in by the border's size)
  let strips: Vec<Option<(RECT, RECT)>> = next
    .iter()
    .enumerate()
    .map(|(side, strip)| {
      let s = (*strip)?;
      let s = if side < 2 { RECT { top: s.top.max(inner.top), bottom: s.bottom.min(inner.bottom), ..s } } else { RECT { left: s.left.max(inner.left), right: s.right.min(inner.right), ..s } };
      let n = sizes[side];
      let own = match side {
        0 => RECT { left: s.left + n, right: s.right + n, ..s },
        1 => RECT { left: s.left - n, right: s.right - n, ..s },
        2 => RECT { top: s.top + n, bottom: s.bottom + n, ..s },
        _ => RECT { top: s.top - n, bottom: s.bottom - n, ..s },
      };
      (s.right > s.left && s.bottom > s.top).then_some((s, own))
    })
    .collect();
  for _ in 0..2 {
    move_frame(window, &inner);
  }
  settle();
  let before: Vec<Option<(Vec<u32>, Vec<u32>)>> =
    strips.iter().map(|pair| pair.and_then(|(strip, own)| Some((screen_pixels(&strip)?, screen_pixels(&own)?)))).collect();
  for _ in 0..2 {
    move_frame(window, &corner_spot(corner, now, free, b));
  }
  settle();
  let mut kept = [true; 4];
  for side in 0..4 {
    if next[side].is_none() {
      continue;
    }
    // Can't tell (no pixels): inside, nothing spills
    let shows = match (strips[side], &before[side]) {
      (Some((strip, _)), Some((there, own))) => screen_pixels(&strip).is_none_or(|after| alike(&after, own) >= 0.9 && alike(&after, there) < 0.9),
      _ => true,
    };
    kept[side] = !shows;
  }
  corner_spot(corner, now, free, &with(kept))
}

// Waits until the screen shows the window where it was just moved
fn settle() {
  std::thread::sleep(Duration::from_millis(60));
  unsafe { DwmFlush() };
}

// What the screen shows in rect, one number per pixel (top row first)
fn screen_pixels(rect: &RECT) -> Option<Vec<u32>> {
  let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
  if width <= 0 || height <= 0 {
    return None;
  }
  let mut header: BITMAPINFO = unsafe { std::mem::zeroed() };
  header.bmiHeader = BITMAPINFOHEADER {
    biSize: size_of::<BITMAPINFOHEADER>() as u32,
    biWidth: width,
    biHeight: -height, // top row first
    biPlanes: 1,
    biBitCount: 32,
    biCompression: BI_RGB,
    ..unsafe { std::mem::zeroed() }
  };
  let mut pixels = vec![0u32; (width * height) as usize];
  unsafe {
    let screen = GetDC(null_mut());
    let copy = CreateCompatibleDC(screen);
    let bitmap = CreateCompatibleBitmap(screen, width, height);
    let old = SelectObject(copy, bitmap);
    let copied = BitBlt(copy, 0, 0, width, height, screen, rect.left, rect.top, SRCCOPY) != 0;
    SelectObject(copy, old);
    // pixels has room for height rows of width 32-bit pixels, as header asks
    let rows = if copied { GetDIBits(copy, bitmap, 0, height as u32, pixels.as_mut_ptr() as *mut _, &mut header, DIB_RGB_COLORS) } else { 0 };
    DeleteObject(bitmap);
    DeleteDC(copy);
    ReleaseDC(null_mut(), screen);
    (rows == height).then_some(pixels)
  }
}

// The share of pixels that look the same in a and b (a tiny difference allowed)
fn alike(a: &[u32], b: &[u32]) -> f32 {
  let close = |x: u32, y: u32| (0..3).all(|i| (((x >> (8 * i)) & 255) as i32 - ((y >> (8 * i)) & 255) as i32).abs() <= 8);
  let same = a.iter().zip(b).filter(|(x, y)| close(**x, **y)).count();
  same as f32 / a.len().max(1) as f32
}

// The visible border on each side: from the frame to the app's content (1–2 px on Windows 11).
// More is no border: on top it's a title bar, whose border is as thick as the sides'.
fn borders(window: HWND, frame: &RECT) -> RECT {
  const MOST: i32 = 6;
  let mut client = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  let mut origin = POINT { x: 0, y: 0 }; // the content's top left on screen
  // client and origin are as big as Windows writes
  let got = unsafe { GetClientRect(window, &mut client) != 0 && ClientToScreen(window, &mut origin) != 0 };
  if !got || client.right <= 0 || client.bottom <= 0 {
    return RECT { left: 0, top: 0, right: 0, bottom: 0 };
  }
  let side = |gap: i32| if (0..=MOST).contains(&gap) { gap } else { 0 };
  let left = side(origin.x - frame.left);
  let right = side(frame.right - (origin.x + client.right));
  let bottom = side(frame.bottom - (origin.y + client.bottom));
  let top = if (0..=MOST).contains(&(origin.y - frame.top)) { origin.y - frame.top } else { left.min(right) };
  RECT { left, top, right, bottom }
}

// ---------- A window shows ----------

// A window that shows minimized, or a Windows Store app's frame (Windows shows it hidden, before the
// app is inside), waits: it's put back when it comes on screen. Those two later events also come for
// windows that were only minimized, or on another virtual desktop: only the waiting ones count.
unsafe extern "system" fn window_shown(_hook: HWINEVENTHOOK, event: u32, window: HWND, object: i32, child: i32, _thread: u32, _time: u32) {
  if object != OBJID_WINDOW || child != CHILDID_SELF as i32 {
    return;
  }
  let key = window as isize;
  let waited = LOCAL.with_borrow(|local| local.waiting.iter().find(|(waiting, _)| *waiting == key).map(|(_, first)| *first));
  if (event != EVENT_OBJECT_SHOW && waited.is_none()) || !its_own(window) {
    return;
  }
  let first = waited == Some(true);
  if unsafe { IsIconic(window) } != 0 || asleep(window) {
    // First now, still first later: windows its app opens meanwhile don't count
    let apps = apps();
    wait_for(window, first || app_of(window, &apps).is_some_and(|app| only_window(window, &app, &apps)));
    return;
  }
  LOCAL.with_borrow_mut(|local| local.waiting.retain(|(waiting, _)| *waiting != key));
  if app_window(window) {
    opened(window, first);
  }
}

// Closed windows leave the list on the way
fn wait_for(window: HWND, first: bool) {
  LOCAL.with_borrow_mut(|local| {
    local.waiting.retain(|(waiting, _)| *waiting != window as isize && unsafe { IsWindow(*waiting as HWND) } != 0);
    local.waiting.push((window as isize, first));
  });
}

// No other window of its saved app is open, also minimized
fn only_window(window: HWND, app: &App, apps: &[App]) -> bool {
  let open = |other: HWND| other != window && (app_window(other) || minimized_window(other));
  !visible_windows().into_iter().any(|other| open(other) && app_of(other, apps).is_some_and(|found| found.id == app.id))
}

// An app's window is on screen for the first time. first: already known to be its app's first one.
fn opened(window: HWND, first: bool) {
  let apps = apps();
  let Some(app) = app_of(window, &apps) else { return };
  fill_icons(window, &app); // also turned off: it's still in the list
  // Run as administrator, without the admin helper: Windows won't let SyncR move it, so it's left
  // alone (no badge: nothing was pressed)
  if !app.on() {
    return;
  }
  if !movable(window) {
    return log::info!("{}: Windows doesn't let SyncR move it (runs as administrator?)", app.exe);
  }
  // Only the app's first window: another one stays where the app puts it
  if !first && !only_window(window, &app, &apps) {
    return log::info!("{}: another window of it is open, this one stays where it opened", app.exe);
  }
  if left_full(window, &app) {
    log::info!("{}: opened in full screen, left so", app.exe);
  } else if put_back(window, &app) {
    log_place("opened, put back", window, &app);
  }
  let controller = *lock(&CONTROLLER) as HWND;
  LOCAL.with_borrow_mut(|local| {
    local.pending.retain(|(pending, _, _)| *pending != window as isize);
    local.pending.push((window as isize, app.id.clone(), RECHECKS));
  });
  unsafe { SetTimer(controller, RECHECK_TIMER, RECHECK_MS, None) };
  if app.remember {
    track(window, &app.id);
  }
}

// Placed by hand right after it opened (a shortcut): not put back over that
fn placed_by_hand(window: HWND) {
  LOCAL.with_borrow_mut(|local| local.pending.retain(|(pending, _, _)| *pending != window as isize));
}

// The user holds it with the mouse, to move or size it
fn held_by_mouse(window: HWND) -> bool {
  let mut info: GUITHREADINFO = unsafe { std::mem::zeroed() };
  info.cbSize = size_of::<GUITHREADINFO>() as u32;
  // info has its size set, as Windows asks
  unsafe { GetGUIThreadInfo(GetWindowThreadProcessId(window, null_mut()), &mut info) != 0 && info.flags & GUI_INMOVESIZE != 0 }
}

// A window that just showed: moved again if the app moved it away
fn recheck(controller: HWND) {
  let pending = LOCAL.with_borrow_mut(|local| std::mem::take(&mut local.pending));
  let apps = apps();
  let mut left = Vec::new();
  for (window, id, checks) in pending {
    let handle = window as HWND;
    let Some(app) = apps.iter().find(|app| app.id == id && app.on()) else { continue };
    if unsafe { IsWindow(handle) } == 0 {
      continue;
    }
    if unsafe { IsIconic(handle) } != 0 {
      wait_for(handle, true); // the app minimized it right after showing it
      continue;
    }
    if held_by_mouse(handle) {
      continue; // moved by hand already
    }
    if !in_place(handle, app) && !left_full(handle, app) {
      log_place("moved since, put back again", handle, app);
      put_back(handle, app);
      if checks <= 1 && !in_place(handle, app) {
        log_place("still not in its place, given up", handle, app);
      }
    }
    if checks > 1 {
      left.push((window, id, checks - 1));
    }
  }
  let done = left.is_empty();
  LOCAL.with_borrow_mut(|local| local.pending.extend(left));
  if done && LOCAL.with_borrow(|local| local.pending.is_empty()) {
    unsafe { KillTimer(controller, RECHECK_TIMER) };
  }
}

// SyncR's main window, when the module starts: it's already open, so it didn't show since. Hidden
// (in the tray): put back when it shows, like any window.
fn put_back_syncr() {
  let window = MAIN_WINDOW.load(Ordering::SeqCst) as HWND;
  if window.is_null() || unsafe { IsWindowVisible(window) } == 0 || !app_window(window) {
    return;
  }
  let Some(app) = app_of(window, &apps()) else { return };
  fill_icons(window, &app);
  if app.on() {
    put_back(window, &app);
  }
}

// ---------- Where I left it ----------
// A "Where I left it" app's window is followed: the one put back when the app opened, or the one
// saved with Ctrl+Alt+S, else (the list changed, the module started) its frontmost one. Its place is
// saved when the user moves it, sizes it, maximizes it or snaps it, sent a moment after the moves
// stop, or right away when it closes or hides. Not saved: while it's just been put back, while it's
// minimized (it keeps its normal place), and right after a screen change (Windows or a game moved
// it): its place from before then stays. The same in full screen (a video, F11, a game): that isn't
// a place it was left at. Only its app's thread is watched, not every app's.

// Follows the right windows after the list changed: none for apps no longer "Where I left it", one
// for each that has none yet
fn retrack() {
  let apps = apps();
  let followed = |id: &str| apps.iter().any(|app| app.id == id && app.remember && app.on());
  let gone: Vec<(isize, bool)> = LOCAL.with_borrow(|local| local.tracked.iter().map(|tracked| (tracked.window, followed(&tracked.id))).collect());
  for (window, still) in gone {
    let handle = window as HWND;
    if !still || unsafe { IsWindow(handle) } == 0 || unsafe { IsWindowVisible(handle) } == 0 {
      untrack(window, still);
    }
  }
  for window in shown_windows() {
    let Some(app) = app_of(window, &apps) else { continue };
    if app.remember && app.on() && !LOCAL.with_borrow(|local| local.tracked.iter().any(|tracked| tracked.id == app.id)) {
      track(window, &app.id);
    }
  }
}

// Follows a window for its app, instead of the one followed before (whose unsent place is dropped)
fn track(window: HWND, id: &str) {
  let key = window as isize;
  let old: Vec<isize> = LOCAL.with_borrow(|local| local.tracked.iter().filter(|tracked| tracked.id == id || tracked.window == key).map(|tracked| tracked.window).collect());
  for old in old {
    untrack(old, false);
  }
  let mut process = 0u32;
  let thread = unsafe { GetWindowThreadProcessId(window, &mut process) };
  if thread == 0 {
    return;
  }
  if !LOCAL.with_borrow(|local| local.hooks.iter().any(|(hooked, _)| *hooked == thread)) {
    let hook = |first: u32, last: u32| unsafe { SetWinEventHook(first, last, null_mut(), Some(tracked_event), process, thread, WINEVENT_OUTOFCONTEXT) };
    let hooks = [
      hook(EVENT_SYSTEM_MOVESIZESTART, EVENT_SYSTEM_MOVESIZEEND),
      hook(EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE),
      hook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE),
    ];
    LOCAL.with_borrow_mut(|local| local.hooks.push((thread, hooks)));
  }
  LOCAL.with_borrow_mut(|local| local.tracked.push(Tracked { window: key, id: id.to_string(), thread, place: None }));
}

// Stops following a window (send: its unsent place is sent first). Its thread's watch stops with
// the last window followed there.
fn untrack(window: isize, send: bool) {
  let (place, hooks) = LOCAL.with_borrow_mut(|local| {
    let Some(index) = local.tracked.iter().position(|tracked| tracked.window == window) else { return (None, None) };
    let tracked = local.tracked.remove(index);
    if local.dragging == window {
      local.dragging = 0;
    }
    let place = tracked.place.map(|place| (tracked.id, place));
    if local.tracked.iter().any(|other| other.thread == tracked.thread) {
      return (place, None);
    }
    let hooks = local.hooks.iter().position(|(hooked, _)| *hooked == tracked.thread).map(|index| local.hooks.remove(index).1);
    (place, hooks)
  });
  for hook in hooks.into_iter().flatten() {
    if !hook.is_null() {
      unsafe { UnhookWinEvent(hook) };
    }
  }
  if let (true, Some((id, place))) = (send, place) {
    send_place(&id, place);
  }
}

// A followed window's thread: it's moved or sized by the user, moves, hides or closes
unsafe extern "system" fn tracked_event(_hook: HWINEVENTHOOK, event: u32, window: HWND, object: i32, child: i32, _thread: u32, _time: u32) {
  if object != OBJID_WINDOW || child != CHILDID_SELF as i32 {
    return;
  }
  let key = window as isize;
  if !LOCAL.with_borrow(|local| local.tracked.iter().any(|tracked| tracked.window == key)) {
    return;
  }
  match event {
    EVENT_SYSTEM_MOVESIZESTART => LOCAL.with_borrow_mut(|local| local.dragging = key),
    EVENT_SYSTEM_MOVESIZEEND => {
      LOCAL.with_borrow_mut(|local| local.dragging = 0);
      moved(window);
    }
    // While it's dragged: only its place at the end counts
    EVENT_OBJECT_LOCATIONCHANGE if LOCAL.with_borrow(|local| local.dragging != key) => moved(window),
    EVENT_OBJECT_HIDE | EVENT_OBJECT_DESTROY => untrack(key, true),
    _ => {}
  }
}

// A followed window moved or changed size: its place, sent a moment after the moves stop
fn moved(window: HWND) {
  let key = window as isize;
  if LOCAL.with_borrow(|local| local.pending.iter().any(|(pending, _, _)| *pending == key)) {
    return; // just put back: SyncR's moves, or the app's own
  }
  if screens_changed() || unsafe { IsIconic(window) } != 0 {
    return;
  }
  // Full screen: an unsent place goes too, it may be a step on the way there (a maximized browser is
  // un-maximized first). Out of it again, its place is noted again.
  let full = full_screen(window);
  let place = if full { None } else { place_of(window) };
  if place.is_none() && !full {
    return;
  }
  LOCAL.with_borrow_mut(|local| {
    if let Some(tracked) = local.tracked.iter_mut().find(|tracked| tracked.window == key) {
      tracked.place = place;
    }
  });
  let controller = *lock(&CONTROLLER) as HWND;
  unsafe { SetTimer(controller, MOVED_TIMER, MOVED_MS, None) };
}

// It covers its whole screen, without a title bar: a video or a page in full screen, a game
fn full_screen(window: HWND) -> bool {
  if unsafe { IsZoomed(window) != 0 || GetWindowLongW(window, GWL_STYLE) as u32 & WS_CAPTION == WS_CAPTION } {
    return false;
  }
  let monitor = monitor_device(unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) });
  matches!((frame(window), monitor), (Some(frame), Some((_, screen))) if near(&frame, &screen, 0))
}

// A "Where I left it" game that opens in full screen by itself: left so, as its saved place is only
// the one of its normal window. (Saved in full screen by hand: put back there.)
fn left_full(window: HWND, app: &App) -> bool {
  let place = &app.place;
  let saved_full = || {
    monitors().iter().any(|monitor| {
      let (width, height) = (monitor.rect.right - monitor.rect.left, monitor.rect.bottom - monitor.rect.top);
      monitor.path == place.screen && (place.x, place.y, place.width, place.height) == (0, 0, width, height)
    })
  };
  app.remember && full_screen(window) && !saved_full()
}

// Every followed window's unsent place
fn send_places() {
  let places: Vec<(String, Place)> =
    LOCAL.with_borrow_mut(|local| local.tracked.iter_mut().filter_map(|tracked| tracked.place.take().map(|place| (tracked.id.clone(), place))).collect());
  for (id, place) in places {
    send_place(&id, place);
  }
}

// To the page (windowLayout.ts), which saves it in the list; kept here too, so Ctrl+Alt+R uses it
// right away. Nothing sent when it didn't change, or the app is no longer "Where I left it".
fn send_place(id: &str, place: Place) {
  {
    let mut config = lock(&CONFIG);
    let Some(app) = config.as_mut().and_then(|config| config.apps.iter_mut().find(|app| app.id == id)) else { return };
    if !app.remember || !app.on() || app.place == place {
      return;
    }
    app.place = place.clone();
  }
  if let Some(app) = APP.get() {
    let _ = app.emit("window-layout-moved", Moved { id: id.to_string(), place });
  }
}

// Every monitor's rectangle, in one order
fn screens_now() -> Vec<(i32, i32, i32, i32)> {
  let mut screens: Vec<_> = monitor_handles().into_iter().filter_map(monitor_device).map(|(_, rect)| (rect.left, rect.top, rect.right, rect.bottom)).collect();
  screens.sort_unstable();
  screens
}

// True right after the screens changed (resolution, a screen plugged in or out, a game in
// exclusive fullscreen): Windows moves the windows then, and those aren't the user's moves
fn screens_changed() -> bool {
  let now = screens_now();
  LOCAL.with_borrow_mut(|local| {
    if local.screens != now {
      local.screens = now;
      local.quiet_until = Some(Instant::now() + QUIET);
    }
    local.quiet_until.is_some_and(|until| Instant::now() < until)
  })
}

// ---------- Places ----------

struct Monitor {
  path: String,
  rect: RECT, // the whole monitor, screen pixels
}

fn monitor_handles() -> Vec<HMONITOR> {
  unsafe extern "system" fn each(monitor: HMONITOR, _dc: HDC, _rect: *mut RECT, lparam: LPARAM) -> BOOL {
    // lparam is the Vec below, alive for the whole EnumDisplayMonitors call
    let found = unsafe { &mut *(lparam as *mut Vec<HMONITOR>) };
    found.push(monitor);
    1
  }
  let mut handles: Vec<HMONITOR> = Vec::new();
  unsafe { EnumDisplayMonitors(null_mut(), null(), Some(each), &mut handles as *mut Vec<HMONITOR> as LPARAM) };
  handles
}

// The monitors now, each with its device path
fn monitors() -> Vec<Monitor> {
  let names = screen_paths();
  monitor_handles()
    .into_iter()
    .filter_map(|monitor| {
      let (device, rect) = monitor_device(monitor)?;
      let path = names.iter().find(|(name, _)| *name == device)?.1.clone();
      Some(Monitor { path, rect })
    })
    .collect()
}

// A monitor's Windows name ("\\.\DISPLAY2") and its whole rectangle
fn monitor_device(monitor: HMONITOR) -> Option<(String, RECT)> {
  let mut info: MONITORINFOEXW = unsafe { std::mem::zeroed() };
  info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
  // info has its size set, as Windows asks; the EX size makes it fill the device name too
  if unsafe { GetMonitorInfoW(monitor, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO) } == 0 {
    return None;
  }
  let end = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
  Some((String::from_utf16_lossy(&info.szDevice[..end]), info.monitorInfo.rcMonitor))
}

// Where a window is now, as it would be saved
fn place_of(window: HWND) -> Option<Place> {
  let handle = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
  let (device, monitor) = monitor_device(handle)?;
  let screen = screen_paths().into_iter().find(|(name, _)| *name == device)?.1;
  if unsafe { IsZoomed(window) } != 0 {
    let normal = normal_rect(window)?;
    return Some(Place {
      screen,
      x: normal.left - monitor.left,
      y: normal.top - monitor.top,
      width: normal.right - normal.left,
      height: normal.bottom - normal.top,
      maximized: true,
    });
  }
  let frame = frame(window)?;
  Some(Place {
    screen,
    x: frame.left - monitor.left,
    y: frame.top - monitor.top,
    width: frame.right - frame.left,
    height: frame.bottom - frame.top,
    maximized: false,
  })
}

// Already where it's saved (a window that just showed: no need to move it again)
fn in_place(window: HWND, app: &App) -> bool {
  let place = &app.place;
  if place.maximized {
    return unsafe { IsZoomed(window) } != 0 && (!app.position || monitor_path_of(window).as_deref() == Some(place.screen.as_str()));
  }
  if unsafe { IsZoomed(window) } != 0 || unsafe { IsIconic(window) } != 0 {
    return false;
  }
  let Some(frame) = frame(window) else { return true };
  let same_size = !app.size || (frame.right - frame.left == place.width && frame.bottom - frame.top == place.height);
  if !app.position {
    return same_size;
  }
  let Some(monitor) = monitors().into_iter().find(|monitor| monitor.path == place.screen) else { return true };
  same_size && frame.left == monitor.rect.left + place.x && frame.top == monitor.rect.top + place.y
}

// For the problem log (problem_log.rs): a window in the wrong place is no error, so nothing else says it.
// Never its title: that can be a private one.
fn log_place(what: &str, window: HWND, app: &App) {
  let place = &app.place;
  let screen = monitors().into_iter().find(|monitor| monitor.path == place.screen).map(|monitor| monitor.rect);
  let kind = |maximized: bool| if maximized { ", maximized" } else { "" };
  let saved = match screen {
    Some(rect) if app.position => format!("{},{}", rect.left + place.x, rect.top + place.y),
    _ => "any place".to_string(),
  };
  let size = if app.size { format!("{}x{}", place.width, place.height) } else { "any size".to_string() };
  let is = frame(window).map_or("unknown".to_string(), |now| format!("{},{} {}x{}", now.left, now.top, now.right - now.left, now.bottom - now.top));
  log::info!("{}: {what}. Saved: {saved} {size}{}. Is: {is}{}", app.exe, kind(place.maximized), kind(unsafe { IsZoomed(window) } != 0));
}

fn monitor_path_of(window: HWND) -> Option<String> {
  let (device, _) = monitor_device(unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) })?;
  screen_paths().into_iter().find(|(name, _)| *name == device).map(|(_, path)| path)
}

// Each monitor's Windows name and device path (screens.rs). Asking the graphics driver takes a
// moment and may hold up a game's frame, and it's asked on every move of a followed window: the
// answer is kept until the monitors change (their names or rectangles, a quick question to
// Windows), or Windows says the screens changed.
static SCREEN_PATHS: Mutex<Option<(Vec<(String, (i32, i32, i32, i32))>, Vec<(String, String)>)>> = Mutex::new(None);

fn screen_paths() -> Vec<(String, String)> {
  let now: Vec<(String, (i32, i32, i32, i32))> =
    monitor_handles().into_iter().filter_map(monitor_device).map(|(device, rect)| (device, (rect.left, rect.top, rect.right, rect.bottom))).collect();
  let mut cache = lock(&SCREEN_PATHS);
  if let Some((seen, paths)) = cache.as_ref() {
    if *seen == now {
      return paths.clone();
    }
  }
  let paths: Vec<(String, String)> = crate::screens::screen_names().into_iter().map(|name| (name.device, name.path)).collect();
  // A screen without an answer (just plugged in, waking up): asked again next time
  let all = now.iter().all(|(device, _)| paths.iter().any(|(name, _)| name == device));
  *cache = all.then(|| (now, paths.clone()));
  paths
}

// Moves a window to its saved place and size (Position off: its size where it is; Size off: its
// own size at the saved place). Its saved screen not connected: left where it is (for now), false.
fn put_back(window: HWND, app: &App) -> bool {
  let place = &app.place;
  let monitor = if app.position { monitors().into_iter().find(|monitor| monitor.path == place.screen) } else { None };
  if app.position && monitor.is_none() {
    log::info!("{}: its saved screen isn't connected, left where it is", app.exe);
    return false;
  }
  if unsafe { IsIconic(window) } != 0 {
    return true;
  }
  if place.maximized {
    maximize(window, app, monitor.as_ref());
    return true;
  }
  if unsafe { IsZoomed(window) } != 0 {
    change(window, Action::Normal, [0; 4]); // back to its normal size first
  }
  let Some(now) = frame(window) else { return true };
  let (x, y) = match &monitor {
    Some(monitor) => (monitor.rect.left + place.x, monitor.rect.top + place.y),
    None => (now.left, now.top),
  };
  let (width, height) = if app.size { (place.width, place.height) } else { (now.right - now.left, now.bottom - now.top) };
  let target = RECT { left: x, top: y, right: x + width, bottom: y + height };
  // Twice: moving onto a monitor with another scale makes the app resize itself and its
  // invisible borders change size, so the second pass measures them again
  for _ in 0..2 {
    move_frame(window, &target);
  }
  true
}

// A window whose saved place is maximized: its normal place set on the saved monitor, then
// maximized there. Position off: just maximized where it is.
fn maximize(window: HWND, app: &App, monitor: Option<&Monitor>) {
  if in_place(window, app) {
    return;
  }
  let Some(monitor) = monitor else {
    change(window, Action::Maximize, [0; 4]);
    return;
  };
  let place = &app.place;
  let mut placement: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
  placement.length = size_of::<WINDOWPLACEMENT>() as u32;
  // placement has its size set, as Windows asks
  if unsafe { GetWindowPlacement(window, &mut placement) } == 0 {
    return;
  }
  let (dx, dy) = workspace_offset();
  let (x, y) = (monitor.rect.left + place.x - dx, monitor.rect.top + place.y - dy);
  let normal = placement.rcNormalPosition; // Size off: it keeps its own normal size
  let (width, height) = if app.size { (place.width, place.height) } else { (normal.right - normal.left, normal.bottom - normal.top) };
  change(window, Action::MaximizeAt, [x, y, width, height]);
}

// Moves a window so its visible frame covers target, counting its invisible borders
fn move_frame(window: HWND, target: &RECT) {
  let (Some(frame), Some(outer)) = (frame(window), window_rect(window)) else { return };
  let (left, top) = (frame.left - outer.left, frame.top - outer.top);
  let (right, bottom) = (outer.right - frame.right, outer.bottom - frame.bottom);
  let (width, height) = (target.right - target.left + left + right, target.bottom - target.top + top + bottom);
  change(window, Action::Place, [target.left - left, target.top - top, width, height]);
}

// The visible frame, without the invisible borders
pub fn frame(window: HWND) -> Option<RECT> {
  let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  // rect is as big as Windows writes for this attribute
  let got = unsafe { DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32, &mut rect as *mut RECT as *mut _, size_of::<RECT>() as u32) } == 0;
  if got && rect.right > rect.left {
    Some(rect)
  } else {
    window_rect(window)
  }
}

fn window_rect(window: HWND) -> Option<RECT> {
  let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  (unsafe { GetWindowRect(window, &mut rect) } != 0).then_some(rect)
}

// A maximized window's normal place on screen (borders included)
fn normal_rect(window: HWND) -> Option<RECT> {
  let mut placement: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
  placement.length = size_of::<WINDOWPLACEMENT>() as u32;
  // placement has its size set, as Windows asks
  if unsafe { GetWindowPlacement(window, &mut placement) } == 0 {
    return None;
  }
  let (dx, dy) = workspace_offset();
  let rect = placement.rcNormalPosition;
  Some(RECT { left: rect.left + dx, top: rect.top + dy, right: rect.right + dx, bottom: rect.bottom + dy })
}

// Windows gives a window's normal place from the main screen's work area (not its top left): they
// differ when the taskbar is at the top or on the left
fn workspace_offset() -> (i32, i32) {
  let main = unsafe { MonitorFromPoint(windows_sys::Win32::Foundation::POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
  let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..unsafe { std::mem::zeroed() } };
  // info has its size set, as Windows asks
  if unsafe { GetMonitorInfoW(main, &mut info) } == 0 {
    return (0, 0);
  }
  (info.rcWork.left - info.rcMonitor.left, info.rcWork.top - info.rcMonitor.top)
}

// ---------- Icons ----------

// The pixel sizes Settings draws icons at now
fn wanted_sizes() -> Vec<u32> {
  let sizes = lock(&CONFIG).as_ref().map(|config| config.icon_sizes.clone()).unwrap_or_default();
  sizes_on_screens(&sizes)
}

// Each size (page pixels times SyncR's scale) on each screen's scale, in screen pixels
pub fn sizes_on_screens(sizes: &[f64]) -> Vec<u32> {
  let mut wanted = Vec::new();
  for monitor in monitor_handles() {
    let (mut dpi, mut _dpi_y) = (96u32, 96u32);
    if unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut _dpi_y) } != 0 {
      dpi = 96;
    }
    for size in sizes {
      // The same sum as the page's (appIcons.ts iconFor), so both get the same whole number
      let pixels = (size * (f64::from(dpi) / 96.0)).round();
      if (8.0..=256.0).contains(&pixels) && !wanted.contains(&(pixels as u32)) {
        wanted.push(pixels as u32);
      }
    }
  }
  wanted
}

// A saved app's icon at the sizes it doesn't have yet (saved before icons, or a scale changed
// since), from its window's program
fn fill_icons(window: HWND, app: &App) {
  let wanted = wanted_sizes();
  let missing: Vec<u32> = wanted.iter().copied().filter(|size| !app.icon_sizes.contains(size)).collect();
  if missing.is_empty() {
    return;
  }
  let Some((_, path)) = app_program(window) else { return };
  // Counted as there already (and the old sizes as gone), so it isn't taken again before the page
  // sends the list back
  if let Some(config) = lock(&CONFIG).as_mut() {
    if let Some(saved) = config.apps.iter_mut().find(|saved| saved.id == app.id) {
      saved.icon_sizes = wanted.clone();
    }
  }
  if let Some(handle) = APP.get() {
    let _ = handle.emit("window-layout-icons", MoreIcons { id: app.id.clone(), icons: icons(&path, &missing), wanted });
  }
}

// Saved apps whose windows are open now (they won't show again soon): their missing icons
fn fill_open_icons() {
  for window in shown_windows() {
    // The list read again each time: an app with two windows gets its icons once
    if let Some(app) = app_of(window, &apps()) {
      fill_icons(window, &app);
    }
  }
}

// A program's icon at each size, else Windows' plain app icon
pub fn icons(path: &[u16], sizes: &[u32]) -> Vec<Icon> {
  use base64::{engine::general_purpose::STANDARD, Engine};
  let mut file = path.to_vec();
  file.push(0);
  sizes
    .iter()
    .filter_map(|&size| {
      let pixels = icon_pixels(&file, 0, size).or_else(|| default_icon(size))?;
      Some(Icon { size, pixels: STANDARD.encode(pixels) })
    })
    .collect()
}

// Windows' plain app icon (a program without its own)
fn default_icon(size: u32) -> Option<Vec<u8>> {
  let mut stock: SHSTOCKICONINFO = unsafe { std::mem::zeroed() };
  stock.cbSize = size_of::<SHSTOCKICONINFO>() as u32;
  // stock has its size set, as Windows asks; it gets the file and number of the icon
  if unsafe { SHGetStockIconInfo(SIID_APPLICATION, SHGSI_ICONLOCATION, &mut stock) } != 0 {
    return None;
  }
  let path = stock.szPath; // a copy: the struct is packed on 32-bit
  if !path.contains(&0) {
    return None;
  }
  icon_pixels(&path, stock.iIcon, size)
}

// One icon of a file (file: ends with a zero; index: its number, or minus its id) at size × size
// pixels: Windows picks the closest one it has and resizes it with its own care
fn icon_pixels(file: &[u16], index: i32, size: u32) -> Option<Vec<u8>> {
  let mut icon: HICON = null_mut();
  // The low word asks for one icon of that size (no small one)
  if unsafe { SHDefExtractIconW(file.as_ptr(), index, 0, &mut icon, null_mut(), size & 0xFFFF) } != 0 || icon.is_null() {
    return None;
  }
  let pixels = icon_rgba(icon, size);
  unsafe { DestroyIcon(icon) };
  pixels
}

// An icon's pixels, red green blue alpha
fn icon_rgba(icon: HICON, size: u32) -> Option<Vec<u8>> {
  let mut info: ICONINFO = unsafe { std::mem::zeroed() };
  if unsafe { GetIconInfo(icon, &mut info) } == 0 {
    return None;
  }
  // GetIconInfo gave copies of its two pictures: deleted at the end. No color picture: a black
  // and white icon from long ago (Windows' plain one instead).
  let mut pixels = if info.hbmColor.is_null() { None } else { bitmap_pixels(info.hbmColor, size) };
  if let Some(bgra) = pixels.as_mut() {
    // An old icon without see-through levels: its mask says which pixels are see-through (white)
    if bgra.chunks(4).all(|pixel| pixel[3] == 0) {
      match bitmap_pixels(info.hbmMask, size) {
        Some(mask) => bgra.chunks_mut(4).zip(mask.chunks(4)).for_each(|(pixel, mask)| pixel[3] = if mask[0] == 0 { 255 } else { 0 }),
        None => pixels = None,
      }
    }
  }
  if let Some(bgra) = pixels.as_mut() {
    bgra.chunks_mut(4).for_each(|pixel| pixel.swap(0, 2));
  }
  unsafe {
    if !info.hbmColor.is_null() {
      DeleteObject(info.hbmColor);
    }
    if !info.hbmMask.is_null() {
      DeleteObject(info.hbmMask);
    }
  }
  pixels
}

// A picture's pixels (blue green red alpha, top row first), if it's size × size
fn bitmap_pixels(bitmap: HBITMAP, size: u32) -> Option<Vec<u8>> {
  let mut about: BITMAP = unsafe { std::mem::zeroed() };
  // about is as big as Windows writes for a picture
  if unsafe { GetObjectW(bitmap, size_of::<BITMAP>() as i32, &mut about as *mut BITMAP as *mut _) } == 0 {
    return None;
  }
  if about.bmWidth != size as i32 || about.bmHeight != size as i32 {
    return None;
  }
  let mut header: BITMAPINFO = unsafe { std::mem::zeroed() };
  header.bmiHeader = BITMAPINFOHEADER {
    biSize: size_of::<BITMAPINFOHEADER>() as u32,
    biWidth: size as i32,
    biHeight: -(size as i32), // top row first
    biPlanes: 1,
    biBitCount: 32,
    biCompression: BI_RGB,
    ..unsafe { std::mem::zeroed() }
  };
  let mut pixels = vec![0u8; (size * size * 4) as usize];
  unsafe {
    let screen = GetDC(null_mut());
    // pixels has room for size rows of size 32-bit pixels, as header asks
    let rows = GetDIBits(screen, bitmap, 0, size, pixels.as_mut_ptr() as *mut _, &mut header, DIB_RGB_COLORS);
    ReleaseDC(null_mut(), screen);
    (rows == size as i32).then_some(pixels)
  }
}

// ---------- Names ----------

pub const STORE_APP_CLASS: &str = "Windows.UI.Core.CoreWindow"; // a Windows Store app inside its frame; without a frame: Start, search, notifications
const STORE_FRAME_CLASS: &str = "ApplicationFrameWindow";

// The program of the app a window belongs to. File Explorer: only its own windows, not the others of
// explorer.exe (a copy's progress, ones it keeps hidden). A Windows Store app (Calculator…): the
// program that has the window only draws its frame, the app is inside.
pub fn app_program(window: HWND) -> Option<(String, Vec<u16>)> {
  let (exe, path) = program(window)?;
  if exe.eq_ignore_ascii_case("explorer.exe") && class_name(window) != "CabinetWClass" {
    return None;
  }
  if exe.eq_ignore_ascii_case("ApplicationFrameHost.exe") {
    return program(unsafe { FindWindowExW(window, null_mut(), wide(STORE_APP_CLASS).as_ptr(), null()) });
  }
  Some((exe, path))
}

// The program's file name ("Discord.exe") and full path (wide, no ending zero)
pub fn program(window: HWND) -> Option<(String, Vec<u16>)> {
  let mut id = 0u32;
  unsafe { GetWindowThreadProcessId(window, &mut id) };
  program_of(id)
}

// The same, from a process's number
pub fn program_of(id: u32) -> Option<(String, Vec<u16>)> {
  // A handle that may only ask for the program's name, closed below
  let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
  if process.is_null() {
    return None;
  }
  let mut path = [0u16; 1024];
  let mut size = path.len() as u32;
  // path has room for size characters
  let named = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut size) } != 0;
  unsafe { CloseHandle(process) };
  if !named {
    return None;
  }
  let path = path.get(..size as usize)?.to_vec();
  let full = String::from_utf16_lossy(&path);
  let exe = full.rsplit(['\\', '/']).next().unwrap_or(&full).to_string();
  Some((exe, path))
}

// The program's own name from its file ("Brave Browser")
pub fn program_name(path: &[u16]) -> Option<String> {
  let mut file = path.to_vec();
  file.push(0);
  let size = unsafe { GetFileVersionInfoSizeW(file.as_ptr(), null_mut()) };
  if size == 0 {
    return None;
  }
  let mut data = vec![0u8; size as usize];
  // data has room for size bytes
  if unsafe { GetFileVersionInfoW(file.as_ptr(), 0, size, data.as_mut_ptr() as *mut _) } == 0 {
    return None;
  }
  let mut found: *mut core::ffi::c_void = null_mut();
  let mut length = 0u32;
  // Its first language and code page, then that language's description
  if unsafe { VerQueryValueW(data.as_ptr() as *const _, wide("\\VarFileInfo\\Translation").as_ptr(), &mut found, &mut length) } == 0 || length < 4 || found.is_null() {
    return None;
  }
  // found points at least 4 bytes inside data: two u16
  let (language, page) = unsafe { (*(found as *const u16), *(found as *const u16).add(1)) };
  let key = format!("\\StringFileInfo\\{language:04x}{page:04x}\\FileDescription");
  if unsafe { VerQueryValueW(data.as_ptr() as *const _, wide(&key).as_ptr(), &mut found, &mut length) } == 0 || length == 0 || found.is_null() {
    return None;
  }
  // found points at length u16 characters inside data (the ending zero included)
  let text = unsafe { std::slice::from_raw_parts(found as *const u16, length as usize) };
  let end = text.iter().position(|&c| c == 0).unwrap_or(text.len());
  let name = String::from_utf16_lossy(&text[..end]).trim().to_string();
  (!name.is_empty()).then_some(name)
}

pub fn title(window: HWND) -> String {
  let length = unsafe { GetWindowTextLengthW(window) };
  if length <= 0 {
    return String::new();
  }
  let mut text = vec![0u16; length as usize + 1];
  // text has room for length characters and the ending zero
  let got = unsafe { GetWindowTextW(window, text.as_mut_ptr(), text.len() as i32) };
  String::from_utf16_lossy(text.get(..got.max(0) as usize).unwrap_or(&[]))
}

pub fn class_name(window: HWND) -> String {
  let mut text = [0u16; 128];
  // text has room for its length
  let got = unsafe { GetClassNameW(window, text.as_mut_ptr(), text.len() as i32) };
  String::from_utf16_lossy(text.get(..got.max(0) as usize).unwrap_or(&[]))
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(Some(0)).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  const FREE: RECT = RECT { left: 3840, top: 0, right: 6400, bottom: 1392 };

  #[test]
  fn knows_a_window_already_in_the_corner() {
    let now = RECT { left: 0, top: 0, right: 900, bottom: 700 };
    let none = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    let border = RECT { left: 2, top: 2, right: 2, bottom: 2 };
    let all = [Corner::BottomLeft, Corner::BottomRight, Corner::TopLeft, Corner::TopRight];
    for corner in all {
      for b in [&none, &border] {
        let spot = corner_spot(corner, &now, &FREE, b);
        for other in all {
          assert_eq!(in_corner(other, &spot, &FREE), other == corner, "{corner:?} seen as {other:?}");
        }
      }
    }
    assert!(!in_corner(Corner::BottomLeft, &RECT { left: 3900, top: 600, right: 4800, bottom: 1392 }, &FREE));
  }

  #[test]
  fn a_window_bigger_than_the_screen_is_shrunk() {
    let spot = corner_spot(Corner::TopRight, &RECT { left: 0, top: 0, right: 3000, bottom: 2000 }, &FREE, &RECT { left: 0, top: 0, right: 0, bottom: 0 });
    assert_eq!((spot.left, spot.top, spot.right, spot.bottom), (FREE.left, FREE.top, FREE.right, FREE.bottom));
  }
}
