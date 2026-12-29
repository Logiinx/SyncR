// The app's commands for the PC <-> phone link (phoneLink.ts; the network parts in
// phone_link.rs). The PC opens its port only while it shows a pairing code or is paired: never
// if never paired. On the PC the pairing key is kept by the page, encrypted (secrets.ts), and
// handed to the PC's side at start (phone_link_key); the phone's pairing is kept by Android
// (PairingStore.kt, phone_pairing). Once paired, the phone connects by itself while wanted
// (link_keeper.rs, link_wanted) and the link runs in link_session.rs; Ping and Forget are the
// same commands in both apps. The PC knocks at the phone's last address when its port opens and
// after a wake-up, so the phone connects at once (knocking).

use crate::link_session::{Event, Links};
use crate::phone_link;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize, Clone)]
pub struct Paired {
  key: String, // base64
  name: String,
}

// The link's events, for the page (phoneLink.ts)
pub(crate) fn emit(app: &AppHandle, event: Event) {
  let _ = match event {
    Event::Connected | Event::Back => app.emit_to("main", "link-status", true),
    Event::Lost | Event::Quiet => app.emit_to("main", "link-status", false),
    Event::Pinged => app.emit_to("main", "link-pinged", ()),
    Event::Forgotten => app.emit_to("main", "link-forgotten", ()),
  };
}

/// Is the other side connected (and answering) right now (the page asks at start; then events)
#[tauri::command]
pub fn link_connected(links: State<'_, Links>) -> bool {
  links.answering()
}

/// Ping: the other side's answer time in ms. Errors: "not-connected", "no-answer".
#[tauri::command]
pub async fn link_ping(links: State<'_, Links>) -> Result<u64, String> {
  let links = links.inner().clone();
  tauri::async_runtime::spawn_blocking(move || links.ping()).await.map_err(|e| e.to_string())?
}

/// Forget: tells the other side if connected (it forgets too), ends the connection. The page
/// removes its own pairing.
#[tauri::command]
pub async fn link_forget(links: State<'_, Links>) -> Result<bool, String> {
  let links = links.inner().clone();
  off_main(move || links.forget()).await
}

// Commands that can wait (a send to the other side, the port's threads ending, a phone
// mid-handshake) run here: a plain command runs on the main thread and every window would freeze
pub(crate) async fn off_main<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
  tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

#[cfg(desktop)]
pub mod pc {
  use super::*;
  use crate::link_session::{Side, Tell};
  use phone_link::{Key, PairError};
  use std::net::{IpAddr, Ipv4Addr, TcpListener, TcpStream, UdpSocket};
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::mpsc::{self, RecvTimeoutError};
  use std::sync::{Arc, Mutex};
  use std::thread::JoinHandle;
  use std::time::{Duration, Instant, SystemTime};
  use tauri::Manager;

  // A code shows at most this long, gives this many tries, then a new one; after this many
  // codes used up, pairing stops (someone is guessing: 9 tries in all, not endless)
  const CODE_TIME: Duration = Duration::from_secs(5 * 60);
  const TRIES: u8 = 3;
  const CODES: u8 = 3;

  struct Pairing {
    code: String,
    key: Key,
    left: u8,
    codes: u8,
    until: Instant,
    // The phone that took the key without saying "got it": kept at its first link with the key
    handed: Option<String>,
  }

  #[derive(Default)]
  struct Shared {
    pairing: Option<Pairing>,
    key: Option<Key>,
    phone: Option<IpAddr>, // where the phone last connected from: knocked at (kept by the page)
  }

  struct Running {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
    knock: mpsc::Sender<()>, // knock again from the start; dropped: the knocks end
  }

  #[derive(Default)]
  pub struct PhoneLink {
    shared: Arc<Mutex<Shared>>,
    running: Mutex<Option<Running>>,
  }

  fn tell(app: &AppHandle) -> Tell {
    let app = app.clone();
    Arc::new(move |event| emit(&app, event))
  }

