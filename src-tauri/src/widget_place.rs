// Where SyncR's desktop widgets (the Hardware widget, the Spotify widget) live: the desktop's icon
// view they sit in (or the screen when "always on top"), their monitors and those monitors' scale,
// and whether a full-screen app is in front of them.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use std::ptr::{null, null_mut};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows_sys::Win32::Graphics::Gdi::{
  EnumDisplayMonitors, GetMonitorInfoW, MonitorFromPoint, ScreenToClient, HDC, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST,
  MONITOR_DEFAULTTONULL, MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetParent, GetSystemMetrics, GetWindowLongW, GetWindowRect, IsIconic, IsWindowVisible,
  IsZoomed, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, SM_CMONITORS, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, WS_CAPTION, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
  WS_EX_TRANSPARENT,
};

pub const MARGIN: f32 = 16.0; // from the monitor's edges, the first time (DIPs)

// The desktop's icon view, which a widget lives in: inside "Progman", or on older Windows (after
// a wallpaper change) inside one of the "WorkerW" windows
pub fn desktop() -> HWND {
  unsafe {
    let view_class = wide("SHELLDLL_DefView");
    let progman = FindWindowW(wide("Progman").as_ptr(), null());
    if !progman.is_null() {
      let view = FindWindowExW(progman, null_mut(), view_class.as_ptr(), null());
      if !view.is_null() {
        return view;
      }
    }
    let worker_class = wide("WorkerW");
    let mut worker: HWND = null_mut();
    loop {
      worker = FindWindowExW(null_mut(), worker, worker_class.as_ptr(), null());
      if worker.is_null() {
        return null_mut();
      }
      let view = FindWindowExW(worker, null_mut(), view_class.as_ptr(), null());
      if !view.is_null() {
        return view;
      }
    }
  }
}

// Screen pixels → inside the desktop (no parent: the screen's own)
pub fn to_parent(parent: HWND, (x, y): (i32, i32)) -> POINT {
  let mut point = POINT { x, y };
  if !parent.is_null() {
    unsafe { ScreenToClient(parent, &mut point) };
  }
  point
}

// A window's top left on screen
pub fn window_place(window: HWND) -> Option<(i32, i32)> {
  let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  (unsafe { GetWindowRect(window, &mut rect) } != 0).then_some((rect.left, rect.top))
}

// A point just inside the widget's corner is on a monitor (a few pixels, so a widget pushed to an
// edge still counts)
pub fn on_a_monitor(x: i32, y: i32) -> bool {
  !unsafe { MonitorFromPoint(POINT { x: x + 8, y: y + 8 }, MONITOR_DEFAULTTONULL) }.is_null()
}

// Where a widget goes now (screen pixels, top left), checked every second and when monitors
// change. The place the user left it (`saved`) is never replaced by a stand-in: while its monitor
// is gone (asleep, unplugged, a game's resolution) the widget waits at `fallback` ("away"), and
// goes back once that monitor is there again.
pub struct Placed {
  pub at: (i32, i32),
  pub moved: bool, // it must be put there (new, or moved away or back)
  pub away: bool,  // it's at `fallback` because the saved place is on no monitor
}

pub fn place_now(here: Option<(i32, i32)>, saved: Option<(i32, i32)>, away: bool, fallback: impl Fn() -> (i32, i32)) -> Placed {
  let shown = saved.filter(|&(x, y)| on_a_monitor(x, y));
  match (here, shown) {
    // New: the saved place, else the first-time corner (away only if there was a saved place)
    (None, Some(at)) => Placed { at, moved: true, away: false },
    (None, None) => Placed { at: fallback(), moved: true, away: saved.is_some() },
    // Its monitor is back
    (Some(_), Some(at)) if away => Placed { at, moved: true, away: false },
    // Its corner is on no monitor (a monitor went, or the desktop shifted after a change)
    (Some((x, y)), _) if !on_a_monitor(x, y) => Placed { at: fallback(), moved: true, away: true },
    (Some(at), _) => Placed { at, moved: false, away },
  }
}

