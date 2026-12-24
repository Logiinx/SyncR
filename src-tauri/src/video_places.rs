// The video window's places (DECISIONS.md, "Video: window places"): up to 5 sizes and places,
// saved and used from the bar's ⋯ menu (public/video-menu.html; right-click a place: Rename, Save
// the window's place here, Delete; drag one onto another: they swap numbers) or with Ctrl+1…5 (video-watch.js, the menu's page). Each keeps
// its number, which is its shortcut; a new one takes the first free number. A place is in screen
// pixels: its spot and width, the height then following each video's shape (fit_video_window),
// or "maximized" on a screen (saved while maximized or in full screen). Its screen is the one
// under its middle: unplugged, the place is grayed and does nothing.
// Kept in video-places.json in the app's data. New videos still open where the window was last.
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Window};

use super::video_window::{fit_video_window, VIDEO_MENU, VIDEO_WINDOW};

const COUNT: usize = 5;
const NAME_MAX: usize = 40; // characters

#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct Place {
  name: String, // empty: shown as its number
  x: i32,
  y: i32,
  width: u32,
  height: u32,
  maximized: bool, // x, y, width, height: then the screen's work area
}

type Places = [Option<Place>; COUNT];

// One change at a time (read, change, write)
static CHANGING: Mutex<()> = Mutex::new(());

fn file(app: &AppHandle) -> Option<std::path::PathBuf> {
  app.path().app_local_data_dir().ok().map(|folder| folder.join("video-places.json"))
}

fn read(app: &AppHandle) -> Places {
  let list: Vec<Option<Place>> = file(app)
    .and_then(|file| std::fs::read(file).ok())
    .and_then(|text| serde_json::from_slice(&text).ok())
    .unwrap_or_default();
  std::array::from_fn(|slot| list.get(slot).cloned().flatten())
}

fn write(app: &AppHandle, places: &Places) {
  let (Some(file), Ok(text)) = (file(app), serde_json::to_vec(places)) else {
    return;
  };
  if let Some(folder) = file.parent() {
    let _ = std::fs::create_dir_all(folder);
  }
  let _ = std::fs::write(file, text);
}

// The screen under the place's middle, if it's still there
fn screen_of(window: &Window, place: &Place) -> Option<Monitor> {
  let (x, y) = (place.x + place.width as i32 / 2, place.y + place.height as i32 / 2);
  window.available_monitors().ok()?.into_iter().find(|screen| {
    let area = screen.work_area();
    x >= area.position.x && x < area.position.x + area.size.width as i32 && y >= area.position.y && y < area.position.y + area.size.height as i32
  })
}

// Where the window is now. Maximized or in full screen: its screen's work area.
fn window_place(window: &Window, name: String) -> Option<Place> {
  if window.is_maximized().ok()? || window.is_fullscreen().ok()? {
    let screen = window.current_monitor().ok()??;
    let area = screen.work_area();
    return Some(Place { name, x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height, maximized: true });
  }
  let (at, size) = (window.outer_position().ok()?, window.inner_size().ok()?);
  (size.width > 0 && size.height > 0).then_some(Place { name, x: at.x, y: at.y, width: size.width, height: size.height, maximized: false })
}

// The menu's list: per number, null (free) or its name and whether its screen is there
pub fn send(app: &AppHandle) {
  let (Some(window), Some(menu)) = (app.get_window(VIDEO_WINDOW), app.get_webview(VIDEO_MENU)) else {
    return;
  };
  let list: Vec<serde_json::Value> = read(app)
    .iter()
    .map(|place| match place {
      Some(place) => serde_json::json!({ "name": place.name, "here": screen_of(&window, place).is_some() }),
      None => serde_json::Value::Null,
    })
    .collect();
  let _ = menu.eval(format!("window.setPlaces?.({})", serde_json::Value::Array(list)));
}

fn clean_name(name: &str) -> String {
  name.trim().chars().filter(|c| !c.is_control()).take(NAME_MAX).collect()
}