  fn pc_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".to_string())
  }

  #[derive(Serialize, Clone)]
  pub struct Code {
    code: String,
    seconds: u64,
  }

  impl Pairing {
    fn new() -> Result<Pairing, String> {
      let code = phone_link::new_code().map_err(|e| e.to_string())?;
      let key = phone_link::new_key().map_err(|e| e.to_string())?;
      Ok(Pairing { code, key, left: TRIES, codes: 1, until: Instant::now() + CODE_TIME, handed: None })
    }

    fn shown(&self) -> Code {
      Code { code: self.code.clone(), seconds: CODE_TIME.as_secs() }
    }
  }

  // The port, both ways: TCP for connections, UDP for "who's there" calls. A second SyncR on
  // this PC (the test app next to the release one) can't open it: "port" for the page.
  fn start(app: &AppHandle, link: &PhoneLink) -> Result<(), String> {
    let mut running = link.running.lock().unwrap();
    if running.is_some() {
      return Ok(());
    }
    let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, phone_link::PORT)).map_err(|_| "port".to_string())?;
    let finder = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, phone_link::PORT)).map_err(|_| "port".to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let name = pc_name();
    let answering = {
      let stop = stop.clone();
      let name = name.clone();
      std::thread::spawn(move || phone_link::answer_finders(&finder, &name, &stop))
    };
    let accepting = {
      let stop = stop.clone();
      let shared = link.shared.clone();
      let app = app.clone();
      std::thread::spawn(move || {
        for stream in listener.incoming() {
          if stop.load(Ordering::Relaxed) {
            break;
          }
          let Ok(mut stream) = stream else {
            std::thread::sleep(Duration::from_millis(50)); // a broken port mustn't use a whole core
            continue;
          };
          let from_home = stream.peer_addr().map(|address| phone_link::is_local(address.ip())).unwrap_or(false);
          if !from_home {
            continue;
          }
          match phone_link::read_mode(&mut stream) {
            Ok(phone_link::PAIR) => pair(&app, &shared, &mut stream, &name),
            Ok(phone_link::LINK) => connected(&app, &shared, stream),
            Ok(phone_link::FILES) => {
              // Files: on their own thread, a transfer can take hours
              let key = shared.lock().unwrap().key;
              if let Some(key) = key {
                let app = app.clone();
                std::thread::spawn(move || crate::phone_files::pc::incoming(&app, stream, key));
              }
            }
            _ => {} // anything else: dropped
          }
        }
      })
    };
    let (knock, knocks) = mpsc::channel();
    let knocking = {
      let shared = link.shared.clone();
      let app = app.clone();
      std::thread::spawn(move || knocking(&app, &shared, &knocks))
    };
    *running = Some(Running { stop, threads: vec![answering, accepting, knocking], knock });
    Ok(())
  }

  // Knocks at the phone's last address while it isn't on the link, so it connects at once
  // (phone_link::knock): when the port opens (start, PIN unlock), again after these seconds (the
  // Wi-Fi may take a while), and the same after the PC wakes up, seen as the clock jumping ahead
  // during a wait
  const KNOCKS: [u64; 5] = [0, 3, 10, 30, 60];
  const TICK: Duration = Duration::from_secs(5);

  fn knocking(app: &AppHandle, shared: &Mutex<Shared>, again: &mpsc::Receiver<()>) {
    let mut start = Instant::now();
    let mut next = 0;
    loop {
      let due = KNOCKS.get(next).map(|&after| start + Duration::from_secs(after));
      if due.is_some_and(|due| Instant::now() >= due) {
        next += 1;
        let phone = shared.lock().unwrap().phone;
        if let Some(ip) = phone
          && !app.state::<Links>().answering()
          && let Err(error) = phone_link::knock((ip, phone_link::PORT).into())
        {
          log::info!("phone link: knock not sent: {error}");
        }
        continue;
      }
      let wait = due.map_or(TICK, |due| due.saturating_duration_since(Instant::now()).min(TICK));
      let clock = SystemTime::now();
      let woke = match again.recv_timeout(wait) {
        Ok(()) => true,
        Err(RecvTimeoutError::Timeout) => clock.elapsed().is_ok_and(|waited| waited > wait + TICK * 2),
        Err(RecvTimeoutError::Disconnected) => return,
      };
      if woke {
        start = Instant::now();
        next = 0;
      }
    }
  }

  // Closes the port when nothing needs it any more (no code shown, not paired). Waits for the
  // threads while holding `running`: a start meanwhile waits too, then opens the port again.
  fn stop_if_idle(link: &PhoneLink) {
    let mut open = link.running.lock().unwrap();
    {
      let shared = link.shared.lock().unwrap();
      if shared.pairing.is_some() || shared.key.is_some() {
        return;
      }
    }
    let Some(running) = open.take() else { return };
    running.stop.store(true, Ordering::Relaxed);
    drop(running.knock);
    // The connection thread waits for the next connection: one from here wakes it
    let _ = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, phone_link::PORT).into(), Duration::from_secs(1));
    for thread in running.threads {
      let _ = thread.join();
    }
  }

  // The paired phone connecting: checked with the key (anything else is dropped), then the link
  // runs on its own (link_session.rs), replacing an older connection. A new address is told to
  // the page ("phone-address"), which keeps it for the knocks after a restart. A phone that took
  // a pairing's key without saying "got it" may connect with that key: proof it has it, so
  // the pairing ends there.
  fn connected(app: &AppHandle, shared: &Arc<Mutex<Shared>>, stream: TcpStream) {
    let (paired, handed) = {
      let shared = shared.lock().unwrap();
      let handed = shared.pairing.as_ref().and_then(|pairing| Some((pairing.key, pairing.handed.clone()?)));
      (shared.key, handed)
    };
    let keys: Vec<Key> = paired.into_iter().chain(handed.as_ref().map(|(key, _)| *key)).collect();
    if keys.is_empty() {
      return;
    }
    let from = stream.peer_addr().ok().map(|address| address.ip());
    match phone_link::accept(stream, &keys) {
      Ok((key, sender, receiver)) => {
        if let Some((handed_key, phone)) = handed
          && key == handed_key
          && !keep(app, shared, key, phone)
        {
          return; // cancelled meanwhile
        }
        // Checked again, and held until the link runs: forgotten (or another phone paired) while
        // this one was connecting, it must not get in
        let mut shared = shared.lock().unwrap();
        if shared.key != Some(key) {
          return log::info!("phone link refused: forgotten meanwhile");
        }
        if let Err(error) = app.state::<Links>().start(Side::Pc, sender, receiver, tell(app)) {
          return log::info!("phone link failed: {error}");
        }
        if from.is_some() && from != shared.phone {
          shared.phone = from;
          let _ = app.emit_to("main", "phone-address", from.map(|ip| ip.to_string()));
        }
      }
      Err(error) => log::info!("phone link refused: {error}"),
    }
  }

  // One phone trying the code. Wrong: a try less; the last one makes a new code (shown on the
  // page through "phone-pair-code"), the last code ends pairing ("phone-pair-ended").
  fn pair(app: &AppHandle, shared: &Arc<Mutex<Shared>>, stream: &mut TcpStream, name: &str) {
    let (code, key) = {
      let shared = shared.lock().unwrap();
      match &shared.pairing {
        Some(pairing) if Instant::now() < pairing.until => (Some(pairing.code.clone()), pairing.key),
        _ => (None, [0; 32]),
      }
    };
    let result = phone_link::pair_accept(stream, code.as_deref(), &key, name, || {
      let mut shared = shared.lock().unwrap();
      let Some(pairing) = shared.pairing.as_mut() else { return 0 };
      pairing.left = pairing.left.saturating_sub(1);
      if pairing.left > 0 {
        return pairing.left;
      }
      let next = if pairing.codes < CODES { phone_link::new_code().ok() } else { None };
      match next {
        Some(code) => {
          pairing.code = code;
          pairing.left = TRIES;
          pairing.codes += 1;
          pairing.until = Instant::now() + CODE_TIME;
          let _ = app.emit_to("main", "phone-pair-code", pairing.shown());
        }
        None => {
          shared.pairing = None;
          let _ = app.emit_to("main", "phone-pair-ended", "wrong");
          return phone_link::STOPPED;
        }
      }
      0
    });
    let (phone, got_it) = match result {
      Ok(handed) => handed,
      Err(PairError::Failed(error)) => return log::info!("pairing failed: {error}"),
      Err(_) => return,
    };
    if got_it {
      keep(app, shared, key, phone);
      return;
    }
    // Its "got it" lost (or an older app): the code stays, the phone's first link ends the pairing
    log::info!("pairing: no \"got it\" from the phone");
    if let Some(pairing) = shared.lock().unwrap().pairing.as_mut().filter(|pairing| pairing.key == key) {
      pairing.handed = Some(phone);
    }
  }

  // The phone has the pairing's key: kept, replacing the phone paired before. False: cancelled
  // meanwhile (or a new Pair…), the phone's key isn't kept.
  fn keep(app: &AppHandle, shared: &Mutex<Shared>, key: Key, phone: String) -> bool {
    let mut shared = shared.lock().unwrap();
    if !shared.pairing.as_ref().is_some_and(|pairing| pairing.key == key) {
      return false;
    }
    shared.pairing = None;
    shared.key = Some(key);
    shared.phone = None; // the new phone's comes with its first connection
    app.state::<Links>().end(&tell(app)); // the phone paired before
    let _ = app.emit_to("main", "phone-paired", Paired { key: STANDARD.encode(key), name: phone });
    true
  }

  /// Pair…: a new code (and a new key for the phone), the port open. Error "port": another app
  /// holds it.
  // The commands that open or close the port run off the main thread (off_main): closing waits
  // for the port's threads (up to a phone's handshake), opening waits for a close in progress.
  #[tauri::command]
  pub async fn phone_pair_start(app: AppHandle) -> Result<Code, String> {
    off_main(move || {
      let link = app.state::<PhoneLink>();
      let pairing = Pairing::new()?;
      let shown = pairing.shown();
      link.shared.lock().unwrap().pairing = Some(pairing);
      if let Err(error) = start(&app, &link) {
        link.shared.lock().unwrap().pairing = None;
        return Err(error);
      }
      Ok(shown)
    })
    .await?
  }

  /// Cancel, the code ran out, or Settings closed: no more code; the port closes if not paired
  #[tauri::command]
  pub async fn phone_pair_cancel(app: AppHandle) -> Result<(), String> {
    off_main(move || {
      let link = app.state::<PhoneLink>();
      link.shared.lock().unwrap().pairing = None;
      stop_if_idle(&link);
    })
    .await
  }

  /// The pairing key kept by the page (at start, after the PIN lock), or none (Forget): the port
  /// opens or closes. `phone`: the phone's last address, knocked at.
  #[tauri::command]
  pub async fn phone_link_key(app: AppHandle, key: Option<String>, phone: Option<String>) -> Result<(), String> {
    let key = match key {
      Some(key) => {
        let bytes = STANDARD.decode(key).map_err(|e| e.to_string())?;
        Some(Key::try_from(bytes.as_slice()).map_err(|_| "key: not 32 bytes".to_string())?)
      }
      None => None,
    };
    off_main(move || {
      let link = app.state::<PhoneLink>();
      {
        let mut shared = link.shared.lock().unwrap();
        shared.key = key;
        shared.phone = phone.and_then(|phone| phone.parse().ok());
      }
      match key {
        Some(_) => {
          // Already open (a code was shown): the knocks start over
          if let Some(running) = link.running.lock().unwrap().as_ref() {
            let _ = running.knock.send(());
          }
          start(&app, &link)
        }
        None => {
          app.state::<Links>().end(&tell(&app));
          app.state::<Arc<crate::phone_notifications::PcSide>>().forget();
          stop_if_idle(&link);
          Ok(())
        }
      }
    })
    .await?
  }
}

