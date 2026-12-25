// The badge (Settings → Alerts → Badges, PC): a small box that shows in a corner of a screen for a
// moment, then fades away. Shared by the modules that use one: Keyboard language ("FR EN", a blue
// box slides from the old language to the new one, a click switches to the next; mockup
// .claude/mockups/keyboard-language-change.html, look A) and Window Layout ("✓ Saved · Discord";
// mockup .claude/mockups/window-layout.html). It never takes the keyboard focus, and stays while
// the mouse is over it. Its own thread, started at the first badge.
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
use windows_sys::Win32::Graphics::Dwm::DwmFlush;
use windows_sys::Win32::Graphics::Gdi::{
  EnumDisplayMonitors, GetMonitorInfoW, MonitorFromWindow, DT_LEFT, FW_SEMIBOLD, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
  MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Controls::WM_MOUSELEAVE;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetCursorPos, GetForegroundWindow, GetMessageW, IsWindow, KillTimer,
  PeekMessageW, PostMessageW, SetTimer, SetWindowPos, TranslateMessage, HWND_TOPMOST, MA_NOACTIVATE, MSG, PM_REMOVE, SWP_NOACTIVATE,
  SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, WM_APP, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_QUIT, WM_TIMER, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
  WS_EX_TOPMOST, WS_POPUP,
};

const FRAME_TIMER: usize = 1;
const FRAME_MS: u32 = 15; // the fades: Windows' timer counts in 15.6 ms steps (16 would give 31)
const WM_SHOW: u32 = WM_APP + 1; // a new badge waits in NEXT
const CONTROLLER_CLASS: &str = "SyncRBadgeControl";
const BADGE_CLASS: &str = "SyncRBadge";
const TEXT_FONTS: &[&str] = &["Segoe UI Variable Text", "Segoe UI"]; // Windows 11, Windows 10

// How long it shows: fades in, stays (Settings → Alerts → Badges → Duration, 2 s when not sent),
// fades out
const FADE_IN: Duration = Duration::from_millis(120);
const FADE_OUT: Duration = Duration::from_millis(400);
// It also slides in from the nearest edge of the screen
const ENTER: Duration = Duration::from_millis(200);
const ENTER_PX: i32 = 8; // at 100%
// The blue box: waits on the old language (a badge that just appeared: time to see it there),
// slides, bright on the way, then calms down
const LEAD: Duration = Duration::from_millis(140);
const MOVE: Duration = Duration::from_millis(240);
const BRIGHTEN: Duration = Duration::from_millis(120);
const CALM_AFTER: Duration = Duration::from_millis(390); // since it left
const CALM: Duration = Duration::from_millis(700);
const BRIGHT_PART: f32 = 0.55; // how far it goes towards the bright blue

const fn default_hold() -> u64 {
  2000
}

// Its sizes at 100% (Settings → Alerts → Badges → Size: the keyboard language mockup's three)
#[derive(Clone, Copy)]
struct Size {
  height: i32,
  min_width: i32,
  pad: i32,
  radius: f32,
  text_px: i32,
  cell: i32, // the blue box's width
}

fn size_named(name: &str) -> Size {
  match name {
    "medium" => Size { height: 28, min_width: 40, pad: 8, radius: 8.0, text_px: 13, cell: 33 },
    "large" => Size { height: 36, min_width: 52, pad: 10, radius: 8.0, text_px: 16, cell: 42 },
    _ => Size { height: 22, min_width: 32, pad: 6, radius: 6.0, text_px: 11, cell: 26 },
  }
}

// SyncR's colors as [red, green, blue] (index.css: --bg-overlay, --border-strong, --text, and
// --text-green / --text-dim for the ✓ and ✕, --accent / --text-blue for the blue box, calm and
// bright). These: the gray ones, when none came.
#[derive(serde::Deserialize, Clone, PartialEq)]
pub struct Colors {
  background: [u8; 3],
  border: [u8; 3],
  text: [u8; 3],
  #[serde(default = "green")]
  green: [u8; 3],
  #[serde(default = "dim")]
  dim: [u8; 3],
  #[serde(default = "accent")]
  accent: [u8; 3],
  #[serde(default = "bright")]
  bright: [u8; 3],
}

