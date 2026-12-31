// The Performance overlay module (PC, Settings → Performance overlay, performanceOverlay.ts): over a
// full-screen game, one small line with its frames per second, "160 | 80": all the pictures shown,
// then, when some are generated (DLSS and such), only the game's real ones.
// Look: .claude/mockups/performance-overlay.html, A and "Size and settings".
// The admin helper counts the pictures (hardware-helper/src/frames.rs, asked through helper::Frames):
// nothing is put inside the game. It listens only while a game is there.
// A game: the app that fills its screen, isn't a browser or a video player (NOT_GAMES), and shows
// pictures all the time. It stays the game while the user works on another screen, as long as
// nothing covers it.
// "Always visible" on the page: once it has shown pictures, it stays the game until its window closes,
// over any other window; "–" while it draws nothing (many do once minimized).
// The page's list of apps wins over that: on, the line shows over the app whatever it is, in the
// corner of its window; off, never (nothing listens to it).
// The line is a window of its own above the others, see-through, that lets every click through and
// never takes the focus. Only the clicks with Ctrl held stay with it, while the mouse pointer shows
// (take_clicks): left unfolds it, right opens its menu (widget_menu.rs, overlayMenu.tsx).
// Any window over a game shown directly adds a delay (about 10 ms measured, however it's drawn): Windows
// then mixes the two pictures. "Screen" on the page puts the line on the other screen instead, where it adds none.
// Unfolded (Ctrl + click or its shortcut; look: .claude/mockups/performance-overlay-unfolded.html, B):
// the slowest pictures and the last 10 s under it, until the same again or the next game. Another
// shortcut hides it, also until the next game.
// The page's two lists choose the readings of each (look: .claude/mockups/performance-overlay-choose-readings.html, A):
// the line's and the unfolded box's. The CPU and GPU (hardware.rs) and DLSS (dlss.rs) are read only
// while one of theirs shows.
// "Limited by": what holds the frames per second back, found out in performance_coach.rs from the pictures
// counted and the graphics card's load (look: .claude/mockups/performance-overlay-limited-by.html, 1A and 2A).
// The coach: a box under the line that says what to change in the game's settings (performance_coach_box.rs).
// Recordings (off at first): what it counts and what the coach says, in small files (performance_record.rs).
// A shortcut marks a moment in them, said under the line for 2 s (.claude/mockups/game-recordings.html, 2A).
// Its own thread, with a hidden window that looks for a game each second: it runs only while the
// module is on.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::dlss::{self, Dlss, Preset};
use crate::drawing_process::drawing_process;
use crate::hardware::helper::{Count, Frames};
use crate::hardware::widget::{color, text_baseline};
use crate::hardware::{ForOverlay, ForOverlayReadings};
use crate::hotkeys::{self, Shortcut};
use crate::keyboard_language::{app_of, OpenApp};
use crate::mouse_battery::gdi::Canvas;
use crate::performance_coach::{Limit, Limits};
use crate::performance_coach_box::{self as coach, Say, Talk};
use crate::performance_record::{self as record, Recorder, Said as Noted, Sample};
use crate::performance_sessions as sessions;
use crate::widget_menu::{self, Owner};
use crate::widget_place::{covered, full_screen_window, monitor_dpi, on_screen, other_monitor, whole_area};
use crate::window_layout::{class_name, program, shown_name};
use std::cell::RefCell;
use std::ptr::{null, null_mut};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use windows::Win32::Graphics::Direct2D::Common::{
  D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_COLOR_F, D2D1_FIGURE_BEGIN_HOLLOW, D2D1_FIGURE_END_OPEN, D2D1_PIXEL_FORMAT, D2D_RECT_F,
};
use windows::Win32::Graphics::Direct2D::{
  D2D1CreateFactory, ID2D1Factory, ID2D1PathGeometry, D2D1_DRAW_TEXT_OPTIONS_NONE, D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1_FEATURE_LEVEL_DEFAULT,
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
use windows_sys::Win32::System::SystemInformation::GetLocalTime;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowExW, GetAncestor, GetClientRect, GetCursorInfo, GetForegroundWindow, GetMessageW,
  GetWindowLongPtrW, GetWindowThreadProcessId, IsWindowVisible, KillTimer, LoadCursorW, PostMessageW, PostQuitMessage, RegisterClassExW, SetTimer, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, ShowWindow, TranslateMessage,
  UpdateLayeredWindow, CURSORINFO, CURSOR_SHOWING, EVENT_OBJECT_LOCATIONCHANGE, GA_ROOT, GWL_EXSTYLE, HWND_TOPMOST, IDC_HAND, MA_NOACTIVATE, MSG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, ULW_ALPHA, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
  WINEVENT_OUTOFCONTEXT, WM_APP, WM_CLOSE, WM_CONTEXTMENU, WM_DESTROY, WM_LBUTTONUP, WM_MOUSEACTIVATE, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_TIMER, WNDCLASSEXW, WNDPROC, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const TIMER: usize = 1;
const MOUSE_TIMER: usize = 2;
const MOUSE_EVERY: u32 = 50; // ms between looks at the mouse and Ctrl, only while the line shows
const WM_PRESSED: u32 = WM_APP + 1; // one of the shortcuts: a Press
const WM_CHANGED: u32 = WM_APP + 2; // its settings
const MENU_EVERY: Duration = Duration::from_secs(1); // between two looks at its menu (widget_menu::away)
const LOOK_EVERY: u32 = 1000; // ms between looks for a game
const COUNT_EVERY: u32 = 500; // ms at most between two counts, while there is one: it leaves with the game, even when its numbers change slowly
const NOTED_FOR: Duration = Duration::from_secs(2); // "Moment marked, 21:14"
const RAISE_EVERY: Duration = Duration::from_secs(2); // between two times it's put back on top
const LEAST: f64 = 10.0; // pictures a second to count as a game: a still page shows almost none
const CONTROLLER_CLASS: &str = "SyncROverlayControl";
const OVERLAY_CLASS: &str = "SyncROverlay";

// Full screen too, but not games (lower case): browsers, video players, Windows' own, and apps
// often used full screen
const NOT_GAMES: [&str; 51] = [
  "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "opera_gx.exe", "vivaldi.exe", "arc.exe", "zen.exe", "librewolf.exe",
  "waterfox.exe", "floorp.exe", "thorium.exe", "chromium.exe",
  "vlc.exe", "mpv.exe", "mpvnet.exe", "mpc-hc.exe", "mpc-hc64.exe", "mpc-be.exe", "mpc-be64.exe", "potplayer.exe", "potplayermini.exe",
  "potplayermini64.exe", "wmplayer.exe", "microsoft.media.player.exe", "video.ui.exe", "kodi.exe", "plex.exe", "stremio.exe", "smplayer.exe", "netflix.exe",
  "stremio-shell-ng.exe", "nuvio.exe", "jellyfinmediaplayer.exe", "plex htpc.exe",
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
const LEAST_WIDTHS: Widths = [26.0, 17.0, 14.5, 14.5, 37.0, 19.0, 19.0, 25.0, 19.0, 25.0, 44.0, 26.0]; // three digits, two digits, then the details: "91", "91", "6.3 ms", "Off", "62°", "41%", "58°", "97%", "11.2 GB", "GPU"
const DETAIL_GAP: f32 = 4.0; // between a detail's name and its value, and between two values
const CPU: &str = "CPU"; // like "FPS", the same in every language
const GPU: &str = "GPU";
const DLSS: &str = "DLSS";
const DLSS_RR: &str = "DLSS RR"; // Ray Reconstruction, with presets of its own
const RADIUS: f32 = 8.0; // at any size, as on the menus and the widgets
const BACKGROUND: u32 = 0x161616; // --bg
const TEXT: u32 = 0xe4e4e4;
const REAL: u32 = 0x9a9a9a;
const LINE: (u32, f32) = (0xffffff, 0.28);

// Unfolded, under the line (over it in the bottom corners): a thin rule, three small columns (their
// name, their value), then the last 10 s
const OPEN_WIDTH: f32 = 226.0; // inside
const AROUND: (f32, f32) = (7.0, 6.0); // the room next to the line (the rule is in it), and at the other end
const RULE: (u32, f32) = (0xffffff, 0.12);
const NAME: (f32, f32) = (11.0, 14.0); // its letters, its height
const VALUE: (f32, f32) = (13.0, 17.0);
const GRAPH_HEIGHT: f32 = 22.0;
const GRAPH_GAP: f32 = 5.0; // between the columns and it
const GRAPH: (u32, f32) = (0x6fa9f2, 1.2); // its color and thickness
const ROWS_RULE: f32 = 11.0; // over the rows of DLSS, the CPU and GPU, when something is above: a rule and the room around it
const ROW: (f32, f32) = (12.0, 18.0); // its letters, its height
// The coach's box: its letters, a line's height
const SAY_TITLE: (f32, f32) = (13.0, 17.0);
const SAY_TEXT: (f32, f32) = (12.0, 17.0);
const SAY_FOOT: (f32, f32) = (11.0, 14.0);
const SAY_ROW: (f32, f32) = (12.0, 18.0); // a setting to change
const SAY_ROWS_GAP: f32 = 6.0; // over the first one
const SAY_ROW_BETWEEN: f32 = 10.0; // at least, between its name and its value
const SAY_NOW_GAP: f32 = 3.0; // between "High →" and "Medium"
const SAY_FOOT_GAP: f32 = 5.0; // over the last one
const SAY_INK: u32 = 0xc4c4c4; // its sentence
const GB: f64 = 1024.0 * 1024.0 * 1024.0; // like the Hardware widget
const GRAPH_TOP: f64 = 3.0; // the graph's top: this many times the usual wait, so an even game stays low and a stutter stands out

// The settings from the page (performanceOverlay.ts)
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Config {
  on: bool,
  size: u32, // in %, on top of Windows' scaling of the screen
  word: bool, // "FPS" after the number
  line: Vec<Reading>, // on the line, after the frames per second
  unfolded: Vec<Reading>, // in the unfolded box
  fahrenheit: bool,
  every_ms: u32, // between two numbers
  other_screen: bool, // the line goes on another screen than the game's
  corner: Corner,
  edge: u32, // from the screen's sides, in CSS pixels, at any size
  always: bool, // also while other windows cover the game, or it's minimized
  background: u32, // how solid its box is, in %
  hide_from_capture: bool, // recordings and screenshots don't see it
  record: bool, // what is counted goes in files (performance_record.rs)
  never_record: Vec<String>, // but not of these programs
  apps: Vec<App>, // added by hand
  coach: coach::Config,
  words: Words,
}

#[derive(serde::Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Reading {
  Real, // the real frames, when some are generated
  Low1,
  Low01,
  Time,
  LimitedBy, // what holds the frames per second back
  Graph, // the last 10 s, unfolded only
  DlssVersion,
  DlssPreset,
  CpuTemp,
  CpuLoad,
  GpuTemp,
  GpuLoad,
  GpuMemUsed,
}

impl Config {
  // A game left out of the recordings
  fn leaves_out(&self, exe: &str) -> bool {
    let exe = exe.to_lowercase();
    self.never_record.iter().any(|left| left.to_lowercase() == exe)
  }

  fn finds_limit(&self) -> bool {
    self.coach.on || self.record || self.line.contains(&Reading::LimitedBy) || self.unfolded.contains(&Reading::LimitedBy)
  }
}

impl Reading {
  // Its name in hardware.rs. None: not one of the CPU's or GPU's.
  fn sensor(self) -> Option<&'static str> {
    match self {
      Reading::CpuTemp => Some("cpuTemp"),
      Reading::CpuLoad => Some("cpuLoad"),
      Reading::GpuTemp => Some("gpuTemp"),
      Reading::GpuLoad => Some("gpuLoad"),
      Reading::GpuMemUsed => Some("gpuMemUsed"),
      _ => None,
    }
  }
}