// Saves where the window is now: as a new place (slot None: the first free number), or over a
// place (its name kept unless a new one comes)
pub fn save(app: &AppHandle, slot: Option<usize>, name: Option<String>) {
  let Some(window) = app.get_window(VIDEO_WINDOW) else {
    return;
  };
  {
    let _changing = CHANGING.lock().unwrap();
    let mut places = read(app);
    let Some(slot) = slot.or_else(|| places.iter().position(Option::is_none)).filter(|&slot| slot < COUNT) else {
      return;
    };
    let name = name.map(|name| clean_name(&name)).or_else(|| places[slot].as_ref().map(|place| place.name.clone())).unwrap_or_default();
    let Some(place) = window_place(&window, name) else {
      return;
    };
    places[slot] = Some(place);
    write(app, &places);
  }
  send(app);
}

pub fn rename(app: &AppHandle, slot: usize, name: &str) {
  {
    let _changing = CHANGING.lock().unwrap();
    let mut places = read(app);
    let Some(place) = places.get_mut(slot).and_then(Option::as_mut) else {
      return;
    };
    place.name = clean_name(name);
    write(app, &places);
  }
  send(app);
}

pub fn delete(app: &AppHandle, slot: usize) {
  {
    let _changing = CHANGING.lock().unwrap();
    let mut places = read(app);
    if slot >= COUNT || places[slot].is_none() {
      return;
    }
    places[slot] = None;
    write(app, &places);
  }
  send(app);
}

// A place dragged onto another number (the menu): the two swap numbers, so their shortcuts too
pub fn swap(app: &AppHandle, slot: usize, to: usize) {
  {
    let _changing = CHANGING.lock().unwrap();
    let mut places = read(app);
    if slot >= COUNT || to >= COUNT || slot == to || places[slot].is_none() {
      return;
    }
    places.swap(slot, to);
    write(app, &places);
  }
  send(app);
}

// Makes the window one that can be moved: out of full screen first, which Windows takes a moment
// to finish (and the window may maximize again on the way out, see open_video_player), then out of
// maximized. Never on the main thread: it waits.
fn make_normal(window: &Window) {
  if window.is_minimized().unwrap_or(false) {
    let _ = window.unminimize();
  }
  if window.is_fullscreen().unwrap_or(false) {
    let _ = window.set_fullscreen(false);
    std::thread::sleep(Duration::from_millis(250));
  }
  if window.is_maximized().unwrap_or(false) {
    let _ = window.unmaximize();
  }
}

// Window Layout's corner shortcuts (window_layout.rs), on its thread: when the video window is the
// one in front, makes it ready to be moved, at the size it will keep there. False: another window.
pub fn ready_for_corner(app: &AppHandle, front: isize) -> bool {
  let Some(window) = app.get_window(VIDEO_WINDOW).filter(|window| window.hwnd().is_ok_and(|hwnd| hwnd.0 as isize == front)) else {
    return false;
  };
  make_normal(&window);
  fit_video_window(&window, false);
  let _ = window.inner_size(); // answered once the changes above are done
  true
}

// One place at a time: two shortcuts pressed quickly in full screen would mix, as make_normal waits
static GOING: Mutex<()> = Mutex::new(());

// The window to a place (a click in the menu, Ctrl+1…5). Its own thread: make_normal waits.
pub fn go(app: &AppHandle, slot: usize) {
  let (Some(window), Some(place)) = (app.get_window(VIDEO_WINDOW), read(app).get(slot).cloned().flatten()) else {
    return;
  };
  if screen_of(&window, &place).is_none() {
    return;
  }
  std::thread::spawn(move || {
    let _going = GOING.lock();
    make_normal(&window);
    if place.maximized {
      // On that screen, two thirds of it once out of maximized again
      let (width, height) = (place.width * 2 / 3, place.height * 2 / 3);
      let _ = window.set_position(PhysicalPosition::new(place.x + (place.width - width) as i32 / 2, place.y + (place.height - height) as i32 / 2));
      let _ = window.set_size(PhysicalSize::new(width, height));
      let _ = window.maximize();
    } else {
      // The place first: on a screen with another scale Windows resizes the window
      let _ = window.set_position(PhysicalPosition::new(place.x, place.y));
      let _ = window.set_size(PhysicalSize::new(place.width, place.height));
      fit_video_window(&window, false);
    }
    let _ = window.set_focus();
  });
}
