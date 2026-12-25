// The Black screen module (Settings → Black screen, blackScreen.ts): Ctrl+Alt+Shift+B (unless changed)
// anywhere in Windows covers the picked screens with black, pressed again it takes the black away.
// Each screen gets two black windows side by side (left half, right half): Windows never sees one
// app full screen there, so it doesn't turn on Do not disturb. They stay on top (raised again at
// every switch to another window, so over the taskbar too), aren't in alt-tab or the taskbar and
// never take the focus (a game full screen on the other screen keeps it). Darkness: the windows'
// see-through level. Click-through: the clicks go to the windows under them, which also means
// they never hear the mouse. Instead, the mouse's place is checked a few times a second: while it
// moves over the black, the black lightens to the darkness "while the mouse moves", and darkens
// again after a moment without moving (no fade with Animations off).
// The pointer hides after a moment without moving over the black, like in the video player. With
// click-through, the black catches the mouse while the pointer is hidden (only the window under
// the pointer decides how it looks); the first move or click lets it through again (that click is lost).
// SyncR's own pop-ups (reminders and mail, phone notifications) stay above the black: raised again
// right after it each time.
// Its own thread, with a hidden window told of each press (hotkeys.rs): it runs, and the shortcut
// is held, only while the module is on.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use std::cell::{Cell, RefCell};
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, GetStockObject, BLACK_BRUSH, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::SystemInformation::GetTickCount64;
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetAncestor, GetCursorPos, GetMessageW, GetWindowLongPtrW, KillTimer, LoadCursorW,
  PostMessageW, PostQuitMessage, RegisterClassExW, SetCursor, SetCursorPos, SetLayeredWindowAttributes, SetTimer, SetWindowLongPtrW, SetWindowPos,
  ShowWindow, TranslateMessage, WindowFromPoint, EVENT_SYSTEM_FOREGROUND, GA_ROOT, GWL_EXSTYLE, HWND_TOPMOST, IDC_ARROW, LWA_ALPHA,
  MA_NOACTIVATE, MSG, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE,
  WINEVENT_OUTOFCONTEXT, WM_APP, WM_CLOSE, WM_DESTROY, WM_DISPLAYCHANGE, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MOUSEACTIVATE,
  WM_MOUSEHWHEEL, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_SETCURSOR, WM_TIMER, WNDCLASSEXW, WNDPROC, WS_EX_LAYERED, WS_EX_NOACTIVATE,
  WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const WM_REFRESH: u32 = WM_APP + 1; // new settings
const WM_PRESSED: u32 = WM_APP + 2; // the shortcut
const POINTER_TIMER: usize = 1;
const POINTER_HIDES_AFTER: u32 = 1500; // ms, the video player's (controls.js, QUIET_AFTER)
const MOUSE_TIMER: usize = 2; // click-through: where the mouse is
const MOUSE_EVERY: u32 = 40; // ms
const FADE_TIMER: usize = 3;
const FADE_STEP: u32 = 15; // ms
const LIGHTEN_TIME: u64 = 200; // ms, from one darkness to the other
const DARKEN_TIME: u64 = 400;
const CONTROLLER_CLASS: &str = "SyncRBlackScreenControl";
const BLACK_CLASS: &str = "SyncRBlackScreen";
// The windows that show above the black: the pop-ups (popupWindow.ts, POPUP_LABEL and
// PHONE_POPUP_LABEL) and the quick card's box
const POPUPS: [&str; 3] = ["reminder-popup", "phone-popup", crate::quick_card::QUICK_CARD];

// The settings from the page (blackScreen.ts)
#[derive(serde::Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  screens: Vec<String>, // the monitors' device paths (screens.rs)
  darkness: u32,        // percent: 100 = pure black
  click_through: bool,
  moving_darkness: u32, // percent, with click-through while the mouse moves over the black
  darken_after: u32,    // ms without moving before it's dark again
  animations: bool,     // Settings → Animations: off, the darkness switches at once
}

