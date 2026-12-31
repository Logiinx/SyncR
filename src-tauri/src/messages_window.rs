// The Google Messages window (PC): Google Messages for Web in a window of its own, opened by the ↗
// buttons of the 📱 list's chats (messagesWindow.ts), for the history, new chats and pictures. Its
// bar is the video window's page in its plain mode (public/video-bar.html: title and window buttons
// only), above Google's page. Both keep their own storage (google-messages in the app's data), so
// the phone is paired once and SyncR's own storage stays apart. Closing it ends it (memory freed).
use super::window_place;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Manager;

pub const MESSAGES_WINDOW: &str = "google-messages";
const MESSAGES_BAR: &str = "google-messages-bar";
const MESSAGES_SITE: &str = "google-messages-site";
const ADDRESS: &str = "https://messages.google.com/web/";

// Where the window was last, saved in messages-window.json in the app's data
static MESSAGES_PLACE: window_place::OwnPlace = window_place::OwnPlace::new("messages-window.json");

// Google's own pages stay in the window (Messages, a Google account's sign-in); any other address
// (a link in a message) goes to the browser
fn is_google(url: &tauri::Url) -> bool {
  url.scheme() == "https" && url.host_str().is_some_and(|host| host == "google.com" || host.ends_with(".google.com"))
}

fn open_in_browser(app: &tauri::AppHandle, url: &tauri::Url) {
  use tauri_plugin_opener::OpenerExt;
  if matches!(url.scheme(), "https" | "http") {
    if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
      log::warn!("Google Messages link: {e}");
    }
  }
}

// A CSS color as written in index.css: "#rrggbb" or the short "#rgb" (the black themes' "#000")
pub fn rgb(color: &str) -> Option<(u8, u8, u8)> {
  let hex = color.trim().strip_prefix('#')?;
  let digit = |i: usize, width: usize| u8::from_str_radix(hex.get(i * width..(i + 1) * width)?, 16).ok();
  match hex.len() {
    6 => Some((digit(0, 2)?, digit(1, 2)?, digit(2, 2)?)),
    3 => Some((digit(0, 1)? * 17, digit(1, 1)? * 17, digit(2, 1)? * 17)),
    _ => None,
  }
}

// The bar on top, Google's page under it. bar_height: in the app's scale (CSS pixels).
fn place_pages(window: &tauri::Window, bar_height: f64) {
  use tauri::{PhysicalPosition, PhysicalSize, Rect};
  let (Some(bar), Some(site)) = (window.get_webview(MESSAGES_BAR), window.get_webview(MESSAGES_SITE)) else {
    return;
  };
  let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
    return;
  };
  if size.width == 0 || size.height == 0 {
    return; // minimized
  }
  let top = ((bar_height * scale).round() as u32).min(size.height);
  let _ = bar.set_bounds(Rect {
    position: PhysicalPosition::new(0, 0).into(),
    size: PhysicalSize::new(size.width, top).into(),
  });
  let _ = site.set_bounds(Rect {
    position: PhysicalPosition::new(0, top as i32).into(),
    size: PhysicalSize::new(size.width, size.height - top).into(),
  });
}

// bar: what the bar shows, already encoded for an address (plain: true). bg: the bar's color until
// it's drawn, as "#rrggbb" or "#rgb". zoom: the app's scale (Settings → App scaling), Google's page follows it.
// Already open: brought to the front.
#[tauri::command]
pub async fn open_messages_window(app: tauri::AppHandle, bar: String, bar_height: f64, bg: String, zoom: f64) -> Result<(), String> {
  static OPENING: AtomicBool = AtomicBool::new(false);
  if OPENING.swap(true, Ordering::SeqCst) {
    return Ok(()); // clicked twice: it's on its way
  }
  if let Some(window) = app.get_window(MESSAGES_WINDOW) {
    if window.is_minimized().unwrap_or(false) {
      let _ = window.unminimize();
    }
    OPENING.store(false, Ordering::SeqCst);
    return window.set_focus().map_err(|e| e.to_string());
  }
  let made = make_window(&app, bar, bar_height, bg, zoom);
  if made.is_err() {
    // Left half made and hidden, it would count as open and never show
    if let Some(window) = app.get_window(MESSAGES_WINDOW) {
      let _ = window.destroy();
    }
  }
  OPENING.store(false, Ordering::SeqCst);
  made
}

