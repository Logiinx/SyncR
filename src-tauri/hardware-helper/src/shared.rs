// What the helper and SyncR must agree on. SyncR includes this file (src/hardware_helper.rs).

// Raise it on every change to the helper: SyncR then offers to update the installed one (one admin
// prompt). The same number means the same helper, so an unchanged helper never asks again.
pub const VERSION: u32 = 11;

// The local pipe SyncR asks through: one byte asks for one reading, the answer is one line
// "<VERSION> ok <°C> <W>" ("-" for a number it couldn't read) or "<VERSION> <problem>" (problems below).
// The power needs two readings: the first after SyncR connects has none.
pub const PIPE: &str = r"\\.\pipe\SyncR-hardware";
pub const NO_PAWNIO: &str = "nopawnio"; // PawnIO's library is missing or its driver doesn't answer
pub const UNSUPPORTED: &str = "unsupported"; // PawnIO refused the AMD module: not a Ryzen
pub const FAILED: &str = "failed"; // this reading failed (busy, or the CPU didn't answer)

// Where the helper lives once set up: Program Files\FOLDER\EXE, started at login by the scheduled
// task TASK
pub const FOLDER: &str = "SyncR Hardware";
// Windows ignores case in file names: version 1's "syncr-hardware.exe" is the same file
pub const EXE: &str = "SyncR-Hardware.exe";
pub const TASK: &str = "SyncR Hardware";

// The second pipe, for Window Layout: Windows doesn't let SyncR move the window of an app run as
// administrator, the helper may. One Move (MOVE_BYTES long) asks for one change to one window; the
// answer is one byte, MOVED or REFUSED.
pub const MOVE_PIPE: &str = r"\\.\pipe\SyncR-windows";
pub const MOVE_BYTES: usize = 32;
pub const MOVED: u8 = 1;
pub const REFUSED: u8 = 0;

// The third pipe, for the Performance overlay: how many pictures a second a game shows (frames.rs).
// One question is FRAMES_BYTES long: the version (2 bytes), what is asked (2: COUNT, COUNT_CARD or MINUTE),
// then the program's id (4). The answer is one line:
// "<VERSION> ok <shown> <real> <1 % low> <0.1 % low> <graph>" ("-" for a number not known; the graph:
// the longest wait in each tenth of a second of the last 10 s, in tenths of a ms, with commas), or
// "<VERSION> none" (that program shows nothing right now) or "<VERSION> failed" (can't listen, or
// asked by another version). It listens from the first question until SyncR closes the pipe.
// To MINUTE: "<VERSION> ok P<times> R<times> G<times> C<work>", the last minute picture by picture, in
// hundredths of a ms: when each picture came, each real frame (Reflex), each generated picture (XeSS, AMD).
// Times: how long ago the first was, then how long after the one before each came, with commas. C, only
// after COUNT_CARD: "<time>/<until the card was done with it>/<how long the card worked on it>".
pub const FRAMES_PIPE: &str = r"\\.\pipe\SyncR-frames";
pub const FRAMES_BYTES: usize = 8;
pub const COUNT: u16 = 0;
pub const COUNT_CARD: u16 = 1; // the same, and from now on the graphics card's work is followed too
pub const MINUTE: u16 = 2;
pub const NONE: &str = "none";

// Everything that can be asked: nothing here closes, hides, reads or types into a window
#[derive(Clone, Copy, PartialEq)]
pub enum Action {
  Hello,      // about no window: does the helper answer this SyncR, in this version?
  Check,      // changes nothing: may it be moved?
  Place,      // to the rectangle (invisible borders included)
  Restore,    // from minimized or maximized to its normal size
  Normal,     // the same, without bringing it to the front
  Maximize,   // where it is
  MaximizeAt, // with the rectangle as its normal place (as Windows counts it: from the work area)
}

const ACTIONS: [Action; 7] = [Action::Hello, Action::Check, Action::Place, Action::Restore, Action::Normal, Action::Maximize, Action::MaximizeAt];

pub struct Move {
  pub window: isize,
  pub action: Action,
  pub x: i32,
  pub y: i32,
  pub width: i32,
  pub height: i32,
}

impl Move {
  // The version first: a helper of another version refuses (Settings offers to update it)
  pub fn to_bytes(&self) -> [u8; MOVE_BYTES] {
    let action = ACTIONS.iter().position(|action| *action == self.action).unwrap_or(0) as u32;
    let mut bytes = [0u8; MOVE_BYTES];
    bytes[0..4].copy_from_slice(&VERSION.to_le_bytes());
    bytes[4..8].copy_from_slice(&action.to_le_bytes());
    bytes[8..16].copy_from_slice(&(self.window as i64).to_le_bytes());
    for (index, number) in [self.x, self.y, self.width, self.height].iter().enumerate() {
      bytes[16 + index * 4..20 + index * 4].copy_from_slice(&number.to_le_bytes());
    }
    bytes
  }

  // None: another version, or not something that can be asked
  pub fn from_bytes(bytes: &[u8; MOVE_BYTES]) -> Option<Move> {
    let number = |at: usize| i32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    if number(0) != VERSION as i32 {
      return None;
    }
    let window = (number(8) as u32 as u64 | (number(12) as u32 as u64) << 32) as isize;
    let action = *ACTIONS.get(usize::try_from(number(4)).ok()?)?;
    Some(Move { window, action, x: number(16), y: number(20), width: number(24), height: number(28) })
  }

  // Does it, in the program that calls this: SyncR for a normal window, the helper for an
  // administrator's. False when Windows refuses.
  pub fn perform(&self) -> bool {
    use windows_sys::Win32::Foundation::{GetLastError, SetLastError, ERROR_ACCESS_DENIED, HWND, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
      GetWindowPlacement, SetWindowPlacement, SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOREDRAW,
      SWP_NOSENDCHANGING, SWP_NOSIZE, SWP_NOZORDER, SW_MAXIMIZE, SW_RESTORE, SW_SHOWNOACTIVATE, WINDOWPLACEMENT,
    };
    let window = self.window as HWND;
    let still = SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE;
    // Windows checks the window's handle itself; placement has its size set, as it asks
    unsafe {
      match self.action {
        Action::Hello => true,
        Action::Check => {
          SetLastError(0);
          let nothing = still | SWP_NOMOVE | SWP_NOSIZE | SWP_NOSENDCHANGING | SWP_NOREDRAW;
          SetWindowPos(window, std::ptr::null_mut(), 0, 0, 0, 0, nothing) != 0 || GetLastError() != ERROR_ACCESS_DENIED
        }
        Action::Place => SetWindowPos(window, std::ptr::null_mut(), self.x, self.y, self.width, self.height, still) != 0,
        // ShowWindow's answer is whether the window was visible, not whether it worked
        Action::Restore => ShowWindow(window, SW_RESTORE) != 0,
        Action::Normal => ShowWindow(window, SW_SHOWNOACTIVATE) != 0,
        Action::Maximize => ShowWindow(window, SW_MAXIMIZE) != 0,
        Action::MaximizeAt => {
          let mut placement = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
          if GetWindowPlacement(window, &mut placement) == 0 {
            return false;
          }
          placement.rcNormalPosition =
            RECT { left: self.x, top: self.y, right: self.x.saturating_add(self.width), bottom: self.y.saturating_add(self.height) };
          placement.showCmd = SW_MAXIMIZE as u32;
          placement.flags = 0;
          SetWindowPlacement(window, &placement) != 0
        }
      }
    }
  }
}
