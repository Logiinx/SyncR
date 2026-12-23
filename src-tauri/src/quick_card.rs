// The quick card (PC): Ctrl+Alt+N anywhere in Windows opens a small box over the app you're in, to
// write a Board card, or a few lines at the end of a note. The box is a page of its own (quick-card.html, quickCard.tsx) in a see-through
// window, in the upper middle of the screen the mouse is on. It closes by itself when another window
// takes the focus; closed by its own keys, the focus goes back to the window it came from.
// Made at the first press, then kept hidden: the next presses show it at once, and what was typed
// is still in it. The box can't open the notes: its text goes to the main window, which saves it and
// answers (quickCardSave.ts). The shortcut has a thread of its own and is held only while the setting is on.
// The player's "Note at 12:34…" opens the same box about a moment of the video (quick_card_moment),
// also with the shortcut's setting off; the video waits until the box closes.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::badge::{Badge, Click, Mark};
use crate::widget_place::{monitor_dpi, work_area};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use windows_sys::Win32::Foundation::{HWND, POINT};
use windows_sys::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTONEAREST};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  GetCursorPos, GetForegroundWindow, GetMessageW, GetWindowLongPtrW, IsWindow, PeekMessageW, PostThreadMessageW, SetForegroundWindow,
  SetWindowLongPtrW, GWL_EXSTYLE, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY, WS_EX_TOOLWINDOW,
};

pub const QUICK_CARD: &str = "quick-card";
const PAGE: &str = "quick-card.html";
const SHORTCUT: i32 = 1;
const WM_ON: u32 = WM_APP + 1;
const WM_OFF: u32 = WM_APP + 2;
// A page that hasn't answered by then never will: the next press makes the box again
const ANSWER_LIMIT: Duration = Duration::from_secs(10);
const FROM_TOP: f64 = 0.22; // of the screen's height

// From the page (the setting, and the PIN lock)
#[derive(serde::Deserialize, Clone)]
pub struct Config {
  on: bool,
  locked: Option<String>, // SyncR waits for its PIN: the box stays shut, a badge says this instead
}

// A moment of the video in the player (videoPlayer.ts)
#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct Moment {
  title: String,
  url: String, // plays from that second
  at: String,  // "12:34"
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Stage {
  None,
  Making,  // its window and page are loading, it opens once they're in
  Waiting, // ready, hidden
  Opening, // its page draws the box
  Open,
  Closing, // its page was asked to close it
}

struct BoxState {
  stage: Stage,
  since: Option<Instant>, // when it got to this stage
  before: isize,          // the window that had the focus when it opened
}

static CONFIG: Mutex<Config> = Mutex::new(Config { on: false, locked: None });
static STATE: Mutex<BoxState> = Mutex::new(BoxState { stage: Stage::None, since: None, before: 0 });
static SHORTCUT_THREAD: OnceLock<u32> = OnceLock::new();
static MOMENT: Mutex<Option<Moment>> = Mutex::new(None); // for the box's page, once it opens
static VIDEO_WAITS: AtomicBool = AtomicBool::new(false); // paused until the box closes

// Never held while calling Tauri: that waits for the main thread, which may itself wait for the lock
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl BoxState {
  fn go(&mut self, stage: Stage) {
    self.stage = stage;
    self.since = Some(Instant::now());
  }
}

// Goes to `to` if it's at `from` now
fn step(from: Stage, to: Stage) -> bool {
  let mut state = lock(&STATE);
  let right = state.stage == from;
  if right {
    state.go(to);
  }
  right
}

// ---------- The shortcut ----------

// Called at start, once unlocked, and when the setting changes
#[tauri::command]
pub fn quick_card_config(app: AppHandle, config: Config) {
  let on = config.on;
  let locks = config.locked.is_some();
  *lock(&CONFIG) = config;
  // Locked with the box open: it can list the notes' names. What was typed stays in it.
  if locks {
    close_box(&app);
  }
  if !on && SHORTCUT_THREAD.get().is_none() {
    return;
  }
  let handle = app.clone();
  let thread = *SHORTCUT_THREAD.get_or_init(|| {
    let (started, id) = mpsc::channel();
    std::thread::spawn(move || listen(handle, started));
    id.recv().unwrap_or(0)
  });
  if thread != 0 {
    unsafe { PostThreadMessageW(thread, if on { WM_ON } else { WM_OFF }, 0, 0) };
  }
  if !on {
    lock(&STATE).go(Stage::None);
    remove(&app);
    video_goes_on(&app, false);
  }
}

