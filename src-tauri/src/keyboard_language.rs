// The keyboard language badge (Settings → Keyboard language, PC; mockup
// .claude/mockups/keyboard-language.html, its three sizes): each time the keyboard language changes, a small
// "FR" / "EN" box shows in a corner of a screen for a moment, then fades away. A click on it switches
// to the next language. It never takes the keyboard focus, and stays while the mouse is over it.
// Its own thread checks the language of the window in front 10 times a second (Windows sends no
// signal to other apps when it changes). Nothing shows when SyncR starts, only on a change.
// Drawn with GDI like the taskbar strips (taskbar.rs), in SyncR's dark colors.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::mouse_battery::gdi::Canvas;
use crate::taskbar::{self, rounded_box};
use crate::widget_place::{main_monitor, margin, monitor_dpi, work_area};
use std::cell::{Cell, RefCell};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Globalization::LCIDToLocaleName;
use windows_sys::Win32::Graphics::Gdi::{
  EnumDisplayMonitors, GetMonitorInfoW, MonitorFromWindow, DT_LEFT, FW_SEMIBOLD, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
  MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Controls::WM_MOUSELEAVE;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, GetKeyboardLayoutList, TrackMouseEvent, HKL, TME_LEAVE, TRACKMOUSEEVENT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetMessageW,
  GetWindowThreadProcessId, GUITHREADINFO, IsWindow, KillTimer, PostMessageW, PostQuitMessage, SetTimer, SetWindowPos, TranslateMessage, HWND_TOPMOST,
  MA_NOACTIVATE, MSG, SWP_NOACTIVATE, SWP_SHOWWINDOW, WM_CLOSE, WM_DESTROY, WM_INPUTLANGCHANGEREQUEST, WM_LBUTTONUP, WM_MOUSEACTIVATE,
  WM_MOUSEMOVE, WM_TIMER, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

const WATCH_TIMER: usize = 1;
const FRAME_TIMER: usize = 2;
const WATCH_MS: u32 = 100;
const FRAME_MS: u32 = 16;
const CONTROLLER_CLASS: &str = "SyncRKeyboardLanguageControl";
const BADGE_CLASS: &str = "SyncRKeyboardLanguage";
const TEXT_FONTS: &[&str] = &["Segoe UI Variable Text", "Segoe UI"]; // Windows 11, Windows 10

// How long it shows: fades in, stays, fades out (the mockup's 0.1 s, 1.2 s, 0.4 s)
const FADE_IN: Duration = Duration::from_millis(100);
const HOLD: Duration = Duration::from_millis(1200);
const FADE_OUT: Duration = Duration::from_millis(400);

// Its sizes at 100% (Settings → Keyboard language → Size: the mockup's three)
struct Size {
  height: i32,
  min_width: i32,
  pad: i32,
  radius: f32,
  text_px: i32,
}

fn size_named(name: &str) -> Size {
  match name {
    "medium" => Size { height: 28, min_width: 40, pad: 8, radius: 8.0, text_px: 13 },
    "large" => Size { height: 36, min_width: 52, pad: 10, radius: 8.0, text_px: 16 },
    _ => Size { height: 22, min_width: 32, pad: 6, radius: 6.0, text_px: 11 },
  }
}

// In SyncR's colors (index.css: --bg-overlay, --border-strong, --text), sent by the page so they
// follow Appearance → Background (gray, Black, OLED). These: the gray ones, when none came.
#[derive(serde::Deserialize, Clone, PartialEq)]
pub struct Colors {
  background: [u8; 3],
  border: [u8; 3],
  text: [u8; 3],
}

const GRAY: Colors = Colors { background: [0x20, 0x20, 0x20], border: [0x3a, 0x3a, 0x3a], text: [0xe4, 0xe4, 0xe4] };

// Settings → Keyboard language. screen: the chosen monitor's device path (screens.rs: stays the
// same when Windows renumbers the screens), None = the main one; corner: "bottom-right"…; follow: on the screen of the window you type in.
#[derive(serde::Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  screen: Option<String>,
  corner: String,
  follow: bool,
  #[serde(default)]
  size: String, // "small" (also when missing), "medium", "large"
  #[serde(default)]
  colors: Option<Colors>,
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
    *now = config.on.then_some(config);
    was_on
  };
  let on = lock(&CONFIG).is_some();
  if on && !was_on {
    let start = STARTS.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || run(start));
  } else if !on && was_on {
    STARTS.fetch_add(1, Ordering::SeqCst);
    let controller = std::mem::take(&mut *lock(&CONTROLLER));
    if controller != 0 {
      unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
    }
  }
}

