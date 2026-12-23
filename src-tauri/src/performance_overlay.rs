// The Performance overlay module (PC, Settings → Performance overlay, performanceOverlay.ts): over a
// full-screen game, one small line with its frames per second, "160 | 80": all the pictures shown,
// then, when some are generated (DLSS and such), only the game's real ones.
// Look: .claude/mockups/performance-overlay.html, A.
// The admin helper counts the pictures (hardware-helper/src/frames.rs, asked through helper::Frames):
// nothing is put inside the game. It listens only while a game is there.
// A game: the app that fills its screen, isn't a browser or a video player (NOT_GAMES), and shows
// pictures all the time. It stays the game while the user works on another screen, as long as
// nothing covers it.
// The line is a window of its own above the others, see-through, that lets every click through and
// never takes the focus.
// Its own thread, with a hidden window that looks for a game each second: it runs only while the
// module is on.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::hardware::helper::{Count, Frames};
use crate::hardware::widget::{color, text_baseline};
use crate::mouse_battery::gdi::Canvas;
use crate::widget_place::{full_screen_window, monitor_dpi, whole_area};
use crate::window_layout::{class_name, program};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use windows::Win32::Graphics::Direct2D::Common::{D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_PIXEL_FORMAT, D2D_RECT_F};
use windows::Win32::Graphics::Direct2D::{
  D2D1CreateFactory, ID2D1Factory, D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT,
  D2D1_RENDER_TARGET_PROPERTIES, D2D1_RENDER_TARGET_TYPE_SOFTWARE, D2D1_RENDER_TARGET_USAGE_NONE, D2D1_ROUNDED_RECT,
  D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE,
};
use windows::Win32::Graphics::DirectWrite::{
  DWriteCreateFactory, IDWriteFactory, IDWriteTextFormat, IDWriteTextLayout, DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL,
  DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT, DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_WEIGHT_SEMI_BOLD, DWRITE_LINE_METRICS, DWRITE_TEXT_METRICS,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{MonitorFromWindow, AC_SRC_ALPHA, AC_SRC_OVER, BLENDFUNCTION, HMONITOR, MONITOR_DEFAULTTONEAREST};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW, GetAncestor, GetForegroundWindow, GetMessageW,
  GetWindowThreadProcessId, PostMessageW, PostQuitMessage, RegisterClassExW, SetTimer, SetWindowPos, ShowWindow, TranslateMessage, UpdateLayeredWindow,
  GA_ROOT, HWND_TOPMOST, MSG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, ULW_ALPHA, WM_CLOSE, WM_DESTROY, WM_TIMER, WNDCLASSEXW,
  WNDPROC, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const TIMER: usize = 1;
const LOOK_EVERY: u32 = 1000; // ms between looks for a game
const COUNT_EVERY: u32 = 500; // ms between two numbers, while there is one
const RAISE_EVERY: u32 = 4; // numbers between two times it's put back on top (2 s)
const LEAST: f64 = 10.0; // pictures a second to count as a game: a still page shows almost none
const CONTROLLER_CLASS: &str = "SyncROverlayControl";
const OVERLAY_CLASS: &str = "SyncROverlay";

// Full screen too, but not games (lower case): browsers, video players, Windows' own, and apps
// often used full screen
const NOT_GAMES: [&str; 47] = [
  "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "opera_gx.exe", "vivaldi.exe", "arc.exe", "zen.exe", "librewolf.exe",
  "waterfox.exe", "floorp.exe", "thorium.exe", "chromium.exe",
  "vlc.exe", "mpv.exe", "mpvnet.exe", "mpc-hc.exe", "mpc-hc64.exe", "mpc-be.exe", "mpc-be64.exe", "potplayer.exe", "potplayermini.exe",
  "potplayermini64.exe", "wmplayer.exe", "microsoft.media.player.exe", "video.ui.exe", "kodi.exe", "plex.exe", "stremio.exe", "smplayer.exe", "netflix.exe",
  "explorer.exe", "applicationframehost.exe", "searchhost.exe", "startmenuexperiencehost.exe", "shellexperiencehost.exe", "lockapp.exe",
  "snippingtool.exe", "screenclippinghost.exe", "photos.exe",
  "steamwebhelper.exe", "discord.exe", "spotify.exe", "powerpnt.exe", "code.exe", "obs64.exe",
];

// The look, in CSS pixels (DIPs)
const FONT: &str = "Segoe UI";
const FONT_SIZE: f32 = 15.0;
const HEIGHT: f32 = 24.0;
const PAD_SIDE: f32 = 9.0;
const GAP: f32 = 7.0; // on each side of the thin line
const SEPARATOR: f32 = 12.0; // its height
const RADIUS: f32 = 8.0;
const LEAST_WIDTHS: [f32; 2] = [26.0, 17.0]; // three digits, two digits
const FROM_EDGE: f32 = 12.0; // from the screen's corner
const BACKGROUND: (u32, f32) = (0x161616, 0.8); // --bg
const TEXT: u32 = 0xe4e4e4;
const REAL: u32 = 0x9a9a9a;
const LINE: (u32, f32) = (0xffffff, 0.28);

// The settings from the page (performanceOverlay.ts)
#[derive(serde::Deserialize)]
pub struct Config {
  on: bool,
}

// The thread's hidden window (0: none yet), and the number of the latest start or stop (a thread
// that comes up after a newer one closes itself)
struct Shared {
  on: bool,
  controller: isize,
  starts: u64,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared { on: false, controller: 0, starts: 0 });

fn lock() -> MutexGuard<'static, Shared> {
  SHARED.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
pub fn performance_overlay_config(config: Config) {
  let mut shared = lock();
  if shared.on == config.on {
    return;
  }
  shared.on = config.on;
  shared.starts += 1;
  if config.on {
    let start = shared.starts;
    std::thread::spawn(move || run(start));
    return;
  }
  let controller = std::mem::take(&mut shared.controller);
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
  }
}