// Windows sends the key press to the thread that asked for it
fn listen(app: AppHandle, started: mpsc::Sender<u32>) {
  unsafe {
    let mut message: MSG = std::mem::zeroed();
    // Makes the thread's message queue, so the on/off messages posted to it aren't lost
    PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
    let _ = started.send(GetCurrentThreadId());
    let mut held = false;
    while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
      match message.message {
        WM_ON if !held => {
          held = RegisterHotKey(std::ptr::null_mut(), SHORTCUT, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, u32::from(b'N')) != 0;
          if !held {
            log::warn!("Quick card: Ctrl+Alt+N is already taken by another app");
          }
        }
        WM_OFF if held => {
          UnregisterHotKey(std::ptr::null_mut(), SHORTCUT);
          held = false;
        }
        WM_HOTKEY => pressed(&app),
        _ => {}
      }
    }
  }
}

// What a press does, from where the box is now
#[derive(PartialEq, Debug)]
enum Press {
  Make,
  Remake, // its page never answered
  Show,
  Close,
  Nothing, // on its way already
}

fn press(stage: Stage, waited: Duration) -> Press {
  match stage {
    Stage::None => Press::Make,
    Stage::Waiting => Press::Show,
    Stage::Open => Press::Close,
    Stage::Making | Stage::Opening | Stage::Closing if waited >= ANSWER_LIMIT => Press::Remake,
    Stage::Making | Stage::Opening | Stage::Closing => Press::Nothing,
  }
}

fn pressed(app: &AppHandle) {
  // Off: turned off just now
  if lock(&CONFIG).on && !locked() {
    open(app, false);
  }
}

fn close_box(app: &AppHandle) {
  if step(Stage::Open, Stage::Closing) {
    tell_page(app, "closeQuickCard", "");
  }
}

// SyncR waits for its PIN: a badge says so
pub fn locked() -> bool {
  let Some(text) = lock(&CONFIG).locked.clone() else { return false };
  crate::badge::show(Badge { mark: Some(Mark::NotDone), text, click: Click::Nothing });
  true
}

// From the main window: the player's "Note at 12:34…" (video_window.rs /moment). None: not for the
// open video, so nothing opens.
#[tauri::command]
pub fn quick_card_moment(app: AppHandle, moment: Option<Moment>) {
  let Some(moment) = moment else { return crate::video_window::moment_done(&app, false) };
  // On a thread of its own: making a window waits for the main one
  std::thread::spawn(move || {
    // The box was open over another app: the click in the player is closing it
    for _ in 0..20 {
      if lock(&STATE).stage != Stage::Closing {
        break;
      }
      std::thread::sleep(Duration::from_millis(25));
    }
    *lock(&MOMENT) = Some(moment);
    VIDEO_WAITS.store(true, Ordering::SeqCst);
    open(&app, true);
  });
}

fn video_goes_on(app: &AppHandle, keyboard: bool) {
  if VIDEO_WAITS.swap(false, Ordering::SeqCst) {
    crate::video_window::moment_done(app, keyboard);
  }
}

// moment: for one (MOMENT), else the shortcut
fn open(app: &AppHandle, moment: bool) {
  let what = {
    let mut state = lock(&STATE);
    let what = match press(state.stage, state.since.map(|since| since.elapsed()).unwrap_or_default()) {
      Press::Close if moment => Press::Show, // open already: it takes the moment
      what => what,
    };
    match what {
      Press::Make | Press::Remake => state.go(Stage::Making),
      Press::Show => state.go(Stage::Opening),
      Press::Close => state.go(Stage::Closing),
      Press::Nothing => {}
    }
    if matches!(what, Press::Make | Press::Remake | Press::Show) {
      state.before = unsafe { GetForegroundWindow() } as isize;
    }
    what
  };
  match what {
    Press::Make => make(app),
    Press::Remake => {
      remove(app);
      make(app);
    }
    Press::Show => open_page(app),
    Press::Close => tell_page(app, "closeQuickCard", ""),
    // Its page is still on its way: it takes the moment with it
    Press::Nothing => {}
  }
}

// ---------- The window ----------

// Called in its page, which then needs no right to listen to the app's events
fn tell_page(app: &AppHandle, what: &str, with: &str) {
  if let Some(window) = app.get_webview_window(QUICK_CARD) {
    let _ = window.eval(format!("window.{what}?.({with})"));
  }
}

