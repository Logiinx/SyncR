// The main window's size, place and maximized state (tauri-plugin-window-state, lib.rs). The plugin
// writes them to disk only when the app ends cleanly: an update's installer (it ends the app at
// once), a crash or a frozen app ended by hand lost every move since the start. So they're also
// written once the window has stayed still for a second after moving or resizing. The main window
// is also put back here (restore), not by the plugin.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow, Window};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

// What's remembered: everything but whether it shows (the page shows it, WindowControls.tsx)
pub fn flags() -> StateFlags {
  StateFlags::all() & !StateFlags::VISIBLE
}

// What the plugin saved for a window (its own type is private)
#[derive(serde::Deserialize)]
struct Saved {
  width: u32,
  height: u32,
  x: i32,
  y: i32,
  prev_x: i32,
  prev_y: i32,
  maximized: bool,
}

// The main window back where it was, done here instead of by the plugin (skip_initial_state,
// lib.rs): on Windows a window without a title bar came out one title bar taller (Tauri sizes it
// as if it had one), then saved so, growing at each start (37 px at 125 %). Still there (not
// solved): started maximized, its normal size comes back one title bar taller once un-maximized.
pub fn restore(window: &WebviewWindow) {
  let Some(saved) = read_saved(window.app_handle()) else { return };
  if saved.width == 0 || saved.height == 0 {
    return;
  }
  // Its place, when a screen still shows part of it (else Windows places it); a maximized one
  // goes back to where it was before maximizing
  let (x, y) = if saved.maximized { (saved.prev_x, saved.prev_y) } else { (saved.x, saved.y) };
  let size = PhysicalSize::new(saved.width, saved.height);
  let on_screen = window.available_monitors().unwrap_or_default().iter().any(|monitor| shows(monitor, PhysicalPosition::new(saved.x, saved.y), size));
  if on_screen {
    let _ = window.set_position(PhysicalPosition::new(x, y));
  }
  // The first resize of the new window still counts a title bar (one too tall); the size it
  // reports is the real one, and a second resize is exact
  let _ = window.set_size(size);
  if window.inner_size().is_ok_and(|got| got != size) {
    let _ = window.set_size(size);
  }
  if saved.maximized {
    let _ = window.maximize();
  }
}

fn read_saved(app: &AppHandle) -> Option<Saved> {
  let path = app.path().app_config_dir().ok()?.join(app.filename());
  let text = std::fs::read_to_string(path).ok()?;
  let mut all: std::collections::HashMap<String, serde_json::Value> = serde_json::from_str(&text).ok()?;
  serde_json::from_value(all.remove("main")?).ok()
}