const fn green() -> [u8; 3] {
  [0x7c, 0xcb, 0x8c]
}

const fn dim() -> [u8; 3] {
  [0x80, 0x80, 0x80]
}

const fn accent() -> [u8; 3] {
  [0x2d, 0x4f, 0x7c]
}

const fn bright() -> [u8; 3] {
  [0x6f, 0xa9, 0xf2]
}

const GRAY: Colors = Colors {
  background: [0x20, 0x20, 0x20],
  border: [0x3a, 0x3a, 0x3a],
  text: [0xe4, 0xe4, 0xe4],
  green: green(),
  dim: dim(),
  accent: accent(),
  bright: bright(),
};

const fn yes() -> bool {
  true
}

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
  #[serde(default = "yes")]
  animations: bool, // Settings → Animations: off, it shows and goes at once, nothing moves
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
pub enum Look {
  // A mark, then words: "✓ Saved · Discord"
  Note { mark: Mark, text: String },
  // Two names side by side, the blue box sliding to the one now on (0 or 1): "FR EN"
  Switch { names: [String; 2], on: usize },
}

#[derive(Clone)]
pub struct Badge {
  pub look: Look,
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
  animations: bool,          // from Config, at show time
  place: Place,
  slider: Option<Slider>, // the two names (None: a note, drawn once)
}

// Where it goes, and how it gets there
#[derive(Clone, Copy)]
struct Place {
  x: i32,
  y: i32,
  from: i32, // how far from there it starts, in pixels (above 0: lower)
  entered_at: Option<Instant>, // when it started sliding in (None: it's there)
}

thread_local! {
  static LOCAL: RefCell<Local> = const { RefCell::new(Local { controller: null_mut(), badge: null_mut(), click: Click::Nothing, shown_at: None, hold: Duration::from_millis(default_hold()), animations: true, place: Place { x: 0, y: 0, from: 0, entered_at: None }, slider: None }) };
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
    loop {
      // Something moves (under half a second): one drawing for each picture of the screen, as the
      // timer's 64 a second look choppy. The rest of the time, it sleeps until a message comes.
      let moving = moving();
      let waiting = if moving { PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) } else { GetMessageW(&mut message, null_mut(), 0, 0) };
      if waiting < 0 || (waiting == 0 && !moving) || (waiting != 0 && message.message == WM_QUIT) {
        return;
      }
      if waiting != 0 {
        TranslateMessage(&message);
        DispatchMessageW(&message);
        continue;
      }
      frame();
      if DwmFlush() < 0 {
        std::thread::sleep(Duration::from_millis(FRAME_MS as u64)); // no picture to wait for (screens off)
      }
    }
  }
}

