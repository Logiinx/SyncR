// Ctrl+Alt+Shift+V (unless changed) anywhere in Windows: the copied text goes to the main window,
// which opens it in the Video tab if it's a video's link (videoPaste.ts). Four keys, so no other
// app or game is likely to use them: a shortcut like this takes its keys away from every other app.

use crate::hotkeys::{self, Shortcut};
use tauri::{AppHandle, Emitter};

/// From the page: on while there's a Video tab
#[tauri::command]
pub fn link_shortcut(app: AppHandle, on: bool) {
  hotkeys::set_on(&app, &[Shortcut::VideoLink], on);
}

// On its own thread: reading what's copied can wait for the app it comes from
pub fn pressed(app: &AppHandle) {
  let app = app.clone();
  std::thread::spawn(move || {
    let _ = app.emit_to("main", "link-shortcut", clipboard_text().unwrap_or_default());
  });
}

// The copied text, or None if there's none (or it's too long to be a link)
fn clipboard_text() -> Option<String> {
  match crate::win_clipboard::read_text(4095) {
    crate::win_clipboard::Clip::Text(text) => Some(text),
    _ => None,
  }
}