// Shared with the page's calls: the settings, the thread's hidden window (0: none yet), and the
// number of the latest start or stop (a thread that comes up after a newer start or stop closes itself)
struct Shared {
  config: Option<Config>,
  controller: isize,
  starts: u64,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared { config: None, controller: 0, starts: 0 });
// To find the pop-up windows
static APP: Mutex<Option<tauri::AppHandle>> = Mutex::new(None);
// The black windows' places while the black is on, for the widgets' "Hide during full screen"
// (widget_place::full_screen_on): the full-screen check can't see them (two halves, tool windows)
static COVERED: Mutex<Vec<RECT>> = Mutex::new(Vec::new());

// The black is on over this monitor (its whole area, screen pixels)
pub fn covers(monitor: &RECT) -> bool {
  lock(&COVERED).iter().any(|r| r.left >= monitor.left && r.right <= monitor.right && r.top == monitor.top && r.bottom == monitor.bottom)
}

// Set before the black shows (and after it's gone), then the widgets check at once instead of at
// their next second: no flash of a widget over the black
fn set_covered(places: &[RECT]) {
  {
    let mut covered = lock(&COVERED);
    if covered.len() == places.len() && covered.iter().zip(places).all(|(a, b)| same_rect(a, b)) {
      return;
    }
    *covered = places.to_vec();
  }
  crate::hardware::widget::recheck();
  crate::spotify::recheck_full_screen();
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
pub fn black_screen_config(app: tauri::AppHandle, config: Config) {
  crate::hotkeys::set_on(&app, &[crate::hotkeys::Shortcut::BlackScreen], config.on);
  *lock(&APP) = Some(app);
  let mut shared = lock(&SHARED);
  let was_on = shared.config.as_ref().is_some_and(|c| c.on);
  if !config.on {
    shared.config = None;
    if was_on {
      shared.starts += 1;
      let controller = std::mem::take(&mut shared.controller);
      if controller != 0 {
        unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
      }
    }
    return;
  }
  shared.config = Some(config);
  if was_on {
    if shared.controller != 0 {
      unsafe { PostMessageW(shared.controller as HWND, WM_REFRESH, 0, 0) };
    }
    return;
  }
  shared.starts += 1;
  let start = shared.starts;
  std::thread::spawn(move || run(start));
}

/// The shortcut (hotkeys.rs)
pub fn pressed() {
  let controller = lock(&SHARED).controller;
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_PRESSED, 0, 0) };
  }
}

fn config() -> Option<Config> {
  lock(&SHARED).config.clone()
}

// This thread's own state (only the black screen thread touches it)
struct Local {
  controller: HWND,
  wanted: bool, // turned on by hand: still so while its screens are gone (monitors asleep), the black comes back with them
  blacks: Vec<(HWND, RECT)>, // empty: the black is off
  hook: HWINEVENTHOOK,       // hears the switches to another window while the black is on
  lit: bool,                 // click-through: lightened, the mouse moves over the black
  last_move: u64,            // when it last moved over the black (ms since Windows started)
  alpha: u8,                 // the black's see-through level now
  fade: Option<Fade>,
}

#[derive(Clone, Copy)]
struct Fade {
  from: u8,
  to: u8,
  start: u64,
  length: u64,
}

thread_local! {
  static LOCAL: RefCell<Local> = const {
    RefCell::new(Local { controller: null_mut(), wanted: false, blacks: Vec::new(), hook: null_mut(), lit: false, last_move: 0, alpha: 255, fade: None })
  };
  // Click-through: where the mouse was at the last check
  static MOUSE_POINT: Cell<(i32, i32)> = const { Cell::new((i32::MIN, i32::MIN)) };
  // Apart from LOCAL: Windows asks for the pointer while LOCAL may be busy (windows being made)
  static POINTER_HIDDEN: Cell<bool> = const { Cell::new(false) };
  static LAST_POINT: Cell<(i32, i32)> = const { Cell::new((i32::MIN, i32::MIN)) };
}