// Whether the badge is sliding in, or its blue box is on its way
fn moving() -> bool {
  LOCAL.with(|local| {
    let Ok(local) = local.try_borrow() else { return false };
    let now = Instant::now();
    local.shown_at.is_some() && (local.place.entered_at.is_some() || local.slider.as_ref().is_some_and(|slider| !slider.arrived(now)))
  })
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
// strength (no new fade in), and the blue box leaves from where it is.
fn show_now(local: &mut Local, badge: &Badge) {
  let config = lock(&CONFIG).clone().unwrap_or(Config {
    screen: None,
    corner: "bottom-right".into(),
    follow: false,
    size: String::new(),
    colors: None,
    hold: default_hold(),
    animations: true,
  });
  let monitor = screen(&config);
  let dpi = monitor_dpi(monitor);
  let Some(work) = work_area(monitor) else { return };
  let now = Instant::now();
  let up = local.shown_at.is_some_and(|at| !over(now.duration_since(at), local.hold, local.animations));
  let (look, colors) = (size_named(&config.size), config.colors.as_ref().unwrap_or(&GRAY));
  let (picture, slider) = match &badge.look {
    Look::Note { mark, text } => (draw_note(*mark, text, dpi, &look, colors), None),
    Look::Switch { names, on } => {
      let before = local.slider.as_ref().filter(|slider| up && &slider.names == names);
      let start = match before {
        _ if !config.animations => *on as f32,
        Some(slider) => slider.at(now),
        None => 1.0 - *on as f32,
      };
      let leaves_at = match config.animations {
        true if up => now,
        true => now + LEAD,
        false => now.checked_sub(CALM_AFTER + CALM).unwrap_or(now),
      };
      let slider = Slider::new(names, *on, start, leaves_at, dpi, &look, colors);
      (slider.as_ref().and_then(|slider| slider.draw(now)), slider)
    }
  };
  let Some(picture) = picture else { return };
  let (width, height) = (picture.width as i32, picture.height as i32);
  let gap = margin(monitor);
  let top = config.corner.starts_with("top");
  let x = if config.corner.ends_with("left") { work.left + gap } else { work.right - gap - width };
  let y = if top { work.top + gap } else { work.bottom - gap - height };
  let entered_at = if !config.animations {
    None
  } else if up {
    local.place.entered_at // still sliding in: it goes on
  } else {
    Some(now)
  };
  let enter_px = taskbar::scaled(ENTER_PX, dpi);
  local.place = Place { x, y, from: if top { -enter_px } else { enter_px }, entered_at };
  local.slider = slider;
  local.hold = Duration::from_millis(config.hold.clamp(500, 10_000));
  local.animations = config.animations;
  let y = y + local.place.offset(now);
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
    if !taskbar::paint_faded(local.badge, &picture, strength(now.duration_since(shown_at), local.hold, local.animations)) {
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

// How far along it is, 0 to 1
fn part(since: Duration, whole: Duration) -> f32 {
  (since.as_secs_f32() / whole.as_secs_f32()).clamp(0.0, 1.0)
}

// Quick start, gentle stop: things that move
fn ease(part: f32) -> f32 {
  1.0 - (1.0 - part).powi(3)
}

// Gentle at both ends: things that fade
fn smooth(part: f32) -> f32 {
  part * part * (3.0 - 2.0 * part)
}

// Gone for good (its fade out counted)
fn over(since: Duration, hold: Duration, animations: bool) -> bool {
  since >= FADE_IN + hold + if animations { FADE_OUT } else { Duration::ZERO }
}

// How solid it is this long after it appeared (0 to 255)
fn strength(since: Duration, hold: Duration, animations: bool) -> u8 {
  let solid = if !animations {
    1.0
  } else if since < FADE_IN {
    part(since, FADE_IN)
  } else {
    1.0 - part(since.saturating_sub(FADE_IN + hold), FADE_OUT)
  };
  (smooth(solid) * 255.0).round() as u8
}

impl Place {
  // How far it still is from its place, in pixels
  fn offset(&self, now: Instant) -> i32 {
    let left = self.entered_at.map_or(0.0, |at| 1.0 - ease(part(now.saturating_duration_since(at), ENTER)));
    (self.from as f32 * left).round() as i32
  }
}

// One frame: its fades, its way in, the blue box; gone at the end. The mouse over it: full, and its
// time starts over.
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
    if over(since, local.hold, local.animations) {
      hide(&mut local);
      return;
    }
    if local.place.entered_at.is_some() {
      let place = local.place;
      let offset = place.offset(now);
      unsafe { SetWindowPos(local.badge, null_mut(), place.x, place.y + offset, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOZORDER) };
      if offset == 0 {
        local.place.entered_at = None;
      }
    }
    let alpha = strength(since, local.hold, local.animations);
    let window = local.badge;
    let painted = match local.slider.as_mut().filter(|slider| !slider.still) {
      Some(slider) => {
        slider.still = slider.calm_again(now); // this drawing is the last one
        slider.draw(now).is_some_and(|picture| taskbar::paint_faded(window, &picture, alpha))
      }
      None => taskbar::strength(window, alpha),
    };
    if !painted {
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
  local.slider = None;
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

// A text's letters, cut to where their pixels really are (Windows centers the line, which puts
// capitals a little low: the badge centers the letters themselves)
struct Ink {
  cover: Vec<f32>, // how much of each pixel they cover, top row first
  width: i32,
  height: i32,
  line: i32, // the text's width as Windows counts it (a hair more than the letters)
}

impl Ink {
  fn new(text: &str, text_px: i32) -> Option<Ink> {
    let ruler = Canvas::new(1, 1)?;
    let line = ruler.with_font(TEXT_FONTS, text_px, FW_SEMIBOLD, |canvas| canvas.measure(text).0)?;
    drop(ruler);
    let (width, height) = (line + 2 * text_px, 2 * text_px); // room all around
    // Drawn alone (white on black)
    let mut letters = Canvas::new(width as usize, height as usize)?;
    letters.with_font(TEXT_FONTS, text_px, FW_SEMIBOLD, |canvas| canvas.text(text, text_px, 0, width, height, DT_LEFT))?;
    let cover: Vec<f32> = letters.pixels().chunks_exact(4).map(|pixel| pixel[2] as f32 / 255.0).collect();
    let columns = width as usize;
    let (mut left, mut right, mut top, mut bottom) = (columns, 0, height as usize, 0);
    for index in (0..cover.len()).filter(|&index| cover[index] > 0.0) {
      let (x, y) = (index % columns, index / columns);
      (left, right, top, bottom) = (left.min(x), right.max(x + 1), top.min(y), bottom.max(y + 1));
    }
    if left >= right {
      return Some(Ink { cover: Vec::new(), width: 0, height: 0, line });
    }
    let cut = (top..bottom).flat_map(|y| cover[y * columns + left..y * columns + right].iter().copied()).collect();
    Some(Ink { cover: cut, width: (right - left) as i32, height: (bottom - top) as i32, line })
  }

  // How much the letters cover this pixel (from their own top left corner)
  fn at(&self, x: i32, y: i32) -> f32 {
    if x < 0 || y < 0 || x >= self.width || y >= self.height {
      return 0.0;
    }
    self.cover.get((y * self.width + x) as usize).copied().unwrap_or(0.0)
  }
}

fn mix(from: [f32; 3], to: [f32; 3], part: f32) -> [f32; 3] {
  [0, 1, 2].map(|index| from[index] + (to[index] - from[index]) * part)
}

fn color(rgb: [u8; 3]) -> [f32; 3] {
  rgb.map(f32::from)
}

// The rounded box with its thin edge, and what goes in it: `inside` gets each pixel (its column and
// row), the color there and how much of it is inside the edge, and gives its color.
// Premultiplied colors, as Windows wants them.
fn draw_box(width: i32, height: i32, dpi: u32, look: &Size, colors: &Colors, inside: impl Fn(i32, i32, [f32; 3], f32) -> [f32; 3]) -> Option<Canvas> {
  let mut canvas = Canvas::new(width as usize, height as usize)?;
  let scale = dpi as f32 / 96.0;
  let (w, h) = (width as f32, height as f32);
  let edge = edge_px(dpi) as f32;
  let radius = look.radius * scale;
  let (background, border) = (color(colors.background), color(colors.border));
  let columns = width as usize;
  for (index, pixel) in canvas.pixels().chunks_exact_mut(4).enumerate() {
    let (x, y) = ((index % columns) as i32, (index / columns) as i32);
    let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
    let outer = rounded_box(px, py, 0.0, 0.0, w, h, radius);
    let inner = rounded_box(px, py, edge, edge, w - edge, h - edge, (radius - edge).max(0.0));
    let under = [0, 1, 2].map(|part| background[part] * inner + border[part] * (outer - inner).max(0.0));
    let [red, green, blue] = inside(x, y, under, inner);
    for (byte, value) in pixel.iter_mut().zip([blue, green, red, outer * 255.0]) {
      *byte = value.round().clamp(0.0, 255.0) as u8;
    }
  }
  Some(canvas)
}

fn edge_px(dpi: u32) -> i32 {
  (dpi as f32 / 96.0).round().max(1.0) as i32
}

// A note: the mark and the text side by side, together in the exact middle
fn draw_note(mark: Mark, text: &str, dpi: u32, look: &Size, colors: &Colors) -> Option<Canvas> {
  let size = |px: i32| taskbar::scaled(px, dpi);
  let (height, text_px) = (size(look.height), size(look.text_px));
  // The mark: a square as tall as the text's size, then the mark's gap (the mockup's 6 px at the small size)
  let icon = size(look.text_px + 1);
  let lead = icon + size((look.text_px * 6 + 5) / 11);
  let ink = Ink::new(text, text_px)?;
  let width = (ink.line + lead + 2 * size(look.pad)).max(size(look.min_width));
  let start = (width - lead - ink.width) / 2;
  let ink_top = (height - ink.height) / 2;
  // The mark's lines in pixels: its 24-unit box placed at the start, in the middle of the height
  let unit = icon as f32 / 24.0;
  let (icon_left, icon_top) = (start as f32, ((height - icon) / 2) as f32);
  let place = |point: (f32, f32)| (icon_left + point.0 * unit, icon_top + point.1 * unit);
  let lines: Vec<_> = mark_lines(mark).iter().map(|&(a, b)| (place(a), place(b))).collect();
  let line_width = (2.5 * unit).max(1.0);
  let mark_color = color(match mark {
    Mark::Done => colors.green,
    Mark::NotDone => colors.dim,
  });
  let text_color = color(colors.text);
  draw_box(width, height, dpi, look, colors, |x, y, under, inner| {
    let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
    let marked = lines.iter().map(|&(a, b)| stroke(px, py, a, b, line_width)).fold(0.0, f32::max) * inner;
    mix(mix(under, mark_color, marked), text_color, ink.at(x - start - lead, y - ink_top) * inner)
  })
}

// The two names and the blue box between them
struct Slider {
  names: [String; 2],
  on: usize,
  start: f32,         // where the blue box left from (0: the first name, 1: the second)
  leaves_at: Instant, // when it starts moving
  still: bool,        // arrived and calm: nothing left to draw
  inks: [Ink; 2],
  cell: i32, // each name's width
  dpi: u32,
  look: Size,
  colors: Colors,
}

impl Slider {
  fn new(names: &[String; 2], on: usize, start: f32, leaves_at: Instant, dpi: u32, look: &Size, colors: &Colors) -> Option<Slider> {
    let size = |px: i32| taskbar::scaled(px, dpi);
    let inks = [Ink::new(&names[0], size(look.text_px))?, Ink::new(&names[1], size(look.text_px))?];
    let widest = inks[0].width.max(inks[1].width);
    let cell = size(look.cell).max(widest + 2 * size(look.pad - 1)); // a longer name ("FIL") makes both wider
    Some(Slider { names: names.clone(), on, start, leaves_at, still: false, inks, cell, dpi, look: *look, colors: colors.clone() })
  }

  // Where the blue box is now (0: on the first name, 1: on the second)
  fn at(&self, now: Instant) -> f32 {
    let way = ease(part(now.saturating_duration_since(self.leaves_at), MOVE));
    self.start + (self.on as f32 - self.start) * way
  }

  fn arrived(&self, now: Instant) -> bool {
    now.saturating_duration_since(self.leaves_at) >= MOVE
  }

  // How bright it is now (0: calm)
  fn glow(&self, now: Instant) -> f32 {
    let since = now.saturating_duration_since(self.leaves_at);
    part(since, BRIGHTEN) * (1.0 - smooth(part(since.saturating_sub(CALM_AFTER), CALM)))
  }

  fn calm_again(&self, now: Instant) -> bool {
    now.saturating_duration_since(self.leaves_at) >= CALM_AFTER + CALM
  }

  fn draw(&self, now: Instant) -> Option<Canvas> {
    let gap = taskbar::scaled(2, self.dpi); // around the blue box
    let inset = edge_px(self.dpi) + gap;
    let height = taskbar::scaled(self.look.height, self.dpi);
    let at = self.at(now);
    let blue = mix(color(self.colors.accent), color(self.colors.bright), self.glow(now) * BRIGHT_PART);
    let left = inset as f32 + at * self.cell as f32;
    let (top, right, bottom) = (inset as f32, left + self.cell as f32, (height - inset) as f32);
    let radius = (self.look.radius * self.dpi as f32 / 96.0 - gap as f32).max(0.0);
    // Each name: where its letters start, and its color (dim, the text's under the blue box)
    let names = [0, 1].map(|index| {
      let ink = &self.inks[index];
      let x = inset + index as i32 * self.cell + (self.cell - ink.width) / 2;
      let near = 1.0 - (at - index as f32).abs();
      (ink, x, (height - ink.height) / 2, mix(color(self.colors.dim), color(self.colors.text), near))
    });
    draw_box(2 * (self.cell + inset), height, self.dpi, &self.look, &self.colors, |x, y, under, inner| {
      let covered = rounded_box(x as f32 + 0.5, y as f32 + 0.5, left, top, right, bottom, radius);
      let under = mix(under, blue, covered * inner);
      names.iter().fold(under, |under, &(ink, ink_x, ink_y, shade)| mix(under, shade, ink.at(x - ink_x, y - ink_y) * inner))
    })
  }
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  const HOLD: Duration = Duration::from_millis(1000);

  fn slider(on: usize, start: f32, leaves_at: Instant) -> Slider {
    Slider::new(&["FR".into(), "EN".into()], on, start, leaves_at, 96, &size_named("small"), &GRAY).unwrap()
  }

  #[test]
  fn it_fades_in_and_out_or_not_at_all_without_animations() {
    let at = |ms, animations| strength(Duration::from_millis(ms), HOLD, animations);
    assert_eq!([at(0, true), at(60, true), at(120, true), at(1120, true), at(1520, true)], [0, 128, 255, 255, 0]);
    assert_eq!([at(0, false), at(1119, false)], [255, 255]);
    assert!(over(Duration::from_millis(1120), HOLD, false) && !over(Duration::from_millis(1120), HOLD, true));
    assert!(over(Duration::from_millis(1520), HOLD, true));
  }

  #[test]
  fn the_blue_box_waits_slides_and_calms_down() {
    let leaves_at = Instant::now() + LEAD;
    let slider = slider(1, 0.0, leaves_at);
    let after = |ms| leaves_at + Duration::from_millis(ms);
    assert_eq!((slider.at(leaves_at - LEAD), slider.glow(leaves_at - LEAD)), (0.0, 0.0));
    assert!(slider.at(after(60)) > 0.4 && slider.at(after(60)) < 1.0);
    assert_eq!((slider.at(after(240)), slider.glow(after(240))), (1.0, 1.0));
    assert!(!slider.calm_again(after(1000)) && slider.calm_again(after(1090)));
    assert_eq!(slider.glow(after(1090)), 0.0);
  }

  #[test]
  fn it_slides_in_from_the_edge() {
    let now = Instant::now();
    let place = Place { x: 0, y: 0, from: -8, entered_at: Some(now) };
    assert_eq!((place.offset(now), place.offset(now + ENTER)), (-8, 0));
    assert_eq!(Place { entered_at: None, ..place }.offset(now), 0);
  }
}