// Let go after a drag: a widget whose corner is on no monitor (pushed past an edge, or into the
// gap between two monitors) is pushed back inside the nearest one's work area, so the place saved
// is one it can come back to. Its place on screen, after that.
pub fn keep_inside(window: HWND) -> Option<(i32, i32)> {
  let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  if unsafe { GetWindowRect(window, &mut rect) } == 0 {
    return None;
  }
  if on_a_monitor(rect.left, rect.top) {
    return Some((rect.left, rect.top));
  }
  let monitor = unsafe { MonitorFromPoint(POINT { x: rect.left + 8, y: rect.top + 8 }, MONITOR_DEFAULTTONEAREST) };
  let work = work_area(monitor)?;
  let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
  // The left and top edges win when it's bigger than the room
  let x = rect.left.min(work.right - width).max(work.left);
  let y = rect.top.min(work.bottom - height).max(work.top);
  let corner = to_parent(unsafe { GetParent(window) }, (x, y));
  unsafe { SetWindowPos(window, null_mut(), corner.x, corner.y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) };
  Some((x, y))
}

pub fn main_monitor() -> HMONITOR {
  unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }
}

// A monitor's room without its taskbars (screen pixels)
pub fn work_area(monitor: HMONITOR) -> Option<RECT> {
  monitor_info(monitor).map(|info| info.rcWork)
}

fn monitor_info(monitor: HMONITOR) -> Option<MONITORINFO> {
  let empty = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, rcMonitor: empty, rcWork: empty, dwFlags: 0 };
  // info has its size set, as Windows asks
  (unsafe { GetMonitorInfoW(monitor, &mut info) } != 0).then_some(info)
}

// "Hide during full screen": a full-screen app (a game, a video, a browser in F11) in front on the
// widget's monitor: where it is, else its saved place, else where it would first go (`first`).
pub fn full_screen_near(here: Option<(i32, i32)>, saved: Option<(i32, i32)>, first: impl Fn() -> (i32, i32)) -> bool {
  let (x, y) = here.or(saved.filter(|&(x, y)| on_a_monitor(x, y))).unwrap_or_else(first);
  full_screen_on(monitor_at(x, y))
}

// The monitor a widget's corner is on (the nearest one)
pub fn monitor_at(x: i32, y: i32) -> HMONITOR {
  unsafe { MonitorFromPoint(POINT { x: x + 8, y: y + 8 }, MONITOR_DEFAULTTONEAREST) }
}

pub fn monitor_count() -> i32 {
  unsafe { GetSystemMetrics(SM_CMONITORS) }
}

// "Float during full screen" (the Spotify strip): a full-screen app in front on the main monitor
// hides its taskbar, and the strip with it, so the widget floats on another monitor meanwhile: the
// saved place's, if that's another one, else the nearest one (middle to middle). Never one with a
// full-screen app of its own. None: nothing full screen on the main monitor, or no monitor free.
pub fn float_monitor(saved: Option<(i32, i32)>) -> Option<HMONITOR> {
  let main = main_monitor();
  if monitor_count() < 2 || !full_screen_on(main) {
    return None;
  }
  let free: Vec<HMONITOR> = monitors().into_iter().filter(|&monitor| monitor != main && !full_screen_on(monitor)).collect();
  let saved = saved.filter(|&(x, y)| on_a_monitor(x, y)).map(|(x, y)| monitor_at(x, y));
  if let Some(monitor) = saved.filter(|monitor| free.contains(monitor)) {
    return Some(monitor);
  }
  nearest(main, free)
}

// The other monitor (with several, the nearest one). None: there's only this one.
pub fn other_monitor(monitor: HMONITOR) -> Option<HMONITOR> {
  nearest(monitor, monitors().into_iter().filter(|&other| other != monitor).collect())
}