fn open_page(app: &AppHandle) {
  let moment = lock(&MOMENT).take();
  let moment = serde_json::to_string(&moment).unwrap_or_else(|_| "null".into());
  tell_page(app, "openQuickCard", &moment);
}

fn remove(app: &AppHandle) {
  if let Some(window) = app.get_webview_window(QUICK_CARD) {
    let _ = window.destroy();
  }
}

// On the shortcut's thread: making a window waits for the main one
fn make(app: &AppHandle) {
  let built = WebviewWindowBuilder::new(app, QUICK_CARD, WebviewUrl::App(PAGE.into()))
    .title("SyncR")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .visible(false)
    .focused(false)
    // Same origin as the main window, so it reads the same language and look
    .use_https_scheme(true)
    .on_navigation(|url| url.path().strip_prefix('/') == Some(PAGE))
    .disable_drag_drop_handler() // it takes no files (and see widget_menu.rs)
    .build();
  let window = match built {
    Ok(window) => window,
    Err(e) => {
      log::warn!("Quick card: no window: {e}");
      step(Stage::Making, Stage::None);
      *lock(&MOMENT) = None;
      video_goes_on(app, false);
      return;
    }
  };
  // Turned off while it was being made (a moment's box doesn't need the setting)
  if !lock(&CONFIG).on && !VIDEO_WAITS.load(Ordering::SeqCst) {
    let _ = window.destroy();
    return;
  }
  let handle = app.clone();
  window.on_window_event(move |event| match event {
    // Alt+F4: closed like with Escape, so what was typed stays
    WindowEvent::CloseRequested { api, .. } => {
      api.prevent_close();
      tell_page(&handle, "closeQuickCard", "");
    }
    _ => {}
  });
  // A tool window: not in Alt+Tab, and not one of the windows Window Layout looks after
  if let Ok(hwnd) = window.hwnd() {
    let hwnd = hwnd.0 as HWND;
    unsafe { SetWindowLongPtrW(hwnd, GWL_EXSTYLE, GetWindowLongPtrW(hwnd, GWL_EXSTYLE) | WS_EX_TOOLWINDOW as isize) };
  }
}

// Upper middle of the screen the mouse is on. width, height: at 100 % (Windows' scale is added here)
fn place(window: &WebviewWindow, width: f64, height: f64) {
  let mut mouse = POINT { x: 0, y: 0 };
  let monitor = unsafe {
    GetCursorPos(&mut mouse);
    MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST)
  };
  let Some(area) = work_area(monitor) else { return };
  let scale = f64::from(monitor_dpi(monitor)) / 96.0;
  let (x, y, w, h) = spot((area.left, area.top, area.right, area.bottom), width * scale, height * scale);
  // The place first: on another monitor's scale, Windows resizes it
  let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
  let _ = window.set_size(tauri::PhysicalSize::new(w, h));
}

// x, y, width, height in an area (left, top, right, bottom), all of it inside
fn spot((left, top, right, bottom): (i32, i32, i32, i32), width: f64, height: f64) -> (i32, i32, u32, u32) {
  let (room_x, room_y) = (f64::from(right - left).max(1.0), f64::from(bottom - top).max(1.0));
  // max before min: numbers that aren't numbers can't come out of it
  let (w, h) = (width.max(1.0).min(room_x), height.max(1.0).min(room_y));
  let x = f64::from(left) + (room_x - w) / 2.0;
  let y = f64::from(top) + (room_y * FROM_TOP).min(room_y - h);
  (x.round() as i32, y.round() as i32, w.round() as u32, h.round() as u32)
}

// Hidden. Still the window in front (closed by its keys): the focus goes back to the one it had
// before. Closed because another window took the focus: that one keeps it.
fn hide(app: &AppHandle) {
  let before = lock(&STATE).before as HWND;
  let Some(window) = app.get_webview_window(QUICK_CARD) else { return };
  let mut given_back = false;
  if let Ok(hwnd) = window.hwnd() {
    unsafe {
      if GetForegroundWindow() == hwnd.0 as HWND && !before.is_null() && IsWindow(before) != 0 {
        given_back = SetForegroundWindow(before) != 0;
      }
    }
  }
  let _ = window.hide();
  *lock(&MOMENT) = None;
  video_goes_on(app, given_back);
}

// ---------- Saving ----------

#[derive(serde::Serialize, Clone)]
struct Written {
  id: String,
  text: String,
  note: Option<String>,
  moment: Option<Moment>,
}

