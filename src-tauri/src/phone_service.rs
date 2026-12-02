// The app's commands for the PC <-> phone link (phoneLink.ts; the network parts in
// phone_link.rs). The PC opens its port only while it shows a pairing code or is paired: never
// if never paired. On the PC the pairing key is kept by the page, encrypted (secrets.ts), and
// handed to the PC's side at start (phone_link_key); the phone's pairing is kept by Android
// (PairingStore.kt, phone_pairing). Once paired, the phone connects by itself while wanted
// (link_keeper.rs, link_wanted) and the link runs in link_session.rs; Ping and Forget are the
// same commands in both apps.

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
fn emit(app: &AppHandle, event: Event) {
  let _ = match event {
    Event::Connected => app.emit_to("main", "link-status", true),
    Event::Lost => app.emit_to("main", "link-status", false),
    Event::Pinged => app.emit_to("main", "link-pinged", ()),
    Event::Forgotten => app.emit_to("main", "link-forgotten", ()),
  };
}

/// Is the other side connected right now (the page asks at start; then events)
#[tauri::command]
pub fn link_connected(links: State<'_, Links>) -> bool {
  links.connected()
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
pub fn link_forget(links: State<'_, Links>) -> bool {
  links.forget()
}

#[cfg(desktop)]
pub mod pc {
  use super::*;
  use crate::link_session::{Side, Tell};
  use phone_link::{Key, PairError};
  use std::net::{Ipv4Addr, TcpListener, TcpStream, UdpSocket};
  use std::sync::atomic::{AtomicBool, Ordering};
  use std::sync::{Arc, Mutex};
  use std::thread::JoinHandle;
  use std::time::{Duration, Instant};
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
  }

  #[derive(Default)]
  struct Shared {
    pairing: Option<Pairing>,
    key: Option<Key>,
  }

  struct Running {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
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
      Ok(Pairing { code, key, left: TRIES, codes: 1, until: Instant::now() + CODE_TIME })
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
          let Ok(mut stream) = stream else { continue };
          let from_home = stream.peer_addr().map(|address| phone_link::is_local(address.ip())).unwrap_or(false);
          if !from_home {
            continue;
          }
          match phone_link::read_mode(&mut stream) {
            Ok(phone_link::PAIR) => pair(&app, &shared, &mut stream, &name),
            Ok(phone_link::LINK) => connected(&app, &shared, stream),
            _ => {} // anything else: dropped
          }
        }
      })
    };
    *running = Some(Running { stop, threads: vec![answering, accepting] });
    Ok(())
  }

  // Closes the port when nothing needs it any more (no code shown, not paired). Waits for both
  // threads, so a new start right after can open the port again.
  fn stop_if_idle(link: &PhoneLink) {
    {
      let shared = link.shared.lock().unwrap();
      if shared.pairing.is_some() || shared.key.is_some() {
        return;
      }
    }
    let Some(running) = link.running.lock().unwrap().take() else { return };
    running.stop.store(true, Ordering::Relaxed);
    // The connection thread waits for the next connection: one from here wakes it
    let _ = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, phone_link::PORT).into(), Duration::from_secs(1));
    for thread in running.threads {
      let _ = thread.join();
    }
  }

  // The paired phone connecting: checked with the key (anything else is dropped), then the link
  // runs on its own (link_session.rs), replacing an older connection
  fn connected(app: &AppHandle, shared: &Arc<Mutex<Shared>>, stream: TcpStream) {
    let Some(key) = shared.lock().unwrap().key else { return };
    match phone_link::accept(stream, &key) {
      Ok((sender, receiver)) => {
        if let Err(error) = app.state::<Links>().start(Side::Pc, sender, receiver, tell(app)) {
          log::info!("phone link failed: {error}");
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
    let phone = match result {
      Ok(phone) => phone,
      Err(PairError::Failed(error)) => return log::info!("pairing failed: {error}"),
      Err(_) => return,
    };
    // Cancelled meanwhile (or another code): the phone's key isn't kept
    let mut shared = shared.lock().unwrap();
    if shared.pairing.as_ref().is_some_and(|pairing| pairing.key == key) {
      shared.pairing = None;
      shared.key = Some(key);
      app.state::<Links>().end(&tell(app)); // the phone paired before
      let _ = app.emit_to("main", "phone-paired", Paired { key: STANDARD.encode(key), name: phone });
    }
  }

  /// Pair…: a new code (and a new key for the phone), the port open. Error "port": another app
  /// holds it.
  #[tauri::command]
  pub fn phone_pair_start(app: AppHandle, link: State<'_, PhoneLink>) -> Result<Code, String> {
    let pairing = Pairing::new()?;
    let shown = pairing.shown();
    link.shared.lock().unwrap().pairing = Some(pairing);
    if let Err(error) = start(&app, &link) {
      link.shared.lock().unwrap().pairing = None;
      return Err(error);
    }
    Ok(shown)
  }

  /// Cancel, the code ran out, or Settings closed: no more code; the port closes if not paired
  #[tauri::command]
  pub fn phone_pair_cancel(link: State<'_, PhoneLink>) {
    link.shared.lock().unwrap().pairing = None;
    stop_if_idle(&link);
  }

  /// The pairing key kept by the page (at start), or none (Forget): the port opens or closes
  #[tauri::command]
  pub fn phone_link_key(app: AppHandle, link: State<'_, PhoneLink>, key: Option<String>) -> Result<(), String> {
    let key = match key {
      Some(key) => {
        let bytes = STANDARD.decode(key).map_err(|e| e.to_string())?;
        Some(Key::try_from(bytes.as_slice()).map_err(|_| "key: not 32 bytes".to_string())?)
      }
      None => None,
    };
    link.shared.lock().unwrap().key = key;
    match key {
      Some(_) => start(&app, &link),
      None => {
        app.state::<Links>().end(&tell(&app));
        stop_if_idle(&link);
        Ok(())
      }
    }
  }
}

#[cfg(target_os = "android")]
pub mod phone {
  use super::*;
  use crate::link_keeper::{Keeper, Outside};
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
  /// (link_keeper.rs), for the whole life of the app
  pub fn init() -> TauriPlugin<Wry> {
    Builder::new("phone")
      .setup(|app, api| {
        let handle = api.register_android_plugin("com.logiinx.syncr", "PhonePlugin")?;
        app.manage(PhonePlugin(handle));
        let links = Links::default();
        app.manage(links.clone());
        app.manage(Keeper::start(links, InApp(app.clone())));
        Ok(())
      })
      .build()
  }

  // The keeper's surroundings in the app: Android keeps the pairing, the page hears the events
  struct InApp(AppHandle);

  impl InApp {
    fn plugin(&self, command: &str, args: Value) -> Result<Value, String> {
      self.0.state::<PhonePlugin>().0.run_mobile_plugin(command, args).map_err(|e| e.to_string())
    }
  }

  impl Outside for InApp {
    fn load(&self) -> Result<Option<String>, String> {
      let stored: Stored = serde_json::from_value(self.plugin("pairing", json!({}))?).map_err(|e| e.to_string())?;
      Ok(stored.pairing)
    }

    fn save(&self, pairing: Option<&str>) -> Result<(), String> {
      self.plugin("savePairing", json!({ "pairing": pairing })).map(|_| ())
    }

    fn find(&self) -> Vec<(SocketAddr, String)> {
      find_local().unwrap_or_default()
    }

    fn tell(&self, event: Event) {
      emit(&self.0, event);
    }

    fn moved(&self, pairing: &str) {
      let _ = self.0.emit_to("main", "link-moved", pairing);
    }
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

  /// Should the link be up: true while the page shows, false in the background (ends it)
  #[tauri::command]
  pub async fn link_wanted(keeper: State<'_, Arc<Keeper>>, wanted: bool) -> Result<(), String> {
    let keeper = keeper.inner().clone();
    tauri::async_runtime::spawn_blocking(move || keeper.want(wanted)).await.map_err(|e| e.to_string())
  }

  /// { allowed }: may SyncR talk to devices on the Wi-Fi (Android 17's "Nearby devices")? Asks
  /// Android's question if not yet. open: Android's settings page for SyncR instead.
  #[tauri::command]
  pub async fn local_network(plugin: State<'_, PhonePlugin>, open: bool) -> Result<Value, String> {
    run(&plugin, if open { "openSettings" } else { "localNetwork" }).await
  }

  #[derive(Serialize)]
  pub struct FoundPc {
    address: String,
    name: String,
  }

  // The PCs running SyncR on this Wi-Fi (a call to every device, answers for 2 s)
  fn find_local() -> Result<Vec<(SocketAddr, String)>, String> {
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