fn make_window(app: &tauri::AppHandle, bar: String, bar_height: f64, bg: String, zoom: f64) -> Result<(), String> {
  use tauri::utils::config::Color;
  use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse, WebviewBuilder};
  use tauri::window::WindowBuilder;
  use tauri::{PhysicalPosition, PhysicalSize, WebviewUrl, WindowEvent};
  let folder = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("google-messages");
  let (r, g, b) = rgb(&bg).unwrap_or((0x16, 0x16, 0x16));
  let color = Color(r, g, b, 255);
  // With its border for now, removed below before its size is set
  let window = WindowBuilder::new(app, MESSAGES_WINDOW)
    .title("Google Messages")
    .inner_size(1100.0, 760.0)
    .min_inner_size(480.0, 360.0)
    .center()
    .theme(Some(tauri::Theme::Dark))
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
  let size = window.inner_size().map_err(|e| e.to_string())?;
  window
    .add_child(
      WebviewBuilder::new(MESSAGES_BAR, WebviewUrl::App(format!("video-bar.html?data={bar}").into()))
        .background_color(color)
        .use_https_scheme(true)
        .data_directory(folder.clone())
        .on_navigation(|url| url.path() == "/video-bar.html"),
      PhysicalPosition::new(0, 0),
      PhysicalSize::new(size.width, 1),
    )
    .map_err(|e| e.to_string())?;
  let links = app.clone();
  let new_windows = app.clone();
  let site = window
    .add_child(
      WebviewBuilder::new(MESSAGES_SITE, WebviewUrl::External(tauri::Url::parse(ADDRESS).map_err(|e| e.to_string())?))
        .background_color(color)
        .use_https_scheme(true)
        .data_directory(folder)
        .on_navigation(move |url| {
          if is_google(url) {
            return true;
          }
          open_in_browser(&links, url);
          false
        })
        // A link opening a new window (most links in messages): to the browser
        .on_new_window(move |url, _| {
          open_in_browser(&new_windows, &url);
          NewWindowResponse::Deny
        })
        // Its own message notifications would come twice: the phone's already show (phone pop-up)
        .on_permission_request(|_, kind| match kind {
          PermissionKind::Notifications => PermissionResponse::Deny,
          _ => PermissionResponse::Default,
        }),
      PhysicalPosition::new(0, 1),
      size,
    )
    .map_err(|e| e.to_string())?;
  if zoom > 0.0 && (zoom - 1.0).abs() > 0.001 {
    let _ = site.set_zoom(zoom);
  }
  let _ = window.set_decorations(false);
  // The resize edges of a borderless window sit under pages added later: this makes new ones on top
  let _ = window.set_resizable(false);
  let _ = window.set_resizable(true);
  let maximize = MESSAGES_PLACE.restore(app, &window);
  place_pages(&window, bar_height);
  let moved = window.clone();
  let closing = app.clone();
  let was_down = std::sync::atomic::AtomicBool::new(false);
  window.on_window_event(move |event| match event {
    WindowEvent::Moved(_) => MESSAGES_PLACE.note(&moved),
    WindowEvent::Resized(_) => {
      MESSAGES_PLACE.note(&moved);
      place_pages(&moved, bar_height);
      crate::widget_menu::keyboard_when_back(&moved, MESSAGES_SITE, &was_down);
      if let Some(bar) = moved.get_webview(MESSAGES_BAR) {
        let maximized = moved.is_maximized().unwrap_or(false);
        let _ = bar.eval(format!("window.setMaximized?.({maximized})"));
      }
    }
    WindowEvent::CloseRequested { .. } => MESSAGES_PLACE.closing(&closing),
    // Closed without that (the app quitting)
    WindowEvent::Destroyed => MESSAGES_PLACE.save(&closing),
    _ => {}
  });
  window.show().map_err(|e| e.to_string())?;
  if maximize {
    let _ = window.maximize();
  }
  let _ = window.set_focus();
  let _ = site.set_focus();
  Ok(())
}

// Hidden by hide_while_locked: shown again once unlocked
static HIDDEN: AtomicBool = AtomicBool::new(false);

// SyncR locked (appLock.ts): the chats aren't left on screen. Hidden, not closed: a message being
// written stays. Windows' own calls: shown again without taking the keyboard, and Tauri still
// counts it as shown.
pub fn hide_while_locked(app: &tauri::AppHandle, locked: bool) {
  use windows_sys::Win32::Foundation::HWND;
  use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindowVisible, ShowWindow, SW_HIDE, SW_SHOWNA};
  let Some(hwnd) = app.get_window(MESSAGES_WINDOW).and_then(|window| window.hwnd().ok()) else {
    HIDDEN.store(false, Ordering::SeqCst); // closed
    return;
  };
  let hwnd = hwnd.0 as HWND;
  unsafe {
    if !locked {
      if HIDDEN.swap(false, Ordering::SeqCst) {
        ShowWindow(hwnd, SW_SHOWNA);
      }
    } else if IsWindowVisible(hwnd) != 0 {
      HIDDEN.store(true, Ordering::SeqCst);
      ShowWindow(hwnd, SW_HIDE);
    }
  }
}

// The clicks on its bar: the window's buttons and moving it
#[tauri::command]
pub fn messages_bar(webview: tauri::Webview, action: String) -> Result<(), String> {
  if webview.label() != MESSAGES_BAR {
    return Err("Only for the Google Messages bar".to_string());
  }
  let window = webview.window();
  let result = match action.as_str() {
    "ready" => {
      let maximized = window.is_maximized().unwrap_or(false);
      return webview.eval(format!("window.setMaximized({maximized})")).map_err(|e| e.to_string());
    }
    "drag" => window.start_dragging(),
    // No keyboard for its page now: it gets it once back (keyboard_when_back)
    "minimize" => return window.minimize().map_err(|e| e.to_string()),
    "maximize" => {
      if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() }
    }
    "close" => return window.close().map_err(|e| e.to_string()),
    _ => return Err("Unknown action".to_string()),
  };
  // The keyboard goes back to the page (typing a message)
  if let Some(site) = window.get_webview(MESSAGES_SITE) {
    let _ = site.set_focus();
  }
  result.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
  use super::rgb;

  #[test]
  fn reads_long_and_short_colors() {
    assert_eq!(rgb("#161616"), Some((0x16, 0x16, 0x16)));
    assert_eq!(rgb(" #1E2a3b "), Some((0x1e, 0x2a, 0x3b)));
    assert_eq!(rgb("#000"), Some((0, 0, 0)));
    assert_eq!(rgb("#f80"), Some((0xff, 0x88, 0x00)));
    for wrong in ["", "#", "161616", "#12345", "#12345g", "#ééé", "rgb(0, 0, 0)"] {
      assert_eq!(rgb(wrong), None, "{wrong}");
    }
  }
}