// The thread's own state (only its windows' messages touch it)
struct Local {
  controller: HWND,
  badge: HWND,
  last: Option<isize>, // the language seen last (None: not read yet)
  shown_at: Option<Instant>, // when the badge appeared (None: not shown)
}

thread_local! {
  static LOCAL: RefCell<Local> = const { RefCell::new(Local { controller: null_mut(), badge: null_mut(), last: None, shown_at: None }) };
  static HOVER: Cell<bool> = const { Cell::new(false) };
  // Where the mouse was when the badge appeared: Windows says the mouse "moved" onto a window that
  // appears under it, which mustn't keep it up (a mouse resting in that corner would hold it forever)
  static MOUSE_AT_SHOW: Cell<(i32, i32)> = const { Cell::new((i32::MIN, i32::MIN)) };
}

fn run(start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let controller_class = wide(CONTROLLER_CLASS);
    taskbar::register(instance, &controller_class, Some(controller_proc));
    taskbar::register(instance, &wide(BADGE_CLASS), Some(badge_proc));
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
    LOCAL.with(|local| {
      if let Ok(mut local) = local.try_borrow_mut() {
        local.controller = controller;
      }
    });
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
      watch();
      0
    }
    WM_TIMER if wparam == FRAME_TIMER => {
      frame();
      0
    }
    WM_CLOSE => {
      LOCAL.with(|local| {
        if let Ok(mut local) = local.try_borrow_mut() {
          hide(&mut local);
        }
      });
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

unsafe extern "system" fn badge_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    // A click never takes the focus from the window you type in
    WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
    WM_MOUSEMOVE => {
      if !HOVER.get() && mouse() != MOUSE_AT_SHOW.get() {
        HOVER.set(true);
        let mut track = TRACKMOUSEEVENT { cbSize: size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: window, dwHoverTime: 0 };
        unsafe { TrackMouseEvent(&mut track) };
      }
      0
    }
    WM_MOUSELEAVE => {
      HOVER.set(false);
      0
    }
    WM_LBUTTONUP => {
      switch_to_next();
      0
    }
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

fn mouse() -> (i32, i32) {
  let mut point = POINT { x: 0, y: 0 };
  unsafe { GetCursorPos(&mut point) };
  (point.x, point.y)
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

// Every 100 ms: a new language shows the badge (not the first one read)
fn watch() {
  let Some(layout) = language_now() else { return };
  LOCAL.with(|local| {
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let before = local.last.replace(layout as isize);
    if before.is_some_and(|before| before != layout as isize) {
      show(&mut local, &short_name(layout));
    }
  });
}

// "FR", "EN"…: the language part of Windows' name for it ("fr-FR"), else its number
fn short_name(layout: HKL) -> String {
  let language = (layout as usize & 0xFFFF) as u32;
  let mut name = [0u16; 85];
  let length = unsafe { LCIDToLocaleName(language, name.as_mut_ptr(), name.len() as i32, 0) };
  if length > 1 {
    let name = String::from_utf16_lossy(&name[..length as usize - 1]);
    if let Some(part) = name.split('-').next().filter(|part| !part.is_empty()) {
      return part.to_uppercase();
    }
  }
  format!("{language:04X}")
}

// The click: the next language in Windows' list, for the part you type in (as Windows' own
// shortcut does). It changes, so the badge shows the new one.
fn switch_to_next() {
  unsafe {
    let Some(window) = typing_window() else { return };
    let count = GetKeyboardLayoutList(0, null_mut());
    if count < 2 {
      return;
    }
    let mut list: Vec<HKL> = vec![null_mut(); count as usize];
    let count = GetKeyboardLayoutList(count, list.as_mut_ptr()).clamp(0, list.len() as i32) as usize;
    list.truncate(count);
    let current = GetKeyboardLayout(GetWindowThreadProcessId(window, null_mut()));
    let next = list.iter().position(|&layout| layout == current).map_or(0, |index| (index + 1) % list.len());
    if let Some(&layout) = list.get(next) {
      PostMessageW(window, WM_INPUTLANGCHANGEREQUEST, 0, layout as LPARAM);
    }
  }
}

// The screen it goes on: the window you type in's, else the chosen one, else the main one
fn screen(config: &Config) -> HMONITOR {
  if config.follow {
    let window = unsafe { GetForegroundWindow() };
    if !window.is_null() {
      return unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTOPRIMARY) };
    }
  }
  let chosen = config.screen.as_ref().and_then(|path| crate::screens::screen_names().into_iter().find(|screen| &screen.path == path));
  chosen.and_then(|screen| monitor_named(&screen.device)).unwrap_or_else(main_monitor)
}

