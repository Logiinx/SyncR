// The air purifier inside the taskbar (PC, main screen): a see-through child window of the taskbar,
// just left of the mouse battery's strip (or in its place when that one is off), with an outlined
// fan and the PM2.5 number in the clock's font, colored like the purifier's own ring (blue very
// good · green good · orange moderate · red poor). Purifier off: "–" at half strength. VeSync not
// answering: the last number at half strength with a "Zz" (like the mouse battery).
// The main window does all VeSync talk (purifierLive.ts) and sends what to show, tooltip included,
// in its language (purifierStrip.ts): this only draws it. Nothing sent (None): no strip, no thread.
// Hover: a soft highlight like the taskbar's own icons and the tooltip. A click opens the remote, a
// right-click its menu (both in widget_menu.rs's window, made ready while the mouse is over it, so
// they show at once).
// Its own thread, like the battery's: once inside the taskbar it shares Windows' input with it, so
// it never waits on anything slow. Placed again every second (the strips on its right change width,
// an Explorer restart takes it along). Taskbar on a side of the screen or not found: no strip.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::mouse_battery::gdi::Canvas;
use crate::mouse_battery::strip::{from_shape, Sleep};
use crate::mouse_battery::{theme, wide};
use crate::taskbar::{self, register, rounded_box, scaled, Spot, Tooltip};
use crate::widget_menu::{self, Owner};
use std::cell::{Cell, RefCell};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{DT_LEFT, FW_NORMAL};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Controls::{InitCommonControlsEx, ICC_WIN95_CLASSES, INITCOMMONCONTROLSEX, WM_MOUSELEAVE};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, PostMessageW, PostQuitMessage, SetTimer, TranslateMessage,
  MA_NOACTIVATE, MSG, WM_APP, WM_CLOSE, WM_CONTEXTMENU, WM_DESTROY, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_RBUTTONDOWN,
  WM_RBUTTONUP, WM_SETTINGCHANGE, WM_TIMER, WS_EX_TOOLWINDOW, WS_POPUP,
};

const WM_REFRESH: u32 = WM_APP + 1;
const PLACE_TIMER: usize = 1;
const CONTROLLER_CLASS: &str = "SyncRAirPurifierControl";
const STRIP_CLASS: &str = "SyncRAirPurifierStrip";
const TEXT_FONTS: &[&str] = &["Segoe UI Variable Text", "Segoe UI"]; // the clock's, Windows 11 then 10

// What the page sends (purifierStrip.ts)
#[derive(Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
  text: String,      // the PM2.5 number, or "–"
  level: Option<u8>, // the purifier's ring: 1 very good · 2 good · 3 moderate · 4 poor (None: the taskbar's color)
  dim: bool,         // half strength: off, or VeSync not answering
  asleep: bool,      // the "Zz": VeSync not answering
  size: String,      // the mouse battery strip's size, so the two match: "small" · "medium" · "large"
  tip: String,
}

// What to show (None: the module is off or signed out), the running strip thread's hidden window
// (0: none), and the number of the latest start or stop (an older thread that comes up late closes itself)
static SHOWN: Mutex<Option<Shown>> = Mutex::new(None);
static CONTROLLER: Mutex<isize> = Mutex::new(0);
static STARTS: AtomicU64 = AtomicU64::new(0);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// From the main window, each time what the strip shows changes (None: no strip)
#[tauri::command]
pub fn air_purifier_strip(shown: Option<Shown>) {
  let mut now = lock(&SHOWN);
  let (was, will) = (now.is_some(), shown.is_some());
  *now = shown;
  drop(now);
  match (was, will) {
    (false, true) => start(),
    (true, false) => stop(),
    (true, true) => refresh(),
    (false, false) => {}
  }
}

fn start() {
  let start = STARTS.fetch_add(1, Ordering::SeqCst) + 1;
  std::thread::spawn(move || run(start));
}

fn stop() {
  STARTS.fetch_add(1, Ordering::SeqCst);
  let controller = std::mem::take(&mut *lock(&CONTROLLER));
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
  }
}

// Something new to show, the mouse over it, the battery strip moved (taskbar.rs): draw or place again
pub fn refresh() {
  let controller = *lock(&CONTROLLER);
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_REFRESH, 0, 0) };
  }
}

