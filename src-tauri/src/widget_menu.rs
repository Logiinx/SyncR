// The right-click menu of SyncR's windows outside the app (the Hardware widget, the Spotify strip,
// the Spotify widget, the air purifier strip and the performance overlay), and their pop-ups (the mouse battery strip's, the
// air purifier strip's, the Hardware widget's graph): a page of its own (widget-menu.html) in a see-through window over (all but one
// column of) the monitor, so the menu and its side lists can open anywhere on it, and a click elsewhere
// lands on it and closes the menu, like the app's own menus. Making that window and loading its
// page takes ~0.1 s (measured), which showed as a pause before the menu, so it's made hidden as
// soon as the mouse is over its owner (prepare), and a right-click only has to show it (open).
// Not right-clicked: removed a few seconds after the mouse leaves (away), so nothing stays loaded
// while unused. Closed: removed too.
// One menu at a time, shared by all owners: the page is told whose it is when it opens, so a menu
// made for one serves another just as well.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows_sys::Win32::UI::WindowsAndMessaging::{
  GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsWindow, IsWindowVisible,
  SetForegroundWindow, SetWindowLongPtrW, GUITHREADINFO, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
};

pub const MENU: &str = "widget-menu";

// Whose menu it is: its page shows that one's items, and its choices go to that one's part of the
// main window (hardware.ts, spotify.ts, purifierLive.ts, performanceOverlay.ts)
#[derive(Clone, Copy, PartialEq)]
pub enum Owner {
  Hardware,
  SpotifyStrip,
  SpotifyWidget,
  MouseBattery,
  AirPurifier,
  PerformanceOverlay,
}

impl Owner {
  // For the page: which items
  fn page(self) -> &'static str {
    match self {
      Owner::Hardware => "hardware",
      Owner::SpotifyStrip => "spotify-strip",
      Owner::SpotifyWidget => "spotify-widget",
      Owner::MouseBattery => "mouse-battery",
      Owner::AirPurifier => "air-purifier",
      Owner::PerformanceOverlay => "performance-overlay",
    }
  }
  // For the main window: "<module>-menu" (a choice) and "<module>-open" (its settings…)
  fn module(self) -> &'static str {
    match self {
      Owner::Hardware => "hardware",
      Owner::SpotifyStrip | Owner::SpotifyWidget => "spotify",
      Owner::MouseBattery => "mouse-battery",
      Owner::AirPurifier => "air-purifier",
      Owner::PerformanceOverlay => "performance-overlay",
    }
  }
}

#[derive(Clone, Copy, PartialEq)]
enum Stage {
  None,
  Making,  // its window and page are loading
  Waiting, // ready, hidden, for a right-click
  Open,
  Closing,
}
struct MenuState {
  stage: Stage,
  owner: Owner,           // the last one the mouse was over, or the one it's open for
  window: isize,          // that one's window (screen pixels: the mouse over it keeps a waiting menu)
  area: RECT,             // the monitor it covers (screen pixels)
  open_at: Option<(POINT, bool)>, // clicked while it was being made: opened there once its page is in (true: the pop-up)
  away: u32,              // seconds the mouse has been off the owner while it waits
  making: u32,            // seconds it has been loading, or open without showing
  menu: isize,            // the menu's own window (0: not built yet)
  about: Option<serde_json::Value>, // what its page has to know (the overlay's: which game)
  before: isize,          // the window that gets the keyboard back once it closes: the game (0: Windows chooses)
  made: u64,              // which menu (each one made gets the next number): a late one knows it's not wanted
}
const NO_AREA: RECT = RECT { left: 0, top: 0, right: 0, bottom: 0 };
static STATE: Mutex<MenuState> = Mutex::new(MenuState {
  stage: Stage::None,
  owner: Owner::Hardware,
  window: 0,
  area: NO_AREA,
  open_at: None,
  away: 0,
  making: 0,
  menu: 0,
  about: None,
  before: 0,
  made: 0,
});
static APP: Mutex<Option<AppHandle>> = Mutex::new(None);
const KEPT: u32 = 5; // seconds a waiting menu stays after the mouse leaves its owner
// A page that hasn't said "loaded" by then never will (it failed): the menu goes, and the next
// time the mouse comes it's made again (else no right-click would open it until SyncR restarts)
const LOAD_LIMIT: u32 = 10;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
  mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// At start (lib.rs): menus are made from the owners' own threads
