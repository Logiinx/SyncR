// The Performance overlay module (PC, Settings → Performance overlay, performanceOverlay.ts): over a
// full-screen game, one small line with its frames per second, "160 | 80": all the pictures shown,
// then, when some are generated (DLSS and such), only the game's real ones.
// Look: .claude/mockups/performance-overlay.html, A and "Size and settings".
// The admin helper counts the pictures (hardware-helper/src/frames.rs, asked through helper::Frames):
// nothing is put inside the game. It listens only while a game is there.
// A game: the app that fills its screen, isn't a browser or a video player (NOT_GAMES), and shows
// pictures all the time. It stays the game while the user works on another screen, as long as
// nothing covers it.
// The page's list of apps wins over that: on, the line shows over the app whatever it is, in the
// corner of its window; off, never (nothing listens to it).
// The line is a window of its own above the others, see-through, that lets every click through and
// never takes the focus.
// Its own thread, with a hidden window that looks for a game each second: it runs only while the
// module is on.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::drawing_process::drawing_process;
use crate::hardware::helper::{Count, Frames};
use crate::hardware::widget::{color, text_baseline};
use crate::keyboard_language::{app_of, OpenApp};
use crate::mouse_battery::gdi::Canvas;
use crate::widget_place::{covered, full_screen_window, monitor_dpi, on_screen, whole_area};
use crate::window_layout::{class_name, program};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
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
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, MonitorFromWindow, AC_SRC_ALPHA, AC_SRC_OVER, BLENDFUNCTION, HMONITOR, MONITOR_DEFAULTTONEAREST};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW, GetAncestor, GetClientRect, GetForegroundWindow, GetMessageW,
  GetWindowThreadProcessId, PostMessageW, PostQuitMessage, RegisterClassExW, SetTimer, SetWindowDisplayAffinity, SetWindowPos, ShowWindow, TranslateMessage,
  UpdateLayeredWindow, EVENT_OBJECT_LOCATIONCHANGE, GA_ROOT, HWND_TOPMOST, MSG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, ULW_ALPHA, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
  WINEVENT_OUTOFCONTEXT, WM_CLOSE, WM_DESTROY, WM_TIMER, WNDCLASSEXW, WNDPROC, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const TIMER: usize = 1;
const LOOK_EVERY: u32 = 1000; // ms between looks for a game
const COUNT_EVERY: u32 = 500; // ms at most between two counts, while there is one: it leaves with the game, even when its numbers change slowly
const RAISE_EVERY: Duration = Duration::from_secs(2); // between two times it's put back on top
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

// The look at 100 %, in CSS pixels (DIPs)
const FONT: &str = "Segoe UI";
const FONT_SIZE: f32 = 15.0;
const WORD: &str = "FPS";
const WORD_SIZE: f32 = 11.0;
const HEIGHT: f32 = 24.0;
const PAD_SIDE: f32 = 9.0;
const GAP: f32 = 7.0; // on each side of the thin line, and before the word
const SEPARATOR: f32 = 12.0; // its height
const RADIUS: f32 = 8.0;
const LEAST_WIDTHS: [f32; 2] = [26.0, 17.0]; // three digits, two digits
const FROM_EDGE: f32 = 12.0; // from the screen's corner, at any size
const BACKGROUND: u32 = 0x161616; // --bg
const TEXT: u32 = 0xe4e4e4;
const REAL: u32 = 0x9a9a9a;
const LINE: (u32, f32) = (0xffffff, 0.28);

// The settings from the page (performanceOverlay.ts)
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  size: u32, // in %, on top of Windows' scaling of the screen
  word: bool, // "FPS" after the number
  real: bool, // the real frames too, when some are generated
  every_ms: u32, // between two numbers
  corner: Corner,
  background: u32, // how solid its box is, in %
  hide_from_capture: bool, // recordings and screenshots don't see it
  apps: Vec<App>, // added by hand
}

#[derive(serde::Deserialize, Clone)]
struct App {
  exe: String, // the program's file name
  on: bool, // the line shows over it; off: never
}