#[cfg(target_os = "android")]
pub mod phone {
  use super::*;
  use crate::link_android;
  use crate::link_keeper::{By, Keeper};
  use phone_link::PairError;
  use serde::Deserialize;
  use serde_json::{json, Value};
  use std::net::{Ipv4Addr, SocketAddr};
  use std::sync::Arc;
  use std::time::Duration;
  use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
  use tauri::{Manager, Wry};

  pub struct PhonePlugin(PluginHandle<Wry>);

  /// Also the link with the PC: its connection (link_session.rs) and what keeps it up
  /// (link_keeper.rs), shared with the notification reader (link_android.rs)
  pub fn init() -> TauriPlugin<Wry> {
    Builder::new("phone")
      .setup(|app, api| {
        let handle = api.register_android_plugin("com.logiinx.syncr", "PhonePlugin")?;
        app.manage(PhonePlugin(handle));
        let keeper = link_android::keeper();
        app.manage(keeper.links());
        app.manage(keeper);
        app.manage(link_android::queues());
        link_android::page(app.clone());
        Ok(())
      })
      .build()
  }

  async fn run(plugin: &PhonePlugin, command: &str) -> Result<Value, String> {
    run_with(plugin, command, json!({})).await
  }

  async fn run_with(plugin: &PhonePlugin, command: &str, args: Value) -> Result<Value, String> {
    plugin.0.run_mobile_plugin_async(command, args).await.map_err(|e| e.to_string())
  }

