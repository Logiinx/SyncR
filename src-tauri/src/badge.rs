// The badge (Settings → Alerts → Badges, PC): a small box that shows in a corner of a screen for a
// moment, then fades away. Shared by the modules that use one: Keyboard language ("FR" / "EN", a
// click switches to the next language; mockup .claude/mockups/keyboard-language.html) and Window
// Layout ("✓ Saved · Discord"; mockup .claude/mockups/window-layout.html). It never takes the
// keyboard focus, and stays while the mouse is over it. Its own thread, started at the first badge.
// Drawn with GDI like the taskbar strips (taskbar.rs), in SyncR's colors (sent by the page, they
// follow Appearance → Background).
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::mouse_battery::gdi::Canvas;
use crate::taskbar::{self, rounded_box};
use crate::widget_place::{main_monitor, margin, monitor_dpi, work_area};
use std::cell::{Cell, RefCell};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
  EnumDisplayMonitors, GetMonitorInfoW, MonitorFromWindow, DT_LEFT, FW_SEMIBOLD, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
  MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Controls::WM_MOUSELEAVE;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos, GetForegroundWindow, GetMessageW, IsWindow, KillTimer,
  PostMessageW, SetTimer, SetWindowPos, TranslateMessage, HWND_TOPMOST, MA_NOACTIVATE, MSG, SWP_NOACTIVATE, SWP_SHOWWINDOW, WM_APP,
  WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_TIMER, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};

const FRAME_TIMER: usize = 1;
const FRAME_MS: u32 = 16;
const WM_SHOW: u32 = WM_APP + 1; // a new badge waits in NEXT
const CONTROLLER_CLASS: &str = "SyncRBadgeControl";
const BADGE_CLASS: &str = "SyncRBadge";
const TEXT_FONTS: &[&str] = &["Segoe UI Variable Text", "Segoe UI"]; // Windows 11, Windows 10

// How long it shows: fades in, stays (Settings → Alerts → Badges → Duration, 2 s when not sent),
// fades out
const FADE_IN: Duration = Duration::from_millis(100);
const FADE_OUT: Duration = Duration::from_millis(400);

const fn default_hold() -> u64 {
  2000
}

// Its sizes at 100% (Settings → Alerts → Badges → Size: the keyboard language mockup's three)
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

// SyncR's colors as [red, green, blue] (index.css: --bg-overlay, --border-strong, --text, and
// --text-green / --text-dim for the ✓ and ✕). These: the gray ones, when none came.
#[derive(serde::Deserialize, Clone, PartialEq)]
pub struct Colors {
  background: [u8; 3],
  border: [u8; 3],
  text: [u8; 3],
  #[serde(default = "green")]
  green: [u8; 3],
  #[serde(default = "dim")]
  dim: [u8; 3],
}

const fn green() -> [u8; 3] {
  [0x7c, 0xcb, 0x8c]
}

const fn dim() -> [u8; 3] {
  [0x80, 0x80, 0x80]
}

const GRAY: Colors = Colors { background: [0x20, 0x20, 0x20], border: [0x3a, 0x3a, 0x3a], text: [0xe4, 0xe4, 0xe4], green: green(), dim: dim() };

// Settings → Alerts → Badges. screen: the chosen monitor's device path (screens.rs: stays the same
// when Windows renumbers the screens), None = the main one; corner: "bottom-right"…; follow: on the
// screen of the window in front.
#[derive(serde::Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  screen: Option<String>,
  corner: String,
  follow: bool,
  #[serde(default)]
  size: String, // "small" (also when missing), "medium", "large"
  #[serde(default)]
  colors: Option<Colors>,
  #[serde(default = "default_hold")]
  hold: u64, // ms at full strength, kept between 500 and 10000
}

// A mark before the text: ✓ (done, green) or ✕ (not done, dim)
#[derive(Clone, Copy, PartialEq)]
pub enum Mark {
  Done,
  NotDone,
}

// What a click on it does
#[derive(Clone, Copy, PartialEq)]
pub enum Click {
  Nothing,
  NextLanguage,
}

#[derive(Clone)]
pub struct Badge {
  pub mark: Option<Mark>,
  pub text: String,
  pub click: Click,
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None); // None: not sent yet (bottom right of the main screen, small)
static NEXT: Mutex<Option<Badge>> = Mutex::new(None); // the badge to show, for the thread
static CONTROLLER: Mutex<isize> = Mutex::new(0); // the thread's hidden window (0: not up yet)
static STARTED: AtomicBool = AtomicBool::new(false);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// Called at start and on every settings change
#[tauri::command]
pub fn badge_config(config: Config) {
  *lock(&CONFIG) = Some(config);
}

