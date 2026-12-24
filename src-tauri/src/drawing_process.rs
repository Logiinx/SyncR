// Which process draws an app's window (performance_overlay.rs counts its pictures). Nearly always
// the window's own. Apps built on Chromium (browsers, Discord, some small games) leave it to a
// second process of the same program, started with "--type=gpu-process".
// Nothing here may panic: the app is built with panic = "abort", so a panic would close SyncR.

use windows_sys::Wdk::System::Threading::{NtQueryInformationProcess, ProcessCommandLineInformation};
use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

const DRAWS: &str = "--type=gpu-process";

// The process that draws for this one: a child of the same program, else itself. Only the same
// program: a game with a browser inside (its shop, its news) still draws itself.
pub fn drawing_process(id: u32) -> u32 {
  let all = processes();
  let Some(own) = all.iter().find(|process| process.id == id) else { return id };
  let mut children = all.iter().filter(|process| process.parent == id && process.id != id && process.exe.eq_ignore_ascii_case(&own.exe));
  children.find(|process| command_line(process.id).is_some_and(|line| line.contains(DRAWS))).map_or(id, |process| process.id)
}

pub struct Process {
  pub id: u32,
  parent: u32,
  pub exe: String,
}

// Every process running now (also for background_apps.rs)
pub fn processes() -> Vec<Process> {
  let mut found = Vec::new();
  let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
  if snapshot == INVALID_HANDLE_VALUE {
    return found;
  }
  // Only numbers and text: all zeros is a valid start. Windows wants its size set.
  let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
  entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
  let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
  while more {
    let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
    let exe = String::from_utf16_lossy(entry.szExeFile.get(..end).unwrap_or(&[]));
    found.push(Process { id: entry.th32ProcessID, parent: entry.th32ParentProcessID, exe });
    more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
  }
  unsafe { CloseHandle(snapshot) };
  found
}

// What a process was started with. Windows answers with the text's length and address, then the text.
fn command_line(id: u32) -> Option<String> {
  const HEAD: usize = 16; // UNICODE_STRING on 64-bit Windows: length in bytes (u16), room (u16), address
  // A handle that may only ask for a few facts, closed below
  let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
  if process.is_null() {
    return None;
  }
  let mut answer = vec![0u64; 8192 + HEAD]; // 8-byte steps, as the address inside needs; the longest text is 64 KB
  let mut written = 0u32;
  // answer has room for the bytes announced
  let status = unsafe { NtQueryInformationProcess(process, ProcessCommandLineInformation, answer.as_mut_ptr() as *mut _, (answer.len() * 8) as u32, &mut written) };
  unsafe { CloseHandle(process) };
  if status < 0 {
    return None;
  }
  let length = (answer.first()? & 0xffff) as usize / 2;
  let units: Vec<u16> = answer.iter().flat_map(|word| [*word as u16, (*word >> 16) as u16, (*word >> 32) as u16, (*word >> 48) as u16]).skip(HEAD / 2).take(length).collect();
  Some(String::from_utf16_lossy(&units))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn reads_its_own_command_line() {
    let line = command_line(std::process::id()).unwrap();
    assert!(line.contains(std::env::current_exe().unwrap().file_name().unwrap().to_str().unwrap()), "{line}");
  }

  // An ordinary program draws its own window; so does one that's gone
  #[test]
  fn an_ordinary_program_draws_itself() {
    assert_eq!(drawing_process(std::process::id()), std::process::id());
    assert_eq!(drawing_process(u32::MAX), u32::MAX);
  }
}