pub fn init(app: AppHandle) {
  *lock(&APP) = Some(app);
}

// No menu any more: the next mouse over an owner makes one again
fn gone(state: &mut MenuState) {
  state.stage = Stage::None;
  state.open_at = None;
  state.away = 0;
  state.making = 0;
  state.menu = 0;
}

// Open (for any owner: it covers the whole monitor). "On top" then leaves the menu above the
// widget, and a right-click on it isn't the widget's
pub fn is_open() -> bool {
  lock(&STATE).stage == Stage::Open
}

// The mouse, and the monitor it's on
fn mouse_monitor() -> Option<(POINT, RECT)> {
  let mut mouse = POINT { x: 0, y: 0 };
  let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, rcMonitor: NO_AREA, rcWork: NO_AREA, dwFlags: 0 };
  // info has its size set, as Windows asks
  let found = unsafe { GetCursorPos(&mut mouse) != 0 && GetMonitorInfoW(MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST), &mut info) != 0 };
  found.then_some((mouse, info.rcMonitor))
}

// The mouse is over an owner's window: the menu gets ready, hidden, if it isn't yet
pub fn prepare(owner: Owner, window: HWND) {
  let making = {
    let mut state = lock(&STATE);
    // Open, or clicked while being made (open_at): it stays the clicked one's, even if the mouse
    // reaches another owner before the page is in
    let promised = state.stage == Stage::Making && state.open_at.is_some();
    if state.stage != Stage::Open && !promised {
      state.owner = owner;
      state.window = window as isize;
    }
    state.away = 0;
    state.stage == Stage::None
  };
  if making {
    if let Some((_, area)) = mouse_monitor() {
      make(area, None);
    }
  }
}

// Right-click on an owner: its menu where the mouse is. Waiting: shown now; still being made:
// once its page is in; not made (a right-click without a move over it first): made now.
pub fn open(owner: Owner, window: HWND) {
  open_as(owner, window, false, None);
}

// The same over a game, which gets the keyboard back once it closes. about: for the page.
pub fn open_over(owner: Owner, window: HWND, about: serde_json::Value) {
  open_as(owner, window, false, Some(about));
}

// Left click on the mouse battery or air purifier strip, or the Hardware widget: its pop-up by it, in the same window as the menus
// (ready as soon as the mouse is over the strip; a click anywhere else, the strip too, lands on
// the window and closes it)
pub fn open_popup(owner: Owner, window: HWND) {
  open_as(owner, window, true, None);
}

fn open_as(owner: Owner, window: HWND, popup: bool, about: Option<serde_json::Value>) {
  let Some((mouse, area)) = mouse_monitor() else { return };
  let made_for = {
    let mut state = lock(&STATE);
    if matches!(state.stage, Stage::Open | Stage::Closing) {
      return;
    }
    state.owner = owner;
    state.window = window as isize;
    state.before = if about.is_some() { unsafe { GetForegroundWindow() as isize } } else { 0 };
    state.about = about;
    match state.stage {
      Stage::Making => {
        state.open_at = Some((mouse, popup));
        return;
      }
      Stage::Waiting => {
        state.stage = Stage::Open;
        Some(state.area)
      }
      _ => None,
    }
  };
  match made_for {
    Some(made_for) => show(owner, mouse, area, made_for, popup),
    None => make(area, Some((mouse, popup))),
  }
}