// A corner of the window on this screen (the plugin's test)
fn shows(monitor: &Monitor, at: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> bool {
  let (left, top) = (monitor.position().x, monitor.position().y);
  let (right, bottom) = (left + monitor.size().width as i32, top + monitor.size().height as i32);
  let (w, h) = (size.width as i32, size.height as i32);
  [(at.x, at.y), (at.x + w, at.y), (at.x, at.y + h), (at.x + w, at.y + h)]
    .into_iter()
    .any(|(x, y)| x >= left && x < right && y >= top && y < bottom)
}

// Another window's last place (the video window, the Google Messages window): its place and size out
// of maximized, and whether it was maximized. Saved in a file of its own in the app's data at each
// closing, put back at the next opening. Not the window-state plugin: it only writes to disk when
// the app quits cleanly.
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
struct Place {
  x: i32,
  y: i32,
  width: u32,
  height: u32,
  maximized: bool,
}

pub struct OwnPlace {
  file: &'static str,
  place: Mutex<Option<Place>>,
  // From the closing on, the moves out of full screen and maximized aren't the place to remember
  closing: AtomicBool,
}

impl OwnPlace {
  pub const fn new(file: &'static str) -> Self {
    OwnPlace { file, place: Mutex::new(None), closing: AtomicBool::new(false) }
  }

  fn path(&self, app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_local_data_dir().ok().map(|folder| folder.join(self.file))
  }

  pub fn save(&self, app: &AppHandle) {
    let Some(place) = *self.place.lock().unwrap() else {
      return;
    };
    let (Some(file), Ok(text)) = (self.path(app), serde_json::to_vec(&place)) else {
      return;
    };
    if let Some(folder) = file.parent() {
      let _ = std::fs::create_dir_all(folder);
    }
    let _ = std::fs::write(file, text);
  }

  // At each move or resize
  pub fn note(&self, window: &Window) {
    if self.closing.load(Ordering::SeqCst) || window.is_fullscreen().unwrap_or(true) || window.is_minimized().unwrap_or(true) {
      return;
    }
    let mut place = self.place.lock().unwrap();
    if window.is_maximized().unwrap_or(true) {
      if let Some(place) = place.as_mut() {
        place.maximized = true;
      }
      return;
    }
    let (Ok(at), Ok(size)) = (window.outer_position(), window.inner_size()) else {
      return;
    };
    if size.width > 0 && size.height > 0 {
      *place = Some(Place { x: at.x, y: at.y, width: size.width, height: size.height, maximized: false });
    }
  }

  // Closed in full screen: counts as maximized
  pub fn mark_maximized(&self) {
    if let Some(place) = self.place.lock().unwrap().as_mut() {
      place.maximized = true;
    }
  }

  // The window is closing: saved, and no more moves noted
  pub fn closing(&self, app: &AppHandle) {
    self.closing.store(true, Ordering::SeqCst);
    self.save(app);
  }

  // Back where it was, or centered with its last size when that screen is gone. Gives whether to
  // maximize it, once shown: maximized while hidden, it can show up unmaximized or elsewhere.
  pub fn restore(&self, app: &AppHandle, window: &Window) -> bool {
    let saved: Option<Place> = self
      .path(app)
      .and_then(|file| std::fs::read(file).ok())
      .and_then(|text| serde_json::from_slice(&text).ok());
    if let Some(place) = saved {
      let (middle_x, middle_y) = (place.x + place.width as i32 / 2, place.y + place.height as i32 / 2);
      let on_screen = window.available_monitors().unwrap_or_default().iter().any(|screen| {
        let area = screen.work_area();
        middle_x >= area.position.x
          && middle_x < area.position.x + area.size.width as i32
          && middle_y >= area.position.y
          && middle_y < area.position.y + area.size.height as i32
      });
      // The place first: on a screen with another scale Windows resizes the window
      if on_screen {
        let _ = window.set_position(PhysicalPosition::new(place.x, place.y));
      }
      let _ = window.set_size(PhysicalSize::new(place.width, place.height));
      if !on_screen {
        let _ = window.center();
      }
    }
    let maximized = saved.is_some_and(|place| place.maximized);
    // Known from the start, so maximizing before any move still has a size to come back to
    if let (Ok(at), Ok(size)) = (window.outer_position(), window.inner_size()) {
      *self.place.lock().unwrap() = Some(Place { x: at.x, y: at.y, width: size.width, height: size.height, maximized });
    }
    self.closing.store(false, Ordering::SeqCst);
    maximized
  }
}

static MOVED: OnceLock<Mutex<mpsc::Sender<()>>> = OnceLock::new();

// Called on each move or resize of the main window: one waiting thread, started the first time
pub fn save_soon(app: &AppHandle) {
  let moved = MOVED.get_or_init(|| {
    let (moved, still) = mpsc::channel::<()>();
    let app = app.clone();
    std::thread::spawn(move || {
      while still.recv().is_ok() {
        // Still for a second (a drag sends many moves)
        while still.recv_timeout(Duration::from_secs(1)).is_ok() {}
        // On the main thread: the plugin holds its lock while asking the window (maximized?);
        // from here that waits for the main thread, which may be waiting for the lock (a move)
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
          let _ = main.save_window_state(flags());
        });
      }
    });
    Mutex::new(moved)
  });
  let _ = moved.lock().unwrap().send(());
}