fn listed(apps: &[App], exe: &str) -> Option<bool> {
  let exe = exe.to_lowercase();
  apps.iter().find(|app| app.exe.to_lowercase() == exe).map(|app| app.on)
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Corner {
  TopLeft,
  TopRight,
  BottomLeft,
  BottomRight,
}

impl Corner {
  // Where a box of this size goes on the screen, `edge` pixels from its sides
  fn place(self, area: &RECT, size: (i32, i32), edge: i32) -> (i32, i32) {
    let left = matches!(self, Corner::TopLeft | Corner::BottomLeft);
    let top = matches!(self, Corner::TopLeft | Corner::TopRight);
    (if left { area.left + edge } else { area.right - edge - size.0 }, if top { area.top + edge } else { area.bottom - edge - size.1 })
  }
}

// The settings (None: off), the thread's hidden window (0: none yet), and the number of the latest
// start or stop (a thread that comes up after a newer one closes itself)
struct Shared {
  config: Option<Config>,
  controller: isize,
  starts: u64,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared { config: None, controller: 0, starts: 0 });

fn lock() -> MutexGuard<'static, Shared> {
  SHARED.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
pub fn performance_overlay_config(config: Config) {
  let mut shared = lock();
  let (was_on, on) = (shared.config.is_some(), config.on);
  shared.config = on.then_some(config); // while it runs, the next count reads it
  if was_on == on {
    return;
  }
  shared.starts += 1;
  if on {
    let start = shared.starts;
    std::thread::spawn(move || run(start));
    return;
  }
  let controller = std::mem::take(&mut shared.controller);
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
  }
}

// "Choose a file…" on the page: Windows' file picker, for a game that isn't open. None: cancelled.
// kind: the files' name in the picker ("Programs").
#[tauri::command]
pub async fn performance_overlay_pick_app(app: tauri::AppHandle, window: tauri::WebviewWindow, sizes: Vec<f64>, kind: String) -> Result<Option<OpenApp>, String> {
  use tauri_plugin_dialog::DialogExt;
  crate::phone_service::off_main(move || {
    let picked = app.dialog().file().add_filter(kind, &["exe"]).set_parent(&window).blocking_pick_file()?;
    OpenApp::from_file(&picked.into_path().ok()?, &sizes)
  })
  .await
}

// --- The game ---

struct Target {
  window: HWND,
  program: u32, // the window's process
  added: bool, // from the page's list
}

struct Game {
  window: HWND,
  program: u32,
  added: bool,
  draws: u32, // the process whose pictures are counted
  size: (i32, i32), // the box's, last time it was drawn (pixels)
  playing: bool, // it has shown enough pictures once
  split: Split,
  numbers: Option<Numbers>, // on the line now (None: nothing yet, or a loading screen)
  widths: [f32; 2], // the widest each number has been (DIPs), so the box stays still
}

struct Numbers {
  total: f64,
  real: Option<f64>,
  since: Instant,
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

// The game on screen: the window in front, else the one already followed
fn find_game(followed: Option<HWND>, apps: &[App]) -> Option<Target> {
  let front = unsafe { GetForegroundWindow() };
  [Some(front), followed].into_iter().flatten().filter(|window| !window.is_null()).find_map(|window| {
    if !apps.is_empty() {
      if let Some((window, on)) = app_of(window).and_then(|(window, exe, _)| Some((window, listed(apps, &exe)?))) {
        return if on && on_screen(window) { Some(Target { window, program: game_program(window, true)?, added: true }) } else { None };
      }
    }
    // Windows checks the window's handle itself
    let window = unsafe { GetAncestor(window, GA_ROOT) };
    (!window.is_null() && full_screen_window(monitor_of(window)) == Some(window)).then_some(())?;
    Some(Target { window, program: game_program(window, false)?, added: false })
  })
}

// Where the line may go: the whole screen, or the inside of an added app's window (without its title
// bar and borders; a maximized one reaches a few pixels past the screen)
fn area_of(window: HWND, added: bool) -> Option<RECT> {
  let screen = whole_area(monitor_of(window))?;
  if !added {
    return Some(screen);
  }
  let mut inside = RECT { left: 0, top: 0, right: 0, bottom: 0 };
  let mut corner = POINT { x: 0, y: 0 };
  // Both have room for what Windows writes
  if unsafe { GetClientRect(window, &mut inside) == 0 || ClientToScreen(window, &mut corner) == 0 } {
    return None;
  }
  let area = RECT {
    left: corner.x.max(screen.left),
    top: corner.y.max(screen.top),
    right: (corner.x + inside.right).min(screen.right),
    bottom: (corner.y + inside.bottom).min(screen.bottom),
  };
  (area.right > area.left && area.bottom > area.top).then_some(area)
}

fn fits(area: &RECT, size: (i32, i32), edge: i32) -> bool {
  area.right - area.left >= size.0 + edge && area.bottom - area.top >= size.1 + edge
}

fn edge_on(monitor: HMONITOR) -> i32 {
  (FROM_EDGE * monitor_dpi(monitor) as f32 / 96.0).round() as i32
}

fn monitor_of(window: HWND) -> HMONITOR {
  unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) }
}