fn make(area: RECT, open_at: Option<(POINT, bool)>) {
  let Some(app) = lock(&APP).clone() else { return };
  let made = {
    let mut state = lock(&STATE);
    if state.stage != Stage::None {
      return;
    }
    state.stage = Stage::Making;
    state.area = area;
    state.open_at = open_at;
    state.away = 0;
    state.making = 0;
    state.made += 1;
    state.made
  };
  // Making a window waits for the app's main thread: not on the owner's, which draws it
  std::thread::spawn(move || {
    let mine = move |state: &MenuState| state.made == made;
    let built = WebviewWindowBuilder::new(&app, MENU, WebviewUrl::App("widget-menu.html".into()))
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
      // Same origin as the main window, so it reads the same saved settings and language
      .use_https_scheme(true)
      .on_navigation(|url| url.path() == "/widget-menu.html")
      // Its file-drop listener is let go only after the window is gone, which Windows refuses:
      // each menu then kept 2 handles (shared memory) until SyncR closed. The menu takes no files.
      .disable_drag_drop_handler()
      .build();
    let Ok(menu) = built else {
      let mut state = lock(&STATE);
      if mine(&state) {
        gone(&mut state);
      }
      return;
    };
    // Given up on while it was being made (it took too long): not wanted any more
    {
      let state = lock(&STATE);
      if !mine(&state) || state.stage != Stage::Making {
        drop(state);
        let _ = menu.destroy();
        return;
      }
    }
    // Gone in any way: a look shown from it goes back to the saved one
    let handle = app.clone();
    menu.on_window_event(move |event| {
      if matches!(event, tauri::WindowEvent::Destroyed) {
        let mut state = lock(&STATE);
        let owner = state.owner;
        if mine(&state) {
          gone(&mut state);
        }
        drop(state);
        let _ = handle.emit_to("main", &format!("{}-menu", owner.module()), serde_json::json!({ "preview": null }));
      }
    });
    // A tool window (still hidden, so it takes now): over the whole monitor it would otherwise
    // pass for a full-screen app, and "Hide during full screen" hid its owner while it was open
    if let Ok(hwnd) = menu.hwnd() {
      let window = hwnd.0 as HWND;
      {
        let mut state = lock(&STATE);
        if mine(&state) {
          state.menu = window as isize;
        }
      }
      // window is the menu's, alive: it's only destroyed from this app's own calls
      unsafe {
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        SetWindowLongPtrW(window, GWL_EXSTYLE, style | WS_EX_TOOLWINDOW as isize);
      }
    }
    place(&menu, area);
  });
}

// What the window covers: the monitor but its left column of pixels. A focused window covering
// all of it passes for a full-screen app to Windows, which then turned "Do not disturb" on (its
// bell in the taskbar) while the menu was open. A click in that column still closes the menu
// (the page closes when it loses the focus).
fn covered(area: RECT) -> RECT {
  RECT { left: area.left + 1, ..area }
}

// Over the monitor (placed first: on another monitor's scale, Windows resizes it)
fn place(menu: &tauri::WebviewWindow, area: RECT) {
  let area = covered(area);
  let _ = menu.set_position(tauri::PhysicalPosition::new(area.left, area.top));
  let _ = menu.set_size(tauri::PhysicalSize::new((area.right - area.left).max(1) as u32, (area.bottom - area.top).max(1) as u32));
}

// Tells its page whose menu it is, where the mouse is and the window's size in screen pixels
// (moved first if the right-click is on another monitor than the one it was made for); the page
// draws the menu once the window has that size, then asks to be shown (widget_menu "ready").
// It also gets its owner's place (screen pixels, from the window's corner): a pop-up opens by it
// (a menu can lead to one: "Graph" in the Hardware widget's).
fn show(owner: Owner, mouse: POINT, area: RECT, made_for: RECT, popup: bool) {
  let Some(app) = lock(&APP).clone() else { return };
  std::thread::spawn(move || {
    let Some(menu) = app.get_webview_window(MENU) else { return };
    let same = (area.left, area.top, area.right, area.bottom) == (made_for.left, made_for.top, made_for.right, made_for.bottom);
    if !same {
      lock(&STATE).area = area;
      place(&menu, area);
    }
    let area = covered(area);
    let mut owner_rect = NO_AREA;
    let (owner_window, about) = {
      let state = lock(&STATE);
      (state.window as HWND, state.about.clone())
    };
    // The owner's window may be gone meanwhile: then no place, and the page uses the mouse
    let anchor = (!owner_window.is_null() && unsafe { GetWindowRect(owner_window, &mut owner_rect) } != 0).then(|| {
      serde_json::json!({
        "left": owner_rect.left - area.left,
        "top": owner_rect.top - area.top,
        "right": owner_rect.right - area.left,
        "bottom": owner_rect.bottom - area.top,
      })
    });
    let at = serde_json::json!({
      "popup": popup,
      "anchor": anchor,
      "for": owner.page(),
      "about": about,
      "x": mouse.x - area.left,
      "y": mouse.y - area.top,
      "w": (area.right - area.left).max(1),
      "h": (area.bottom - area.top).max(1),
      "monitors": crate::widget_place::monitor_count(), // "Float during full screen" needs two
    });
    // Called in its page (widgetMenu.tsx), which then needs no right to listen to the app's events
    let _ = menu.eval(format!("window.openWidgetMenu?.({at})"));
  });
}