// What's drawn: redrawn only when one of these changes
#[derive(Clone, PartialEq)]
struct Look {
  dpi: u32,
  height: i32,
  icon: i32, // the fan's size at 100%
  font: i32, // the number's
  text: String,
  level: Option<u8>,
  dim: bool,
  asleep: bool,
  hover: bool,
  light: bool,
}

struct Drawn {
  look: Look,
  x: i32,
  width: i32,
}

// This thread's own state (only the strip thread touches it)
struct Local {
  controller: HWND,
  strip: HWND,
  tooltip: Option<Tooltip>,
  drawn: Option<Drawn>,
}

thread_local! {
  static LOCAL: RefCell<Local> = const {
    RefCell::new(Local { controller: null_mut(), strip: null_mut(), tooltip: None, drawn: None })
  };
  // Apart from LOCAL: the strip's own messages change it, also while LOCAL is busy
  static HOVER: Cell<bool> = const { Cell::new(false) };
}

fn run(start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let controls = INITCOMMONCONTROLSEX { dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32, dwICC: ICC_WIN95_CLASSES };
    InitCommonControlsEx(&controls); // the tooltip
    let controller_class = wide(CONTROLLER_CLASS);
    let strip_class = wide(STRIP_CLASS);
    register(instance, &controller_class, Some(controller_proc));
    register(instance, &strip_class, Some(strip_proc));
    // Hidden and never shown: a top-level window, so it hears Windows' settings changes (light/dark)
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
    SetTimer(controller, PLACE_TIMER, 1000, None);
    place();
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_TIMER | WM_REFRESH => {
      if message == WM_TIMER && wparam == PLACE_TIMER {
        let strip = LOCAL.with(|local| local.try_borrow().map(|local| local.strip).unwrap_or(null_mut()));
        widget_menu::away(Owner::AirPurifier, strip);
      }
      place();
      0
    }
    // Light/dark may have changed. It arrives while Windows waits, so redrawn a moment later.
    WM_SETTINGCHANGE => {
      unsafe { PostMessageW(window, WM_REFRESH, 0, 0) };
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

unsafe extern "system" fn strip_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    // A click never takes the focus from the app in front
    WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
    // Click: the remote, just above it, in the menus' window (PurifierRemote.tsx)
    WM_LBUTTONUP => {
      widget_menu::open_popup(Owner::AirPurifier, window);
      0
    }
    // Right-click: its small menu (Turn off / Turn on, Air purifier settings…)
    WM_RBUTTONUP => {
      widget_menu::open(Owner::AirPurifier, window);
      0
    }
    WM_RBUTTONDOWN | WM_CONTEXTMENU => 0,
    // The mouse came over it: highlight, hear when it leaves, and its menu gets ready
    WM_MOUSEMOVE => {
      widget_menu::prepare(Owner::AirPurifier, window);
      if !HOVER.get() {
        HOVER.set(true);
        let mut track =
          TRACKMOUSEEVENT { cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: window, dwHoverTime: 0 };
        unsafe { TrackMouseEvent(&mut track) };
        refresh();
      }
      0
    }
    WM_MOUSELEAVE => {
      HOVER.set(false);
      refresh();
      0
    }
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

fn place() {
  LOCAL.with(|local| {
    // Busy already (Windows can call in while the strip is being moved): the next second does it
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let shown = lock(&SHOWN).clone();
    let placed = match (shown, taskbar::spot()) {
      (Some(shown), Some(spot)) => show(&mut local, &spot, &shown),
      _ => false,
    };
    if !placed {
      hide(&mut local);
    }
  });
}

fn hide(local: &mut Local) {
  local.tooltip = None;
  taskbar::remove(std::mem::replace(&mut local.strip, null_mut()));
  local.drawn = None;
  HOVER.set(false);
  taskbar::set_purifier_left(None);
  widget_menu::away(Owner::AirPurifier, null_mut()); // a waiting menu goes with it
}

// false: it couldn't be drawn or put in the taskbar
fn show(local: &mut Local, spot: &Spot, shown: &Shown) -> bool {
  // The mouse battery strip's sizes (mouse_battery/strip.rs), the fan in the mouse's place
  let (icon, font) = match shown.size.as_str() {
    "small" => (16, 12),
    "medium" => (17, 13),
    _ => (19, 14),
  };
  let look = Look {
    dpi: spot.dpi,
    height: spot.height,
    icon,
    font,
    text: shown.text.clone(),
    level: shown.level,
    dim: shown.dim,
    asleep: shown.asleep,
    hover: HOVER.get(),
    light: theme::light_taskbar(),
  };
  if taskbar::stale(local.strip, spot) {
    hide(local);
  }
  let picture = match &local.drawn {
    Some(drawn) if drawn.look == look => None,
    _ => match draw(&look) {
      Some(picture) => Some(picture),
      None => return false,
    },
  };
  let width = match (&picture, &local.drawn) {
    (Some(picture), _) => picture.width as i32,
    (None, Some(drawn)) => drawn.width,
    (None, None) => return false,
  };
  let x = spot.left_of_battery() - width;
  if local.strip.is_null() {
    let strip = taskbar::new_strip(STRIP_CLASS, spot, x, width);
    if strip.is_null() {
      return false;
    }
    local.strip = strip;
    local.tooltip = Tooltip::new(local.controller, strip);
  }
  if let Some(picture) = &picture {
    if !taskbar::paint(local.strip, picture) {
      return false;
    }
  }
  let moved = local.drawn.as_ref().is_none_or(|drawn| drawn.x != x || drawn.width != width);
  if moved || picture.is_some() {
    taskbar::move_strip(local.strip, spot, x, width);
  }
  if let Some(tooltip) = local.tooltip.as_mut() {
    tooltip.update(&shown.tip, look.light);
  }
  local.drawn = Some(Drawn { look, x, width });
  taskbar::set_purifier_left(Some((spot.taskbar, x)));
  true
}

// The purifier's ring colors (SyncR's --text-blue, green, orange, red on a dark taskbar; darker on
// a light one); no level: the taskbar's white or black
fn level_color(light: bool, level: Option<u8>) -> [u8; 3] {
  match (light, level) {
    (false, Some(1)) => [111, 169, 242],
    (false, Some(2)) => [124, 203, 140],
    (false, Some(3)) => [240, 160, 82],
    (false, Some(4)) => [240, 113, 107],
    (true, Some(1)) => [45, 79, 124],
    (true, Some(2)) => [15, 123, 15],
    (true, Some(3)) => [176, 86, 0],
    (true, Some(4)) => [196, 43, 28],
    _ => theme::paint(light, false),
  }
}

// The fan, as in the mockup (a 24-unit box): three outlined blades around a small circle, drawn
// at `px` with its box's top left corner at (left, top)
struct Fan {
  blades: Vec<Vec<(f32, f32)>>,
  center: (f32, f32),
  radius: f32,
  half: f32, // half the line's width
}

impl Fan {
  fn new(px: f32, left: f32, top: f32) -> Fan {
    let unit = px / 24.0;
    // One blade: three curves from the middle out and back
    let curves = [
      [(12.0, 10.4), (11.4, 6.5), (12.6, 3.0), (15.4, 3.2)],
      [(15.4, 3.2), (17.8, 3.4), (18.2, 6.2), (16.3, 8.1)],
      [(16.3, 8.1), (15.1, 9.3), (13.7, 10.0), (12.0, 10.4)],
    ];
    let mut outline = Vec::new();
    for [a, b, c, d] in curves {
      for step in 0..12 {
        let t = step as f32 / 12.0;
        let u = 1.0 - t;
        let (w0, w1, w2, w3) = (u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t);
        outline.push((w0 * a.0 + w1 * b.0 + w2 * c.0 + w3 * d.0, w0 * a.1 + w1 * b.1 + w2 * c.1 + w3 * d.1));
      }
    }
    // Turned a third and two thirds around the middle, then placed
    let blades = [0.0f32, 120.0, 240.0]
      .iter()
      .map(|degrees| {
        let (sin, cos) = degrees.to_radians().sin_cos();
        outline
          .iter()
          .map(|&(x, y)| {
            let (dx, dy) = (x - 12.0, y - 12.0);
            (left + (12.0 + dx * cos - dy * sin) * unit, top + (12.0 + dx * sin + dy * cos) * unit)
          })
          .collect()
      })
      .collect();
    Fan { blades, center: (left + 12.0 * unit, top + 12.0 * unit), radius: 1.7 * unit, half: 0.8 * unit }
  }

  // How much of the pixel centered at (x, y) the lines cover: 0 to 1
  fn cover(&self, x: f32, y: f32) -> f32 {
    let line = |distance: f32| (self.half + 0.5 - distance.abs()).clamp(0.0, 1.0);
    let circle = ((x - self.center.0).powi(2) + (y - self.center.1).powi(2)).sqrt() - self.radius;
    self.blades.iter().fold(line(circle), |most, blade| most.max(line(from_shape(x, y, blade))))
  }
}

// [space][fan][gap][8][space], as tall as the taskbar. Premultiplied colors (as Windows wants
// them); the empty parts are nearly invisible but not fully, so the whole strip takes clicks and hovering.
fn draw(look: &Look) -> Option<Canvas> {
  let size = |px: i32| scaled(px, look.dpi);
  let (pad, gap, icon_px, text_px) = (size(6), size(4), size(look.icon), size(look.font));
  let ruler = Canvas::new(1, 1)?;
  let text_width = ruler.with_font(TEXT_FONTS, text_px, FW_NORMAL, |canvas| canvas.measure(&look.text).0)?;
  drop(ruler);
  let text_left = pad + icon_px + gap;
  let width = text_left + text_width + pad;
  let height = look.height;
  let scale = look.dpi as f32 / 96.0;
  let mut canvas = Canvas::new(width.max(1) as usize, height.max(1) as usize)?;
  canvas.with_font(TEXT_FONTS, text_px, FW_NORMAL, |canvas| canvas.text(&look.text, text_left, 0, width, height, DT_LEFT))?;
  let fan = Fan::new(icon_px as f32, pad as f32, ((height - icon_px) / 2) as f32);
  // Only the number takes the air's color; the fan keeps the taskbar's
  let (plain, number_color) = (theme::paint(look.light, false), level_color(look.light, look.level));
  let strength = if look.dim { 0.5 } else { 1.0 };
  // The hover highlight: like the taskbar's own, a little inside its height, rounded
  let (highlight, highlight_alpha) = taskbar::highlight(look.light);
  let (inset, corner) = (size(4) as f32, size(4) as f32);
  // "Zz" on the fan's bottom right corner, at full strength, with a thin gap cut around it (as on
  // the mouse battery strip, at the same place for the same size)
  let below_middle = scaled((look.icon * 5 + 8) / 16, look.dpi);
  let sleep = if look.asleep {
    Some(Sleep::draw(look.dpi, (pad + icon_px) as f32 - size(2) as f32, height as f32 / 2.0 + below_middle as f32)?)
  } else {
    None
  };
  let badge_gap = 1.5 * scale;
  let columns = canvas.width;
  for (index, pixel) in canvas.pixels().chunks_exact_mut(4).enumerate() {
    let (x, y) = ((index % columns) as i32, (index / columns) as i32);
    let (px, py) = (x as f32 + 0.5, y as f32 + 0.5);
    let (badge_cover, gap_cover) = match &sleep {
      Some(sleep) => (sleep.cover(x, y), sleep.near(x, y, badge_gap)),
      None => (0.0, 0.0),
    };
    let (ink, color) = if x < text_left { (fan.cover(px, py), plain) } else { (pixel[2] as f32 / 255.0, number_color) };
    let cover = ink * strength * (1.0 - gap_cover);
    let background = if look.hover {
      highlight_alpha * rounded_box(px, py, 0.0, inset, width as f32, height as f32 - inset, corner)
    } else {
      0.0
    };
    // The fan and number over the highlight, then the badge over both
    let under = cover + background * (1.0 - cover);
    let alpha = badge_cover + under * (1.0 - badge_cover);
    if alpha < 1.0 / 255.0 {
      pixel.copy_from_slice(&[0, 0, 0, 1]);
      continue;
    }
    let channel = |part: usize| {
      let below = color[part] as f32 * cover + highlight[part] as f32 * background * (1.0 - cover);
      (plain[part] as f32 * badge_cover + below * (1.0 - badge_cover)).round().clamp(0.0, 255.0) as u8
    };
    pixel[0] = channel(2);
    pixel[1] = channel(1);
    pixel[2] = channel(0);
    pixel[3] = (alpha * 255.0).round().clamp(1.0, 255.0) as u8;
  }
  Some(canvas)
}