// Middle to middle
fn nearest(from: HMONITOR, among: Vec<HMONITOR>) -> Option<HMONITOR> {
  let middle = |monitor: HMONITOR| monitor_info(monitor).map(|info| (info.rcMonitor.left + info.rcMonitor.right, info.rcMonitor.top + info.rcMonitor.bottom));
  let (from_x, from_y) = middle(from)?;
  among.into_iter().min_by_key(|&monitor| middle(monitor).map_or(i64::MAX, |(x, y)| ((x - from_x) as i64).pow(2) + ((y - from_y) as i64).pow(2)))
}

fn monitors() -> Vec<HMONITOR> {
  let mut monitors: Vec<HMONITOR> = Vec::new();
  // monitors outlives the call, which calls each_monitor once per monitor
  unsafe { EnumDisplayMonitors(null_mut(), null(), Some(each_monitor), &mut monitors as *mut Vec<HMONITOR> as LPARAM) };
  monitors
}

unsafe extern "system" fn each_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, lparam: LPARAM) -> BOOL {
  // lparam is the list in monitors(), alive for the whole EnumDisplayMonitors call
  let monitors = unsafe { &mut *(lparam as *mut Vec<HMONITOR>) };
  monitors.push(monitor);
  1
}

// A full-screen app in front on this monitor, or the black screen over it (black_screen.rs)
pub fn full_screen_on(monitor: HMONITOR) -> bool {
  let Some(info) = monitor_info(monitor) else { return false };
  if crate::black_screen::covers(&info.rcMonitor) {
    return true;
  }
  full_screen_window(monitor).is_some()
}

// The full-screen app's window in front on this monitor
pub fn full_screen_window(monitor: HMONITOR) -> Option<HWND> {
  let mut look = FullScreen { area: monitor_info(monitor)?.rcMonitor, found: null_mut() };
  // look outlives the call, which calls each_window once per window, front to back
  unsafe { EnumWindows(Some(each_window), &mut look as *mut FullScreen as LPARAM) };
  (!look.found.is_null()).then_some(look.found)
}

// The whole monitor (screen pixels)
pub fn whole_area(monitor: HMONITOR) -> Option<RECT> {
  monitor_info(monitor).map(|info| info.rcMonitor)
}

// A window is on this monitor, by its visible frame. Its invisible borders reach 7 to 12 pixels onto
// the next monitor, and some frames 1 pixel: counted, a window beside a game would cover it.
fn is_on(frame: &RECT, monitor: &RECT) -> bool {
  const LEAST: i32 = 8;
  let wide = frame.right.min(monitor.right) - frame.left.max(monitor.left);
  let high = frame.bottom.min(monitor.bottom) - frame.top.max(monitor.top);
  wide >= LEAST && high >= LEAST
}

const LOOKED_PAST: u32 = WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT;

// Not hidden, minimized or on another virtual desktop
pub fn on_screen(window: HWND) -> bool {
  let mut cloaked: u32 = 0;
  // cloaked has room for the u32 Windows writes; Windows checks the window's handle itself
  unsafe {
    IsWindowVisible(window) != 0
      && IsIconic(window) == 0
      && !(DwmGetWindowAttribute(window, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as *mut _, size_of::<u32>() as u32) == 0 && cloaked != 0)
  }
}

// Whether another window hides this part of a window (screen pixels). Looked past: tool windows and
// click-through ones, as for full screen.
pub fn covered(window: HWND, part: &RECT) -> bool {
  let mut look = Cover { window, part: *part, found: false };
  // look outlives the call, which calls each_above once per window, front to back
  unsafe { EnumWindows(Some(each_above), &mut look as *mut Cover as LPARAM) };
  look.found
}

struct Cover {
  window: HWND,
  part: RECT,
  found: bool,
}

unsafe extern "system" fn each_above(window: HWND, lparam: LPARAM) -> BOOL {
  // lparam is the Cover above, alive for the whole EnumWindows call
  let look = unsafe { &mut *(lparam as *mut Cover) };
  if window == look.window {
    return 0;
  }
  if !on_screen(window) || unsafe { GetWindowLongW(window, GWL_EXSTYLE) } as u32 & LOOKED_PAST != 0 {
    return 1;
  }
  let part = look.part;
  look.found = crate::window_layout::frame(window)
    .is_some_and(|frame| frame.left < part.right && frame.right > part.left && frame.top < part.bottom && frame.bottom > part.top);
  BOOL::from(!look.found)
}