// From the box's page: Enter. The main window saves the text at the end of this note (its id), or
// as a Board card. moment: the video's, under the text.
#[tauri::command]
pub fn quick_card_save(app: AppHandle, id: String, text: String, note: Option<String>, moment: Option<Moment>) -> Result<(), String> {
  app.emit_to("main", "quick-card-save", Written { id, text, note, moment }).map_err(|e| e.to_string())
}

// From the main window: that text is saved, in this place (the badge's words), or couldn't be
// (none). The box then forgets it, or takes it back.
#[tauri::command]
pub fn quick_card_saved(app: AppHandle, id: String, place: Option<String>) {
  let Ok(answer) = serde_json::to_string(&(id, place)) else { return };
  if let Some(window) = app.get_webview_window(QUICK_CARD) {
    let _ = window.eval(format!("window.quickCardSaved?.(...{answer})"));
  }
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct NoteName {
  id: String,
  title: String,
}

// From the main window: the names of the notes, for the box's list of places
#[tauri::command]
pub fn quick_card_notes(app: AppHandle, notes: Vec<NoteName>) {
  let Ok(notes) = serde_json::to_string(&notes) else { return };
  if let Some(window) = app.get_webview_window(QUICK_CARD) {
    let _ = window.eval(format!("window.quickCardNotes?.({notes})"));
  }
}

// From the box's page: "loaded" (its page is in), "notes" (asks the main window for their names),
// "ready" (the box is drawn, this big: show it), "close", "saved" and "not-saved" (the badge says
// `text`)
#[tauri::command]
pub fn quick_card(app: AppHandle, action: String, width: Option<f64>, height: Option<f64>, text: Option<String>) {
  match action.as_str() {
    // Open or on its way: the page was loaded again (F5), its box is drawn again
    "loaded" => {
      let show = {
        let mut state = lock(&STATE);
        let show = !matches!(state.stage, Stage::None | Stage::Waiting);
        if show {
          state.go(Stage::Opening);
        }
        show
      };
      if show {
        open_page(&app);
      }
    }
    "notes" => {
      let _ = app.emit_to("main", "quick-card-notes", ());
    }
    "ready" => {
      if !step(Stage::Opening, Stage::Open) {
        return;
      }
      // Locked while it was being drawn
      if lock(&CONFIG).locked.is_some() {
        return close_box(&app);
      }
      if let Some(window) = app.get_webview_window(QUICK_CARD) {
        place(&window, width.unwrap_or(464.0), height.unwrap_or(400.0));
        crate::widget_menu::show_with_keyboard(&window);
      }
    }
    "close" => {
      if step(Stage::Open, Stage::Waiting) || step(Stage::Closing, Stage::Waiting) {
        hide(&app);
      }
    }
    "saved" | "not-saved" => {
      let mark = if action == "saved" { Mark::Done } else { Mark::NotDone };
      crate::badge::show(Badge { mark: Some(mark), text: text.unwrap_or_default(), click: Click::Nothing });
    }
    _ => {}
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_press_opens_then_closes() {
    let now = Duration::ZERO;
    assert_eq!(press(Stage::None, now), Press::Make);
    assert_eq!(press(Stage::Waiting, now), Press::Show);
    assert_eq!(press(Stage::Open, ANSWER_LIMIT), Press::Close);
  }

  #[test]
  fn a_press_waits_for_a_slow_page_but_not_forever() {
    for stage in [Stage::Making, Stage::Opening, Stage::Closing] {
      assert_eq!(press(stage, Duration::from_secs(1)), Press::Nothing);
      assert_eq!(press(stage, ANSWER_LIMIT), Press::Remake);
    }
  }

  #[test]
  fn upper_middle_and_always_inside() {
    assert_eq!(spot((0, 0, 1920, 1000), 460.0, 400.0), (730, 220, 460, 400));
    // A second screen on the left of the main one
    assert_eq!(spot((-1920, 100, 0, 1100), 460.0, 400.0), (-1190, 320, 460, 400));
    // A low screen: moved up, then cut to it
    assert_eq!(spot((0, 0, 1000, 450), 460.0, 400.0), (270, 50, 460, 400));
    assert_eq!(spot((0, 0, 400, 300), 460.0, 400.0), (0, 0, 400, 300));
    assert_eq!(spot((0, 0, 1000, 1000), f64::NAN, -5.0), (500, 220, 1, 1));
  }
}