// Every second, from each owner (window: its window, null when it has none now): a waiting menu
// last readied by it goes once the mouse has been off it for KEPT seconds (no window: at once);
// one still loading after LOAD_LIMIT seconds goes too, or clicked but not showing by then (its page
// died while it waited): else no click would open it again until SyncR restarts
pub fn away(owner: Owner, window: HWND) {
  let mut state = lock(&STATE);
  if state.owner != owner {
    return;
  }
  let unseen = state.stage == Stage::Open && state.menu != 0 && unsafe { IsWindowVisible(state.menu as HWND) } == 0;
  if state.stage == Stage::Making || unseen {
    state.making += 1;
    if state.making >= LOAD_LIMIT {
      state.stage = Stage::Closing;
      drop(state);
      close();
    }
    return;
  }
  if state.stage != Stage::Waiting {
    return;
  }
  let mut mouse = POINT { x: 0, y: 0 };
  let mut rect = NO_AREA;
  let over = !window.is_null()
    && unsafe { GetCursorPos(&mut mouse) != 0 && GetWindowRect(window, &mut rect) != 0 }
    && (rect.left..rect.right).contains(&mouse.x)
    && (rect.top..rect.bottom).contains(&mouse.y);
  state.away = if over { 0 } else { state.away + 1 };
  if state.away >= KEPT || window.is_null() {
    state.stage = Stage::Closing;
    drop(state);
    close();
  }
}

// Its window goes, and with it (Destroyed, make) the stage. No window (already gone, or not built
// yet: make then drops it when it comes): back to no menu here, else it would stay "closing" and
// no right-click would open it again.
// In front, with the keyboard in its page. The window's focus alone isn't enough for one made hidden:
// the keyboard stayed on the window, and typing or Escape did nothing. (Also the quick card's box.)
pub fn show_with_keyboard(window: &WebviewWindow) {
  let _ = window.show();
  let _ = window.set_focus();
  let page: &Webview = window.as_ref();
  let _ = page.set_focus();
}

// A window back from the taskbar (SyncR, the player, Google Messages): Windows, its page and Tauri pass the
// keyboard around for some 15 ms, and it ends on the window itself: typing did nothing until a click. So
// once that's over, its page gets it (the first time from its bar too, whose button minimized it).
// Called at every Resized; was_down: kept by the window.
pub fn keyboard_when_back(window: &tauri::Window, page: &str, was_down: &AtomicBool) {
  let down = window.is_minimized().unwrap_or(false);
  if !was_down.swap(down, Ordering::SeqCst) || down {
    return;
  }
  let (Some(page), Ok(hwnd)) = (window.get_webview(page), window.hwnd()) else { return };
  let hwnd = hwnd.0 as isize;
  std::thread::spawn(move || {
    let mut given = false;
    for _ in 0..10 {
      std::thread::sleep(std::time::Duration::from_millis(50));
      let in_front = unsafe { GetForegroundWindow() } as isize == hwnd;
      if in_front && (!given || keyboard_on_window(hwnd)) {
        let _ = page.set_focus();
        given = true;
      }
    }
  });
}