// In the app's language
#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Words {
  low1: String,
  low01: String,
  time: String,
  point: String, // between a number and its decimals
  short1: String, // on the detailed line: "1%", "0.1%"
  short01: String,
  degrees: String, // "{n} °C", or °F
  percent: String, // "{percent}%"
  memory: String, // "{n} GB"
  memory_of: String, // "{used} / {total} GB"
  preset: String, // "Preset {letter}"
  own_preset: String, // the game's own: not known which
  off: String,
  limit: String, // on the line, before "GPU", "CPU" or "FPS"
  limited_by: String, // the unfolded box's two rows
  last_minute: String,
  frame_limit: String,
  marked: String, // "Moment marked, {time}"
  not_recorded: String, // said instead in a game left out
  hide_keys: String, // its shortcut, for the menu. May be empty.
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
  fn left(self) -> bool {
    matches!(self, Corner::TopLeft | Corner::BottomLeft)
  }

  fn top(self) -> bool {
    matches!(self, Corner::TopLeft | Corner::TopRight)
  }

  // Where a box of this size goes on the screen, `edge` pixels from its sides
  fn place(self, area: &RECT, size: (i32, i32), edge: i32) -> (i32, i32) {
    (if self.left() { area.left + edge } else { area.right - edge - size.0 }, if self.top() { area.top + edge } else { area.bottom - edge - size.1 })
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
pub fn performance_overlay_config(app: tauri::AppHandle, config: Config) {
  let mut shared = lock();
  let (was_on, on) = (shared.config.is_some(), config.on);
  let coach = on && config.coach.on;
  if shared.config.as_ref().is_some_and(|config| config.coach.on) != coach {
    hotkeys::set_on(&app, &[Shortcut::GameCoach], coach);
  }
  let record = on && config.record;
  if shared.config.as_ref().is_some_and(|config| config.record) != record {
    hotkeys::set_on(&app, &[Shortcut::MarkMoment], record);
  }
  shared.config = on.then_some(config); // while it runs, the next count reads it too
  if was_on == on {
    if shared.controller != 0 {
      unsafe { PostMessageW(shared.controller as HWND, WM_CHANGED, 0, 0) };
    }
    return;
  }
  hotkeys::set_on(&app, &[Shortcut::UnfoldOverlay, Shortcut::HideOverlay], on);
  shared.starts += 1;
  if on {
    let start = shared.starts;
    std::thread::spawn(move || run(app, start));
    return;
  }
  let controller = std::mem::take(&mut shared.controller);
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_CLOSE, 0, 0) };
  }
}

// --- The recordings, on the page (recordings.ts) ---

const RECORDED: [&str; 5] = ["gpuLoad", "gpuClock", "gpuPower", "gpuMemUsed", "cpuLoad"]; // read while recording

fn recordings_folder(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
  Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("game-recordings"))
}

// "2026-12-27 21:14:03"
fn local_time() -> String {
  let mut now = Default::default();
  unsafe { GetLocalTime(&mut now) };
  format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond)
}

#[tauri::command]
pub async fn performance_recordings(app: tauri::AppHandle) -> Result<record::Saved, String> {
  let folder = recordings_folder(&app)?;
  crate::phone_service::off_main(move || record::saved(&folder)).await
}

#[tauri::command]
pub async fn performance_recordings_open(app: tauri::AppHandle) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;
  let folder = recordings_folder(&app)?;
  app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

// game: only this one's, by its name in the list. None: all.
#[tauri::command]
pub async fn performance_recordings_delete(app: tauri::AppHandle, game: Option<String>) -> Result<(), String> {
  let folder = recordings_folder(&app)?;
  crate::phone_service::off_main(move || record::delete(&folder, game.as_deref()).map_err(|e| e.to_string())).await?
}

// Your sessions of a game (performance_sessions.rs, gameSessions.ts). exe: its file name.
#[tauri::command]
pub async fn performance_sessions(app: tauri::AppHandle, exe: String) -> Result<Vec<sessions::Run>, String> {
  let folder = recordings_folder(&app)?;
  crate::phone_service::off_main(move || sessions::runs(&folder, &exe)).await
}

// The line of some of its runs, by the names `performance_sessions` gave
#[tauri::command]
pub async fn performance_session_line(app: tauri::AppHandle, files: Vec<String>) -> Result<Vec<sessions::Line>, String> {
  let folder = recordings_folder(&app)?;
  crate::phone_service::off_main(move || sessions::lines(&folder, &files)).await
}

#[derive(Clone, Copy, PartialEq)]
pub enum Press {
  Unfold,
  Hide,
  Coach,
  Mark, // a moment in the recording
}