// --- The game ---

struct Game {
  window: HWND,
  program: u32,
  playing: bool, // it has shown enough pictures once
  split: Split,
  widths: [f32; 2], // the widest each number has been (DIPs), so the box stays still
}

// Whether the real frames have their own number: only when some are generated. Two answers in a row
// must say so, as both counts move a little on their own.
#[derive(Default)]
struct Split {
  on: bool,
  against: u32, // answers in a row that say otherwise
  real: f64,    // the last known
}

impl Split {
  fn real(&mut self, count: &Count) -> Option<f64> {
    // Generated frames at least double the pictures; under 1.3 it's only two counts that differ
    let generated = count.real.is_some_and(|real| real > 0.0 && count.shown / real >= 1.3);
    self.against = if generated == self.on { 0 } else { self.against + 1 };
    if self.against == 2 {
      (self.on, self.against) = (generated, 0);
    }
    self.real = count.real.unwrap_or(self.real);
    self.on.then_some(self.real)
  }
}

// The game on screen and its program: the window in front, else the one already followed
fn find_game(followed: Option<HWND>) -> Option<(HWND, u32)> {
  let front = unsafe { GetForegroundWindow() };
  [Some(front), followed].into_iter().flatten().filter(|window| !window.is_null()).find_map(|window| {
    // Windows checks the window's handle itself
    let window = unsafe { GetAncestor(window, GA_ROOT) };
    (!window.is_null() && full_screen_window(monitor_of(window)) == Some(window)).then_some(())?;
    Some((window, game_program(window)?))
  })
}

fn monitor_of(window: HWND) -> HMONITOR {
  unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) }
}

// None: SyncR itself, or an app that is no game
fn game_program(window: HWND) -> Option<u32> {
  // A Windows app: another program draws its frame, the app is inside
  let inside = if class_name(window) == "ApplicationFrameWindow" {
    // both names end in 0
    unsafe { FindWindowExW(window, null_mut(), wide("Windows.UI.Core.CoreWindow").as_ptr(), null()) }
  } else {
    window
  };
  let mut id = 0u32;
  // id receives the program's number; Windows checks the window's handle itself
  unsafe { GetWindowThreadProcessId(inside, &mut id) };
  if id == 0 || id == unsafe { GetCurrentProcessId() } {
    return None;
  }
  // No name: a game whose anti-cheat refuses to say (the apps of the list always do)
  let excluded = program(inside).is_some_and(|(exe, _)| not_a_game(&exe));
  (!excluded).then_some(id)
}

fn not_a_game(exe: &str) -> bool {
  let exe = exe.to_lowercase();
  exe.ends_with(".scr") || NOT_GAMES.contains(&exe.as_str())
}

// --- Its thread ---

// Only the overlay's thread touches it
struct Local {
  controller: HWND,
  every: u32, // the timer's ms
  frames: Frames,
  game: Option<Game>,
  overlay: HWND, // null: not made yet
  painter: Option<Painter>,
  shown: Option<Shown>, // None: hidden
}