  #[derive(Deserialize)]
  struct Stored {
    pairing: Option<String>,
  }

  /// The pairing (JSON, phoneLink.ts), kept by Android (PairingStore.kt): null if not paired
  #[tauri::command]
  pub async fn phone_pairing(plugin: State<'_, PhonePlugin>) -> Result<Option<String>, String> {
    let stored: Stored = serde_json::from_value(run(&plugin, "pairing").await?).map_err(|e| e.to_string())?;
    Ok(stored.pairing)
  }

  /// Saves the pairing (JSON), or removes it (null); the phone then connects with it
  #[tauri::command]
  pub async fn phone_save_pairing(keeper: State<'_, Arc<Keeper>>, pairing: Option<String>) -> Result<(), String> {
    let keeper = keeper.inner().clone();
    tauri::async_runtime::spawn_blocking(move || keeper.save(pairing)).await.map_err(|e| e.to_string())?
  }

  /// Should the link be up for the page: true while it shows, false in the background (ends it,
  /// unless the notification reader keeps it)
  #[tauri::command]
  pub async fn link_wanted(keeper: State<'_, Arc<Keeper>>, wanted: bool) -> Result<(), String> {
    let keeper = keeper.inner().clone();
    tauri::async_runtime::spawn_blocking(move || keeper.want(By::Page, wanted)).await.map_err(|e| e.to_string())
  }