fn run(start: u64) {
  unsafe {
    // The screens' real pixels, whatever their scale
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    let instance = GetModuleHandleW(null());
    let controller_class = wide(CONTROLLER_CLASS);
    let black_class = wide(BLACK_CLASS);
    register(instance, &controller_class, Some(controller_proc));
    register(instance, &black_class, Some(black_proc));
    // Hidden and never shown: told of the shortcut, the new settings and screen changes
    let controller = CreateWindowExW(WS_EX_TOOLWINDOW, controller_class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
    if controller.is_null() {
      return;
    }
    {
      let mut shared = lock(&SHARED);
      if shared.starts != start {
        drop(shared);
        DestroyWindow(controller);
        return;
      }
      shared.controller = controller as isize;
    }
    LOCAL.with_borrow_mut(|local| local.controller = controller);
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_PRESSED => {
      if is_on() {
        turn_off();
      } else {
        show();
        let on = is_on();
        LOCAL.with_borrow_mut(|local| local.wanted = on);
      }
      0
    }
    // New settings, or the screens changed (one more, one less, another size): placed again. No
    // screen picked any more: off.
    WM_REFRESH | WM_DISPLAYCHANGE => {
      if LOCAL.with_borrow(|local| local.wanted) {
        if config().is_some_and(|c| c.screens.is_empty()) {
          turn_off();
        } else {
          show();
        }
      }
      0
    }
    WM_TIMER if wparam == POINTER_TIMER => {
      unsafe { KillTimer(window, POINTER_TIMER) };
      hide_pointer();
      0
    }
    WM_TIMER if wparam == MOUSE_TIMER => {
      check_mouse();
      0
    }
    WM_TIMER if wparam == FADE_TIMER => {
      fade_step();
      0
    }
    WM_CLOSE => {
      turn_off();
      unsafe { DestroyWindow(window) };
      0
    }
    WM_DESTROY => {
      unsafe { PostQuitMessage(0) };
      0
    }
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

unsafe extern "system" fn black_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_SETCURSOR => {
      unsafe { SetCursor(if POINTER_HIDDEN.get() { null_mut() } else { LoadCursorW(null_mut(), IDC_ARROW) }) };
      1
    }
    // Windows also sends a move when windows change under a still pointer: only a real move shows it
    WM_MOUSEMOVE => {
      let mut point = POINT { x: 0, y: 0 };
      if unsafe { GetCursorPos(&mut point) } != 0 && LAST_POINT.replace((point.x, point.y)) != (point.x, point.y) {
        wake_pointer();
      }
      0
    }
    WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
      wake_pointer();
      0
    }
    WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

// Hides the pointer if it rests on the black. Only there: elsewhere it's another app's pointer,
// which would stay hidden until it moves.
fn hide_pointer() {
  let click_through = config().is_some_and(|c| c.click_through);
  if !click_through {
    POINTER_HIDDEN.set(true);
    if pointer_on_black() {
      unsafe { SetCursor(null_mut()) };
    }
    return;
  }
  // Click-through: the black catches the mouse first (the pointer belongs to the window under it).
  // The pointer's place now counts as "not moved", and hidden is set before: Windows checks the
  // pointer again when the windows change under it.
  let mut point = POINT { x: 0, y: 0 };
  if unsafe { GetCursorPos(&mut point) } == 0 {
    return;
  }
  LAST_POINT.set((point.x, point.y));
  POINTER_HIDDEN.set(true);
  let_mouse_through(false);
  if pointer_on_black() {
    unsafe {
      SetCursor(null_mut());
      // Makes Windows ask the black for the pointer now, not at the next move
      SetCursorPos(point.x, point.y);
    }
  } else {
    // A pop-up above the black, or another screen: nothing to hide
    POINTER_HIDDEN.set(false);
    let_mouse_through(true);
  }
}

// Shows the pointer and hides it again after a moment without moving
fn wake_pointer() {
  if POINTER_HIDDEN.replace(false) {
    unsafe { SetCursor(LoadCursorW(null_mut(), IDC_ARROW)) };
    if config().is_some_and(|c| c.click_through) {
      let_mouse_through(true);
    }
  }
  let controller = LOCAL.with_borrow(|local| local.controller);
  unsafe { SetTimer(controller, POINTER_TIMER, POINTER_HIDES_AFTER, None) };
}

// Click-through: the black lets the mouse through (normal) or catches it (pointer hidden).
// No borrow held while Windows works: it may call black_proc.
fn let_mouse_through(through: bool) {
  let blacks: Vec<HWND> = LOCAL.with_borrow(|local| local.blacks.iter().map(|(black, _)| *black).collect());
  for black in blacks {
    unsafe {
      let style = GetWindowLongPtrW(black, GWL_EXSTYLE);
      let transparent = WS_EX_TRANSPARENT as isize;
      SetWindowLongPtrW(black, GWL_EXSTYLE, if through { style | transparent } else { style & !transparent });
      SetWindowPos(black, null_mut(), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
    }
  }
}

fn pointer_on_black() -> bool {
  let mut point = POINT { x: 0, y: 0 };
  if unsafe { GetCursorPos(&mut point) } == 0 {
    return false;
  }
  let under = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
  LOCAL.with_borrow(|local| local.blacks.iter().any(|(black, _)| *black == under))
}

fn is_on() -> bool {
  LOCAL.with_borrow(|local| !local.blacks.is_empty())
}

// Covers the picked screens, or follows new settings while the black is on. Windows already in
// the right place stay (no flash while the darkness slider moves); they're made again otherwise.
fn show() {
  let Some(config) = config() else { return };
  let places = halves(&config.screens);
  let (dark, moving) = alphas(&config);
  let style = WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST | if config.click_through { WS_EX_TRANSPARENT } else { 0 };
  let same = LOCAL.with_borrow(|local| local.blacks.len() == places.len() && local.blacks.iter().zip(&places).all(|((_, a), b)| same_rect(a, b)));
  if same {
    // New settings: a fade stops where it would end
    let lit = config.click_through && LOCAL.with_borrow(|local| local.lit);
    let alpha = if lit { moving } else { dark };
    LOCAL.with_borrow_mut(|local| {
      local.lit = lit;
      local.alpha = alpha;
      local.fade = None;
    });
    LOCAL.with_borrow(|local| {
      unsafe { KillTimer(local.controller, FADE_TIMER) };
      for (black, _) in &local.blacks {
        unsafe {
          SetWindowLongPtrW(*black, GWL_EXSTYLE, style as isize);
          SetLayeredWindowAttributes(*black, 0, alpha, LWA_ALPHA);
          SetWindowPos(*black, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        }
      }
    });
    raise_popups();
    watch_mouse(config.click_through);
    return;
  }
  set_covered(&places);
  hide();
  if places.is_empty() {
    return;
  }
  let class = wide(BLACK_CLASS);
  let instance = unsafe { GetModuleHandleW(null()) };
  let mut blacks = Vec::new();
  for place in places {
    let black = unsafe {
      CreateWindowExW(
        style,
        class.as_ptr(),
        null(),
        WS_POPUP,
        place.left,
        place.top,
        place.right - place.left,
        place.bottom - place.top,
        null_mut(),
        null_mut(),
        instance,
        null(),
      )
    };
    if black.is_null() {
      continue;
    }
    unsafe {
      SetLayeredWindowAttributes(black, 0, dark, LWA_ALPHA);
      ShowWindow(black, SW_SHOWNOACTIVATE);
    }
    blacks.push((black, place));
  }
  // Some windows couldn't be made: only those count
  set_covered(&blacks.iter().map(|(_, place)| *place).collect::<Vec<_>>());
  if blacks.is_empty() {
    return;
  }
  let hook = unsafe { SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, null_mut(), Some(window_switched), 0, 0, WINEVENT_OUTOFCONTEXT) };
  LOCAL.with_borrow_mut(|local| {
    local.blacks = blacks;
    local.hook = hook;
    local.alpha = dark;
  });
  raise_popups();
  watch_mouse(config.click_through);
  LAST_POINT.set((i32::MIN, i32::MIN));
  wake_pointer();
}

// The black's windows gone (see turn_off: show calls this too, before making them again)
fn hide() {
  let (blacks, hook, controller) = LOCAL.with_borrow_mut(|local| (std::mem::take(&mut local.blacks), std::mem::replace(&mut local.hook, null_mut()), local.controller));
  unsafe {
    if !hook.is_null() {
      UnhookWinEvent(hook);
    }
    KillTimer(controller, POINTER_TIMER);
    KillTimer(controller, MOUSE_TIMER);
    KillTimer(controller, FADE_TIMER);
    for (black, _) in blacks {
      DestroyWindow(black);
    }
  }
  POINTER_HIDDEN.set(false);
  LOCAL.with_borrow_mut(|local| {
    local.lit = false;
    local.fade = None;
  });
}

// The black taken away: the widgets come back once it's gone
fn turn_off() {
  LOCAL.with_borrow_mut(|local| local.wanted = false);
  hide();
  set_covered(&[]);
}

// The see-through levels: normal, and while the mouse moves (never darker than normal)
fn alphas(config: &Config) -> (u8, u8) {
  let alpha = |percent: u32| (percent.min(100) * 255 / 100) as u8;
  let dark = alpha(config.darkness);
  (dark, alpha(config.moving_darkness).min(dark))
}

// Click-through: checks where the mouse is a few times a second, or stops. Starts from where it is
// now, so a pointer resting on the black when it comes doesn't lighten it.
fn watch_mouse(on: bool) {
  let controller = LOCAL.with_borrow(|local| local.controller);
  if !on {
    unsafe { KillTimer(controller, MOUSE_TIMER) };
    return;
  }
  let mut point = POINT { x: 0, y: 0 };
  if unsafe { GetCursorPos(&mut point) } != 0 {
    MOUSE_POINT.set((point.x, point.y));
  }
  unsafe { SetTimer(controller, MOUSE_TIMER, MOUSE_EVERY, None) };
}

// Moved over the black: lightens. Still (or elsewhere) for a moment: darkens again.
fn check_mouse() {
  let Some(config) = config() else { return };
  let mut point = POINT { x: 0, y: 0 };
  if unsafe { GetCursorPos(&mut point) } == 0 {
    return;
  }
  let now = unsafe { GetTickCount64() };
  let moved = MOUSE_POINT.replace((point.x, point.y)) != (point.x, point.y);
  let (over, lit, last_move) = LOCAL.with_borrow(|local| {
    let inside = |r: &RECT| point.x >= r.left && point.x < r.right && point.y >= r.top && point.y < r.bottom;
    (local.blacks.iter().any(|(_, place)| inside(place)), local.lit, local.last_move)
  });
  if moved && over {
    LOCAL.with_borrow_mut(|local| local.last_move = now);
    // The black doesn't hear the mouse here: the pointer hides a moment after this move
    wake_pointer();
    if !lit {
      light(true, &config, now);
    }
  } else if lit && now.saturating_sub(last_move) >= u64::from(config.darken_after.min(60_000)) {
    light(false, &config, now);
  }
}

// Fades to lightened or back to normal; a fade halfway turns back from where it is
fn light(lit: bool, config: &Config, now: u64) {
  let (dark, moving) = alphas(config);
  let to = if lit { moving } else { dark };
  let (controller, from) = LOCAL.with_borrow_mut(|local| {
    local.lit = lit;
    local.fade = None;
    (local.controller, local.alpha)
  });
  unsafe { KillTimer(controller, FADE_TIMER) };
  if !config.animations || from == to {
    set_alpha(to);
    return;
  }
  let full = if lit { LIGHTEN_TIME } else { DARKEN_TIME };
  let length = full * u64::from(from.abs_diff(to)) / u64::from(dark.abs_diff(moving).max(1));
  LOCAL.with_borrow_mut(|local| local.fade = Some(Fade { from, to, start: now, length }));
  unsafe { SetTimer(controller, FADE_TIMER, FADE_STEP, None) };
}

fn fade_step() {
  let (controller, fade) = LOCAL.with_borrow(|local| (local.controller, local.fade));
  let Some(fade) = fade else {
    unsafe { KillTimer(controller, FADE_TIMER) };
    return;
  };
  let gone = unsafe { GetTickCount64() }.saturating_sub(fade.start);
  if gone >= fade.length {
    LOCAL.with_borrow_mut(|local| local.fade = None);
    unsafe { KillTimer(controller, FADE_TIMER) };
    set_alpha(fade.to);
    return;
  }
  let (from, to) = (i64::from(fade.from), i64::from(fade.to));
  set_alpha((from + (to - from) * gone as i64 / fade.length as i64) as u8);
}

// No borrow held while Windows works: it may call black_proc, which reads LOCAL
fn set_alpha(alpha: u8) {
  let blacks: Vec<HWND> = LOCAL.with_borrow_mut(|local| {
    local.alpha = alpha;
    local.blacks.iter().map(|(black, _)| *black).collect()
  });
  for black in blacks {
    unsafe { SetLayeredWindowAttributes(black, 0, alpha, LWA_ALPHA) };
  }
}

// Another window came to the front (the taskbar too): the black goes back on top
unsafe extern "system" fn window_switched(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) {
  LOCAL.with_borrow(|local| {
    for (black, _) in &local.blacks {
      unsafe { SetWindowPos(*black, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER) };
    }
  });
  raise_popups();
}

// SyncR's pop-ups that are open go above the black, without taking the focus. A pop-up opened
// while the black is on is above it already (a new window always on top comes on top).
fn raise_popups() {
  use tauri::Manager;
  let Some(app) = lock(&APP).clone() else { return };
  for label in POPUPS {
    let Some(popup) = app.get_webview_window(label) else { continue };
    if let Ok(hwnd) = popup.hwnd() {
      unsafe { SetWindowPos(hwnd.0 as HWND, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER) };
    }
  }
}

// The two halves of each picked screen that's plugged in, in screen pixels
fn halves(paths: &[String]) -> Vec<RECT> {
  let devices: Vec<String> = crate::screens::screen_names().into_iter().filter(|screen| paths.contains(&screen.path)).map(|screen| screen.device).collect();
  let mut monitors: Vec<(String, RECT)> = Vec::new();
  unsafe { EnumDisplayMonitors(null_mut(), null(), Some(add_monitor), &mut monitors as *mut _ as LPARAM) };
  let mut places = Vec::new();
  for (_, rect) in monitors.iter().filter(|(device, _)| devices.contains(device)) {
    let middle = rect.left + (rect.right - rect.left) / 2;
    places.push(RECT { right: middle, ..*rect });
    places.push(RECT { left: middle, ..*rect });
  }
  places
}

unsafe extern "system" fn add_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> windows_sys::core::BOOL {
  let mut info: MONITORINFOEXW = unsafe { std::mem::zeroed() };
  info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
  if unsafe { GetMonitorInfoW(monitor, &mut info as *mut _ as *mut MONITORINFO) } != 0 {
    let monitors = unsafe { &mut *(list as *mut Vec<(String, RECT)>) };
    let end = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
    monitors.push((String::from_utf16_lossy(&info.szDevice[..end]), info.monitorInfo.rcMonitor));
  }
  1
}

fn same_rect(a: &RECT, b: &RECT) -> bool {
  (a.left, a.top, a.right, a.bottom) == (b.left, b.top, b.right, b.bottom)
}

// Black inside, no pointer of its own (WM_SETCURSOR picks it). Fails harmlessly when an earlier
// start already registered it.
unsafe fn register(instance: windows_sys::Win32::Foundation::HMODULE, class: &[u16], procedure: WNDPROC) {
  let info = WNDCLASSEXW {
    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
    style: 0,
    lpfnWndProc: procedure,
    cbClsExtra: 0,
    cbWndExtra: 0,
    hInstance: instance,
    hIcon: null_mut(),
    hCursor: null_mut(),
    hbrBackground: unsafe { GetStockObject(BLACK_BRUSH) },
    lpszMenuName: null(),
    lpszClassName: class.as_ptr(),
    hIconSm: null_mut(),
  };
  unsafe { RegisterClassExW(&info) };
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}