struct Shown {
  look: Look,
  corner: (i32, i32),
  front: isize, // the window in front when it was last put on top
  age: u32,     // numbers since then
}

#[derive(Clone, PartialEq)]
struct Look {
  total: String,
  real: Option<String>,
  scale: f32,
}

thread_local! {
  static LOCAL: RefCell<Option<Local>> = const { RefCell::new(None) };
}

fn run(start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let (controller_class, overlay_class) = (wide(CONTROLLER_CLASS), wide(OVERLAY_CLASS));
    register(instance, &controller_class, Some(controller_proc));
    register(instance, &overlay_class, Some(DefWindowProcW));
    // Hidden and never shown
    let controller =
      CreateWindowExW(WS_EX_TOOLWINDOW, controller_class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), instance, null());
    if controller.is_null() {
      return;
    }
    {
      let mut shared = lock();
      if shared.starts != start {
        drop(shared);
        DestroyWindow(controller);
        return;
      }
      shared.controller = controller as isize;
    }
    LOCAL.with(|local| {
      *local.borrow_mut() =
        Some(Local { controller, every: 0, frames: Frames::default(), game: None, overlay: null_mut(), painter: Painter::new(), shown: None });
    });
    tick();
    let mut message: MSG = std::mem::zeroed();
    while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
      TranslateMessage(&message);
      DispatchMessageW(&message);
    }
  }
}