// Shows a badge (from any thread). One already up gets the new text, at full strength.
pub fn show(badge: Badge) {
  *lock(&NEXT) = Some(badge);
  if !STARTED.swap(true, Ordering::SeqCst) {
    std::thread::spawn(run);
    return; // the thread shows it once it's up
  }
  let controller = *lock(&CONTROLLER);
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_SHOW, 0, 0) };
  }
}

// The thread's own state (only its windows' messages touch it)
struct Local {
  controller: HWND,
  badge: HWND,
  click: Click,
  shown_at: Option<Instant>, // when the badge appeared (None: not shown)
  hold: Duration,            // how long it stays at full strength (from Config, at show time)
}

thread_local! {
  static LOCAL: RefCell<Local> = const { RefCell::new(Local { controller: null_mut(), badge: null_mut(), click: Click::Nothing, shown_at: None, hold: Duration::from_millis(default_hold()) }) };
  static HOVER: Cell<bool> = const { Cell::new(false) };
  // Where the mouse was when the badge appeared: Windows says the mouse "moved" onto a window that
  // appears under it, which mustn't keep it up (a mouse resting in that corner would hold it forever)
  static MOUSE_AT_SHOW: Cell<(i32, i32)> = const { Cell::new((i32::MIN, i32::MIN)) };
}