  /// { allowed }: may SyncR talk to devices on the Wi-Fi (Android 17's "Nearby devices")? Asks
  /// Android's question if not yet. open: Android's settings page for SyncR instead.
  #[tauri::command]
  pub async fn local_network(plugin: State<'_, PhonePlugin>, open: bool) -> Result<Value, String> {
    run(&plugin, if open { "openSettings" } else { "localNetwork" }).await
  }

  /// { access, battery }: notification access on, battery Unrestricted (Settings → PC)
  #[tauri::command]
  pub async fn phone_notification_state(plugin: State<'_, PhonePlugin>) -> Result<Value, String> {
    run(&plugin, "notificationState").await
  }

  /// Opens one of Android's pages for SyncR: "access" (notification access), "battery" (Android's
  /// "always run in the background?"), "app" (App info, for "Allow restricted settings"), "alerts"
  /// (Android's "allow notifications?", or SyncR's notification settings once it no longer asks)
  #[tauri::command]
  pub async fn phone_open_page(plugin: State<'_, PhonePlugin>, page: String) -> Result<(), String> {
    let command = match page.as_str() {
      "access" => "openNotificationAccess",
      "battery" => "openBattery",
      "app" => "openSettings",
      "alerts" => "allowAlerts",
      _ => return Err("page".into()),
    };
    run(&plugin, command).await.map(|_| ())
  }

  /// Settings → PC's "Choose…": Android's file picker (several files), or its folder picker
  /// (`folder`); what's picked goes to the PC like a Share (FileTransfers.kt), its rows coming as
  /// "phone-files" events. Answers once the picker closed (cancelled: nothing happens).
  #[tauri::command]
  pub async fn phone_files_pick(plugin: State<'_, PhonePlugin>, folder: bool) -> Result<(), String> {
    run(&plugin, if folder { "pickFolder" } else { "pickFiles" }).await.map(|_| ())
  }

  /// The ✕ on a send's row in Settings → PC
  #[tauri::command]
  pub fn phone_files_cancel(id: u64) {
    link_android::cancel_files(id);
  }

  /// The air purifier's sign-in copy for the quick settings tile (JSON, vesync.ts tileLink), or
  /// null to remove it (PurifierStore.kt)
  #[tauri::command]
  pub async fn phone_purifier_link(plugin: State<'_, PhonePlugin>, link: Option<String>) -> Result<(), String> {
    run_with(&plugin, "purifierLink", json!({ "link": link })).await.map(|_| ())
  }

  /// { app, shortcut }: is the mini remote's own small app installed, its shortcut offered
  /// (PurifierApp.kt). Given one of them, changes it first; for the app, Android asks the user.
  #[tauri::command]
  pub async fn phone_purifier_entries(plugin: State<'_, PhonePlugin>, app: Option<bool>, shortcut: Option<bool>) -> Result<Value, String> {
    run_with(&plugin, "purifierEntries", json!({ "app": app, "shortcut": shortcut })).await
  }

  #[derive(Deserialize)]
  struct Shared {
    cards: Value,
  }