// None: SyncR itself, or an app that is no game (unless it was added by hand)
fn game_program(window: HWND, added: bool) -> Option<u32> {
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
  let excluded = !added && program(inside).is_some_and(|(exe, _)| not_a_game(&exe));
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
  uncaptured: bool, // hidden from recordings now
  hook: Option<(HWND, HWINEVENTHOOK)>, // tells when this window (an added app's) moves
  painter: Option<Painter>,
  shown: Option<Shown>, // None: hidden
}

struct Shown {
  look: Look,
  size: (i32, i32), // pixels
  corner: (i32, i32),
  front: isize, // the window in front when it was last put on top
  raised: Instant, // when that was
}

#[derive(Clone, PartialEq)]
struct Look {
  total: String,
  real: Option<String>,
  word: bool,
  background: u32,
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
        Some(Local { controller, every: 0, frames: Frames::default(), game: None, overlay: null_mut(), uncaptured: false, hook: None, painter: Painter::new(), shown: None });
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
        if let Some(mut local) = local {
          local.watch_moves(None);
          if !local.overlay.is_null() {
            DestroyWindow(local.overlay);
          }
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
    let Some(config) = lock().config.clone() else { return }; // turned off: its WM_CLOSE is on the way
    let count_every = config.every_ms.clamp(100, COUNT_EVERY);
    if !local.count(&config, count_every) {
      local.hide();
    }
    let every = if local.game.is_some() { count_every } else { LOOK_EVERY };
    if every != local.every {
      unsafe { SetTimer(local.controller, TIMER, every, None) };
      local.every = every;
    }
  });
}

// An added app's window moved or was resized. Called on this thread while it reads its messages.
unsafe extern "system" fn moved(_hook: HWINEVENTHOOK, _event: u32, window: HWND, object: i32, _child: i32, _thread: u32, _time: u32) {
  if object != 0 {
    return; // not the window itself: its text cursor, a scroll bar
  }
  LOCAL.with(|local| {
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let Some(local) = local.as_mut().filter(|local| local.game.as_ref().is_some_and(|game| game.window == window)) else { return };
    let Some(corner) = lock().config.as_ref().map(|config| config.corner) else { return };
    local.follow(corner);
  });
}