// The keyboard is on the bare window, in none of its pages
fn keyboard_on_window(hwnd: isize) -> bool {
  unsafe {
    let mut info: GUITHREADINFO = std::mem::zeroed();
    info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
    GetGUIThreadInfo(GetWindowThreadProcessId(hwnd as HWND, std::ptr::null_mut()), &mut info) != 0 && info.hwndFocus as isize == hwnd
  }
}

fn close() {
  let gone_now = || {
    let mut state = lock(&STATE);
    if state.stage == Stage::Closing {
      gone(&mut state);
    }
  };
  let Some(app) = lock(&APP).clone() else { return gone_now() };
  std::thread::spawn(move || match app.get_webview_window(MENU) {
    Some(menu) => {
      if menu.destroy().is_err() {
        gone_now();
      }
    }
    None => gone_now(),
  });
}

// Still in front as it closes: the game gets the keyboard back (Windows could give it to SyncR's own
// window). Another window came to the front meanwhile (Settings, a click on another screen): it stays.
fn give_back() {
  let (menu, before) = {
    let state = lock(&STATE);
    (state.menu as HWND, state.before as HWND)
  };
  // before may be gone: Windows is asked first, and checks the handle itself
  unsafe {
    if !menu.is_null() && !before.is_null() && GetForegroundWindow() == menu && IsWindow(before) != 0 && SetForegroundWindow(before) == 0 {
      log::warn!("menu closed: Windows didn't give the keyboard back to the window before");
    }
  }
}

// SyncR in front, on this owner's page in Settings
pub fn open_settings(app: &AppHandle, owner: Owner) {
  let _ = app.emit_to("main", &format!("{}-open", owner.module()), ());
  crate::show_main(app);
}

// From the main window: the busy apps the Hardware graph asked for (hardwareApps.ts). Called in its
// page, which has no right to listen to the app's events nor the key of the database they're in.
#[tauri::command]
pub fn hardware_graph_apps(app: AppHandle, answer: serde_json::Value) {
  {
    let state = lock(&STATE);
    if state.owner != Owner::Hardware || state.stage != Stage::Open {
      return;
    }
  }
  if let Some(menu) = app.get_webview_window(MENU) {
    let _ = menu.eval(format!("window.hardwareGraphApps?.({answer})"));
  }
}

// From the menu's page: "loaded" (its page is in, hidden), "ready" (the menu is drawn: show it),
// "choice" (a changed option, for the main window: hardware.ts, spotify.ts), "settings" (the
// owner's settings…), "hide" (the performance overlay, until the next game), "close".
// Whose menu it is comes from here, not from the page.
#[tauri::command]
pub fn widget_menu(app: AppHandle, action: String, choice: Option<serde_json::Value>) {
  let owner = lock(&STATE).owner;
  match action.as_str() {
    "loaded" => {
      let mut state = lock(&STATE);
      if state.stage != Stage::Making {
        return;
      }
      state.making = 0;
      match state.open_at.take() {
        Some((mouse, popup)) => {
          state.stage = Stage::Open;
          let made_for = state.area;
          drop(state);
          let area = mouse_monitor().map(|(_, area)| area).unwrap_or(made_for);
          show(owner, mouse, area, made_for, popup);
        }
        // Its owner went meanwhile (module off, nothing to show): not needed
        None if unsafe { IsWindowVisible(state.window as HWND) } == 0 => {
          state.stage = Stage::Closing;
          drop(state);
          close();
        }
        None => state.stage = Stage::Waiting,
      }
    }
    "ready" => {
      if let Some(menu) = app.get_webview_window(MENU) {
        show_with_keyboard(&menu);
      }
    }
    "choice" => {
      let _ = app.emit_to("main", &format!("{}-menu", owner.module()), choice);
    }
    "settings" => {
      open_settings(&app, owner);
    }
    "hide" if owner == Owner::PerformanceOverlay => crate::performance_overlay::pressed(crate::performance_overlay::Press::Hide),
    "close" => {
      give_back();
      lock(&STATE).stage = Stage::Closing;
      close();
    }
    _ => {}
  }
}
