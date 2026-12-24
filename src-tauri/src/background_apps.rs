// The programs running without a window on screen (often an icon next to the clock), to pick one in
// Settings (Keyboard language, Performance overlay: keyboard_language_apps). Windows doesn't say
// which programs are apps, so what surely isn't one is left out: Windows' own programs, command
// line ones, and helpers known by their name (crash handlers, updaters…). Settings has "Choose a
// file…" for one left out by mistake.
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use crate::drawing_process::processes;
use crate::window_layout::program_of;
use std::ffi::OsString;
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::ffi::OsStringExt;
use std::path::Path;
use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows_sys::Win32::System::Threading::GetCurrentProcessId;

// Parts of file names, in lower case
const HELPERS: [&str; 10] = ["crash", "helper", "updat", "webview", "native-host", "nativehost", "container", "service", "uninstall", "syncr-hardware"];

// Each one's file name and full path (wide, no ending zero), one per file name. shown: the file
// names of the apps with a window, left out (most run several programs of the same name).
pub fn background_apps(shown: &[String]) -> Vec<(String, Vec<u16>)> {
  let own = unsafe { GetCurrentProcessId() };
  let session = session_of(own);
  let windows = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
  let mut found: Vec<(String, Vec<u16>)> = Vec::new();
  for process in processes() {
    let same = |exe: &str| exe.eq_ignore_ascii_case(&process.exe);
    if process.id == own || helper(&process.exe) || shown.iter().any(|exe| same(exe)) || found.iter().any(|(exe, _)| same(exe)) {
      continue;
    }
    if session_of(process.id) != session {
      continue; // Windows' services, or another person signed in on this PC
    }
    let Some((exe, path)) = program_of(process.id) else { continue };
    let file = OsString::from_wide(&path);
    if inside(&file.to_string_lossy(), &windows) || command_line_program(Path::new(&file)) {
      continue;
    }
    found.push((exe, path));
  }
  found
}

fn helper(exe: &str) -> bool {
  let exe = exe.to_lowercase();
  HELPERS.iter().any(|part| exe.contains(part))
}

fn inside(file: &str, folder: &str) -> bool {
  file.to_lowercase().starts_with(&format!("{}\\", folder.trim_end_matches('\\').to_lowercase()))
}

fn session_of(process: u32) -> Option<u32> {
  let mut session = 0u32;
  // session has room for the number Windows writes
  (unsafe { ProcessIdToSessionId(process, &mut session) } != 0).then_some(session)
}

// Made for a command line (no window of its own), as its file says. Can't be read: no.
fn command_line_program(file: &Path) -> bool {
  const COMMAND_LINE: u16 = 3;
  subsystem(file) == Some(COMMAND_LINE)
}

// A program's file says at 0x3C where its header starts; the kind of program is 92 bytes into it
fn subsystem(file: &Path) -> Option<u16> {
  let mut file = std::fs::File::open(file).ok()?;
  let mut header = [0u8; 4];
  file.seek(SeekFrom::Start(0x3C)).ok()?;
  file.read_exact(&mut header).ok()?;
  let mut kind = [0u8; 2];
  file.seek(SeekFrom::Start(u64::from(u32::from_le_bytes(header)) + 92)).ok()?;
  file.read_exact(&mut kind).ok()?;
  Some(u16::from_le_bytes(kind))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn command_line_programs_are_told_from_apps() {
    let windows = std::env::var("SystemRoot").unwrap();
    assert!(command_line_program(Path::new(&format!("{windows}\\System32\\cmd.exe"))));
    assert!(!command_line_program(Path::new(&format!("{windows}\\explorer.exe"))));
    assert!(!command_line_program(Path::new(&format!("{windows}\\not-there.exe"))));
    assert!(!command_line_program(Path::new(&format!("{windows}\\win.ini")))); // not a program
  }

  #[test]
  fn helpers_are_known_by_their_name() {
    for exe in ["Some Crash Handler.exe", "crashpad_handler.exe", "steamwebhelper.exe", "msedgewebview2.exe", "GoogleUpdate.exe", "nvcontainer.exe", "SyncR-Hardware.exe"] {
      assert!(helper(exe), "{exe}");
    }
    for exe in ["Discord.exe", "Steam.exe", "Spotify.exe", "windhawk.exe"] {
      assert!(!helper(exe), "{exe}");
    }
  }

  #[test]
  fn a_folder_with_a_longer_name_is_another_one() {
    assert!(inside("C:\\WINDOWS\\Explorer.EXE", "C:\\Windows"));
    assert!(!inside("C:\\Windows Apps\\a.exe", "C:\\Windows"));
  }

  #[test]
  fn none_of_windows_own_nor_the_shown_ones() {
    let all = background_apps(&[]);
    let windows = std::env::var("SystemRoot").unwrap();
    assert!(all.iter().all(|(_, path)| !inside(&String::from_utf16_lossy(path), &windows)));
    if let Some((first, _)) = all.first() {
      assert!(background_apps(&[first.to_uppercase()]).iter().all(|(exe, _)| exe != first));
    }
  }
}