  /// The texts shared to the Board that wait for their card (sharedCards.ts), oldest first:
  /// [{ id, at, text, title }], kept by SharedCards.kt
  #[tauri::command]
  pub async fn phone_shared_cards(plugin: State<'_, PhonePlugin>) -> Result<Value, String> {
    let shared: Shared = serde_json::from_value(run(&plugin, "sharedCards").await?).map_err(|e| e.to_string())?;
    Ok(shared.cards)
  }

  /// That one's card is saved: it no longer waits
  #[tauri::command]
  pub async fn phone_shared_card_saved(plugin: State<'_, PhonePlugin>, id: String) -> Result<(), String> {
    run_with(&plugin, "sharedCardSaved", json!({ "id": id })).await.map(|_| ())
  }

  /// The page's background (--bg, e.g. "#000"), painted behind the phone's bars, and
  /// Settings → Animations, for what Android draws itself (appearance.ts)
  #[tauri::command]
  pub async fn phone_background(plugin: State<'_, PhonePlugin>, color: String, animations: bool) -> Result<(), String> {
    run_with(&plugin, "backgroundColor", json!({ "color": color, "animations": animations })).await.map(|_| ())
  }

  /// The keyboard is there: { shown }, also a floating one, which the page can't tell (phoneKeyboard.ts)
  #[tauri::command]
  pub async fn phone_keyboard_shown(plugin: State<'_, PhonePlugin>) -> Result<Value, String> {
    run(&plugin, "keyboardShown").await
  }

  /// The fingerprint lock (AppLock.kt): { on, supported, screenLock }
  #[tauri::command]
  pub async fn phone_lock_state(plugin: State<'_, PhonePlugin>) -> Result<Value, String> {
    run(&plugin, "lockState").await
  }

  // Answers once the fingerprint lock no longer covers SyncR (WhatsNew.tsx)
  #[tauri::command]
  pub async fn phone_lock_open(plugin: State<'_, PhonePlugin>) -> Result<(), String> {
    run(&plugin, "lockOpen").await.map(|_| ())
  }

  /// Android asks for the fingerprint first; the state afterwards (unchanged if cancelled)
  #[tauri::command]
  pub async fn phone_lock_set(plugin: State<'_, PhonePlugin>, on: bool) -> Result<Value, String> {
    run_with(&plugin, "lockTurn", json!({ "on": on })).await
  }

  #[derive(Serialize)]
  pub struct FoundPc {
    address: String,
    name: String,
  }

  // The PCs running SyncR on this Wi-Fi (a call to every device, answers for 2 s)
  pub(crate) fn find_local() -> Result<Vec<(SocketAddr, String)>, String> {
    let everyone = (Ipv4Addr::BROADCAST, phone_link::PORT).into();
    let found = phone_link::find_pcs(everyone, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    Ok(found.into_iter().filter(|(address, _)| phone_link::is_local(address.ip())).collect())
  }

  /// The PCs running SyncR on this Wi-Fi (a call to every device, answers for 2 s)
  #[tauri::command]
  pub async fn pc_find() -> Result<Vec<FoundPc>, String> {
    let found = tauri::async_runtime::spawn_blocking(find_local).await.map_err(|e| e.to_string())??;
    Ok(found.into_iter().map(|(address, name)| FoundPc { address: address.to_string(), name }).collect())
  }

  #[derive(Deserialize)]
  struct Name {
    name: String,
  }

  /// Pairs with the PC at `address`. Errors: "not-pairing", "wrong:<tries left>" (0: a new code
  /// on the PC), anything else is the network's own message.
  #[tauri::command]
  pub async fn pc_pair(plugin: State<'_, PhonePlugin>, address: String, code: String) -> Result<Paired, String> {
    let address: SocketAddr = address.parse().map_err(|_| "address".to_string())?;
    let name: Name = serde_json::from_value(run(&plugin, "deviceName").await?).map_err(|e| e.to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || phone_link::pair(address, &code, &name.name))
      .await
      .map_err(|e| e.to_string())?;
    match result {
      Ok(paired) => Ok(Paired { key: STANDARD.encode(paired.key), name: paired.name }),
      Err(PairError::NotPairing) => Err("not-pairing".to_string()),
      Err(PairError::Wrong(phone_link::STOPPED)) => Err("stopped".to_string()),
      Err(PairError::Wrong(left)) => Err(format!("wrong:{left}")),
      Err(PairError::Failed(error)) => Err(error),
    }
  }
}