// Fails harmlessly when an earlier start already registered it
unsafe fn register(instance: windows_sys::Win32::Foundation::HMODULE, class: &[u16], procedure: WNDPROC) {
  let info =
    WNDCLASSEXW { cbSize: size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: procedure, hInstance: instance, lpszClassName: class.as_ptr(), ..Default::default() };
  unsafe { RegisterClassExW(&info) };
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_TIMER => {
      tick();
      0
    }
    WM_CLOSE => {
      // Also closes the pipe: the helper stops listening
      let local = LOCAL.with(|local| local.try_borrow_mut().ok().and_then(|mut local| local.take()));
      unsafe {
        if let Some(local) = local.filter(|local| !local.overlay.is_null()) {
          DestroyWindow(local.overlay);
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

fn tick() {
  LOCAL.with(|local| {
    // Busy already (Windows can call in while a window is made or moved): the next one does it
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let Some(local) = local.as_mut() else { return };
    if !local.count() {
      local.hide();
    }
    let every = if local.game.is_some() { COUNT_EVERY } else { LOOK_EVERY };
    if every != local.every {
      unsafe { SetTimer(local.controller, TIMER, every, None) };
      local.every = every;
    }
  });
}

impl Local {
  // false: nothing to show now
  fn count(&mut self) -> bool {
    let Some((window, program)) = find_game(self.game.as_ref().map(|game| game.window)) else {
      self.game = None;
      self.frames.rest();
      return false;
    };
    if !self.game.as_ref().is_some_and(|game| (game.window, game.program) == (window, program)) {
      self.game = Some(Game { window, program, playing: false, split: Split::default(), widths: LEAST_WIDTHS });
    }
    // None: a loading screen, or the helper isn't there (its row in Settings says so)
    let Some(count) = self.frames.count(program) else { return false };
    let Some(game) = self.game.as_mut() else { return false };
    let real = game.split.real(&count);
    game.playing |= count.shown >= LEAST;
    game.playing && self.show(window, count.shown, real).is_some()
  }

  fn show(&mut self, window: HWND, total: f64, real: Option<f64>) -> Option<()> {
    let monitor = monitor_of(window);
    let area = whole_area(monitor)?;
    let scale = monitor_dpi(monitor) as f32 / 96.0;
    let edge = (FROM_EDGE * scale).round() as i32;
    let corner = (area.left + edge, area.top + edge);
    let look = Look { total: format!("{total:.0}"), real: real.map(|real| format!("{real:.0}")), scale };

    if self.overlay.is_null() {
      let class = wide(OVERLAY_CLASS);
      let extended = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
      // class ends in 0; the window belongs to this thread, which destroys it when it stops
      self.overlay =
        unsafe { CreateWindowExW(extended, class.as_ptr(), null(), WS_POPUP, 0, 0, 0, 0, null_mut(), null_mut(), GetModuleHandleW(null()), null()) };
      if self.overlay.is_null() {
        return None;
      }
    }
    if !self.shown.as_ref().is_some_and(|shown| shown.look == look && shown.corner == corner) {
      let picture = self.painter.as_ref()?.draw(&look, &mut self.game.as_mut()?.widths)?;
      let size = SIZE { cx: picture.width as i32, cy: picture.height as i32 };
      let (place, source) = (POINT { x: corner.0, y: corner.1 }, POINT { x: 0, y: 0 });
      let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
      // picture lives until after the call; the window is this thread's
      if unsafe { UpdateLayeredWindow(self.overlay, null_mut(), &place, &size, picture.dc, &source, 0, &blend, ULW_ALPHA) } == 0 {
        return None;
      }
    }
    // Windows keeps all "on top" windows in one layer, where the latest one shown wins: back to its
    // top when another window came to the front, and now and then
    let front = unsafe { GetForegroundWindow() } as isize;
    let age = self.shown.as_ref().filter(|shown| shown.front == front && shown.age < RAISE_EVERY).map(|shown| shown.age);
    if age.is_none() {
      unsafe { SetWindowPos(self.overlay, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW) };
    }
    self.shown = Some(Shown { look, corner, front, age: age.unwrap_or(0) + 1 });
    Some(())
  }

  fn hide(&mut self) {
    if self.shown.take().is_some() {
      unsafe { ShowWindow(self.overlay, SW_HIDE) };
    }
  }
}

// --- Drawing ---

// Direct2D and DirectWrite, made once per thread
struct Painter {
  d2d: ID2D1Factory,
  write: IDWriteFactory,
  total: IDWriteTextFormat,
  real: IDWriteTextFormat,
}

struct Text {
  layout: IDWriteTextLayout,
  width: f32,
  baseline: f32, // from its top (DIPs)
}

impl Painter {
  fn new() -> Option<Painter> {
    unsafe {
      let d2d: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None).ok()?;
      let write: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).ok()?;
      let (font, locale) = (wide(FONT), wide("en-us"));
      let format = |weight: DWRITE_FONT_WEIGHT| {
        let (font, locale) = (windows::core::PCWSTR(font.as_ptr()), windows::core::PCWSTR(locale.as_ptr()));
        write.CreateTextFormat(font, None, weight, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, FONT_SIZE, locale).ok()
      };
      let (total, real) = (format(DWRITE_FONT_WEIGHT_SEMI_BOLD)?, format(DWRITE_FONT_WEIGHT_NORMAL)?);
      Some(Painter { d2d, write, total, real })
    }
  }

  fn text(&self, text: &str, format: &IDWriteTextFormat) -> Option<Text> {
    let text: Vec<u16> = text.encode_utf16().collect();
    unsafe {
      let layout = self.write.CreateTextLayout(&text, format, 1_000.0, 100.0).ok()?;
      let mut metrics = DWRITE_TEXT_METRICS::default();
      layout.GetMetrics(&mut metrics).ok()?;
      let mut lines = [DWRITE_LINE_METRICS::default(); 1];
      let mut count = 0;
      let _ = layout.GetLineMetrics(Some(&mut lines), &mut count); // one line
      Some(Text { layout, width: metrics.width, baseline: lines[0].baseline })
    }
  }

  // The line as a see-through picture. widths: each number's room, which grows with it.
  fn draw(&self, look: &Look, widths: &mut [f32; 2]) -> Option<Canvas> {
    let scale = look.scale;
    let snap = |dips: f32| (dips * scale).round() / scale;
    // Each number at the right end of its room
    let mut texts: Vec<(Text, f32, u32)> = Vec::new();
    let mut line = None; // the thin line's left side
    let mut x = PAD_SIDE;
    let numbers = [Some((&look.total, &self.total, TEXT)), look.real.as_ref().map(|real| (real, &self.real, REAL))];
    for (index, (number, format, ink)) in numbers.into_iter().flatten().enumerate() {
      if index > 0 {
        line = Some(snap(x + GAP));
        x += GAP + 1.0 + GAP;
      }
      let text = self.text(number, format)?;
      let width = widths.get_mut(index)?;
      *width = width.max(text.width);
      x += *width;
      texts.push((text, x, ink));
    }
    let pixels = |dips: f32| (dips * scale - 0.001).ceil() as usize; // up to a whole pixel
    let canvas = Canvas::new(pixels(x + PAD_SIDE), pixels(HEIGHT))?;
    let (width, height) = (canvas.width as f32 / scale, canvas.height as f32 / scale);
    let baseline = text_baseline(FONT_SIZE, HEIGHT, scale, true) / scale;
    unsafe {
      let properties = D2D1_RENDER_TARGET_PROPERTIES {
        r#type: D2D1_RENDER_TARGET_TYPE_SOFTWARE,
        pixelFormat: D2D1_PIXEL_FORMAT { format: DXGI_FORMAT_B8G8R8A8_UNORM, alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED },
        dpiX: 96.0 * scale,
        dpiY: 96.0 * scale,
        usage: D2D1_RENDER_TARGET_USAGE_NONE,
        minLevel: D2D1_FEATURE_LEVEL_DEFAULT,
      };
      let target = self.d2d.CreateDCRenderTarget(&properties).ok()?;
      let area = windows::Win32::Foundation::RECT { left: 0, top: 0, right: canvas.width as i32, bottom: canvas.height as i32 };
      target.BindDC(windows::Win32::Graphics::Gdi::HDC(canvas.dc), &area).ok()?;
      let brush = |rgb: u32, alpha: f32| target.CreateSolidColorBrush(&color(rgb, alpha), None).ok();
      let (background, thin) = (brush(BACKGROUND.0, BACKGROUND.1)?, brush(LINE.0, LINE.1)?);
      target.BeginDraw();
      target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
      target.Clear(Some(&D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.0 }));
      let rect = D2D_RECT_F { left: 0.0, top: 0.0, right: width, bottom: height };
      target.FillRoundedRectangle(&D2D1_ROUNDED_RECT { rect, radiusX: RADIUS, radiusY: RADIUS }, &background);
      if let Some(left) = line {
        let top = snap((HEIGHT - SEPARATOR) / 2.0);
        // One pixel wide at any scale
        target.FillRectangle(&D2D_RECT_F { left, top, right: left + 1.0 / scale, bottom: top + snap(SEPARATOR) }, &thin);
      }
      for (text, right, ink) in &texts {
        // On a whole pixel, an exact half going left, as the browser does
        let left = ((right - text.width) * scale - 0.5).ceil() / scale;
        let origin = windows_numerics::Vector2 { X: left, Y: baseline - text.baseline };
        target.DrawTextLayout(origin, &text.layout, &brush(*ink, 1.0)?, D2D1_DRAW_TEXT_OPTIONS_NONE);
      }
      target.EndDraw(None, None).ok()?;
    }
    Some(canvas)
  }
}

fn wide(text: &str) -> Vec<u16> {
  text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn real_frames_show_only_when_some_are_generated() {
    let mut split = Split::default();
    let mut real = |shown: f64, real: Option<f64>| split.real(&Count { shown, real });
    // Not known, or as many as shown (the two counts differ a little)
    assert_eq!(real(60.0, None), None);
    assert_eq!(real(41.0, Some(40.0)), None);
    // Frame generation turned on: from the second answer
    assert_eq!(real(80.0, Some(40.0)), None);
    assert_eq!(real(80.0, Some(40.0)), Some(40.0));
    // One odd answer changes nothing, an unknown one keeps the last number
    assert_eq!(real(80.0, None), Some(40.0));
    assert_eq!(real(80.0, Some(41.0)), Some(41.0));
    // Off again
    assert_eq!(real(40.0, Some(40.0)), Some(40.0));
    assert_eq!(real(40.0, Some(40.0)), None);
  }

  #[test]
  fn knows_what_is_no_game() {
    assert!(not_a_game("Chrome.exe") && not_a_game("VLC.exe") && not_a_game("Bubbles.scr"));
    assert!(!not_a_game("larp.exe") && !not_a_game("PathOfExileSteam.exe"));
    assert!(NOT_GAMES.iter().all(|exe| *exe == exe.to_lowercase()));
  }

  // 76 × 24 with both numbers, 44 alone (the mockup), and a box that never gets narrower in a game
  #[test]
  fn is_as_big_as_the_mockup() {
    let painter = Painter::new().unwrap();
    let mut widths = LEAST_WIDTHS;
    let mut size = |total: &str, real: Option<&str>, scale: f32| {
      let picture = painter.draw(&Look { total: total.into(), real: real.map(Into::into), scale }, &mut widths).unwrap();
      (picture.width, picture.height)
    };
    assert_eq!(size("160", Some("80"), 1.0), (76, 24));
    assert_eq!(size("160", None, 1.0), (44, 24));
    assert_eq!(size("9", None, 1.5), (66, 36));
    let wide = size("1240", None, 1.0);
    assert!(wide.0 > 44);
    assert_eq!(size("60", None, 1.0), wide);
  }
}