struct FullScreen {
  area: RECT, // the monitor
  found: HWND, // null: none
}

// Front to back: the first window on the monitor that covers all of it, before any ordinary one.
// So a game stays "in front" on its monitor while the mouse works on another one. Looked past:
// hidden windows (minimized, on another virtual desktop), tool windows (SyncR's widgets, menus,
// tooltips), click-through ones (game overlays, often as big as the screen) and small ones kept on
// top (another widget). A maximized window with a title bar covers it all when the taskbar hides
// itself: ordinary, not full screen. The desktop is the end.
unsafe extern "system" fn each_window(window: HWND, lparam: LPARAM) -> BOOL {
  // lparam is the FullScreen above, alive for the whole EnumWindows call
  let look = unsafe { &mut *(lparam as *mut FullScreen) };
  unsafe {
    let extended = GetWindowLongW(window, GWL_EXSTYLE) as u32;
    if !on_screen(window) || extended & LOOKED_PAST != 0 {
      return 1;
    }
    let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    if GetWindowRect(window, &mut rect) == 0 {
      return 1;
    }
    let area = look.area;
    if !is_on(&crate::window_layout::frame(window).unwrap_or(rect), &area) {
      return 1;
    }
    let mut class = [0u16; 16];
    let length = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
    let class = String::from_utf16_lossy(&class[..length]);
    if class == "Progman" || class == "WorkerW" {
      return 0;
    }
    let covers = rect.left <= area.left && rect.top <= area.top && rect.right >= area.right && rect.bottom >= area.bottom;
    let titled = GetWindowLongW(window, GWL_STYLE) as u32 & WS_CAPTION == WS_CAPTION;
    if covers && !(IsZoomed(window) != 0 && titled) {
      look.found = window;
      return 0;
    }
    if !covers && extended & WS_EX_TOPMOST != 0 {
      return 1;
    }
    0
  }
}

// MARGIN on this monitor, in its pixels
pub fn margin(monitor: HMONITOR) -> i32 {
  (MARGIN * monitor_dpi(monitor) as f32 / 96.0).round() as i32
}

// The scale where a widget's corner is (its nearest monitor)
pub fn dpi_at(x: i32, y: i32) -> u32 {
  monitor_dpi(unsafe { MonitorFromPoint(POINT { x: x + 8, y: y + 8 }, MONITOR_DEFAULTTONEAREST) })
}

pub fn monitor_dpi(monitor: HMONITOR) -> u32 {
  let (mut x, mut y) = (0u32, 0u32);
  // monitor comes from MonitorFrom…, which never gives an invalid one with these flags
  let ok = unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut x, &mut y) } == 0;
  if ok && x > 0 {
    x
  } else {
    96
  }
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  // On whatever this PC has: another monitor, or none when it's the only one
  #[test]
  fn the_other_monitor_is_another_one() {
    let all = monitors();
    for &monitor in &all {
      let other = other_monitor(monitor);
      assert_eq!(other.is_some(), all.len() > 1);
      assert!(other.is_none_or(|other| other != monitor && all.contains(&other)));
    }
  }

  #[test]
  fn a_window_beside_a_monitor_is_not_on_it() {
    let rect = |left, top, right, bottom| RECT { left, top, right, bottom };
    let monitor = rect(0, 0, 3840, 2160);
    // On the next monitor: exactly beside, or 1 pixel over
    assert!(!is_on(&rect(3840, 0, 6400, 1380), &monitor));
    assert!(!is_on(&rect(3839, 302, 5598, 1381), &monitor));
    // Half over, inside, and full screen
    assert!(is_on(&rect(3000, 302, 5598, 1381), &monitor));
    assert!(is_on(&rect(100, 100, 700, 500), &monitor));
    assert!(is_on(&monitor, &monitor));
  }
}
