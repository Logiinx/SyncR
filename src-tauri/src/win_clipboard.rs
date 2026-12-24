// Windows' clipboard, text only: read by the video link shortcut (link_shortcut.rs) and the phone's
// clipboard (phone_clipboard.rs), written when the phone sends a text. Another app may hold the
// clipboard for a moment, so opening it tries a few times.

use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData};
use windows_sys::Win32::Foundation::GlobalFree;
use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
use windows_sys::Win32::System::Ole::CF_UNICODETEXT;

/// What the clipboard holds
#[derive(Debug, PartialEq)]
pub enum Clip {
  /// No text (nothing, a picture, files…), or the clipboard couldn't be opened
  NoText,
  Text(String),
  /// More than the limit asked for
  TooLong,
}

fn open() -> bool {
  for _ in 0..10 {
    if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
      return true;
    }
    std::thread::sleep(std::time::Duration::from_millis(20));
  }
  false
}

/// The copied text, if it's at most `limit` UTF-16 units long
pub fn read_text(limit: usize) -> Clip {
  if !open() {
    return Clip::NoText;
  }
  let mut clip = Clip::NoText;
  unsafe {
    let handle = GetClipboardData(u32::from(CF_UNICODETEXT));
    if !handle.is_null() {
      let data = GlobalLock(handle) as *const u16;
      if !data.is_null() {
        // An app may forget the 0 at the end: never past the memory it gave
        let room = GlobalSize(handle) / 2;
        let mut length = 0;
        while length <= limit && length < room && *data.add(length) != 0 {
          length += 1;
        }
        clip = if length > limit {
          Clip::TooLong
        } else {
          Clip::Text(String::from_utf16_lossy(std::slice::from_raw_parts(data, length)))
        };
        GlobalUnlock(handle);
      }
    }
    CloseClipboard();
  }
  clip
}

/// Puts the text in the clipboard (replacing what was there); false if it couldn't
pub fn write_text(text: &str) -> bool {
  let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
  if !open() {
    return false;
  }
  unsafe {
    let mut done = false;
    if EmptyClipboard() != 0 {
      let memory = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2);
      if !memory.is_null() {
        let data = GlobalLock(memory) as *mut u16;
        if !data.is_null() {
          std::ptr::copy_nonoverlapping(wide.as_ptr(), data, wide.len());
          GlobalUnlock(memory);
          // Once set, the memory is Windows'; only freed here if it wasn't taken
          done = !SetClipboardData(u32::from(CF_UNICODETEXT), memory as _).is_null();
        }
        if !done {
          GlobalFree(memory);
        }
      }
    }
    CloseClipboard();
    done
  }
}