impl Local {
  // Follows this window's moves (None: no window any more)
  fn watch_moves(&mut self, window: Option<HWND>) {
    if self.hook.map(|(watched, _)| watched) == window {
      return;
    }
    if let Some((_, hook)) = self.hook.take() {
      unsafe { UnhookWinEvent(hook) };
    }
    let Some(window) = window else { return };
    let mut process = 0u32;
    // process receives a number; the hook is only told about that thread's windows
    let hook = unsafe {
      let thread = GetWindowThreadProcessId(window, &mut process);
      SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, null_mut(), Some(moved), process, thread, WINEVENT_OUTOFCONTEXT)
    };
    // Refused: the line catches up at the next count
    if !hook.is_null() {
      self.hook = Some((window, hook));
    }
  }

  // The line back in its corner of the window that moved
  fn follow(&mut self, corner: Corner) {
    let (Some(game), Some(shown)) = (&self.game, &mut self.shown) else { return };
    let spot = area_of(game.window, game.added).filter(|_| on_screen(game.window));
    let Some(area) = spot.filter(|area| fits(area, shown.size, edge_on(monitor_of(game.window)))) else {
      self.hide();
      return;
    };
    let corner = corner.place(&area, shown.size, edge_on(monitor_of(game.window)));
    if corner != shown.corner && unsafe { SetWindowPos(self.overlay, null_mut(), corner.0, corner.1, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) } != 0 {
      shown.corner = corner;
    }
  }

  // false: nothing to show now. count_every: ms until the next call.
  fn count(&mut self, config: &Config, count_every: u32) -> bool {
    let Some(Target { window, program, added }) = find_game(self.game.as_ref().map(|game| game.window), &config.apps) else {
      self.game = None;
      self.watch_moves(None);
      self.frames.rest();
      return false;
    };
    if !self.game.as_ref().is_some_and(|game| (game.window, game.program, game.added) == (window, program, added)) {
      let draws = drawing_process(program);
      self.game = Some(Game { window, program, added, draws, size: (1, 1), playing: false, split: Split::default(), numbers: None, widths: LEAST_WIDTHS });
      self.watch_moves(added.then_some(window));
    }
    let Some(game) = self.game.as_mut() else { return false };
    // Another window over the line's place: it waits. (A full-screen game is found only while
    // nothing covers it.)
    if added {
      let place = area_of(window, true).map(|area| config.corner.place(&area, game.size, edge_on(monitor_of(window))));
      let part = place.map(|(x, y)| RECT { left: x, top: y, right: x + game.size.0, bottom: y + game.size.1 });
      if part.is_none_or(|part| covered(window, &part)) {
        game.numbers = None;
        self.frames.rest();
        return false;
      }
    }
    let count = self.frames.count(game.draws);
    let Some(game) = self.game.as_mut() else { return false };
    // None: a loading screen, or the helper isn't there (its row in Settings says so)
    let Some(count) = count else {
      game.numbers = None;
      game.draws = drawing_process(program); // it may have started since, or again
      return false;
    };
    let real = game.split.real(&count).filter(|_| config.real);
    game.playing |= added || count.shown >= LEAST;
    // Counted more often than the numbers change; the second one still comes and goes at once. Half a
    // count early is on time: the timer is never exact.
    let wait = Duration::from_millis(u64::from(config.every_ms.saturating_sub(count_every / 2)));
    if !game.numbers.as_ref().is_some_and(|numbers| numbers.real.is_some() == real.is_some() && numbers.since.elapsed() < wait) {
      game.numbers = Some(Numbers { total: count.shown, real, since: Instant::now() });
    }
    game.playing && self.show(window, config).is_some()
  }

  fn show(&mut self, window: HWND, config: &Config) -> Option<()> {
    let monitor = monitor_of(window);
    let screen = monitor_dpi(monitor) as f32 / 96.0;
    let edge = edge_on(monitor);
    let game = self.game.as_mut()?;
    let area = area_of(window, game.added)?;
    let numbers = game.numbers.as_ref()?;
    let look = Look {
      total: format!("{:.0}", numbers.total),
      real: numbers.real.map(|real| format!("{real:.0}")),
      word: config.word,
      background: config.background.min(100),
      scale: screen * config.size.clamp(50, 300) as f32 / 100.0,
    };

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
    if self.uncaptured != config.hide_from_capture {
      let who = if config.hide_from_capture { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
      // Refused: asked again at the next count
      if unsafe { SetWindowDisplayAffinity(self.overlay, who) } != 0 {
        self.uncaptured = config.hide_from_capture;
      }
    }
    let same = self.shown.as_ref().filter(|shown| shown.look == look && shown.corner == config.corner.place(&area, shown.size, edge));
    let (size, corner) = if let Some(shown) = same {
      (shown.size, shown.corner)
    } else {
      let picture = self.painter.as_ref()?.draw(&look, &mut game.widths)?;
      let size = (picture.width as i32, picture.height as i32);
      if !fits(&area, size, edge) {
        return None; // a tiny window
      }
      game.size = size;
      let corner = config.corner.place(&area, size, edge);
      let (place, source) = (POINT { x: corner.0, y: corner.1 }, POINT { x: 0, y: 0 });
      let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
      // picture lives until after the call; the window is this thread's
      if unsafe { UpdateLayeredWindow(self.overlay, null_mut(), &place, &SIZE { cx: size.0, cy: size.1 }, picture.dc, &source, 0, &blend, ULW_ALPHA) } == 0 {
        return None;
      }
      (size, corner)
    };
    // Windows keeps all "on top" windows in one layer, where the latest one shown wins: back to its
    // top when another window came to the front, and now and then
    let front = unsafe { GetForegroundWindow() } as isize;
    let raised = self.shown.as_ref().filter(|shown| shown.front == front && shown.raised.elapsed() < RAISE_EVERY).map(|shown| shown.raised);
    if raised.is_none() {
      unsafe { SetWindowPos(self.overlay, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW) };
    }
    self.shown = Some(Shown { look, size, corner, front, raised: raised.unwrap_or_else(Instant::now) });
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
  word: IDWriteTextFormat,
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
      let format = |weight: DWRITE_FONT_WEIGHT, size: f32| {
        let (font, locale) = (windows::core::PCWSTR(font.as_ptr()), windows::core::PCWSTR(locale.as_ptr()));
        write.CreateTextFormat(font, None, weight, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, size, locale).ok()
      };
      let (total, real) = (format(DWRITE_FONT_WEIGHT_SEMI_BOLD, FONT_SIZE)?, format(DWRITE_FONT_WEIGHT_NORMAL, FONT_SIZE)?);
      let word = format(DWRITE_FONT_WEIGHT_NORMAL, WORD_SIZE)?;
      Some(Painter { d2d, write, total, real, word })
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
    let baseline = |size: f32| text_baseline(size, HEIGHT, scale, true) / scale;
    // Each number at the right end of its room: its right side, baseline and color
    let mut texts: Vec<(Text, f32, f32, u32)> = Vec::new();
    let mut line = None; // the thin line's left side
    let mut x = PAD_SIDE;
    let total = self.text(&look.total, &self.total)?;
    widths[0] = widths[0].max(total.width);
    x += widths[0];
    texts.push((total, x, baseline(FONT_SIZE), TEXT));
    if look.word {
      let word = self.text(WORD, &self.word)?;
      x += GAP + word.width;
      texts.push((word, x, baseline(WORD_SIZE), REAL));
    }
    if let Some(real) = &look.real {
      let real = self.text(real, &self.real)?;
      line = Some(snap(x + GAP));
      widths[1] = widths[1].max(real.width);
      x += GAP + 1.0 + GAP + widths[1];
      texts.push((real, x, baseline(FONT_SIZE), REAL));
    }
    let pixels = |dips: f32| (dips * scale - 0.001).ceil() as usize; // up to a whole pixel
    let canvas = Canvas::new(pixels(x + PAD_SIDE), pixels(HEIGHT))?;
    let (width, height) = (canvas.width as f32 / scale, canvas.height as f32 / scale);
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
      let (background, thin) = (brush(BACKGROUND, look.background as f32 / 100.0)?, brush(LINE.0, LINE.1)?);
      target.BeginDraw();
      target.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
      target.Clear(Some(&D2D1_COLOR_F { r: 0.0, g: 0.0, b: 0.0, a: 0.0 }));
      let rect = D2D_RECT_F { left: 0.0, top: 0.0, right: width, bottom: height };
      target.FillRoundedRectangle(&D2D1_ROUNDED_RECT { rect, radiusX: RADIUS, radiusY: RADIUS }, &background);
      if let Some(left) = line {
        let top = snap((HEIGHT - SEPARATOR) / 2.0);
        // Whole pixels, or it would be blurry: one, two from twice the size
        target.FillRectangle(&D2D_RECT_F { left, top, right: left + scale.floor().max(1.0) / scale, bottom: top + snap(SEPARATOR) }, &thin);
      }
      for (text, right, baseline, ink) in &texts {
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

  // 76 × 24 with both numbers, 44 alone (the mockup), "FPS" in between, and a box that never gets
  // narrower in a game
  #[test]
  fn is_as_big_as_the_mockup() {
    let painter = Painter::new().unwrap();
    let mut widths = LEAST_WIDTHS;
    let mut size = |total: &str, real: Option<&str>, word: bool, scale: f32| {
      let look = Look { total: total.into(), real: real.map(Into::into), word, background: 80, scale };
      let picture = painter.draw(&look, &mut widths).unwrap();
      (picture.width, picture.height)
    };
    assert_eq!(size("160", Some("80"), false, 1.0), (76, 24));
    assert_eq!(size("160", None, false, 1.0), (44, 24));
    assert_eq!(size("9", None, false, 1.5), (66, 36));
    let word = size("160", None, true, 1.0);
    assert!((69..=72).contains(&word.0), "{word:?}");
    assert_eq!(size("160", Some("80"), true, 1.0), (word.0 + 32, 24));
    let wide = size("1240", None, false, 1.0);
    assert!(wide.0 > 44);
    assert_eq!(size("60", None, false, 1.0), wide);
  }

  // A second screen, at the left of the main one
  #[test]
  fn sits_in_its_corner() {
    let area = RECT { left: -1920, top: 100, right: 0, bottom: 1180 };
    let place = |corner: Corner| corner.place(&area, (114, 36), 12);
    assert_eq!(place(Corner::TopLeft), (-1908, 112));
    assert_eq!(place(Corner::TopRight), (-126, 112));
    assert_eq!(place(Corner::BottomLeft), (-1908, 1132));
    assert_eq!(place(Corner::BottomRight), (-126, 1132));
  }

  // As the page sends it (performanceOverlay.ts)
  #[test]
  fn reads_the_settings() {
    let sent = r#"{"on":true,"size":150,"word":true,"real":true,"everyMs":1000,"corner":"bottom-right","background":80,"hideFromCapture":false,"apps":[{"exe":"Game.exe","on":false}]}"#;
    let config: Config = serde_json::from_str(sent).unwrap();
    assert!(config.on && config.every_ms == 1000 && config.corner == Corner::BottomRight);
    assert_eq!((listed(&config.apps, "game.EXE"), listed(&config.apps, "other.exe")), (Some(false), None));
  }
}