// One of its shortcuts (hotkeys.rs)
pub fn pressed(press: Press) {
  let controller = lock().controller;
  if controller != 0 {
    unsafe { PostMessageW(controller as HWND, WM_PRESSED, press as WPARAM, 0) };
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
  limits: Limits,
  widths: Widths,
}

// The last game that has shown pictures, for "Always visible"
struct Kept {
  window: HWND,
  owner: u32, // the window's process: the frame's own one for a Windows app
  program: u32,
  added: bool,
}

impl Kept {
  // None: closed (or put away in the notification area), or the page's list says no
  fn target(&self, apps: &[App]) -> Option<Target> {
    if unsafe { IsWindowVisible(self.window) } == 0 || process_of(self.window) != self.owner {
      return None;
    }
    let exe = if apps.is_empty() && !self.added { None } else { app_of(self.window).map(|(_, exe, _)| exe) };
    let added = still_added(self.added, exe.map(|exe| listed(apps, &exe)))?;
    Some(Target { window: self.window, program: self.program, added })
  }
}

// Whether the game counts as added by hand now; None: not to be followed any more. rule: what the
// list says of its program (the outer None: a program Windows can't name now).
fn still_added(added: bool, rule: Option<Option<bool>>) -> Option<bool> {
  match rule {
    None => Some(added),
    Some(Some(on)) => on.then_some(true),
    Some(None) => (!added).then_some(false), // taken off the list
  }
}

// The widest each number has been (DIPs), so the box stays still: all, real, then the details
type Widths = [f32; 12];

// What you chose for the game being played, forgotten at the next one (Choice::switch). Kept apart from
// Game: that one goes each time another window covers the game.
#[derive(Default)]
struct Choice {
  program: u32,
  open: bool,
  hidden: bool,
  played: bool, // it has shown enough pictures once: a game
  talk: Option<Talk>, // None: the coach is off
}

// A game that draws nothing: "–" everywhere
const STOPPED: Count = Count { shown: 0.0, real: None, low1: None, low01: None, waits: Vec::new() };

fn stopped(count: &Count) -> bool {
  count.shown <= 0.0
}

struct Numbers {
  count: Count,
  real: Option<f64>, // the second number, where it's ticked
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

// The game on screen: the window in front, else the one kept ("Always visible"), else the one already
// followed
fn find_game(followed: Option<HWND>, kept: Option<&Kept>, apps: &[App]) -> Option<Target> {
  let front = unsafe { GetForegroundWindow() };
  game_at(front, apps).or_else(|| kept?.target(apps)).or_else(|| game_at(followed?, apps))
}

fn game_at(window: HWND, apps: &[App]) -> Option<Target> {
  if window.is_null() {
    return None;
  }
  if !apps.is_empty() {
    if let Some((window, on)) = app_of(window).and_then(|(window, exe, _)| Some((window, listed(apps, &exe)?))) {
      return if on && on_screen(window) { Some(Target { window, program: game_program(window, true)?, added: true }) } else { None };
    }
  }
  // Windows checks the window's handle itself
  let window = unsafe { GetAncestor(window, GA_ROOT) };
  (!window.is_null() && full_screen_window(monitor_of(window)) == Some(window)).then_some(())?;
  Some(Target { window, program: game_program(window, false)?, added: false })
}

// Where the line may go: the whole screen (the one a minimized window was on), or the inside of an
// added app's window (without its title bar and borders; a maximized one reaches a few pixels past
// the screen)
fn area_of(window: HWND, added: bool) -> Option<RECT> {
  let screen = whole_area(monitor_of(window))?;
  if !added || !on_screen(window) {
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

// The same, or the whole other screen (other; with a single one, as without it), and its monitor
fn spot_of(window: HWND, added: bool, other: bool) -> Option<(HMONITOR, RECT)> {
  let monitor = monitor_of(window);
  match other.then(|| other_monitor(monitor)).flatten() {
    Some(other) => Some((other, whole_area(other)?)),
    None => Some((monitor, area_of(window, added)?)),
  }
}

fn fits(area: &RECT, size: (i32, i32), edge: i32) -> bool {
  area.right - area.left >= size.0 + edge && area.bottom - area.top >= size.1 + edge
}

// The distance from the edge, in this monitor's pixels
fn edge_on(monitor: HMONITOR, edge: u32) -> i32 {
  (edge.min(100) as f32 * monitor_dpi(monitor) as f32 / 96.0).round() as i32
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
  let id = process_of(inside);
  if id == 0 || id == unsafe { GetCurrentProcessId() } {
    return None;
  }
  // No name: a game whose anti-cheat refuses to say (the apps of the list always do)
  let excluded = !added && program(inside).is_some_and(|(exe, _)| not_a_game(&exe));
  (!excluded).then_some(id)
}

// 0: no such window
fn process_of(window: HWND) -> u32 {
  let mut id = 0u32;
  // id receives the program's number; Windows checks the window's handle itself
  unsafe { GetWindowThreadProcessId(window, &mut id) };
  id
}

fn not_a_game(exe: &str) -> bool {
  let exe = exe.to_lowercase();
  exe.ends_with(".scr") || NOT_GAMES.contains(&exe.as_str())
}

// --- Its thread ---

// Only the overlay's thread touches it
struct Local {
  app: tauri::AppHandle,
  controller: HWND,
  hardware: ForOverlay,
  every: u32, // the timer's ms
  frames: Frames,
  dlss: dlss::Reader,
  game: Option<Game>,
  kept: Option<Kept>,
  recorder: Recorder,
  noted: Option<(String, Instant)>, // the moment just marked, as shown, and since when
  choice: Choice,
  aside: Option<Choice>, // the game's before this one, for when it's back in front
  overlay: HWND, // null: not made yet
  taking: bool, // its clicks don't go through it now (Ctrl held over it)
  uncaptured: bool, // hidden from recordings now
  hook: Option<(HWND, HWINEVENTHOOK)>, // tells when this window (an added app's) moves
  painter: Option<Painter>,
  shown: Option<Shown>, // None: hidden
  menu_looked: Instant,
}

struct Shown {
  look: Look,
  form: Form,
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
  details: Vec<Detail>, // empty: the short line
  background: u32,
  scale: f32,
  radius: f32, // its corners', in pixels
  against: Option<Corner>, // right in this corner: only the box's opposite corner is round
  open: Option<Open>, // None: only the line
}

#[derive(Clone, PartialEq)]
struct Detail {
  name: String, // may be empty
  values: Vec<(usize, String)>, // with each one's place in Widths
}

#[derive(Clone, Copy, PartialEq)]
enum Form {
  Open,
  Line, // with all its readings
  Short, // the frames per second, and the real ones
}

impl Form {
  fn readings(self, config: &Config) -> &[Reading] {
    match self {
      Form::Open => &config.unfolded,
      Form::Line => &config.line,
      Form::Short => if config.line.contains(&Reading::Real) { &[Reading::Real] } else { &[] },
    }
  }
}

// A line of the coach's box, or the moment just marked, above it
#[derive(Clone, PartialEq)]
struct Said {
  part: Part,
  text: String,
  value: String, // a Row's, at the right end
  now: String, // before it, dim: "High →". May be empty.
}

#[derive(Clone, Copy, PartialEq)]
enum Part {
  Note,
  Title,
  Text,
  Row,
  Foot,
}

// What is under the line (over it in the bottom corners)
#[derive(Clone, PartialEq)]
struct Open {
  say: Vec<Said>, // the moment just marked, then the coach's box; the rest is the unfolded one
  columns: Vec<(String, String)>, // three at most: name, value
  graph: Option<Vec<f32>>, // from the oldest: 0 at the bottom, 1 at the top
  rows: Vec<(String, String)>, // what limits it, DLSS, the CPU and GPU: name, value
  right: bool, // the line stays in its corner of the box
  bottom: bool,
}

thread_local! {
  static LOCAL: RefCell<Option<Local>> = const { RefCell::new(None) };
}

fn run(app: tauri::AppHandle, start: u64) {
  unsafe {
    let instance = GetModuleHandleW(null());
    let (controller_class, overlay_class) = (wide(CONTROLLER_CLASS), wide(OVERLAY_CLASS));
    register(instance, &controller_class, Some(controller_proc));
    register(instance, &overlay_class, Some(overlay_proc));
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
        Some(Local { controller, hardware: ForOverlay::new(&app), recorder: Recorder::new(recordings_folder(&app).ok(), app.package_info().version.to_string()), noted: None, app, every: 0, frames: Frames::default(), dlss: dlss::Reader::default(), game: None, kept: None, choice: Choice::default(), aside: None, overlay: null_mut(), taking: false, uncaptured: false, hook: None, painter: Painter::new(), shown: None, menu_looked: Instant::now() });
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
    WNDCLASSEXW { cbSize: size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: procedure, hInstance: instance, lpszClassName: class.as_ptr(), hCursor: unsafe { LoadCursorW(null_mut(), IDC_HAND) }, ..Default::default() };
  unsafe { RegisterClassExW(&info) };
}

unsafe extern "system" fn controller_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_TIMER if wparam == MOUSE_TIMER => {
      LOCAL.with(|local| {
        if let Some(local) = local.try_borrow_mut().ok().as_mut().and_then(|local| local.as_mut()) {
          local.take_clicks();
        }
      });
      0
    }
    WM_TIMER => {
      tick();
      0
    }
    WM_PRESSED => {
      let press = [Press::Unfold, Press::Hide, Press::Coach, Press::Mark].into_iter().find(|press| *press as WPARAM == wparam);
      press.map(change);
      0
    }
    WM_CHANGED => {
      redraw();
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
          widget_menu::away(Owner::PerformanceOverlay, null_mut()); // a waiting menu goes with it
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

// The line gets the mouse only while Ctrl is held over it (take_clicks)
unsafe extern "system" fn overlay_proc(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
  match message {
    WM_LBUTTONUP => {
      change(Press::Unfold);
      0
    }
    // Made ready as the button goes down, not as soon as the mouse is over the line: Ctrl + click never
    // needs it, and a game shouldn't pay for it
    WM_RBUTTONDOWN => {
      widget_menu::prepare(Owner::PerformanceOverlay, window);
      0
    }
    WM_RBUTTONUP => {
      open_menu(window);
      0
    }
    WM_CONTEXTMENU => 0,
    WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
    _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
  }
}

// Ctrl + right-click: its menu, told what the line is over (overlayMenu.tsx). exe: none for a game whose
// anti-cheat hides its name, which no list can know then.
fn open_menu(overlay: HWND) {
  let hide_keys = lock().config.as_ref().map(|config| config.words.hide_keys.clone());
  let about = LOCAL.with(|local| {
    let local = local.try_borrow().ok()?;
    let local = local.as_ref()?;
    let app = app_of(local.game.as_ref()?.window).map(|(window, exe, path)| (shown_name(window, &exe, &path), exe));
    let game = !app.as_ref().is_some_and(|(_, exe)| not_a_game(exe));
    let (name, exe) = app.unzip();
    Some(serde_json::json!({ "exe": exe, "name": name, "game": game, "unfolded": local.choice.open, "hideKeys": hide_keys }))
  });
  if let Some(about) = about {
    widget_menu::open_over(Owner::PerformanceOverlay, overlay, about);
  }
}

// The settings changed (its menu, the page): seen at once. Without counting: the coach wants its counts
// evenly spaced.
fn redraw() {
  LOCAL.with(|local| {
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let Some(local) = local.as_mut().filter(|local| local.shown.is_some()) else { return };
    let Some(config) = lock().config.clone() else { return };
    let Some(window) = local.game.as_ref().map(|game| game.window) else { return };
    let never = app_of(window).is_some_and(|(_, exe, _)| listed(&config.apps, &exe) == Some(false));
    if never || local.show(window, &config).is_none() {
      local.hide();
    }
  });
}

// Hides the line or shows it again, unfolds or folds it, opens or closes the coach's box, or marks a
// moment, over the game in front
fn change(press: Press) {
  let changed = LOCAL.with(|local| {
    let mut local = local.try_borrow_mut().ok()?;
    let local = local.as_mut()?;
    local.game.as_ref()?;
    if press == Press::Mark {
      return local.mark();
    }
    local.choice.press(press);
    Some(())
  });
  if changed.is_some() {
    tick();
  }
}

fn tick() {
  LOCAL.with(|local| {
    // Busy already (Windows can call in while a window is made or moved): the next one does it
    let Ok(mut local) = local.try_borrow_mut() else { return };
    let Some(local) = local.as_mut() else { return };
    let Some(config) = lock().config.clone() else { return }; // turned off: its WM_CLOSE is on the way
    let count_every = config.every_ms.clamp(100, COUNT_EVERY);
    let counted = local.count(&config, count_every);
    if !counted {
      local.hide();
    }
    if config.record {
      local.recorder.save(Instant::now(), !counted);
    } else {
      local.recorder.end();
    }
    if let Some(exe) = local.choice.talk.as_mut().and_then(Talk::starts) {
      let _ = local.app.emit_to("main", "coach-playing", exe);
    }
    if let Some(report) = local.choice.talk.as_mut().and_then(Talk::report) {
      let _ = local.app.emit_to("main", "coach-game", report);
    }
    local.watch_hardware(&config);
    local.watch_mouse();
    if local.menu_looked.elapsed() >= MENU_EVERY {
      local.menu_looked = Instant::now();
      widget_menu::away(Owner::PerformanceOverlay, if local.shown.is_some() { local.overlay } else { null_mut() });
    }
    // Nothing to count while a kept game draws nothing
    let counts = local.game.as_ref().is_some_and(|game| !game.numbers.as_ref().is_some_and(|numbers| stopped(&numbers.count)));
    let every = if counts { count_every } else { LOOK_EVERY };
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
    let Some(config) = lock().config.clone() else { return };
    local.follow(&config);
  });
}

impl Choice {
  // Another program fills the screen: the game's choice waits until it's back. Any full-screen app counts
  // (a photo, a remote desktop): one that never showed enough pictures doesn't take the waiting game's place.
  fn switch(&mut self, aside: &mut Option<Choice>, program: u32) {
    if self.program == program {
      return;
    }
    let next = aside.take_if(|choice| choice.program == program).unwrap_or_else(|| Choice { program, ..Default::default() });
    let left = std::mem::replace(self, next);
    if left.played {
      *aside = Some(left);
    }
  }

  // Unfolding or the coach also brings a hidden one back
  fn press(&mut self, press: Press) {
    match press {
      Press::Hide => self.hidden = !self.hidden,
      Press::Unfold => {
        self.open = self.hidden || !self.open;
        self.hidden = false;
      }
      Press::Coach => {
        let Some(talk) = &mut self.talk else { return };
        // Open, but hidden with the line: it's only seen again
        if !self.hidden || !talk.is_open() {
          talk.press();
        }
        self.hidden = false;
      }
      Press::Mark => {} // Local::mark
    }
  }

  // The coach follows the game from its start, also with its box closed
  fn follow(&mut self, window: HWND, config: &coach::Config) {
    if !config.on {
      self.talk = None;
    } else if self.talk.as_mut().is_none_or(|talk| talk.outdated(config)) {
      let exe = app_of(window).map(|(_, exe, _)| exe);
      let game = !exe.as_deref().is_some_and(not_a_game); // one of those can be in the page's list
      let mut talk = Talk::new(exe, game, config);
      if self.talk.as_ref().is_some_and(Talk::is_open) {
        talk.stay_open();
      }
      self.talk = Some(talk);
    }
  }
}

impl Local {
  // The CPU and GPU are read only while they show. The card's load also while "Limited by" is ticked for
  // the other form, or its last minute would be empty when you unfold.
  fn watch_hardware(&mut self, config: &Config) {
    let shows = self.shown.as_ref().map_or(&[][..], |shown| shown.form.readings(config));
    let mut sensors: Vec<_> = shows.iter().filter_map(|reading| reading.sensor()).collect();
    let load = "gpuLoad";
    if self.shown.is_some() && config.finds_limit() && !sensors.contains(&load) {
      sensors.push(load);
    }
    if self.shown.is_some() && config.record {
      for sensor in RECORDED {
        if !sensors.contains(&sensor) {
          sensors.push(sensor);
        }
      }
    }
    self.hardware.ask(sensors);
  }

  // Looks at the mouse only while the line shows
  fn watch_mouse(&mut self) {
    self.take_clicks();
    unsafe {
      if self.shown.is_some() {
        SetTimer(self.controller, MOUSE_TIMER, MOUSE_EVERY, None);
      } else {
        KillTimer(self.controller, MOUSE_TIMER);
      }
    }
  }

  // Clicks go through the line, except with Ctrl held over it while the mouse pointer shows: a game
  // that hides it uses Ctrl and the clicks for itself. A button already down stays with whoever has it.
  fn take_clicks(&mut self) {
    let down = |key: u16| unsafe { GetAsyncKeyState(i32::from(key)) } < 0;
    let take = match &self.shown {
      None => false,
      Some(_) if down(VK_LBUTTON) || down(VK_RBUTTON) || down(VK_MBUTTON) => self.taking,
      Some(shown) => {
        down(VK_CONTROL)
          && mouse_pointer().is_some_and(|at| {
            let (x, y) = (at.x - shown.corner.0, at.y - shown.corner.1);
            x >= 0 && y >= 0 && x < shown.size.0 && y < shown.size.1
          })
      }
    };
    if take == self.taking {
      return;
    }
    self.taking = take;
    let transparent = WS_EX_TRANSPARENT as isize;
    // The window is this thread's
    unsafe {
      let style = GetWindowLongPtrW(self.overlay, GWL_EXSTYLE);
      SetWindowLongPtrW(self.overlay, GWL_EXSTYLE, if take { style & !transparent } else { style | transparent });
    }
  }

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
  fn follow(&mut self, config: &Config) {
    let (Some(game), Some(shown)) = (&self.game, &mut self.shown) else { return };
    let spot = spot_of(game.window, game.added, config.other_screen).filter(|_| config.always || on_screen(game.window));
    let spot = spot.map(|(monitor, area)| (area, edge_on(monitor, config.edge)));
    let Some((area, edge)) = spot.filter(|(area, edge)| fits(area, shown.size, *edge)) else {
      self.hide();
      return;
    };
    let corner = config.corner.place(&area, shown.size, edge);
    if corner != shown.corner && unsafe { SetWindowPos(self.overlay, null_mut(), corner.0, corner.1, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) } != 0 {
      shown.corner = corner;
    }
  }

  // false: nothing to show now. count_every: ms until the next call.
  fn count(&mut self, config: &Config, count_every: u32) -> bool {
    let Some(Target { window, program, added }) = find_game(self.game.as_ref().map(|game| game.window), self.kept.as_ref().filter(|_| config.always), &config.apps) else {
      self.game = None;
      self.watch_moves(None);
      self.frames.rest();
      return false;
    };
    if !self.game.as_ref().is_some_and(|game| (game.window, game.program, game.added) == (window, program, added)) {
      let draws = drawing_process(program);
      let playing = self.kept.as_ref().is_some_and(|kept| (kept.window, kept.program) == (window, program));
      self.game = Some(Game { window, program, added, draws, size: (1, 1), playing, split: Split::default(), numbers: None, limits: Limits::default(), widths: LEAST_WIDTHS });
      self.watch_moves(added.then_some(window));
    }
    self.choice.switch(&mut self.aside, program);
    self.choice.follow(window, &config.coach);
    let Some(game) = self.game.as_mut() else { return false };
    if self.choice.hidden {
      game.numbers = None;
      self.frames.rest();
      return false;
    }
    // Another window over the line's place: it waits, unless always visible. (Without that, a
    // full-screen game is found only while nothing covers it.) On the other screen it's over any window.
    if added && !config.always && (!config.other_screen || other_monitor(monitor_of(window)).is_none()) {
      let place = area_of(window, true).map(|area| config.corner.place(&area, game.size, edge_on(monitor_of(window), config.edge)));
      let part = place.map(|(x, y)| RECT { left: x, top: y, right: x + game.size.0, bottom: y + game.size.1 });
      if part.is_none_or(|part| covered(window, &part)) {
        game.numbers = None;
        self.frames.rest();
        return false;
      }
    }
    // The card's work only for a game being recorded: Windows then says it of every program
    let card = config.record && self.recorder.follows(program);
    let count = self.frames.count(game.draws, card);
    let Some(game) = self.game.as_mut() else { return false };
    // None: a loading screen, or the helper isn't there (its row in Settings says so)
    let Some(count) = count else {
      game.draws = drawing_process(program); // it may have started since, or again
      let stays = config.always && game.playing;
      game.numbers = stays.then(|| Numbers { count: STOPPED, real: None, since: Instant::now() });
      return stays && self.show(window, config).is_some();
    };
    let real = game.split.real(&count);
    if let Some(load) = self.hardware.readings().gpu_load.filter(|_| config.finds_limit()) {
      let now = Instant::now();
      // The coach hears only what is played: many games slow down behind another window
      let front = process_of(unsafe { GetForegroundWindow() }) == process_of(window);
      game.limits.in_front(now, front);
      let lately = game.limits.add(now, count.shown, count.own(), load);
      if let (Some(talk), Some(lately)) = (self.choice.talk.as_mut().filter(|_| front && game.playing), lately) {
        talk.add(now, lately, &count.waits, count.together());
      }
    }
    game.playing |= added || count.shown >= LEAST;
    if game.playing {
      self.choice.played = true;
      self.kept = Some(Kept { window, owner: process_of(window), program, added });
    }
    // Counted more often than the numbers change; the second one still comes and goes at once. Half a
    // count early is on time: the timer is never exact.
    let wait = Duration::from_millis(u64::from(config.every_ms.saturating_sub(count_every / 2)));
    if !game.numbers.as_ref().is_some_and(|numbers| !stopped(&numbers.count) && numbers.real.is_some() == real.is_some() && numbers.since.elapsed() < wait) {
      game.numbers = Some(Numbers { count: count.clone(), real, since: Instant::now() });
    }
    let playing = game.playing;
    if playing && config.record {
      self.record(window, program, &count, config);
    }
    playing && self.show(window, config).is_some()
  }

  // This count and what was made of it, in the game's file. Not for a browser or a player of the page's list,
  // nor a game left out (its file ends there if it had begun).
  fn record(&mut self, window: HWND, program: u32, count: &Count, config: &Config) {
    let (Some(game), now) = (&self.game, Instant::now()) else { return };
    if self.recorder.exe().is_some_and(|exe| config.leaves_out(exe)) {
      self.recorder.end();
    }
    if !self.recorder.follows(program) {
      let Some((_, exe, _)) = app_of(window).filter(|(_, exe, _)| !not_a_game(exe) && !config.leaves_out(exe)) else { return };
      self.recorder.begin(program, &exe, &local_time(), now);
    }
    let hardware = self.hardware.readings();
    self.recorder.count(now, &Sample {
      front: process_of(unsafe { GetForegroundWindow() }) == process_of(window),
      shown: count.shown,
      real: count.real,
      load: hardware.gpu_load,
      clock: hardware.gpu_clock,
      watts: hardware.gpu_power,
      memory: hardware.gpu_memory,
      cpu: hardware.cpu_load,
      waits: &count.waits,
    });
    self.recorder.say(Noted::Limit, now, game.limits.now.map_or("-", Limit::name).to_string());
    if let Some(talk) = &self.choice.talk {
      self.recorder.say(Noted::Aim, now, talk.aims());
      self.recorder.say(Noted::Coach, now, talk.thinks());
    }
    let path = || crate::window_layout::program(window).map(|(_, path)| String::from_utf16_lossy(&path).into());
    let dlss = match self.dlss.read(game.draws, path) {
      None => "-".to_string(),
      Some(Dlss::Off) => "off".to_string(),
      Some(Dlss::On { ray_reconstruction, version, preset }) => {
        let version = version.map_or("-".to_string(), |(major, minor)| format!("{major}.{minor}"));
        let preset = match preset {
          Preset::Forced(letter) => letter.to_string(),
          Preset::Own => "own".to_string(),
          Preset::Unknown => "-".to_string(),
        };
        format!("{} {version} {preset}", if ray_reconstruction { "rr" } else { "on" })
      }
    };
    self.recorder.say(Noted::Dlss, now, dlss);
  }

  // Said under the line only once it's in the file. Not while the line is hidden: nothing is recorded then.
  // A game left out: that is said instead.
  fn mark(&mut self) -> Option<()> {
    let config = lock().config.clone().filter(|config| config.record)?;
    let (window, program, draws) = self.game.as_ref().map(|game| (game.window, game.program, game.draws))?;
    if self.choice.hidden {
      return None;
    }
    if app_of(window).is_some_and(|(_, exe, _)| config.leaves_out(&exe)) {
      self.noted = Some((config.words.not_recorded, Instant::now()));
      return Some(());
    }
    if !self.recorder.follows(program) {
      return None;
    }
    let (now, time) = (Instant::now(), local_time());
    let clock = time.get(11..16)?; // "21:14", as everywhere in SyncR
    if !self.recorder.mark(now, clock) {
      return None;
    }
    if let Some(minute) = self.frames.minute(draws) {
      self.recorder.minute(now, &minute);
    }
    self.noted = Some((config.words.marked.replace("{time}", clock), now));
    Some(())
  }

  // Unfolded or with all its readings only where it fits: a small window keeps the short line alone,
  // with the coach's box if there is room. A moment just marked is said first: the rest makes room for it.
  fn show(&mut self, window: HWND, config: &Config) -> Option<()> {
    let no_card = self.hardware.readings().no_gpu;
    let say = self.choice.talk.as_mut().and_then(|talk| talk.says(Instant::now(), no_card, &config.coach));
    let say = say.and_then(|say| self.painter.as_ref()?.say(&say));
    self.noted.take_if(|(_, since)| since.elapsed() >= NOTED_FOR);
    let noted = self.noted.as_ref().map(|(text, _)| Said::new(Part::Note, text.clone()));
    let notes = [noted.as_ref().map(Some), Some(None)].into_iter().flatten();
    let forms = [self.choice.open.then_some(Form::Open), Some(Form::Line), Some(Form::Short)].into_iter().flatten();
    let with = say.iter().flat_map(|say| forms.clone().map(move |form| (form, say.as_slice())));
    let ways = with.chain(forms.clone().map(|form| (form, &[][..])));
    let said = notes.flat_map(|note| ways.clone().map(move |(form, say)| (note, form, say))).find_map(|(note, form, say)| {
      let asked = form.readings(config).iter().any(|reading| matches!(reading, Reading::DlssVersion | Reading::DlssPreset));
      let dlss = self.game.as_ref().filter(|_| asked).and_then(|game| {
        let path = || program(window).map(|(_, path)| String::from_utf16_lossy(&path).into());
        self.dlss.read(game.draws, path)
      });
      self.show_as(window, config, form, note, say, dlss).map(|_| !say.is_empty())
    })?;
    if let Some(talk) = self.choice.talk.as_mut().filter(|_| said) {
      talk.shown(Instant::now());
    }
    Some(())
  }

  fn show_as(&mut self, window: HWND, config: &Config, form: Form, note: Option<&Said>, say: &[Said], dlss: Option<Dlss>) -> Option<()> {
    let game = self.game.as_mut()?;
    let (monitor, area) = spot_of(window, game.added, config.other_screen)?;
    let screen = monitor_dpi(monitor) as f32 / 96.0;
    let edge = edge_on(monitor, config.edge);
    let numbers = game.numbers.as_ref()?;
    // With the coach's box, the line (unfolded: a row under it) says what limits the game, ticked or not
    let mut readings = form.readings(config).to_vec();
    if form != Form::Short && !say.is_empty() && !readings.contains(&Reading::LimitedBy) {
      readings.push(Reading::LimitedBy);
    }
    let readings = readings.as_slice();
    let hardware = self.hardware.readings();
    let mut open = if form == Form::Open { Open::new(&numbers.count, &game.limits, dlss, &hardware, readings, config) } else { Open::empty(config.corner) };
    open.say = note.into_iter().chain(say).cloned().collect();
    let look = Look {
      total: whole((!stopped(&numbers.count)).then_some(numbers.count.shown)),
      real: numbers.real.filter(|_| readings.contains(&Reading::Real)).map(|real| format!("{real:.0}")),
      word: config.word,
      details: if form == Form::Line { details(&numbers.count, &game.limits, dlss, &hardware, readings, config) } else { Vec::new() },
      background: config.background.min(100),
      scale: screen * config.size.clamp(50, 300) as f32 / 100.0,
      radius: RADIUS * screen,
      against: (config.edge == 0).then_some(config.corner),
      open: Some(open).filter(|open| !open.is_empty()),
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
    // top when another window came to the front, and now and then. Not over SyncR's own menu.
    let front = unsafe { GetForegroundWindow() } as isize;
    let raised = self.shown.as_ref().filter(|shown| widget_menu::is_open() || (shown.front == front && shown.raised.elapsed() < RAISE_EVERY)).map(|shown| shown.raised);
    if raised.is_none() {
      unsafe { SetWindowPos(self.overlay, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW) };
    }
    self.shown = Some(Shown { look, form, size, corner, front, raised: raised.unwrap_or_else(Instant::now) });
    Some(())
  }

  fn hide(&mut self) {
    if self.shown.take().is_some() {
      unsafe { ShowWindow(self.overlay, SW_HIDE) };
    }
  }
}

// --- Drawing ---

const UNKNOWN: &str = "–";

fn whole(number: Option<f64>) -> String {
  number.map_or(UNKNOWN.to_string(), |number| format!("{number:.0}"))
}

// ms from one picture to the next
fn usual_wait(count: &Count) -> f64 {
  1000.0 / count.shown.max(0.1)
}

fn wait_text(count: &Count, words: &Words) -> String {
  if stopped(count) {
    return UNKNOWN.to_string();
  }
  format!("{:.1} ms", usual_wait(count)).replace('.', &words.point)
}

fn in_unit(celsius: Option<f64>, config: &Config) -> Option<f64> {
  celsius.map(|celsius| if config.fahrenheit { celsius * 9.0 / 5.0 + 32.0 } else { celsius })
}

fn degrees_text(celsius: Option<f64>, config: &Config, short: bool) -> String {
  let shape = if short { "{n}°" } else { &config.words.degrees };
  in_unit(celsius, config).map_or(UNKNOWN.to_string(), |n| shape.replace("{n}", &format!("{n:.0}")))
}

fn load_text(load: Option<f64>, config: &Config) -> String {
  load.map_or(UNKNOWN.to_string(), |n| config.words.percent.replace("{percent}", &format!("{n:.0}")))
}

// "11.2 / 15.9 GB"; short: "11.2 GB"
fn memory_text(memory: Option<(f64, f64)>, config: &Config, short: bool) -> String {
  let words = &config.words;
  let Some((used, total)) = memory else { return UNKNOWN.to_string() };
  let gb = |bytes: f64| format!("{:.1}", bytes / GB).replace('.', &words.point);
  if short { words.memory.replace("{n}", &gb(used)) } else { words.memory_of.replace("{used}", &gb(used)).replace("{total}", &gb(total)) }
}

// The CPU's and GPU's ticked readings, each with its place in Widths. Not read (yet): "–".
fn cpu_values(hardware: &ForOverlayReadings, ticked: &[Reading], config: &Config, short: bool) -> Vec<(usize, String)> {
  let values = [(Reading::CpuTemp, 6, degrees_text(hardware.cpu_temp, config, short)), (Reading::CpuLoad, 7, load_text(hardware.cpu_load, config))];
  values.into_iter().filter(|(reading, ..)| ticked.contains(reading)).map(|(_, room, value)| (room, value)).collect()
}

// None without an NVIDIA card
fn gpu_values(hardware: &ForOverlayReadings, ticked: &[Reading], config: &Config, short: bool) -> Vec<(usize, String)> {
  let values = [
    (Reading::GpuTemp, 8, degrees_text(hardware.gpu_temp, config, short)),
    (Reading::GpuLoad, 9, load_text(hardware.gpu_load, config)),
    (Reading::GpuMemUsed, 10, memory_text(hardware.gpu_memory, config, short)),
  ];
  values.into_iter().filter(|(reading, ..)| !hardware.no_gpu && ticked.contains(reading)).map(|(_, room, value)| (room, value)).collect()
}

// Not without an NVIDIA card: nothing says its load
fn shows_limit(hardware: &ForOverlayReadings, ticked: &[Reading]) -> bool {
  !hardware.no_gpu && ticked.contains(&Reading::LimitedBy)
}

fn limit_name(limit: Limit, fps: &str) -> String {
  match limit {
    Limit::Gpu => GPU,
    Limit::Cpu => CPU,
    Limit::Fps => fps,
  }
  .to_string()
}

// "GPU 55% · CPU 45%"; "FPS" for a limit, as on the line: its whole name is too long here in French
fn shares_text(limits: &Limits, config: &Config) -> String {
  let shares: Vec<String> = limits.shares().into_iter().map(|(limit, share)| format!("{} {}", limit_name(limit, WORD), load_text(Some(share), config))).collect();
  if shares.is_empty() { UNKNOWN.to_string() } else { shares.join(" · ") }
}

// The line, after the frames per second: its ticked readings
fn details(count: &Count, limits: &Limits, dlss: Option<Dlss>, hardware: &ForOverlayReadings, ticked: &[Reading], config: &Config) -> Vec<Detail> {
  let words = &config.words;
  let detail = |name: &str, values: Vec<(usize, String)>| Detail { name: name.to_string(), values };
  let one = |reading: Reading, room: usize, value: String| if ticked.contains(&reading) { vec![(room, value)] } else { Vec::new() };
  let limit = limits.now.filter(|_| !stopped(count)).map_or(UNKNOWN.to_string(), |limit| limit_name(limit, WORD));
  let mut details = vec![
    detail(&words.limit, if shows_limit(hardware, ticked) { vec![(11, limit)] } else { Vec::new() }),
    detail(&words.short1, one(Reading::Low1, 2, whole(count.low1))),
    detail(&words.short01, one(Reading::Low01, 3, whole(count.low01))),
    detail("", one(Reading::Time, 4, wait_text(count, words))),
  ];
  details.extend(dlss.map(|dlss| detail(dlss_name(dlss), vec![(5, dlss_text(dlss, ticked, words, true))])));
  details.push(detail(CPU, cpu_values(hardware, ticked, config, true)));
  details.push(detail(GPU, gpu_values(hardware, ticked, config, true)));
  details.retain(|detail| !detail.values.is_empty());
  details
}

fn dlss_name(dlss: Dlss) -> &'static str {
  if matches!(dlss, Dlss::On { ray_reconstruction: true, .. }) { DLSS_RR } else { DLSS }
}

// "310.9 · Preset L", "310.5 · game's preset"; short: "310.9 L". What isn't known is left out.
fn dlss_text(dlss: Dlss, ticked: &[Reading], words: &Words, short: bool) -> String {
  let Dlss::On { version, preset, .. } = dlss else { return words.off.clone() };
  let version = version.filter(|_| ticked.contains(&Reading::DlssVersion)).map(|(major, minor)| format!("{major}.{minor}"));
  let preset = match preset {
    _ if !ticked.contains(&Reading::DlssPreset) => None,
    // Alone, a letter would say nothing
    Preset::Forced(letter) if short && version.is_some() => Some(letter.to_string()),
    Preset::Forced(letter) => Some(words.preset.replace("{letter}", &letter.to_string())),
    Preset::Own => Some(words.own_preset.clone()),
    Preset::Unknown => None,
  };
  match (version, preset) {
    (Some(version), Some(preset)) => format!("{version}{}{preset}", if short { " " } else { " · " }),
    (Some(version), None) => version,
    // Alone, it starts like the other values
    (None, Some(preset)) => preset.chars().next().map_or(String::new(), |first| first.to_uppercase().chain(preset.chars().skip(1)).collect()),
    (None, None) => UNKNOWN.to_string(),
  }
}

// "62 °C · 41 %"; nothing read (yet): one "–"
fn joined(values: Vec<(usize, String)>) -> String {
  let values: Vec<String> = values.into_iter().map(|(_, value)| value).collect();
  if values.iter().all(|value| value == UNKNOWN) { UNKNOWN.to_string() } else { values.join(" · ") }
}

impl Open {
  fn new(count: &Count, limits: &Limits, dlss: Option<Dlss>, hardware: &ForOverlayReadings, ticked: &[Reading], config: &Config) -> Open {
    let words = &config.words;
    let usual = usual_wait(count);
    let columns = [
      (Reading::Low1, &words.low1, whole(count.low1)),
      (Reading::Low01, &words.low01, whole(count.low01)),
      (Reading::Time, &words.time, wait_text(count, words)),
    ];
    let columns = columns.into_iter().filter(|(reading, ..)| ticked.contains(reading)).map(|(_, name, value)| (name.clone(), value)).collect();
    let mut rows = Vec::new();
    if shows_limit(hardware, ticked) {
      let known = limits.now.filter(|_| !stopped(count));
      rows.push((words.limited_by.clone(), known.map_or(UNKNOWN.to_string(), |limit| limit_name(limit, &words.frame_limit))));
      rows.push((words.last_minute.clone(), known.map_or(UNKNOWN.to_string(), |_| shares_text(limits, config))));
    }
    rows.extend(dlss.map(|dlss| (dlss_name(dlss).to_string(), dlss_text(dlss, ticked, words, false))));
    for (name, values) in [(CPU, cpu_values(hardware, ticked, config, false)), (GPU, gpu_values(hardware, ticked, config, false))] {
      if !values.is_empty() {
        rows.push((name.to_string(), joined(values)));
      }
    }
    let graph = || count.waits.iter().skip_while(|wait| **wait == 0).map(|wait| (f64::from(*wait) / 10.0 / usual / GRAPH_TOP).min(1.0) as f32).collect();
    Open { columns, graph: ticked.contains(&Reading::Graph).then(graph), rows, ..Open::empty(config.corner) }
  }

  fn empty(corner: Corner) -> Open {
    Open { say: Vec::new(), columns: Vec::new(), graph: None, rows: Vec::new(), right: !corner.left(), bottom: !corner.top() }
  }

  // Nothing ticked, or nothing to say here: only the line, not an empty box
  fn is_empty(&self) -> bool {
    self.say.is_empty() && !self.is_unfolded()
  }

  fn is_unfolded(&self) -> bool {
    !self.columns.is_empty() || self.graph.is_some() || !self.rows.is_empty()
  }

  // Alone under the line, the moment just marked takes only its own width
  fn only_note(&self) -> Option<&Said> {
    self.say.first().filter(|said| said.part == Part::Note && self.say.len() == 1 && !self.is_unfolded())
  }

  // The top of each line of the coach's box, then its end. After the moment just marked: a rule.
  fn say_tops(&self) -> (Vec<f32>, f32) {
    let mut top = 0.0;
    let mut tops = Vec::new();
    for (index, said) in self.say.iter().enumerate() {
      if index > 0 && self.say[index - 1].part != said.part {
        top += match said.part {
          Part::Foot => SAY_FOOT_GAP,
          Part::Row => SAY_ROWS_GAP,
          _ => 0.0,
        };
      }
      if index > 0 && self.say[index - 1].part == Part::Note {
        top += ROWS_RULE;
      }
      tops.push(top);
      top += said.part.size().1;
    }
    (tops, top)
  }

  // Where its parts start, from the top of the first one: the columns (after the coach's box and a rule),
  // the graph, the rows, then the end
  fn tops(&self) -> (f32, f32, f32, f32) {
    let said = self.say_tops().1;
    if !self.is_unfolded() {
      return (said, said, said, said);
    }
    let start = if said > 0.0 { said + ROWS_RULE } else { 0.0 };
    let columns = if self.columns.is_empty() { start } else { start + NAME.1 + VALUE.1 };
    let graph = if self.graph.is_some() && columns > start { columns + GRAPH_GAP } else { columns };
    let under = if self.graph.is_some() { graph + GRAPH_HEIGHT + 1.0 } else { columns };
    if self.rows.is_empty() {
      return (start, graph, under, under);
    }
    let rows = if under > start { under + ROWS_RULE } else { start };
    (start, graph, rows, rows + ROW.1 * self.rows.len() as f32)
  }

  // All of it, the line too
  fn height(&self) -> f32 {
    HEIGHT + AROUND.0 + self.tops().3 + AROUND.1
  }
}

impl Said {
  fn new(part: Part, text: String) -> Said {
    Said { part, text, value: String::new(), now: String::new() }
  }
}

impl Part {
  // Its letters, a line's height
  fn size(self) -> (f32, f32) {
    match self {
      Part::Title => SAY_TITLE,
      Part::Note | Part::Text => SAY_TEXT,
      Part::Row => SAY_ROW,
      Part::Foot => SAY_FOOT,
    }
  }
}

// Direct2D and DirectWrite, made once per thread
struct Painter {
  d2d: ID2D1Factory,
  write: IDWriteFactory,
  total: IDWriteTextFormat,
  real: IDWriteTextFormat,
  word: IDWriteTextFormat,
  value: IDWriteTextFormat,
  row: IDWriteTextFormat,
  title: IDWriteTextFormat, // the coach's box; its sentence is written as `row`, its last line as `word`
  strong: IDWriteTextFormat, // a setting's value in it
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
      let (word, value) = (format(DWRITE_FONT_WEIGHT_NORMAL, WORD_SIZE)?, format(DWRITE_FONT_WEIGHT_NORMAL, VALUE.0)?);
      let row = format(DWRITE_FONT_WEIGHT_NORMAL, ROW.0)?;
      let title = format(DWRITE_FONT_WEIGHT_SEMI_BOLD, SAY_TITLE.0)?;
      let strong = format(DWRITE_FONT_WEIGHT_SEMI_BOLD, SAY_ROW.0)?;
      Some(Painter { d2d, write, total, real, word, value, row, title, strong })
    }
  }

  fn format(&self, part: Part) -> &IDWriteTextFormat {
    match part {
      Part::Title => &self.title,
      Part::Note | Part::Text | Part::Row => &self.row,
      Part::Foot => &self.word,
    }
  }

  // The coach's words, cut into the lines of its box
  fn say(&self, say: &Say) -> Option<Vec<Said>> {
    let mut lines = Vec::new();
    let wrapped = |part: Part, text: &str| Some(self.wrap(text, self.format(part))?.into_iter().map(move |text| Said::new(part, text)));
    lines.extend(wrapped(Part::Title, &say.title)?);
    lines.extend(wrapped(Part::Text, &say.text)?);
    for (name, now, value) in &say.rows {
      let now = if now.is_empty() { String::new() } else { format!("{now} →") };
      let before = if now.is_empty() { 0.0 } else { self.text(&now, &self.row)?.width + SAY_NOW_GAP };
      let room = OPEN_WIDTH - self.text(value, &self.strong)?.width - before - SAY_ROW_BETWEEN;
      lines.push(Said { part: Part::Row, text: self.shortened(name, &self.row, room)?, value: value.clone(), now });
    }
    lines.extend(wrapped(Part::Foot, &say.foot)?);
    Some(lines)
  }

  // Its end as "…" when it's too long
  fn shortened(&self, text: &str, format: &IDWriteTextFormat, room: f32) -> Option<String> {
    let width = self.text(text, format)?.width;
    if width <= room {
      return Some(text.to_string());
    }
    let letters: Vec<char> = text.chars().collect();
    let mut keep = (letters.len() as f32 * room.max(0.0) / width).ceil() as usize; // about right: a few tries
    loop {
      let short = format!("{}…", letters[..keep.min(letters.len())].iter().collect::<String>().trim_end());
      if keep == 0 || self.text(&short, format)?.width <= room {
        return Some(short);
      }
      keep -= 1;
    }
  }

  fn wrap(&self, text: &str, format: &IDWriteTextFormat) -> Option<Vec<String>> {
    let text: Vec<u16> = text.encode_utf16().collect();
    let mut metrics = [DWRITE_LINE_METRICS::default(); 8]; // far more than it ever needs
    let mut count = 0;
    unsafe {
      let layout = self.write.CreateTextLayout(&text, format, OPEN_WIDTH, 1_000.0).ok()?;
      layout.GetLineMetrics(Some(&mut metrics), &mut count).ok()?;
    }
    let (mut lines, mut start) = (Vec::new(), 0);
    for line in metrics.iter().take(count as usize) {
      let end = start + line.length as usize;
      lines.push(String::from_utf16_lossy(text.get(start..end)?).trim_end().to_string());
      start = end;
    }
    lines.retain(|line| !line.is_empty());
    Some(lines)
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
  fn draw(&self, look: &Look, widths: &mut Widths) -> Option<Canvas> {
    let scale = look.scale;
    let snap = |dips: f32| (dips * scale).round() / scale;
    let baseline = |size: f32| text_baseline(size, HEIGHT, scale, true) / scale;
    // On a whole pixel, an exact half going left, as the browser does
    let left_of = |right: f32, text: &Text| ((right - text.width) * scale - 0.5).ceil() / scale;
    // Each number at the right end of its room: its left side, baseline and color
    let mut texts: Vec<(Text, f32, f32, u32)> = Vec::new();
    let mut lines = Vec::new(); // the thin lines' left sides
    let mut x = PAD_SIDE;
    let total = self.text(&look.total, &self.total)?;
    widths[0] = widths[0].max(total.width);
    x += widths[0];
    let left = left_of(x, &total);
    texts.push((total, left, baseline(FONT_SIZE), TEXT));
    if look.word {
      let word = self.text(WORD, &self.word)?;
      x += GAP + word.width;
      let left = left_of(x, &word);
      texts.push((word, left, baseline(WORD_SIZE), REAL));
    }
    if let Some(real) = &look.real {
      let real = self.text(real, &self.real)?;
      lines.push(snap(x + GAP));
      widths[1] = widths[1].max(real.width);
      x += GAP + 1.0 + GAP + widths[1];
      let left = left_of(x, &real);
      texts.push((real, left, baseline(FONT_SIZE), REAL));
    }
    for Detail { name, values } in &look.details {
      lines.push(snap(x + GAP));
      x += GAP + 1.0 + GAP;
      if !name.is_empty() {
        let name = self.text(name, &self.word)?;
        let left = snap(x);
        x += name.width + DETAIL_GAP;
        texts.push((name, left, baseline(WORD_SIZE), REAL));
      }
      for (index, (room, value)) in values.iter().enumerate() {
        let value = self.text(value, &self.value)?;
        widths[*room] = widths[*room].max(value.width);
        x += if index > 0 { DETAIL_GAP } else { 0.0 };
        let left = snap(x); // next to its name: its spare room is after it
        x += widths[*room];
        texts.push((value, left, baseline(VALUE.0), TEXT));
      }
    }
    let pixels = |dips: f32| (dips * scale - 0.001).ceil() as usize; // up to a whole pixel
    let folded = (pixels(x + PAD_SIDE), pixels(HEIGHT));
    let note = look.open.as_ref().and_then(Open::only_note);
    let room = if let Some(note) = note { self.text(&note.text, self.format(note.part))?.width } else { OPEN_WIDTH };
    let size = look.open.as_ref().map_or(folded, |open| (folded.0.max(pixels(room + 2.0 * PAD_SIDE)), pixels(open.height())));
    let mut line_top = snap((HEIGHT - SEPARATOR) / 2.0);
    let mut rules = Vec::new(); // their tops
    let mut graph = None; // the line of the last 10 s
    if let Some(open) = &look.open {
      // The line stays in its corner
      let shift = |on: bool, room: usize| if on { room as f32 / scale } else { 0.0 };
      let (across, down) = (shift(open.right, size.0 - folded.0), shift(open.bottom, size.1 - folded.1));
      for (_, left, baseline, _) in &mut texts {
        (*left, *baseline) = (*left + across, *baseline + down);
      }
      for left in &mut lines {
        *left += across;
      }
      line_top += down;
      let top = if open.bottom { AROUND.1 } else { HEIGHT + AROUND.0 };
      rules.push(snap(if open.bottom { open.height() - HEIGHT - 2.0 } else { HEIGHT + 1.0 }));
      let (start, graph_top, rows_top, _) = open.tops();
      let inside = size.0 as f32 / scale - 2.0 * PAD_SIDE;
      let baseline = |(size, height): (f32, f32), top: f32| snap(top) + text_baseline(size, height, scale, true) / scale;
      // On the side of the screen's corner when the line is longer
      let say_left = if open.right { snap(PAD_SIDE + inside - room) } else { PAD_SIDE };
      for (index, (said, down)) in open.say.iter().zip(open.say_tops().0).enumerate() {
        if index > 0 && open.say[index - 1].part == Part::Note {
          rules.push(snap(top + down - ROWS_RULE + 5.0));
        }
        let ink = match said.part {
          Part::Title => TEXT,
          Part::Note | Part::Text | Part::Row => SAY_INK,
          Part::Foot => REAL,
        };
        let baseline = baseline(said.part.size(), top + down);
        texts.push((self.text(&said.text, self.format(said.part))?, say_left, baseline, ink));
        if !said.value.is_empty() {
          let value = self.text(&said.value, &self.strong)?;
          let left = left_of(say_left + room, &value);
          texts.push((value, left, baseline, TEXT));
          if !said.now.is_empty() {
            let now = self.text(&said.now, &self.row)?;
            let left = snap(left - SAY_NOW_GAP - now.width);
            texts.push((now, left, baseline, REAL));
          }
        }
      }
      if !open.say.is_empty() && open.is_unfolded() {
        rules.push(snap(top + start - ROWS_RULE + 5.0));
      }
      for (index, (name, value)) in open.columns.iter().enumerate() {
        let left = snap(PAD_SIDE + inside / open.columns.len() as f32 * index as f32);
        texts.push((self.text(name, &self.word)?, left, baseline(NAME, top + start), REAL));
        texts.push((self.text(value, &self.value)?, left, baseline(VALUE, top + start + NAME.1), TEXT));
      }
      graph = open.graph.as_ref().and_then(|points| self.graph(points, (PAD_SIDE, top + graph_top, inside)));
      if !open.rows.is_empty() && rows_top > start {
        rules.push(snap(top + rows_top - ROWS_RULE + 5.0));
      }
      for (index, (name, value)) in open.rows.iter().enumerate() {
        let baseline = baseline(ROW, top + rows_top + ROW.1 * index as f32);
        let (name, value) = (self.text(name, &self.row)?, self.text(value, &self.row)?);
        let left = left_of(PAD_SIDE + inside, &value);
        texts.push((name, PAD_SIDE, baseline, REAL));
        texts.push((value, left, baseline, TEXT));
      }
    }
    let canvas = Canvas::new(size.0, size.1)?;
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
      let radius = look.radius / scale;
      let mut rect = D2D_RECT_F { left: 0.0, top: 0.0, right: width, bottom: height };
      if let Some(corner) = look.against {
        // Its round corners there fall outside the picture, which leaves square ones
        if corner.left() { rect.left -= radius } else { rect.right += radius }
        if corner.top() { rect.top -= radius } else { rect.bottom += radius }
      }
      target.FillRoundedRectangle(&D2D1_ROUNDED_RECT { rect, radiusX: radius, radiusY: radius }, &background);
      for left in lines {
        let top = line_top;
        // Whole pixels, or it would be blurry: one, two from twice the size
        target.FillRectangle(&D2D_RECT_F { left, top, right: left + scale.floor().max(1.0) / scale, bottom: top + snap(SEPARATOR) }, &thin);
      }
      for top in rules {
        let rect = D2D_RECT_F { left: PAD_SIDE, top, right: width - PAD_SIDE, bottom: top + scale.floor().max(1.0) / scale };
        target.FillRectangle(&rect, &brush(RULE.0, RULE.1)?);
      }
      if let Some(path) = &graph {
        target.DrawGeometry(path, &brush(GRAPH.0, 1.0)?, GRAPH.1, None);
      }
      for (text, left, baseline, ink) in &texts {
        let origin = windows_numerics::Vector2 { X: *left, Y: baseline - text.baseline };
        target.DrawTextLayout(origin, &text.layout, &brush(*ink, 1.0)?, D2D1_DRAW_TEXT_OPTIONS_NONE);
      }
      target.EndDraw(None, None).ok()?;
    }
    Some(canvas)
  }

  // The last 10 s as one line, its end at the right. place: left, top and width. None: too short yet.
  fn graph(&self, points: &[f32], (left, top, width): (f32, f32, f32)) -> Option<ID2D1PathGeometry> {
    const STEPS: f32 = 99.0; // between the 100 points of a whole one
    let point = |index: usize| windows_numerics::Vector2 {
      X: left + width - (points.len() - 1 - index) as f32 * width / STEPS,
      Y: top + GRAPH_HEIGHT - 1.0 - points[index] * (GRAPH_HEIGHT - 2.0),
    };
    if !(2..=100).contains(&points.len()) {
      return None;
    }
    let rest: Vec<_> = (1..points.len()).map(point).collect();
    unsafe {
      let path = self.d2d.CreatePathGeometry().ok()?;
      let sink = path.Open().ok()?;
      sink.BeginFigure(point(0), D2D1_FIGURE_BEGIN_HOLLOW);
      sink.AddLines(&rest);
      sink.EndFigure(D2D1_FIGURE_END_OPEN);
      sink.Close().ok()?;
      Some(path)
    }
  }
}

// Where the mouse pointer is; None while a program hides it (most games while you play)
fn mouse_pointer() -> Option<POINT> {
  let mut info = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
  // info has its size set, as Windows asks
  let known = unsafe { GetCursorInfo(&mut info) } != 0;
  (known && info.flags & CURSOR_SHOWING != 0 && !info.hCursor.is_null()).then_some(info.ptScreenPos)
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
    let mut real = |shown: f64, real: Option<f64>| split.real(&Count { shown, real, low1: None, low01: None, waits: Vec::new() });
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
    assert!(not_a_game("Chrome.exe") && not_a_game("VLC.exe") && not_a_game("Nuvio.exe") && not_a_game("Bubbles.scr"));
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
      let look = Look { total: total.into(), real: real.map(Into::into), word, details: Vec::new(), background: 80, scale, radius: 8.0, against: None, open: None };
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

  // 244 × 96 whatever the corner, wider only for a line that is; the French names stay in their column
  #[test]
  fn unfolds_as_big_as_the_mockup() {
    let painter = Painter::new().unwrap();
    let columns = [("1 % low", "128"), ("0,1 % low", "–"), ("Temps d’image", "100,0 ms")].map(|(name, value)| (name.to_string(), value.to_string())).to_vec();
    for (name, value) in &columns {
      let widest = painter.text(name, &painter.word).unwrap().width.max(painter.text(value, &painter.value).unwrap().width);
      assert!(widest <= OPEN_WIDTH / 3.0, "{name}: {widest}");
    }
    for (right, bottom) in [(false, false), (true, false), (false, true), (true, true)] {
      for points in [0, 1, 40, 100, 200] {
        let open = Open { say: Vec::new(), columns: columns.clone(), graph: Some(vec![0.3; points]), rows: Vec::new(), right, bottom };
        let look = Look { total: "160".into(), real: Some("80".into()), word: true, details: Vec::new(), background: 80, scale: 1.5, radius: 8.0, against: None, open: Some(open) };
        let picture = painter.draw(&look, &mut LEAST_WIDTHS.clone()).unwrap();
        assert_eq!((picture.width, picture.height), (366, 144));
        let wide = Look { total: "1".repeat(40), ..look };
        assert!(painter.draw(&wide, &mut LEAST_WIDTHS.clone()).unwrap().width > 366);
      }
    }
  }

  #[test]
  fn shortcuts_hide_and_unfold() {
    let mut choice = Choice::default();
    let mut press = |hide: bool| {
      choice.press(if hide { Press::Hide } else { Press::Unfold });
      (choice.hidden, choice.open)
    };
    assert_eq!(press(false), (false, true));
    assert_eq!(press(false), (false, false));
    // Hidden and back as it was, or unfolded by the other one
    assert_eq!(press(true), (true, false));
    assert_eq!(press(true), (false, false));
    assert_eq!(press(true), (true, false));
    assert_eq!(press(false), (false, true));
    assert_eq!(press(true), (true, true));
    assert_eq!(press(false), (false, true));
  }

  #[test]
  fn a_game_finds_its_choice_again() {
    let (mut choice, mut aside) = (Choice::default(), None);
    choice.switch(&mut aside, 1);
    assert!(choice.program == 1 && aside.is_none());
    (choice.hidden, choice.played) = (true, true);
    // Two apps that are no game, one after the other, then back
    choice.switch(&mut aside, 2);
    assert!(!choice.hidden && !choice.played);
    choice.switch(&mut aside, 3);
    choice.switch(&mut aside, 1);
    assert!(choice.hidden && choice.played && aside.is_none());
    // Two games: each has its own. A third one: the first is forgotten.
    choice.switch(&mut aside, 4);
    (choice.open, choice.played) = (true, true);
    choice.switch(&mut aside, 1);
    assert!(choice.hidden && !choice.open);
    choice.switch(&mut aside, 4);
    assert!(!choice.hidden && choice.open);
    choice.switch(&mut aside, 5);
    choice.played = true;
    choice.switch(&mut aside, 1);
    assert!(!choice.hidden && !choice.played);
  }

  // 8 pixels round whatever the size; in the screen's corner, only the opposite one is
  #[test]
  fn its_corners() {
    let painter = Painter::new().unwrap();
    // Which corners of the box have a see-through pixel: top left, top right, bottom left, bottom right
    let round = |against: Option<Corner>, scale: f32, open: bool| {
      let open = open.then(|| Open::new(&COUNT, &Limits::default(), None, &NOTHING, &ALL, &config()));
      let look = Look { total: "160".into(), real: None, word: true, details: Vec::new(), background: 80, scale, radius: 8.0, against, open };
      let mut picture = painter.draw(&look, &mut LEAST_WIDTHS.clone()).unwrap();
      let (width, height) = (picture.width, picture.height);
      let mut clear = |x: usize, y: usize| picture.pixels()[(y * width + x) * 4 + 3] == 0;
      // The curve ends 8 pixels in, at any size
      assert!(!clear(8, 0) && !clear(0, 8));
      [clear(0, 0), clear(width - 1, 0), clear(0, height - 1), clear(width - 1, height - 1)]
    };
    for (scale, open) in [(1.0, false), (1.5, false), (2.0, true)] {
      assert_eq!(round(None, scale, open), [true; 4]);
      assert_eq!(round(Some(Corner::TopLeft), scale, open), [false, false, false, true]);
      assert_eq!(round(Some(Corner::TopRight), scale, open), [false, false, true, false]);
      assert_eq!(round(Some(Corner::BottomLeft), scale, open), [false, true, false, false]);
      assert_eq!(round(Some(Corner::BottomRight), scale, open), [true, false, false, false]);
    }
  }

  #[test]
  fn keeps_a_game_unless_the_list_says_no() {
    // Not in the list, taken off it, turned on or off in it, a program Windows can't name
    assert_eq!((still_added(false, Some(None)), still_added(true, Some(None))), (Some(false), None));
    assert_eq!((still_added(false, Some(Some(true))), still_added(true, Some(Some(true)))), (Some(true), Some(true)));
    assert_eq!((still_added(false, Some(Some(false))), still_added(true, Some(Some(false)))), (None, None));
    assert_eq!((still_added(false, None), still_added(true, None)), (Some(false), Some(true)));
    // Closed
    assert!(Kept { window: null_mut(), owner: 1, program: 1, added: false }.target(&[]).is_none());
  }

  #[test]
  fn a_stopped_game_says_nothing() {
    let config = config();
    assert!(stopped(&STOPPED) && !stopped(&COUNT));
    assert!(details(&STOPPED, &Limits::default(), None, &NOTHING, &ALL, &config).iter().flat_map(|detail| &detail.values).all(|(_, value)| value == UNKNOWN));
    let open = Open::new(&STOPPED, &Limits::default(), None, &NOTHING, &ALL, &config);
    assert!(open.columns.iter().all(|(_, value)| value == UNKNOWN) && open.graph.is_some_and(|graph| graph.is_empty()));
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
  fn config() -> Config {
    let sent = r#"{"on":true,"size":150,"word":true,"line":["real","gpuMemUsed"],"unfolded":["real","low1","low01","time","graph","dlssVersion","dlssPreset","cpuTemp","cpuLoad","gpuTemp","gpuLoad","gpuMemUsed"],"fahrenheit":false,"everyMs":1000,"otherScreen":true,"corner":"bottom-right","edge":4,"always":true,"background":80,"hideFromCapture":false,"record":false,"neverRecord":["Quiet.exe"],"apps":[{"exe":"Game.exe","on":false}],"words":{"low1":"1% low","low01":"0.1% low","time":"Frame time","point":".","short1":"1%","short01":"0.1%","degrees":"{n} °C","percent":"{percent}%","memory":"{n} GB","memoryOf":"{used} / {total} GB","preset":"Preset {letter}","ownPreset":"game’s preset","off":"Off","limit":"Limit","limitedBy":"Limited by","lastMinute":"Last minute","frameLimit":"Frame limit","marked":"Moment marked, {time}","notRecorded":"This game isn’t recorded","hideKeys":"Ctrl+Alt+Shift+F"}}"#;
    let mut sent: serde_json::Value = serde_json::from_str(sent).unwrap();
    sent["coach"] = serde_json::from_str(&coach::tests::sent(false, "")).unwrap();
    serde_json::from_value(sent).unwrap()
  }

  #[test]
  fn reads_the_settings() {
    let config = config();
    assert!(config.on && config.every_ms == 1000 && config.corner == Corner::BottomRight && config.edge == 4 && config.always && config.other_screen);
    assert!(config.line == [Reading::Real, Reading::GpuMemUsed] && config.unfolded == ALL);
    assert_eq!((listed(&config.apps, "game.EXE"), listed(&config.apps, "other.exe")), (Some(false), None));
    assert!(config.leaves_out("quiet.EXE") && !config.leaves_out("Game.exe"));
  }

  const COUNT: Count = Count { shown: 160.0, real: Some(80.0), low1: Some(128.4), low01: None, waits: Vec::new() };
  const NOTHING: ForOverlayReadings = ForOverlayReadings { cpu_temp: None, cpu_load: None, gpu_temp: None, gpu_load: None, gpu_memory: None, gpu_clock: None, gpu_power: None, no_gpu: false };
  const ALL: [Reading; 12] = [
    Reading::Real, Reading::Low1, Reading::Low01, Reading::Time, Reading::Graph, Reading::DlssVersion, Reading::DlssPreset,
    Reading::CpuTemp, Reading::CpuLoad, Reading::GpuTemp, Reading::GpuLoad, Reading::GpuMemUsed,
  ];

  fn hardware(celsius: f64) -> ForOverlayReadings {
    ForOverlayReadings { cpu_temp: Some(celsius), cpu_load: Some(41.2), gpu_temp: Some(celsius - 4.0), gpu_load: Some(97.0), gpu_memory: Some((11.2 * GB, 15.92 * GB)), gpu_clock: None, gpu_power: None, no_gpu: false }
  }

  #[test]
  fn writes_what_is_ticked() {
    let mut config = config();
    let read = hardware(61.6);
    let line = |hardware: &ForOverlayReadings, ticked: &[Reading], config: &Config| {
      let part = |detail: Detail| format!("{}={}", detail.name, detail.values.into_iter().map(|(_, value)| value).collect::<Vec<_>>().join(" "));
      details(&COUNT, &Limits::default(), None, hardware, ticked, config).into_iter().map(part).collect::<Vec<_>>().join(" | ")
    };
    let rows = |hardware: &ForOverlayReadings, ticked: &[Reading], config: &Config| {
      Open::new(&COUNT, &Limits::default(), None, hardware, ticked, config).rows.into_iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join(" | ")
    };
    use Reading::*;
    assert_eq!(line(&read, &ALL, &config), "1%=128 | 0.1%=– | =6.2 ms | CPU=62° 41% | GPU=58° 97% 11.2 GB");
    assert_eq!(line(&read, &[GpuMemUsed, Low01, CpuLoad], &config), "0.1%=– | CPU=41% | GPU=11.2 GB");
    assert_eq!((line(&read, &[Real], &config), line(&read, &[], &config)), (String::new(), String::new()));
    assert_eq!(rows(&read, &ALL, &config), "CPU=62 °C · 41% | GPU=58 °C · 97% · 11.2 / 15.9 GB");
    assert_eq!((rows(&read, &[GpuMemUsed], &config), rows(&read, &[Low1], &config)), ("GPU=11.2 / 15.9 GB".into(), String::new()));
    // Not read (yet): "–", each at its place when others are known
    assert_eq!(line(&NOTHING, &[CpuTemp, GpuTemp, GpuMemUsed], &config), "CPU=– | GPU=– –");
    assert_eq!(rows(&NOTHING, &ALL, &config), "CPU=– | GPU=–");
    let no_memory = ForOverlayReadings { gpu_memory: None, ..read.clone() };
    assert_eq!(rows(&no_memory, &[GpuTemp, GpuMemUsed], &config), "GPU=58 °C · –");
    // No NVIDIA card: its part is left out
    let no_gpu = ForOverlayReadings { no_gpu: true, ..NOTHING };
    assert_eq!((line(&no_gpu, &[CpuTemp, GpuTemp, GpuMemUsed], &config), rows(&no_gpu, &ALL, &config)), ("CPU=–".into(), "CPU=–".into()));
    assert!(Open::new(&COUNT, &Limits::default(), None, &no_gpu, &[Real, GpuTemp], &config).is_empty());
    // °F, French
    config.fahrenheit = true;
    (config.words.point, config.words.memory, config.words.memory_of) = (",".into(), "{n} Go".into(), "{used} / {total} Go".into());
    assert_eq!(line(&read, &[Time, CpuTemp, GpuMemUsed], &config), "=6,2 ms | CPU=143° | GPU=11,2 Go");
    assert_eq!(rows(&read, &[GpuMemUsed], &config), "GPU=11,2 / 15,9 Go");
    // The unfolded columns and graph
    let open = |ticked: &[Reading]| Open::new(&COUNT, &Limits::default(), None, &read, ticked, &config);
    let names = |ticked: &[Reading]| open(ticked).columns.into_iter().map(|(name, _)| name).collect::<Vec<_>>();
    assert_eq!((names(&[Time, Low1]), names(&[Graph])), (vec!["1% low".to_string(), "Frame time".to_string()], Vec::new()));
    assert!(open(&[Graph]).graph.is_some() && open(&[Low1]).graph.is_none());
  }

  #[test]
  fn reads_only_what_shows() {
    let config = config();
    let asked = |form: Form| form.readings(&config).iter().filter_map(|reading| reading.sensor()).collect::<Vec<_>>();
    assert_eq!(asked(Form::Open), ["cpuTemp", "cpuLoad", "gpuTemp", "gpuLoad", "gpuMemUsed"]);
    assert_eq!((asked(Form::Line), asked(Form::Short)), (vec!["gpuMemUsed"], Vec::new()));
    assert!(Form::Short.readings(&config) == [Reading::Real]);
    assert!(Form::Short.readings(&Config { line: vec![Reading::Time], ..config.clone() }).is_empty());
  }

  #[test]
  fn writes_dlss() {
    let config = config();
    let on = |ray_reconstruction: bool, version: Option<dlss::Version>, preset: Preset| Dlss::On { ray_reconstruction, version, preset };
    let both = |dlss: Dlss, ticked: &[Reading]| (dlss_text(dlss, ticked, &config.words, false), dlss_text(dlss, ticked, &config.words, true));
    let texts = |long: &str, short: &str| (long.to_string(), short.to_string());
    let (forced, own) = (on(false, Some((310, 9)), Preset::Forced('L')), on(true, Some((3, 7)), Preset::Own));
    assert_eq!((dlss_name(forced), dlss_name(own), dlss_name(Dlss::Off)), ("DLSS", "DLSS RR", "DLSS"));
    assert_eq!(both(forced, &ALL), texts("310.9 · Preset L", "310.9 L"));
    assert_eq!(both(own, &ALL), texts("3.7 · game’s preset", "3.7 game’s preset"));
    assert_eq!(both(Dlss::Off, &ALL), texts("Off", "Off"));
    // Not found (yet)
    assert_eq!(both(on(false, None, Preset::Forced('L')), &ALL), texts("Preset L", "Preset L"));
    assert_eq!(both(on(false, None, Preset::Unknown), &ALL), texts("–", "–"));
    // One of them only
    let (version, preset) = ([Reading::DlssVersion], [Reading::DlssPreset]);
    assert_eq!((both(forced, &version), both(own, &version)), (texts("310.9", "310.9"), texts("3.7", "3.7")));
    assert_eq!((both(forced, &preset), both(own, &preset)), (texts("Preset L", "Preset L"), texts("Game’s preset", "Game’s preset")));
    // Before the CPU, on the line and in the rows
    assert_eq!(details(&COUNT, &Limits::default(), Some(forced), &NOTHING, &ALL, &config).iter().skip(3).map(|detail| detail.name.as_str()).collect::<Vec<_>>(), ["DLSS", "CPU", "GPU"]);
    let rows = Open::new(&COUNT, &Limits::default(), Some(own), &NOTHING, &ALL, &config).rows;
    assert_eq!(rows[..2], [("DLSS RR", "3.7 · game’s preset"), ("CPU", "–")].map(|(name, value)| (name.to_string(), value.to_string())));
  }

  #[test]
  fn writes_what_limits_it() {
    let (mut config, read, ticked) = (config(), hardware(62.0), [Reading::LimitedBy, Reading::Low1]);
    let line = |count: &Count, limits: &Limits, hardware: &ForOverlayReadings, config: &Config| {
      details(count, limits, None, hardware, &ticked, config).into_iter().map(|detail| format!("{} {}", detail.name, detail.values[0].1)).collect::<Vec<_>>().join(" | ")
    };
    let rows = |count: &Count, limits: &Limits, hardware: &ForOverlayReadings, config: &Config| {
      Open::new(count, limits, None, hardware, &ticked, config).rows.into_iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join(" | ")
    };
    let at = Instant::now();
    let with = |list: &[Limit]| {
      let mut limits = Limits::default();
      (limits.now, limits.minute) = (list.last().copied(), list.iter().map(|limit| (at, *limit)).collect());
      limits
    };
    use Limit::*;
    let mixed = with(&[Cpu, Cpu, Cpu, Gpu]);
    assert_eq!(line(&COUNT, &mixed, &read, &config), "Limit GPU | 1% 128");
    assert_eq!(rows(&COUNT, &mixed, &read, &config), "Limited by=GPU | Last minute=CPU 75% · GPU 25%");
    assert_eq!((line(&COUNT, &with(&[Fps]), &read, &config), rows(&COUNT, &with(&[Fps]), &read, &config)), ("Limit FPS | 1% 128".into(), "Limited by=Frame limit | Last minute=FPS 100%".into()));
    // Not known yet, a game that draws nothing, no NVIDIA card
    assert_eq!((line(&COUNT, &with(&[]), &read, &config), rows(&COUNT, &with(&[]), &read, &config)), ("Limit – | 1% 128".into(), "Limited by=– | Last minute=–".into()));
    assert_eq!((line(&STOPPED, &mixed, &read, &config), rows(&STOPPED, &mixed, &read, &config)), ("Limit – | 1% –".into(), "Limited by=– | Last minute=–".into()));
    let no_gpu = ForOverlayReadings { no_gpu: true, ..NOTHING };
    assert_eq!((line(&COUNT, &mixed, &no_gpu, &config), rows(&COUNT, &mixed, &no_gpu, &config)), ("1% 128".into(), String::new()));
    // The longest rows, in French, fit; on the line its room is the same for the three words
    let painter = Painter::new().unwrap();
    (config.words.frame_limit, config.words.last_minute, config.words.percent) = ("Limite d’images".into(), "Dernière minute".into(), "{percent} %".into());
    let open = Open::new(&COUNT, &with(&[Fps, Fps, Fps, Cpu]), None, &read, &ticked, &config);
    for (name, value) in &open.rows {
      let width = painter.text(name, &painter.row).unwrap().width + painter.text(value, &painter.row).unwrap().width;
      assert!(width + 10.0 < OPEN_WIDTH, "{name} {value}: {width}");
    }
    for word in [CPU, GPU, WORD, UNKNOWN] {
      let width = painter.text(word, &painter.value).unwrap().width;
      assert!(width <= LEAST_WIDTHS[11], "{word}: {width}");
    }
    // The card's load is read even while only the other form shows it
    assert!(!config.finds_limit() && Config { unfolded: ticked.to_vec(), ..config.clone() }.finds_limit() && Config { line: ticked.to_vec(), ..config }.finds_limit());
  }

  // The coach's box: as wide as the unfolded one, its lines cut where they must, above what is unfolded
  #[test]
  fn the_coach_has_its_room() {
    let (painter, config) = (Painter::new().unwrap(), config());
    let say = |title: &str, text: &str, foot: &str| painter.say(&Say { title: title.into(), text: text.into(), rows: Vec::new(), foot: foot.into() }).unwrap();
    let parts = |said: &[Said]| said.iter().map(|said| said.part).collect::<Vec<_>>();
    let short = say("Balanced ✓", "Keep these settings.", "Closes by itself");
    assert!(parts(&short) == [Part::Title, Part::Text, Part::Foot]);
    let (title, text) = ("Freiné par le processeur", "Baisser les graphismes n’aidera pas beaucoup. Essayez la distance d’affichage, les foules ou la physique.");
    let long = say(title, text, "Au moins 90 · Ctrl+Alt+T : terminer");
    assert!(parts(&long) == [Part::Title, Part::Text, Part::Text, Part::Text, Part::Foot], "{}", long.len());
    assert_eq!(long[1..4].iter().map(|said| said.text.as_str()).collect::<Vec<_>>().join(" "), text);
    assert!(long.iter().all(|said| painter.text(&said.text, painter.format(said.part)).unwrap().width <= OPEN_WIDTH));
    assert!(say("A", "B", "").len() == 2);
    let size = |said: &[Said], ticked: &[Reading], corner: Corner, details: Vec<Detail>, scale: f32| {
      let open = if ticked.is_empty() { Open::empty(corner) } else { Open::new(&COUNT, &Limits::default(), None, &hardware(62.0), ticked, &Config { corner, ..config.clone() }) };
      let look = Look { total: "160".into(), real: None, word: true, details, background: 80, scale, radius: 8.0, against: None, open: Some(Open { say: said.to_vec(), ..open }) };
      let picture = painter.draw(&look, &mut LEAST_WIDTHS.clone()).unwrap();
      (picture.width, picture.height)
    };
    // A game's settings to change: a row each, yours when it's known, a long name cut, its values whole
    let row = |name: &str, now: &str, value: &str| (name.to_string(), now.to_string(), value.to_string());
    let rows = vec![row("Shadow Quality", "", "High"), row("Real-Time Reflections Quality of Every Water Surface", "Ultra", "Very High")];
    let text = "Baissez beaucoup les graphismes. Dans ce jeu, au maximum :";
    let known = painter.say(&Say { title: "Trop lourd".into(), text: text.into(), rows, foot: "Au moins 90 · Ctrl+Alt+T : terminer".into() }).unwrap();
    assert!(parts(&known) == [Part::Title, Part::Text, Part::Text, Part::Row, Part::Row, Part::Foot], "{}", known.len());
    assert_eq!((known[3].text.as_str(), known[3].now.as_str(), known[3].value.as_str()), ("Shadow Quality", "", "High"));
    assert_eq!((known[4].now.as_str(), known[4].value.as_str()), ("Ultra →", "Very High"));
    let values = painter.text("Ultra →", &painter.row).unwrap().width + SAY_NOW_GAP + painter.text("Very High", &painter.strong).unwrap().width;
    let cut = painter.text(&known[4].text, &painter.row).unwrap().width + SAY_ROW_BETWEEN + values;
    assert!(known[4].text.starts_with("Real-Time Ref") && known[4].text.ends_with('…') && cut <= OPEN_WIDTH && cut > OPEN_WIDTH - 14.0, "{} {cut}", known[4].text);
    let every = details(&COUNT, &Limits::default(), None, &hardware(62.0), &ALL, &config);
    for corner in [Corner::TopLeft, Corner::TopRight, Corner::BottomLeft, Corner::BottomRight] {
      // 24 for the line, 7 + 6 around, then its lines and the 5 over the last
      assert_eq!((size(&short, &[], corner, Vec::new(), 1.0), size(&long, &[], corner, Vec::new(), 1.0)), ((244, 90), (244, 124)));
      assert_eq!(size(&short, &[], corner, Vec::new(), 1.5), (366, 135));
      // The sentence in two lines, 6 over the rows, the last line
      assert_eq!(size(&known, &[], corner, Vec::new(), 1.0), (244, 24 + 13 + 3 * 17 + 6 + 2 * 18 + 5 + 14));
      // With what is unfolded: a rule in between
      assert_eq!(size(&short, &[Reading::Low1, Reading::Graph], corner, Vec::new(), 1.0), (244, 90 + 11 + 59));
      assert_eq!(size(&short, &[Reading::CpuLoad], corner, Vec::new(), 1.0), (244, 90 + 11 + 18));
      // Under a longer line
      let wide = size(&short, &[], corner, every.clone(), 1.0);
      assert!(wide.0 > 300 && wide.1 == 90);
    }
  }

  // "Moment marked, 21:14": alone it's as wide as its words or the line, in any corner; above the coach's
  // box and what is unfolded, a rule in between
  #[test]
  fn a_marked_moment_has_its_room() {
    let (painter, config) = (Painter::new().unwrap(), config());
    let note = Said::new(Part::Note, "Moment marqué, 21:14".into());
    let width = painter.text(&note.text, &painter.row).unwrap().width;
    let coach = painter.say(&Say { title: "Balanced ✓".into(), text: "Keep these settings.".into(), rows: Vec::new(), foot: "Closes by itself".into() }).unwrap();
    for corner in [Corner::TopLeft, Corner::TopRight, Corner::BottomLeft, Corner::BottomRight] {
      let size = |total: &str, coach: &[Said], ticked: &[Reading], scale: f32| {
        let open = if ticked.is_empty() { Open::empty(corner) } else { Open::new(&COUNT, &Limits::default(), None, &hardware(62.0), ticked, &Config { corner, ..config.clone() }) };
        let say = [std::slice::from_ref(&note), coach].concat();
        let look = Look { total: total.into(), real: None, word: true, details: Vec::new(), background: 80, scale, radius: 8.0, against: None, open: Some(Open { say, ..open }) };
        let picture = painter.draw(&look, &mut LEAST_WIDTHS.clone()).unwrap();
        (picture.width as f32, picture.height)
      };
      for scale in [1.0, 1.25, 1.5] {
        assert_eq!(size("160", &[], &[], scale), (((width + 2.0 * PAD_SIDE) * scale - 0.001).ceil(), (54.0 * scale).ceil() as usize as _));
      }
      assert!(width < 140.0 && size(&"1".repeat(40), &[], &[], 1.0).0 > 200.0);
      // The coach's box alone is 90 high, 17 + 11 for the note and the rule
      assert_eq!(size("160", &coach, &[], 1.0), (244.0, 90 + 28));
      assert_eq!(size("160", &[], &[Reading::CpuLoad], 1.0), (244.0, 55 + 28));
      assert_eq!(size("160", &coach, &[Reading::CpuLoad], 1.0), (244.0, 90 + 28 + 29));
    }
  }

  #[test]
  fn the_coach_s_shortcut() {
    let coach: coach::Config = serde_json::from_str(&coach::tests::sent(true, r#"{"exe":"Game.exe","highest":false,"quiet":true,"last":null}"#)).unwrap();
    let mut choice = Choice { talk: Some(Talk::new(Some("Game.exe".into()), true, &coach)), ..Default::default() };
    let mut press = |press: Press| {
      choice.press(press);
      (choice.hidden, choice.talk.as_ref().is_some_and(Talk::is_open))
    };
    assert_eq!((press(Press::Coach), press(Press::Coach)), ((false, true), (false, false)));
    // Hidden with the line: it comes back, open, whatever it was
    assert_eq!((press(Press::Hide), press(Press::Coach)), ((true, false), (false, true)));
    assert_eq!((press(Press::Hide), press(Press::Coach)), ((true, true), (false, true)));
    // Off: nothing
    let mut off = Choice { hidden: true, ..Default::default() };
    off.press(Press::Coach);
    assert!(off.hidden && off.talk.is_none());
  }

  // Longer than the short line, the same height, still while its numbers change; each part of the box
  // unticked takes its height away
  #[test]
  fn details_and_rows_have_their_room() {
    let (painter, config) = (Painter::new().unwrap(), config());
    let look = |details: Vec<Detail>, open: Option<Open>, scale: f32| Look { total: "160".into(), real: Some("80".into()), word: true, details, background: 80, scale, radius: 8.0, against: None, open };
    let mut widths = LEAST_WIDTHS;
    let mut size = |look: Look| painter.draw(&look, &mut widths).map(|picture| (picture.width, picture.height)).unwrap();
    let short = size(look(Vec::new(), None, 1.0));
    let first = size(look(details(&COUNT, &Limits::default(), None, &hardware(62.0), &ALL, &config), None, 1.0));
    assert!(first.1 == 24 && (440..=560).contains(&first.0) && short.0 < 110, "{short:?} {first:?}");
    assert_eq!(size(look(details(&Count { low01: Some(91.0), ..COUNT }, &Limits::default(), None, &hardware(58.0), &ALL, &config), None, 1.0)), first);
    for (scale, height) in [(1.0, 143), (1.5, 215), (2.0, 286)] {
      for (right, bottom) in [(false, false), (true, true)] {
        let open = Open { right, bottom, ..Open::new(&COUNT, &Limits::default(), None, &hardware(62.0), &ALL, &config) };
        assert_eq!(size(look(Vec::new(), Some(open), scale)).1, height);
        // The longest text, in French, fits too
        let mut open = Open { right, bottom, ..Open::new(&COUNT, &Limits::default(), None, &hardware(62.0), &ALL, &config) };
        open.rows.insert(0, (DLSS_RR.to_string(), "310.9 · preset du jeu".to_string()));
        let three = size(look(Vec::new(), Some(open), scale));
        assert_eq!(three, ((244.0 * scale) as i32 as _, ((143.0 + ROW.1) * scale).ceil() as i32 as _));
      }
    }
    use Reading::*;
    for (ticked, height) in [(&[Low1, Graph][..], 96), (&[Time], 68), (&[Graph], 60), (&[CpuLoad], 55), (&[CpuLoad, GpuLoad], 73), (&[Low1, CpuLoad], 97), (&[Graph, CpuLoad], 89)] {
      for bottom in [false, true] {
        let open = Open { bottom, ..Open::new(&Count { waits: vec![62; 100], ..COUNT }, &Limits::default(), None, &hardware(62.0), ticked, &config) };
        assert_eq!(size(look(Vec::new(), Some(open), 1.0)), (244, height));
      }
    }
    // The longest rows, in French and °F, fit too
    let widest = painter.text("212 °F · 100 % · 111,2 / 115,9 Go", &painter.row).unwrap().width + painter.text(GPU, &painter.row).unwrap().width;
    assert!(widest + 10.0 < OPEN_WIDTH, "{widest}");
  }
}