fn monitor_named(name: &str) -> Option<HMONITOR> {
  let mut found: (String, HMONITOR) = (name.to_string(), null_mut());
  unsafe { EnumDisplayMonitors(null_mut(), null(), Some(match_monitor), &mut found as *mut _ as LPARAM) };
  (!found.1.is_null()).then_some(found.1)
}

unsafe extern "system" fn match_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, found: LPARAM) -> windows_sys::core::BOOL {
  let found = unsafe { &mut *(found as *mut (String, HMONITOR)) };
  let mut info: MONITORINFOEXW = unsafe { std::mem::zeroed() };
  info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
  if unsafe { GetMonitorInfoW(monitor, &mut info as *mut _ as *mut MONITORINFO) } != 0 {
    let end = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
    if String::from_utf16_lossy(&info.szDevice[..end]) == found.0 {
      found.1 = monitor;
      return 0; // found: stop
    }
  }
  1
}

// Shown (again) with this text: placed in its corner, drawn, its time started over. Already up:
// it stays at full strength (no new fade in).
fn show(local: &mut Local, text: &str) {
  let Some(config) = lock(&CONFIG).clone() else { return };
  let monitor = screen(&config);
  let dpi = monitor_dpi(monitor);
  let Some(work) = work_area(monitor) else { return };
  let Some(picture) = draw(text, dpi, &size_named(&config.size), config.colors.as_ref().unwrap_or(&GRAY)) else { return };
  let (width, height) = (picture.width as i32, picture.height as i32);
  let gap = margin(monitor);
  let x = if config.corner.ends_with("left") { work.left + gap } else { work.right - gap - width };
  let y = if config.corner.starts_with("top") { work.top + gap } else { work.bottom - gap - height };
  let now = Instant::now();
  let up = local.shown_at.is_some_and(|at| now.duration_since(at) < FADE_IN + HOLD + FADE_OUT);
  unsafe {
    if local.badge.is_null() || IsWindow(local.badge) == 0 {
      let class = wide(BADGE_CLASS);
      local.badge = CreateWindowExW(
        WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
        class.as_ptr(),
        null(),
        WS_POPUP,
        x,
        y,
        width,
        height,
        null_mut(),
        null_mut(),
        GetModuleHandleW(null()),
        null(),
      );
      if local.badge.is_null() {
        return;
      }
    }
    let shown_at = if up { now.checked_sub(FADE_IN).unwrap_or(now) } else { now };
    if !taskbar::paint_faded(local.badge, &picture, strength(now.duration_since(shown_at))) {
      hide(local);
      return;
    }
    MOUSE_AT_SHOW.set(mouse());
    // Back to the top of the "on top" layer each time (the latest shown wins there)
    SetWindowPos(local.badge, HWND_TOPMOST, x, y, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    local.shown_at = Some(shown_at);
    SetTimer(local.controller, FRAME_TIMER, FRAME_MS, None);
  }
}

// How solid it is this long after it appeared (0 to 255)
fn strength(since: Duration) -> u8 {
  let part = if since < FADE_IN {
    since.as_secs_f32() / FADE_IN.as_secs_f32()
  } else if since < FADE_IN + HOLD {
    1.0
  } else {
    1.0 - (since - FADE_IN - HOLD).as_secs_f32() / FADE_OUT.as_secs_f32()
  };
  let part = part.clamp(0.0, 1.0);
  let eased = part * part * (3.0 - 2.0 * part);
  (eased * 255.0).round() as u8
}

// One frame of its fades; gone at the end. The mouse over it: full, and its time starts over.
fn frame() {
  LOCAL.with(|local| {
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let Some(mut shown_at) = local.shown_at else {
      hide(&mut local);
      return;
    };
    let now = Instant::now();
    if HOVER.get() {
      shown_at = now.checked_sub(FADE_IN).unwrap_or(now);
      local.shown_at = Some(shown_at);
    }
    let since = now.duration_since(shown_at);
    if since >= FADE_IN + HOLD + FADE_OUT || !taskbar::strength(local.badge, strength(since)) {
      hide(&mut local);
    }
  });
}

fn hide(local: &mut Local) {
  unsafe {
    KillTimer(local.controller, FRAME_TIMER);
    if !local.badge.is_null() && IsWindow(local.badge) != 0 {
      DestroyWindow(local.badge);
    }
  }
  local.badge = null_mut();
  local.shown_at = None;
  HOVER.set(false);
}

// The badge: a rounded box with a thin edge, the text in its exact middle (measured from the
// letters' own pixels: Windows centers the line, which puts capitals a little low). Premultiplied
// colors, as Windows wants them.
fn draw(text: &str, dpi: u32, look: &Size, colors: &Colors) -> Option<Canvas> {
  let size = |px: i32| taskbar::scaled(px, dpi);
  let scale = dpi as f32 / 96.0;
  let (pad, height, text_px) = (size(look.pad), size(look.height), size(look.text_px));
  let ruler = Canvas::new(1, 1)?;
  let text_width = ruler.with_font(TEXT_FONTS, text_px, FW_SEMIBOLD, |canvas| canvas.measure(text).0)?;
  drop(ruler);
  let width = (text_width + 2 * pad).max(size(look.min_width));
  // The letters drawn alone (white on black), then where their pixels really are
  let mut letters = Canvas::new(width as usize, height as usize)?;
  letters.with_font(TEXT_FONTS, text_px, FW_SEMIBOLD, |canvas| canvas.text(text, 0, 0, width, height, DT_LEFT))?;
  let cover: Vec<f32> = letters.pixels().chunks_exact(4).map(|pixel| pixel[2] as f32 / 255.0).collect();
  drop(letters);
  let columns = width as usize;
  let inked = |index: usize| cover[index] > 0.0;
  let (mut left, mut right, mut top, mut bottom) = (columns, 0, height as usize, 0);
  for index in (0..cover.len()).filter(|&index| inked(index)) {
    let (x, y) = (index % columns, index / columns);
    (left, right, top, bottom) = (left.min(x), right.max(x + 1), top.min(y), bottom.max(y + 1));
  }
  // Shift the letters so their ink sits in the middle (none: nothing to draw)
  let (shift_x, shift_y) = if left < right {
    ((width - (right - left) as i32) / 2 - left as i32, (height - (bottom - top) as i32) / 2 - top as i32)
  } else {
    (0, 0)
  };
  let letter = |x: i32, y: i32| {
    let (from_x, from_y) = (x - shift_x, y - shift_y);
    if from_x < 0 || from_y < 0 || from_x >= width || from_y >= height {
      0.0
    } else {
      cover[from_y as usize * columns + from_x as usize]
    }
  };
  let mut canvas = Canvas::new(width as usize, height as usize)?;
  let (w, h) = (width as f32, height as f32);
  let edge = scale.round().max(1.0);
  let radius = look.radius * scale;
  for (index, pixel) in canvas.pixels().chunks_exact_mut(4).enumerate() {
    let (x, y) = ((index % columns) as i32, (index / columns) as i32);
    let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
    let outer = rounded_box(px, py, 0.0, 0.0, w, h, radius);
    let inner = rounded_box(px, py, edge, edge, w - edge, h - edge, (radius - edge).max(0.0));
    let ink = letter(x, y) * inner;
    let alpha = ink + outer * (1.0 - ink);
    let channel = |part: usize| {
      let under = colors.background[part] as f32 * inner + colors.border[part] as f32 * (outer - inner).max(0.0);
      (colors.text[part] as f32 * ink + under * (1.0 - ink)).round().clamp(0.0, 255.0) as u8
    };
    pixel[0] = channel(2);
    pixel[1] = channel(1);
    pixel[2] = channel(0);
    pixel[3] = (alpha * 255.0).round().clamp(0.0, 255.0) as u8;
  }
  Some(canvas)
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}