// Lives as long as SyncR (an idle thread with a hidden window costs nothing)
fn run() {
  unsafe {
    let instance = GetModuleHandleW(null());
    let controller_class = wide(CONTROLLER_CLASS);
    taskbar::register(instance, &controller_class, Some(controller_proc));
    taskbar::register(instance, &wide(BADGE_CLASS), Some(badge_proc));
    let controller =
      CreateWindowExW(WS_EX_TOOLWINDOW, controller_class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
    if controller.is_null() {
      STARTED.store(false, Ordering::SeqCst); // the next badge tries again
      return;
    }
    LOCAL.with(|local| {
      if let Ok(mut local) = local.try_borrow_mut() {
        local.controller = controller;
      }
    });
    *lock(&CONTROLLER) = controller as isize;
    show_next(); // the badge that started the thread
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_SHOW => {
      show_next();
      0
    }
    WM_TIMER if wparam == FRAME_TIMER => {
      frame();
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
      let click = LOCAL.with(|local| local.try_borrow().map(|local| local.click).unwrap_or(Click::Nothing));
      if click == Click::NextLanguage {
        crate::keyboard_language::switch_to_next();
      }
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

fn show_next() {
  let Some(badge) = lock(&NEXT).take() else { return };
  LOCAL.with(|local| {
    if let Ok(mut local) = local.try_borrow_mut() {
      show_now(&mut local, &badge);
    }
  });
}

// The screen it goes on: the window in front's, else the chosen one, else the main one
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

// Shown (again): placed in its corner, drawn, its time started over. Already up: it stays at full
// strength (no new fade in).
fn show_now(local: &mut Local, badge: &Badge) {
  let config = lock(&CONFIG).clone().unwrap_or(Config { screen: None, corner: "bottom-right".into(), follow: false, size: String::new(), colors: None, hold: default_hold() });
  let monitor = screen(&config);
  let dpi = monitor_dpi(monitor);
  let Some(work) = work_area(monitor) else { return };
  let Some(picture) = draw(badge, dpi, &size_named(&config.size), config.colors.as_ref().unwrap_or(&GRAY)) else { return };
  let (width, height) = (picture.width as i32, picture.height as i32);
  let gap = margin(monitor);
  let x = if config.corner.ends_with("left") { work.left + gap } else { work.right - gap - width };
  let y = if config.corner.starts_with("top") { work.top + gap } else { work.bottom - gap - height };
  let now = Instant::now();
  let up = local.shown_at.is_some_and(|at| now.duration_since(at) < FADE_IN + local.hold + FADE_OUT);
  local.hold = Duration::from_millis(config.hold.clamp(500, 10_000));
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
    if !taskbar::paint_faded(local.badge, &picture, strength(now.duration_since(shown_at), local.hold)) {
      hide(local);
      return;
    }
    MOUSE_AT_SHOW.set(mouse());
    // Back to the top of the "on top" layer each time (the latest shown wins there)
    SetWindowPos(local.badge, HWND_TOPMOST, x, y, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
    local.shown_at = Some(shown_at);
    local.click = badge.click;
    SetTimer(local.controller, FRAME_TIMER, FRAME_MS, None);
  }
}

// How solid it is this long after it appeared (0 to 255)
fn strength(since: Duration, hold: Duration) -> u8 {
  let part = if since < FADE_IN {
    since.as_secs_f32() / FADE_IN.as_secs_f32()
  } else if since < FADE_IN + hold {
    1.0
  } else {
    1.0 - (since - FADE_IN - hold).as_secs_f32() / FADE_OUT.as_secs_f32()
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
    if since >= FADE_IN + local.hold + FADE_OUT || !taskbar::strength(local.badge, strength(since, local.hold)) {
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

// How much of a pixel (its middle at x, y) a stroke covers: a line from a to b, `width` thick,
// round ends (like the app's icons)
fn stroke(x: f32, y: f32, a: (f32, f32), b: (f32, f32), width: f32) -> f32 {
  let (dx, dy) = (b.0 - a.0, b.1 - a.1);
  let along = (((x - a.0) * dx + (y - a.1) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
  let (nx, ny) = (a.0 + along * dx - x, a.1 + along * dy - y);
  (width / 2.0 - (nx * nx + ny * ny).sqrt() + 0.5).clamp(0.0, 1.0)
}

// The mark's lines, in the app's icons' 24-unit box (lucide's Check and X)
fn mark_lines(mark: Mark) -> &'static [((f32, f32), (f32, f32))] {
  match mark {
    Mark::Done => &[((4.0, 12.0), (9.0, 17.0)), ((9.0, 17.0), (20.0, 6.0))],
    Mark::NotDone => &[((6.0, 6.0), (18.0, 18.0)), ((18.0, 6.0), (6.0, 18.0))],
  }
}

// The badge: a rounded box with a thin edge, the mark and text in its exact middle (the text
// measured from the letters' own pixels: Windows centers the line, which puts capitals a little
// low). Premultiplied colors, as Windows wants them.
fn draw(badge: &Badge, dpi: u32, look: &Size, colors: &Colors) -> Option<Canvas> {
  let text = badge.text.as_str();
  let size = |px: i32| taskbar::scaled(px, dpi);
  let scale = dpi as f32 / 96.0;
  let (pad, height, text_px) = (size(look.pad), size(look.height), size(look.text_px));
  // The mark: a square as tall as the text's size, then the mark's gap (the mockup's 6 px at the small size)
  let (icon, icon_gap) = match badge.mark {
    Some(_) => (size(look.text_px + 1), size((look.text_px * 6 + 5) / 11)),
    None => (0, 0),
  };
  let lead = icon + icon_gap;
  let ruler = Canvas::new(1, 1)?;
  let text_width = ruler.with_font(TEXT_FONTS, text_px, FW_SEMIBOLD, |canvas| canvas.measure(text).0)?;
  drop(ruler);
  let width = (text_width + lead + 2 * pad).max(size(look.min_width));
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
  // The mark and the letters' ink side by side, together in the middle (no ink: just the mark)
  let ink_width = if left < right { (right - left) as i32 } else { 0 };
  let start = (width - lead - ink_width) / 2;
  let (shift_x, shift_y) = if left < right {
    (start + lead - left as i32, (height - (bottom - top) as i32) / 2 - top as i32)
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
  // The mark's lines in pixels: its 24-unit box placed at the start, in the middle of the height
  let unit = icon as f32 / 24.0;
  let (icon_left, icon_top) = (start as f32, ((height - icon) / 2) as f32);
  let lines: Vec<((f32, f32), (f32, f32))> = badge
    .mark
    .map(|mark| mark_lines(mark).iter().map(|&(a, b)| ((icon_left + a.0 * unit, icon_top + a.1 * unit), (icon_left + b.0 * unit, icon_top + b.1 * unit))).collect())
    .unwrap_or_default();
  let line_width = (2.5 * unit).max(1.0);
  let mark_color = match badge.mark {
    Some(Mark::NotDone) => colors.dim,
    _ => colors.green,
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
    let mark = lines.iter().map(|&(a, b)| stroke(px, py, a, b, line_width)).fold(0.0, f32::max) * inner;
    let alpha = ink + outer * (1.0 - ink); // the mark sits inside the box, already solid
    let channel = |part: usize| {
      let under = colors.background[part] as f32 * inner + colors.border[part] as f32 * (outer - inner).max(0.0);
      let under = mark_color[part] as f32 * mark + under * (1.0 - mark);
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
