// The video player window: its pages, its shape, its taskbar button, and the own Twitch player's
// address (https://syncr-video.localhost). Its extensions are in video_extensions.rs.
use super::{video_extensions, window_place};
use tauri::Manager;

// The video player window (videoPlayer.ts): two separate pages in one window, our bar
// (public/video-bar.html) above the real site, so the site can't touch or fake the bar. A third
// one, hidden, is the bar's menu (public/video-menu.html). The site is in no capability file, and
// they have their own storage folder, apart from the notes. The next
// video replaces the current one, closed first so its place is saved (VIDEO_PLACE). The site's address is either a site's page or our page that forwards to YouTube's player
// (public/video-forward.html).
pub const VIDEO_WINDOW: &str = "video-player";
pub const VIDEO_BAR: &str = "video-player-bar";
pub const VIDEO_SITE: &str = "video-player-site";
pub const VIDEO_MENU: &str = "video-player-menu";
// See video-watch.js
pub const VIDEO_REQUEST: &str = "syncr-video.invalid";

// The own Twitch player (player/player.js). Its page lives at its own address,
// https://syncr-video.localhost, which has no permissions at all (capabilities/). The same address
// fetches the video, because Twitch's video servers don't let a page read their answers, while
// Rust isn't held to that. /v/<host>/<path> fetches https://<host>/<path>, only from Twitch's
// video addresses.
pub(crate) fn twitch_host(host: &str) -> bool {
  host.ends_with(".ttvnw.net") || host.ends_with(".twitch.tv") || host.ends_with(".cloudfront.net")
}

// Playlists name their pieces by full address: those must come through /v/ too. A piece with its
// sound cut can be listed as "-unmuted" (always in a video folder's own list), but its "-muted"
// file is the one that's sure to be there. (player.js tries the uncut sound itself.)
fn local_playlist(text: &str) -> String {
  let mut out = String::with_capacity(text.len());
  for line in text.lines() {
    match line.strip_prefix("https://") {
      Some(rest) if rest.split('/').next().is_some_and(twitch_host) => {
        out.push_str("/v/");
        out.push_str(rest);
      }
      _ => match line.strip_suffix("-unmuted.ts").map(|start| (start, "-muted.ts")).or_else(|| line.strip_suffix("-unmuted.mp4").map(|start| (start, "-muted.mp4"))) {
        Some((start, end)) => {
          out.push_str(start);
          out.push_str(end);
        }
        None => out.push_str(line),
      },
    }
    out.push('\n');
  }
  out
}

// The browser name Twitch gets with SyncR's requests: WebView2's own, as the player page sends it
// itself (from the WebView2 version installed, so it never goes stale; checked equal to the
// page's navigator.userAgent, 2026-11-20). None if WebView2 can't say: then no name, as before.
fn browser_name() -> Option<String> {
  use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
  let mut version = windows::core::PWSTR::null();
  // version receives a text ending in 0, freed below
  unsafe { GetAvailableCoreWebView2BrowserVersionString(windows::core::PCWSTR::null(), &mut version) }.ok()?;
  if version.is_null() {
    return None;
  }
  let text = unsafe { version.to_string() }.ok();
  unsafe { windows_sys::Win32::System::Com::CoTaskMemFree(version.0.cast()) };
  // "142.0.3595.80": browsers only tell their main number now
  let major = text?.split('.').next()?.parse::<u32>().ok()?;
  Some(format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36 Edg/{major}.0.0.0"))
}

pub(crate) fn player_client() -> &'static reqwest::Client {
  use std::sync::OnceLock;
  use std::time::Duration;
  static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
  CLIENT.get_or_init(|| {
    // Same as the updater, which may or may not have done this first
    if rustls::crypto::CryptoProvider::get_default().is_none() {
      let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let builder = reqwest::Client::builder();
    let builder = match browser_name() {
      Some(name) => builder.user_agent(name),
      None => builder,
    };
    builder
      .connect_timeout(Duration::from_secs(10))
      .read_timeout(Duration::from_secs(30))
      .redirect(reqwest::redirect::Policy::custom(|attempt| {
        let allowed = attempt.url().scheme() == "https" && attempt.url().host_str().is_some_and(twitch_host);
        if allowed && attempt.previous().len() < 5 { attempt.follow() } else { attempt.stop() }
      }))
      .build()
      .unwrap_or_default()
  })
}

// A Twitch video's list of qualities, asked while its player window opens (Twitch's access pass,
// then the list), so the page finds it ready (player.js, twitchList): ~0.4 s sooner. Only the
// latest video's, taken once. None: something failed, the page asks itself.
type EarlyList = tauri::async_runtime::JoinHandle<Option<(u16, Vec<u8>)>>;
static EARLY_LIST: std::sync::Mutex<Option<(String, EarlyList)>> = std::sync::Mutex::new(None);

fn start_early_list(address: &str) {
  let video = address
    .strip_prefix("https://syncr-video.localhost/player.html?")
    .and_then(|query| query.split('&').find_map(|pair| pair.strip_prefix("video=")))
    .filter(|id| !id.is_empty() && id.len() <= 20 && id.bytes().all(|byte| byte.is_ascii_digit()))
    .map(str::to_owned);
  // On a thread of its own: a plain spawn would wait until open_video_player lets go of its
  // thread, once the window is built (~0.4 s later, measured)
  let start = |video: String| tauri::async_runtime::spawn_blocking(move || tauri::async_runtime::block_on(early_list(video)));
  *EARLY_LIST.lock().unwrap() = video.map(|video| (video.clone(), start(video)));
}

const CLIENT_ID: &str = "kimne78kx3ncx6brgo4mv6wki5h1ko"; // the one Twitch's own website uses (as player.js)

// Twitch's whole answer to a question about a video ($id). field: the part wanted. A field Twitch has
// removed makes it refuse the whole question: asked again without it (as player.js's askTwitchAll).
// An error still there is for the caller (a hiccup on Twitch's side).
pub(crate) async fn ask_twitch(query: &str, video: &str, field: &str) -> Result<serde_json::Value, String> {
  let mut query = query.to_owned();
  loop {
    let body = serde_json::json!({ "query": query, "variables": { "id": video } }).to_string();
    let response = player_client().post("https://gql.twitch.tv/gql").header("Client-ID", CLIENT_ID).header("Content-Type", "application/json").body(body).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
      return Err(format!("Twitch answered {}", response.status().as_u16()));
    }
    let answer: serde_json::Value = serde_json::from_slice(&response.bytes().await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    match without_removed(&query, &answer["errors"]) {
      Some(fewer) if answer["data"][field].is_null() => query = fewer,
      _ => return Ok(answer),
    }
  }
}

// The question without the plain fields Twitch says don't exist ('Cannot query field "x"'), or None
// when there's none. Fields with parts of their own stay: taking those out would break the question.
// Same in player.js (withoutRemoved).
fn without_removed(query: &str, errors: &serde_json::Value) -> Option<String> {
  let mut fewer = query.to_owned();
  for error in errors.as_array()? {
    let name = error["message"].as_str().and_then(|text| text.strip_prefix("Cannot query field \"")).and_then(|text| text.split_once('"')).map(|(name, _)| name);
    if let Some(name) = name.filter(|name| !name.is_empty() && name.bytes().all(word_sign)) {
      fewer = without_field(&fewer, name);
    }
  }
  (fewer != query).then_some(fewer)
}

fn word_sign(byte: u8) -> bool {
  byte.is_ascii_alphanumeric() || byte == b'_'
}

// text with every plain name or name(…) taken out (not one followed by { … }: it has parts)
fn without_field(text: &str, name: &str) -> String {
  let bytes = text.as_bytes();
  let (mut kept, mut copied, mut from) = (String::new(), 0, 0);
  while let Some(found) = text[from..].find(name).map(|at| from + at) {
    from = found + 1;
    let mut end = found + name.len();
    if found > 0 && word_sign(bytes[found - 1]) {
      continue; // inside a longer word
    }
    if bytes.get(end) == Some(&b'(') {
      match text[end..].find(')') {
        Some(close) => end += close + 1,
        None => continue,
      }
    }
    if bytes.get(end).is_some_and(|&byte| word_sign(byte) || byte == b'(') || text[end..].trim_start().starts_with('{') {
      continue;
    }
    kept.push_str(&text[copied..found]);
    (copied, from) = (end, end);
  }
  kept.push_str(&text[copied..]);
  kept
}

// The same questions as player.js's load. 200: the list · 403: Twitch says no (deleted, private,
// subscribers only), the page rebuilds it from the video's folders, found from where its files are
// and its kind, asked in the same question: { "video": { <muted_sound::WHERE's fields>,
// broadcastType } or null }
async fn early_list(video: String) -> Option<(u16, Vec<u8>)> {
  let query = format!(
    r#"query($id: ID!) {{ token: videoPlaybackAccessToken(id: $id, params: {{platform: "web", playerBackend: "mediaplayer", playerType: "site"}}) {{ value signature }} video(id: $id) {{ {} broadcastType }} }}"#,
    super::muted_sound::WHERE
  );
  let answer = ask_twitch(&query, &video, "token").await.ok()?;
  let token = &answer["data"]["token"];
  let refused = Some((403, serde_json::json!({ "video": answer["data"]["video"] }).to_string().into_bytes()));
  if token.is_null() {
    // An error instead of an answer is a hiccup on Twitch's side, not a missing video
    let hiccup = answer["errors"].as_array().is_some_and(|errors| !errors.is_empty());
    return if hiccup { None } else { refused };
  }
  let (value, signature) = (token["value"].as_str()?, token["signature"].as_str()?);
  let url = reqwest::Url::parse_with_params(
    &format!("https://usher.ttvnw.net/vod/{video}.m3u8"),
    &[("nauth", value), ("nauthsig", signature), ("allow_source", "true"), ("allow_audio_only", "false")],
  )
  .ok()?;
  let response = player_client().get(url).send().await.ok()?;
  let status = response.status().as_u16();
  if (400..500).contains(&status) && status != 429 {
    return refused;
  }
  if status != 200 {
    return None;
  }
  let list = response.bytes().await.ok()?;
  Some((200, local_playlist(&String::from_utf8_lossy(&list)).into_bytes()))
}

// One value of an address's ?a=1&b=2 part, as it is (not decoded)
fn query_value<'a>(uri: &'a tauri::http::Uri, name: &str) -> Option<&'a str> {
  uri.query()?.split('&').find_map(|pair| pair.split_once('=').filter(|(key, _)| *key == name)).map(|(_, value)| value)
}

// The picture sent with "Note at 12:34…" (controls.js, about 40 KB), as text. Anything else than a
// small JPEG: none. Only its first bytes are checked: the app shows it as a picture, nothing more.
fn moment_picture(sent: &[u8]) -> Option<String> {
  use base64::{engine::general_purpose::STANDARD, Engine};
  (sent.starts_with(&[0xFF, 0xD8, 0xFF]) && sent.len() <= 1_000_000).then(|| STANDARD.encode(sent))
}

// The open video's saved moments (playerMoments.ts): its id, how many, and the list, private words and
// pictures. The video's page may be YouTube's own, so it's only told how many (tell_moments). The list
// goes to moments.html, our page in a frame over the video: a site can show that frame, never read it.
static MOMENTS: std::sync::Mutex<Option<(String, u32, serde_json::Value)>> = std::sync::Mutex::new(None);

fn tell_moments(app: &tauri::AppHandle) {
  let Some(site) = app.get_webview(VIDEO_SITE) else { return };
  let told = MOMENTS.lock().unwrap().as_ref().map(|(video, count, _)| serde_json::json!({ "video": video, "count": count }));
  if let Some(told) = told {
    let _ = site.eval(format!("window.syncrMoments?.({told})"));
  }
}

// Gives back whether the window is still open
#[tauri::command]
pub fn video_player_moments(app: tauri::AppHandle, video: String, count: u32, list: serde_json::Value) -> bool {
  let open = app.get_webview(VIDEO_SITE).is_some();
  *MOMENTS.lock().unwrap() = open.then_some((video, count, list));
  tell_moments(&app);
  open
}

// from: the label of the page asking. sent: the body of its question (only /moment has one).
pub async fn player_answer(app: tauri::AppHandle, from: String, uri: tauri::http::Uri, range: Option<String>, sent: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
  use tauri::http::Response;
  use tauri::Emitter;
  let answer = |status: u16, kind: &str, body: Vec<u8>| {
    let mut response = Response::builder().status(status).header("Content-Type", kind);
    if kind == "text/html" {
      response = response.header(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://gql.twitch.tv https://api.betterttv.net https://api.frankerfacez.com https://7tv.io; media-src blob: data:; frame-src 'self'; img-src https://static-cdn.jtvnw.net https://i.ytimg.com https://cdn.betterttv.net https://cdn.frankerfacez.com https://cdn.7tv.app 'self' blob:; worker-src blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      );
    }
    response.body(body).unwrap_or_default()
  };
  let number = |name: &str| query_value(&uri, name)?.parse::<f64>().ok().filter(|value| value.is_finite());
  let path = uri.path();
  // A video is heard, or no longer (video-watch.js), here or in a trailer: Spotify pauses for it. Also
  // open to any site in the player: all it can do is pause Spotify, and start it again once closed.
  if path == "/heard" {
    let video = query_value(&uri, "video").filter(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).unwrap_or("");
    let trailer = from == super::trailer_player::TRAILER;
    if trailer || from == VIDEO_SITE {
      super::spotify::video_heard(trailer, video, query_value(&uri, "on") == Some("1"));
    }
    return answer(204, "text/plain", Vec::new());
  }
  // A video moves forward: SyncR doesn't lock as if you were away (app_lock.rs)
  if path == "/position" && (from == super::trailer_player::TRAILER || from == VIDEO_SITE) {
    super::app_lock::video_plays();
  }
  // A game's trailer (trailer_player.rs) only hides the pointer, goes back and gives its shape (to
  // its own box): its position, subtitles or ⏭ would land on the video window's video
  if from == super::trailer_player::TRAILER {
    if let (Some(ratio), "/fit") = (number("ratio"), path) {
      super::trailer_player::shape(&app, ratio);
    }
    #[cfg(windows)]
    if path == "/hide-pointer" {
      hide_pointer(&app, "main", super::trailer_player::TRAILER);
    }
    if path == "/trailer-back" {
      super::trailer_player::back(&app);
    }
    return answer(204, "text/plain", Vec::new());
  }
  match path {
    "/player.html" => return answer(200, "text/html", include_bytes!("../player/player.html").to_vec()),
    "/controls.js" => return answer(200, "text/javascript", include_bytes!("../player/controls.js").to_vec()),
    "/player.js" => return answer(200, "text/javascript", include_bytes!("../player/player.js").to_vec()),
    "/chat.js" => return answer(200, "text/javascript", include_bytes!("../player/chat.js").to_vec()),
    "/timeline.js" => return answer(200, "text/javascript", include_bytes!("../player/timeline.js").to_vec()),
    "/previews.js" => return answer(200, "text/javascript", include_bytes!("../player/previews.js").to_vec()),
    "/startSkip.js" => return answer(200, "text/javascript", include_bytes!("../player/startSkip.js").to_vec()),
    "/soundMix.js" => return answer(200, "text/javascript", include_bytes!("../player/soundMix.js").to_vec()),
    "/hls.min.js" => return answer(200, "text/javascript", include_bytes!("../player/hls.min.js").to_vec()),
    // Less background noise (controls.js), also asked by YouTube's page: open to any site, as it's
    // only the noise remover's own code
    "/rnnoise.js" | "/rnnoise.wasm" => {
      let (kind, body): (&str, &[u8]) = if path == "/rnnoise.js" { ("text/javascript", include_bytes!("../player/rnnoise.js")) } else { ("application/wasm", include_bytes!("../player/rnnoise.wasm")) };
      return Response::builder().status(200).header("Content-Type", kind).header("Access-Control-Allow-Origin", "*").body(body.to_vec()).unwrap_or_default();
    }
    // The saved moments' list, in its frame. Its data can't be read from another site's page: no
    // permission is given for that (no Access-Control-Allow-Origin), nor to load it as something else.
    "/moments.js" => return answer(200, "text/javascript", include_bytes!("../player/moments.js").to_vec()),
    "/moments.html" => {
      return Response::builder()
        .status(200)
        .header("Content-Type", "text/html")
        .header(
          "Content-Security-Policy",
          "default-src 'none'; script-src 'self'; connect-src 'self'; img-src data: https://static-cdn.jtvnw.net https://i.ytimg.com; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        )
        .body(include_bytes!("../player/moments.html").to_vec())
        .unwrap_or_default();
    }
    "/moments.json" => {
      let list = MOMENTS.lock().unwrap().as_ref().map(|(_, _, list)| list.to_string()).unwrap_or_else(|| "{}".into());
      return Response::builder()
        .status(200)
        .header("Content-Type", "application/json")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cross-Origin-Resource-Policy", "same-origin")
        .header("Cache-Control", "no-store")
        .body(list.into_bytes())
        .unwrap_or_default();
    }
    // A player's page just started: how many there are, again. Also open to any site in the window:
    // that number is all it can learn.
    "/moments-asked" => {
      tell_moments(&app);
      return answer(204, "text/plain", Vec::new());
    }
    // The list asked while the window opened (start_early_list); 204: none, the page asks itself
    "/early" => {
      let video = query_value(&uri, "video").unwrap_or("");
      let task = {
        let mut early = EARLY_LIST.lock().unwrap();
        if early.as_ref().is_some_and(|(id, _)| id == video) { early.take() } else { None }
      };
      if let Some((_, task)) = task {
        if let Ok(Some((status, body))) = task.await {
          return answer(status, "application/vnd.apple.mpegurl", body);
        }
      }
      return answer(204, "text/plain", Vec::new());
    }
    // How far the video is (video-watch.js), from any page in the player window, so a site could
    // fake it: only numbers pass, and all it can change is the current video's position and Watched mark.
    // The video it's for, when the page knows (letters, digits, - and _ only; else none).
    "/position" => {
      if let (Some(t), Some(length)) = (number("t"), number("length")) {
        let video = query_value(&uri, "video")
          .filter(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
          .unwrap_or("");
        let _ = app.emit_to("main", "video-position", serde_json::json!({ "t": t, "length": length, "video": video }));
      }
      return answer(204, "text/plain", Vec::new());
    }
    // For the problem log: a live that stopped to load, how far SyncR backs off (video-watch.js,
    // player.js). Also open to any site in the window: all it can do is add a word and numbers there.
    "/player-log" => {
      let what = query_value(&uri, "what").filter(|what| (1..=40).contains(&what.len()) && what.bytes().all(|byte| byte.is_ascii_alphabetic() || byte == b'-'));
      if let (Some(what), VIDEO_SITE) = (what, from.as_str()) {
        let more: String = ["seconds", "behind", "back", "status"].iter().filter_map(|name| Some(format!(", {name} {:.1}", number(name)?))).collect();
        log::info!("{what}{more}");
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The video's shape (player.js, video-watch.js). Also open to any site in the window: only
    // sensible numbers pass, and all it can do is change this window's size within the screen.
    "/fit" => {
      if let (Some(ratio), Some(beside)) = (number("ratio"), number("beside")) {
        if (0.2..=5.0).contains(&ratio) && (0.0..=20000.0).contains(&beside) {
          *VIDEO_SHAPE.lock().unwrap() = Some((ratio, beside));
          // While the mouse holds something (an edge, the window, the video's bar): once let go
          if let Some(window) = app.get_window(VIDEO_WINDOW) {
            if left_button_down() { fit_once_let_go(&window) } else { fit_video_window(&window, false) }
          }
        }
      }
      return answer(204, "text/plain", Vec::new());
    }
    // Subtitles turned on or off by hand (video-watch.js). Also open to any site in the window: the
    // app only takes it for the video that's open, and it only changes that channel's subtitles.
    "/subtitles" => {
      if let (Some(on), Some(video)) = (query_value(&uri, "on"), query_value(&uri, "video")) {
        let _ = app.emit_to("main", "video-subtitles", serde_json::json!({ "on": on == "1", "video": video }));
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The compressor picked by hand (controls.js). Also open to any site in the window: the app
    // only takes it for the video that's open, and it only changes the compressor (that channel's,
    // or every channel's with every=1; voice=1: Clearer voices ticked; noise=1 to 3: Remove
    // background noise's level). The strength is only a short plain word here: the app checks it against its
    // own list.
    "/compressor" => {
      let strength = query_value(&uri, "strength").filter(|name| !name.is_empty() && name.len() <= 24 && name.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'));
      let video = query_value(&uri, "video").filter(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
      let every = query_value(&uri, "every") == Some("1");
      let voice = query_value(&uri, "voice") == Some("1");
      let noise = query_value(&uri, "noise").and_then(|level| level.parse::<u8>().ok()).filter(|level| *level <= 3).unwrap_or(0);
      if let (Some(on), Some(strength), Some(video)) = (query_value(&uri, "on"), strength, video) {
        let _ = app.emit_to("main", "video-compressor", serde_json::json!({ "on": on == "1", "strength": strength, "every": every, "voice": voice, "noise": noise, "video": video }));
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The volume picked by hand (controls.js), kept for the open video's channel; normal=1: the one
    // the player already had, for the app's normal volume while it has none. Also open to any site
    // in the window: the app only takes it for the video that's open, and it's only a volume.
    "/volume" => {
      let level = query_value(&uri, "level").and_then(|level| level.parse::<u8>().ok()).filter(|level| *level <= 100);
      let video = query_value(&uri, "video").filter(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
      if let (Some(level), Some(video)) = (level, video) {
        let normal = query_value(&uri, "normal") == Some("1");
        let _ = app.emit_to("main", "video-volume", serde_json::json!({ "level": level, "normal": normal, "video": video }));
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The speed picked by hand (controls.js), in %, kept for the open video's channel. Also open to
    // any site in the window: the app only takes it for the video that's open, and it's only a speed.
    "/speed" => {
      let rate = query_value(&uri, "rate").and_then(|rate| rate.parse::<u16>().ok()).filter(|rate| (50..=200).contains(rate));
      let video = query_value(&uri, "video").filter(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
      if let (Some(rate), Some(video)) = (rate, video) {
        let _ = app.emit_to("main", "video-speed", serde_json::json!({ "rate": rate, "video": video }));
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The channel's waiting screen, learned (startSkip.js): up to 8 tiny pictures as text (base64 with
    // - and _, joined with dots: nothing to unescape). Also open
    // to any site in the window: only that exact shape passes, and the app only keeps it for the
    // open video's channel, if followed (a fake one could at worst make that channel's skip wrong).
    "/looks" => {
      let look = |text: &str| text.len() == 576 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
      if let (Some(looks), Some(video)) = (query_value(&uri, "looks"), query_value(&uri, "video")) {
        let looks: Vec<&str> = looks.split('.').collect();
        let video_ok = !video.is_empty() && video.len() <= 40 && video.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
        if video_ok && (1..=8).contains(&looks.len()) && looks.iter().all(|one| look(one)) {
          let _ = app.emit_to("main", "video-start-looks", serde_json::json!({ "video": video, "looks": looks }));
        }
      }
      return answer(204, "text/plain", Vec::new());
    }
    // "Note at 12:34…" (controls.js): the quick card's box, about that second of the open video. Also
    // open to any site in the window: it only counts with the player in front, only a number, the
    // video's id and a small picture pass (the title and the link come from the app, which only takes
    // the open video), and nothing is saved without Enter in the box. The video waits for moment_done.
    "/moment" => {
      let at = query_value(&uri, "t").and_then(|t| t.parse::<u32>().ok()).filter(|t| (1..1_000_000).contains(t));
      let video = query_value(&uri, "video").filter(|id| id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
      match (at, video) {
        (Some(at), Some(video)) if from == VIDEO_SITE && player_in_front(&app) && !super::quick_card::locked() => {
          let _ = app.emit_to("main", "video-moment", serde_json::json!({ "at": at, "video": video, "shot": moment_picture(&sent) }));
        }
        _ => moment_done(&app, false),
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The ⏭ button or Shift+N (controls.js): the app plays the next video of the list. Also open to
    // any site in the window: that's all it can do.
    "/next" => {
      let _ = app.emit_to("main", "video-next", ());
      return answer(204, "text/plain", Vec::new());
    }
    // Ctrl+1…5 (video-watch.js): the window to that saved place (video_places.rs). Also open to any
    // site in the window: all it can do is move this window to a place the user saved.
    "/place" => {
      if let Some(number) = number("n").filter(|number| (1.0..=5.0).contains(number)) {
        super::video_places::go(&app, number as usize - 1);
      }
      return answer(204, "text/plain", Vec::new());
    }
    // The controls faded (controls.js): the pointer goes with them. The page's "cursor: none" alone
    // is sometimes only applied once the mouse moves (user, 2026-11-19, in the window). Also open to
    // any site in the window: all it can do is hide the pointer over the video until the mouse moves.
    "/hide-pointer" => {
      #[cfg(windows)]
      hide_pointer(&app, VIDEO_WINDOW, VIDEO_SITE);
      return answer(204, "text/plain", Vec::new());
    }
    // Something the bar should say, or whether the stream is "live" or "finished" (player.js,
    // video-watch.js). Also open to any site in the window: only these words pass, and the app only
    // takes them for the open video (all but the Live badge: while our own Twitch player shows it).
    "/note" => {
      if let (Some(code @ ("subscriber" | "sound" | "live" | "finished")), Some(video)) = (query_value(&uri, "code"), query_value(&uri, "video")) {
        let _ = app.emit_to("main", "video-note", serde_json::json!({ "code": code, "video": video }));
      }
      return answer(204, "text/plain", Vec::new());
    }
    _ => {}
  }
  // Muted parts' sound saved ahead (muted_sound.rs)
  if let Some(rest) = path.strip_prefix("/saved/") {
    let (status, kind, body) = super::muted_sound::saved_answer(&app, rest);
    return answer(status, kind, body);
  }
  // "/has/<host>/<path>": only whether that video address is there, from its headers (player.js: a
  // muted piece's original sound). Not from a part of it: Twitch refuses parts once only its delivery
  // network still keeps the piece, which still plays whole. "/v-plain/" and "/has-plain/": the same,
  // asked the other way (see like_browser).
  // (prefix, only a check, plain)
  let routes = [("/v/", false, false), ("/has/", true, false), ("/v-plain/", false, true), ("/has-plain/", true, true)];
  let Some((only_check, plain, (host, rest))) = routes.into_iter().find_map(|(prefix, check, plain)| Some((check, plain, path.strip_prefix(prefix)?.split_once('/')?))) else {
    return answer(404, "text/plain", Vec::new());
  };
  if !twitch_host(host) {
    return answer(403, "text/plain", Vec::new());
  }
  let query = uri.query().map(|query| format!("?{query}")).unwrap_or_default();
  // A video piece is asked for as a browser does, saying it takes compressed answers. Twitch's
  // delivery network keeps two copies of each piece: one for requests that accept gzip, one for
  // those that don't. After Twitch deletes a muted piece's original sound, either copy can still be
  // there while the other is refused (found 2026-11-20 and 2026-11-21: 206 of 450 pieces one way,
  // 303 the other, 402 together), so player.js asks the plain way ("identity") when refused.
  // Pieces are never sent compressed (only text is), so nothing to unpack.
  let piece = rest.ends_with(".ts") || rest.ends_with(".mp4");
  let encoding = if plain { "identity" } else { "gzip, deflate, br, zstd" };
  let like_browser = |ask: reqwest::RequestBuilder| if piece { ask.header(reqwest::header::ACCEPT_ENCODING, encoding) } else { ask };
  if only_check {
    let status = like_browser(player_client().head(format!("https://{host}/{rest}{query}"))).send().await.map_or(502, |response| response.status().as_u16());
    return answer(status, "text/plain", Vec::new());
  }
  // Only the start of a piece (previews.js's own preview pictures): only "bytes=<from>-<to>" passes
  let range = range.filter(|value| {
    let numbers = |text: &str| !text.is_empty() && text.len() <= 12 && text.bytes().all(|byte| byte.is_ascii_digit());
    value.strip_prefix("bytes=").and_then(|span| span.split_once('-')).is_some_and(|(from, to)| numbers(from) && numbers(to))
  });
  let mut ask = like_browser(player_client().get(format!("https://{host}/{rest}{query}")));
  if let Some(range) = &range {
    ask = ask.header(reqwest::header::RANGE, range);
  }
  let Ok(response) = ask.send().await else {
    return answer(502, "text/plain", Vec::new());
  };
  let status = response.status().as_u16();
  // Compressed after all: not passed on as video (the player tries again, or plays the muted copy)
  if piece && response.headers().get(reqwest::header::CONTENT_ENCODING).is_some_and(|encoding| encoding != "identity") {
    return answer(502, "text/plain", Vec::new());
  }
  let part = response.headers().get(reqwest::header::CONTENT_RANGE).and_then(|value| value.to_str().ok()).map(str::to_owned);
  let Ok(body) = response.bytes().await else {
    return answer(502, "text/plain", Vec::new());
  };
  if rest.ends_with(".m3u8") {
    return answer(status, "application/vnd.apple.mpegurl", local_playlist(&String::from_utf8_lossy(&body)).into_bytes());
  }
  // Preview pictures and their list; the rest is video
  let kind = if rest.ends_with(".jpg") { "image/jpeg" } else if rest.ends_with(".json") { "application/json" } else { "video/mp2t" };
  match part {
    Some(part) if status == 206 => Response::builder().status(206).header("Content-Type", kind).header("Content-Range", part).body(body.to_vec()).unwrap_or_default(),
    _ => answer(status, kind, body.to_vec()),
  }
}

fn player_in_front(app: &tauri::AppHandle) -> bool {
  let front = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() } as isize;
  app.get_window(VIDEO_WINDOW).and_then(|window| window.hwnd().ok()).is_some_and(|hwnd| hwnd.0 as isize == front)
}

// The box of "Note at 12:34…" is closed, or can't open: the video goes on if it was playing
// (controls.js). keyboard: the player is in front again, so its keys go back to the video's page.
pub(crate) fn moment_done(app: &tauri::AppHandle, keyboard: bool) {
  let Some(site) = app.get_webview(VIDEO_SITE) else { return };
  if keyboard {
    let _ = site.set_focus();
  }
  let _ = site.eval("window.syncrMomentDone?.()");
}

// All pages of the player's storage folder must start the same way (also video_extensions.rs). A
// video opened by a click should play: without this switch the browser refuses to start it.
pub const VIDEO_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

// Hides the pointer while it rests on the video (not the bar, not another window over it). Moving
// the mouse brings it back by itself: the page sets its own pointer again. Done on the main thread,
// whose input is shared with the video's page (a child window).
#[cfg(windows)]
fn hide_pointer(app: &tauri::AppHandle, window: &str, page: &str) {
  use tauri::Manager;
  use windows_sys::Win32::{
    Foundation::POINT,
    UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, SetCursor, WindowFromPoint, GA_ROOT},
  };
  let Some(window) = app.get_window(window) else { return };
  let Some(site) = window.get_webview(page) else { return };
  let (Ok(hwnd), Ok(client), Ok(spot), Ok(size)) = (window.hwnd(), window.inner_position(), site.position(), site.size()) else {
    return;
  };
  let (left, top) = (client.x + spot.x, client.y + spot.y);
  let (right, bottom) = (left + size.width as i32, top + size.height as i32);
  // As a number: a window handle can't be sent to another thread
  let raw = hwnd.0 as isize;
  let _ = app.run_on_main_thread(move || unsafe {
    let mut point = POINT { x: 0, y: 0 };
    if GetCursorPos(&mut point) == 0 || point.x < left || point.x >= right || point.y < top || point.y >= bottom {
      return;
    }
    if GetAncestor(WindowFromPoint(point), GA_ROOT) as isize != raw {
      return;
    }
    SetCursor(std::ptr::null_mut());
  });
}

// Settings → Video → Dim the bar when the mouse is away (OLED screens' burn-in): the bar is told
// "away" (setAway in video-bar.html) once the mouse has been outside the window, or still on the
// video, for MOUSE_AWAY_AFTER. Over the bar, or with the ⋯ menu or a popup open, it never is. Each
// new bar starts a new watch, which stops the one before; it also stops once the window is gone.
static MOUSE_TURN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
const MOUSE_AWAY_AFTER: std::time::Duration = std::time::Duration::from_secs(3);

fn watch_mouse(app: tauri::AppHandle, on: bool) {
  use std::sync::atomic::Ordering;
  use std::time::{Duration, Instant};
  let turn = MOUSE_TURN.fetch_add(1, Ordering::SeqCst) + 1;
  if !on {
    return;
  }
  std::thread::spawn(move || {
    let (mut last_point, mut active, mut away) = (None, Instant::now(), false);
    // Asked once: a question to a Tauri window wakes the main thread, and this looks 4 times a second
    let Some(handle) = app.get_window(VIDEO_WINDOW).and_then(|window| window_handle(&window)) else { return };
    while MOUSE_TURN.load(Ordering::SeqCst) == turn {
      std::thread::sleep(Duration::from_millis(250));
      let Some(window) = app.get_window(VIDEO_WINDOW) else { break };
      let Some(bar) = window.get_webview(VIDEO_BAR) else { break };
      let Some((point, over_window, over_bar)) = mouse_spot(handle) else { continue };
      let moved = last_point.is_some_and(|last| last != point);
      last_point = Some(point);
      if over_bar || (over_window && moved) || video_extensions::menu_or_popup_open(&app) {
        active = Instant::now();
      }
      let now_away = active.elapsed() >= MOUSE_AWAY_AFTER;
      if now_away != away {
        away = now_away;
        let _ = bar.eval(format!("window.setAway?.({away})"));
      }
    }
  });
}

// Windows' own number for the window: good on any thread, without asking the main one again
#[cfg(windows)]
fn window_handle(window: &tauri::Window) -> Option<isize> {
  window.hwnd().ok().map(|hwnd| hwnd.0 as isize)
}

// Where the mouse is, whether it's over the video window (not another window in front of it), and
// whether it's over the bar. Asks only Windows, never the main thread.
#[cfg(windows)]
fn mouse_spot(window: isize) -> Option<((i32, i32), bool, bool)> {
  use windows_sys::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::ScreenToClient,
    UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, WindowFromPoint, GA_ROOT},
  };
  let mut point = POINT { x: 0, y: 0 };
  if unsafe { GetCursorPos(&mut point) } == 0 {
    return None;
  }
  let over_window = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) } as isize == window;
  let mut inside = point;
  let over_bar = over_window
    && unsafe { ScreenToClient(window as HWND, &mut inside) } != 0
    && (0..BAR_PIXELS.load(std::sync::atomic::Ordering::Relaxed) as i32).contains(&inside.y);
  Some(((point.x, point.y), over_window, over_bar))
}

#[cfg(not(windows))]
fn window_handle(_window: &tauri::Window) -> Option<isize> {
  None
}

#[cfg(not(windows))]
fn mouse_spot(_window: isize) -> Option<((i32, i32), bool, bool)> {
  None
}

static BAR_PIXELS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0); // the bar's height on screen now (0 in full screen)

// Bar on top and the site below. In full screen (the player's button: Tauri does it by itself)
// only the site.
fn place_video_pages(window: &tauri::Window, bar_height: f64) {
  use tauri::{PhysicalPosition, PhysicalSize, Rect};
  let (Some(bar), Some(site)) = (window.get_webview(VIDEO_BAR), window.get_webview(VIDEO_SITE)) else {
    return;
  };
  let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
    return;
  };
  if size.width == 0 || size.height == 0 {
    return; // minimized
  }
  let fullscreen = window.is_fullscreen().unwrap_or(false);
  let top = if fullscreen { 0 } else { ((bar_height * scale).round() as u32).min(size.height) };
  BAR_PIXELS.store(top, std::sync::atomic::Ordering::Relaxed);
  let _ = if fullscreen { bar.hide() } else { bar.show() };
  let _ = bar.set_bounds(Rect {
    position: PhysicalPosition::new(0, 0).into(),
    size: PhysicalSize::new(size.width, top).into(),
  });
  let _ = site.set_bounds(Rect {
    position: PhysicalPosition::new(0, top as i32).into(),
    size: PhysicalSize::new(size.width, size.height - top).into(),
  });
}

// The player window takes the video's shape, so there are no black bars: on opening, when the chat
// changes and after letting go of an edge. Its width stays and its height follows; after dragging
// only the height, the other way round, or that edge couldn't be moved. Never maximized or in full
// screen, where it has to fill the screen.
// The video's width / height, and the pixels the chat takes beside it
static VIDEO_SHAPE: std::sync::Mutex<Option<(f64, f64)>> = std::sync::Mutex::new(None);
static VIDEO_SIZE: std::sync::Mutex<(u32, u32)> = std::sync::Mutex::new((0, 0)); // as it last fitted
static VIDEO_BAR_HEIGHT: std::sync::Mutex<f64> = std::sync::Mutex::new(0.0);
// The screen the video window was last on (its corner), to see when it lands on another one
static VIDEO_SCREEN: std::sync::Mutex<Option<(i32, i32)>> = std::sync::Mutex::new(None);
// While an edge is being dragged: when the last resize came. Some = a thread is waiting for the
// end of the drag (one for the whole drag, not one per resize).
static VIDEO_LAST_RESIZE: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
// The ⋯ menu's "Fit the window to the video" (also Settings → Video). Off: the window keeps the
// size it's given, black bars and all.
static VIDEO_FIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

#[cfg(windows)]
fn left_button_down() -> bool {
  use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
  unsafe { GetAsyncKeyState(VK_LBUTTON as i32) < 0 }
}

#[cfg(not(windows))]
fn left_button_down() -> bool {
  false
}

pub(crate) fn fit_video_window(window: &tauri::Window, change_width: bool) {
  use tauri::{PhysicalPosition, PhysicalSize};
  if !VIDEO_FIT.load(std::sync::atomic::Ordering::SeqCst) {
    return;
  }
  let Some((ratio, beside)) = *VIDEO_SHAPE.lock().unwrap() else {
    return;
  };
  if window.is_fullscreen().unwrap_or(true) || window.is_maximized().unwrap_or(true) || window.is_minimized().unwrap_or(true) {
    // Back to a normal window, it's fitted then: its size from before may be another video's
    *VIDEO_SIZE.lock().unwrap() = (0, 0);
    return;
  }
  let (Ok(size), Ok(scale), Ok(place), Ok(Some(monitor))) = (window.inner_size(), window.scale_factor(), window.outer_position(), window.current_monitor()) else {
    return;
  };
  let bar = (*VIDEO_BAR_HEIGHT.lock().unwrap() * scale).round();
  let height_for = |width: f64| (width - beside).max(1.0) / ratio + bar;
  let width_for = |height: f64| (height - bar).max(1.0) * ratio + beside;
  let screen = monitor.work_area();
  let (mut width, mut height) = (size.width as f64, size.height as f64);
  if change_width {
    width = width_for(height);
  } else {
    height = height_for(width);
  }
  // Not bigger than the screen, not smaller than the window can be
  if height > screen.size.height as f64 {
    height = screen.size.height as f64;
    width = width_for(height);
  }
  if width > screen.size.width as f64 {
    width = screen.size.width as f64;
    height = height_for(width);
  }
  if width < 480.0 * scale {
    width = 480.0 * scale;
    height = height_for(width);
  }
  let height = height.max(300.0 * scale).round() as u32;
  let width = width.round() as u32;
  if width.abs_diff(size.width) <= 1 && height.abs_diff(size.height) <= 1 {
    *VIDEO_SIZE.lock().unwrap() = (size.width, size.height);
    return;
  }
  *VIDEO_SIZE.lock().unwrap() = (width, height);
  let _ = window.set_size(PhysicalSize::new(width, height));
  // Grown past the screen's edge: back on it
  let right = screen.position.x + screen.size.width as i32;
  let bottom = screen.position.y + screen.size.height as i32;
  let x = place.x.min(right - width as i32).max(screen.position.x);
  let y = place.y.min(bottom - height as i32).max(screen.position.y);
  if x != place.x || y != place.y {
    let _ = window.set_position(PhysicalPosition::new(x, y));
  }
}

// A size that isn't the one fitted: someone is dragging an edge. Fits once it's been let go and
// no resize came for 300 ms.
fn settle_video_window(window: &tauri::Window, now: tauri::PhysicalSize<u32>) {
  if !VIDEO_FIT.load(std::sync::atomic::Ordering::SeqCst) {
    return;
  }
  if now.width == 0 || now.height == 0 || (now.width, now.height) == *VIDEO_SIZE.lock().unwrap() {
    return;
  }
  fit_once_let_go(window);
}

fn fit_once_let_go(window: &tauri::Window) {
  use std::time::{Duration, Instant};
  // Already waiting: it sees this resize
  if VIDEO_LAST_RESIZE.lock().unwrap().replace(Instant::now()).is_some() {
    return;
  }
  let window = window.clone();
  std::thread::spawn(move || {
    loop {
      std::thread::sleep(Duration::from_millis(50));
      if left_button_down() {
        continue;
      }
      // Checked and cleared under the lock: a resize right after starts a new wait
      let mut last = VIDEO_LAST_RESIZE.lock().unwrap();
      if last.is_some_and(|at| at.elapsed() < Duration::from_millis(300)) {
        continue;
      }
      *last = None;
      break;
    }
    let Ok(size) = window.inner_size() else {
      return;
    };
    let (width, height) = *VIDEO_SIZE.lock().unwrap();
    fit_video_window(&window, size.width == width && size.height != height);
  });
}

// Where the window was last (window_place.rs), saved in video-window.json in the app's data
static VIDEO_PLACE: window_place::OwnPlace = window_place::OwnPlace::new("video-window.json");

// Waits until it's gone, up to 2 s: on the threads meant for waiting, not on one of the few that
// run the app's commands
async fn close_video_window(app: &tauri::AppHandle) -> Result<(), String> {
  let Some(current) = app.get_window(VIDEO_WINDOW) else {
    return Ok(());
  };
  current.close().map_err(|e| e.to_string())?;
  let app = app.clone();
  tauri::async_runtime::spawn_blocking(move || {
    for tries in 0..40 {
      if app.get_window(VIDEO_WINDOW).is_none() {
        break;
      }
      if tries == 30 {
        let _ = current.destroy(); // a site asking "leave this page?"
      }
      std::thread::sleep(std::time::Duration::from_millis(50));
    }
  })
  .await
  .map_err(|e| e.to_string())
}

// bar: what the bar shows, already encoded for an address. bar_height: in the app's scale.
// SyncR's own pages shown in the site's place
fn is_video_page(address: &str) -> bool {
  address.starts_with("video-forward.html?v=") || address.starts_with("video-stopped.html?data=")
}

// The player window gets its own taskbar button, apart from SyncR's: Windows groups windows by
// their app id, so it gets one of its own. No shortcut has this id, so a pinned button would lead
// nowhere (pinning isn't wanted). Its icon is the video's site's (icons/video-*.rgba: 64 x 64,
// raw pixels, drawn from VideoLogo.tsx's logos).
#[cfg(windows)]
const VIDEO_APP_ID: &str = "com.logiinx.syncr.video";

#[cfg(windows)]
fn own_taskbar_button(window: &tauri::Window, site: &str) {
  use windows::core::PWSTR;
  use windows::Win32::Foundation::HWND;
  use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
  use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
  use windows::Win32::System::Variant::VT_LPWSTR;
  use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
  site_icon(window, site);
  let Ok(hwnd) = window.hwnd() else { return };
  // As a number: a window handle can't be sent to another thread
  let raw = hwnd.0 as isize;
  // On the main thread, where COM is set up, and before the window shows (same queue)
  let _ = window.app_handle().run_on_main_thread(move || unsafe {
    let store = match SHGetPropertyStoreForWindow::<IPropertyStore>(HWND(raw as *mut _)) {
      Ok(store) => store,
      Err(e) => return log::warn!("Video window app id: {e}"),
    };
    // A plain wide string (VT_LPWSTR), as Windows wants for this property. The text is ours, so
    // ManuallyDrop keeps the value from freeing it as if Windows had made it.
    let id: Vec<u16> = VIDEO_APP_ID.encode_utf16().chain([0]).collect();
    let mut value = std::mem::ManuallyDrop::new(PROPVARIANT::default());
    let inner = &mut value.Anonymous.Anonymous;
    inner.vt = VT_LPWSTR;
    inner.Anonymous.pwszVal = PWSTR(id.as_ptr() as *mut u16);
    if let Err(e) = store.SetValue(&PKEY_AppUserModel_ID, &*value).and_then(|()| store.Commit()) {
      log::warn!("Video window app id: {e}");
    }
  });
}

// The window's icon (its taskbar button): the video's site, "youtube" or "twitch"
fn site_icon(window: &tauri::Window, site: &str) {
  let icon: &'static [u8] = if site == "twitch" {
    include_bytes!("../icons/video-twitch.rgba")
  } else {
    include_bytes!("../icons/video-youtube.rgba")
  };
  if let Err(e) = window.set_icon(tauri::image::Image::new(icon, 64, 64)) {
    log::warn!("Video window icon: {e}");
  }
}

// site: "youtube" or "twitch", for the taskbar button's icon
#[tauri::command]
pub async fn open_video_player(
  app: tauri::AppHandle,
  address: String,
  title: String,
  site: String,
  bar: String,
  bar_height: f64,
  always_on_top: bool,
  black: bool,
  fit: bool,
) -> Result<(), String> {
  use std::sync::atomic::{AtomicBool, Ordering};
  use tauri::utils::config::Color;
  use tauri::webview::WebviewBuilder;
  use tauri::window::WindowBuilder;
  use tauri::{PhysicalPosition, PhysicalSize, WebviewUrl, WindowEvent};
  start_early_list(&address);
  let url = if is_video_page(&address) {
    WebviewUrl::App(address.into())
  } else {
    let url = tauri::Url::parse(&address).map_err(|e| e.to_string())?;
    if url.scheme() != "https" {
      return Err("Not a web address".to_string());
    }
    WebviewUrl::External(url)
  };
  close_video_window(&app).await?;
  // Before its page exists: it can tell the video's shape while the rest is still being made
  *VIDEO_SHAPE.lock().unwrap() = None;
  VIDEO_FIT.store(fit, Ordering::SeqCst);
  *VIDEO_BAR_HEIGHT.lock().unwrap() = bar_height;
  let folder = video_extensions::player_folder(&app)?;
  let requests = app.clone();
  // With its border for now, removed below before its size is set
  let window = WindowBuilder::new(&app, VIDEO_WINDOW)
    .title(title)
    .inner_size(1280.0, 760.0)
    .min_inner_size(480.0, 300.0)
    .center()
    .always_on_top(always_on_top)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
  #[cfg(windows)]
  own_taskbar_button(&window, &site);
  #[cfg(not(windows))]
  let _ = site;
  // The pages' color until they're drawn: --bg and --bg-raised, or --oled and --oled-raised with
  // Settings → Video → Black player (index.css), so the window doesn't flash gray while it opens
  let (bar_color, menu_color) = if black { (Color(0, 0, 0, 255), Color(0x12, 0x12, 0x12, 255)) } else { (Color(0x16, 0x16, 0x16, 255), Color(0x20, 0x20, 0x20, 255)) };
  let size = window.inner_size().map_err(|e| e.to_string())?;
  window
    .add_child(
      WebviewBuilder::new(VIDEO_BAR, WebviewUrl::App(format!("video-bar.html?data={bar}").into()))
        .background_color(bar_color)
        .use_https_scheme(true)
        .additional_browser_args(VIDEO_ARGS)
        .browser_extensions_enabled(true)
        .data_directory(folder.clone())
        .on_navigation(|url| url.path() == "/video-bar.html"),
      PhysicalPosition::new(0, 0),
      PhysicalSize::new(size.width, 1),
    )
    .map_err(|e| e.to_string())?;
  let site = window
    .add_child(
      WebviewBuilder::new(VIDEO_SITE, url)
        .background_color(Color(0, 0, 0, 255))
        .use_https_scheme(true)
        .additional_browser_args(VIDEO_ARGS)
        .browser_extensions_enabled(true)
        .data_directory(folder)
        // Our own controls (controls.js) and the waiting screen's search (startSkip.js) come along,
        // for YouTube's player page; wrapped so that other sites' pages don't see their names
        .initialization_script_for_all_frames(concat!("(() => {\n", include_str!("../player/controls.js"), "\n;", include_str!("../player/startSkip.js"), "\n;", include_str!("video-watch.js"), "\n})()"))
        .on_navigation(move |url| {
          if url.host_str() == Some(VIDEO_REQUEST) {
            use tauri::Emitter;
            let value = |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
            // /refused (video-watch.js), /failed (player.js) or /browser (video-stopped.html's button,
            // only obeyed there)
            let _ = requests.emit_to("main", "video-site", serde_json::json!({ "request": url.path(), "code": value("code"), "video": value("video") }));
            return false;
          }
          // A site can't send this window to SyncR's own pages
          url.host_str() != Some("tauri.localhost") || url.path() == "/video-forward.html" || url.path() == "/video-stopped.html"
        }),
      PhysicalPosition::new(0, 1),
      size,
    )
    .map_err(|e| e.to_string())?;
  // After the site, so it lies on top of it
  let menu = window
    .add_child(
      WebviewBuilder::new(VIDEO_MENU, WebviewUrl::App(format!("video-menu.html?data={bar}").into()))
        .background_color(menu_color)
        .use_https_scheme(true)
        .additional_browser_args(VIDEO_ARGS)
        .browser_extensions_enabled(true)
        .data_directory(video_extensions::player_folder(&app)?)
        .focused(false)
        .on_navigation(|url| url.path() == "/video-menu.html"),
      PhysicalPosition::new(0, 0),
      PhysicalSize::new(1, 1),
    )
    .map_err(|e| e.to_string())?;
  let _ = menu.hide();
  video_extensions::menu_is_new();
  let _ = window.set_decorations(false);
  // The resize edges of a borderless window sit under pages added later: this makes new ones on top
  let _ = window.set_resizable(false);
  let _ = window.set_resizable(true);
  // Never starts in full screen: the site isn't, and there'd be no bar to get out
  let _ = window.set_fullscreen(false);
  let maximize = VIDEO_PLACE.restore(&app, &window);
  place_video_pages(&window, bar_height);
  if let Ok(size) = window.inner_size() {
    *VIDEO_SIZE.lock().unwrap() = (size.width, size.height);
  }
  let moved = window.clone();
  let was_maximized = AtomicBool::new(false);
  let was_down = AtomicBool::new(false);
  let closing = app.clone();
  window.on_window_event(move |event| {
    let fullscreen = moved.is_fullscreen().unwrap_or(false);
    match event {
      WindowEvent::Moved(_) | WindowEvent::Resized(_) => VIDEO_PLACE.note(&moved),
      WindowEvent::CloseRequested { .. } => {
        if fullscreen {
          VIDEO_PLACE.mark_maximized();
        }
        VIDEO_PLACE.closing(&closing);
      }
      // Closed without that (the app quitting), or forced shut after a site's "leave this page?"
      WindowEvent::Destroyed => VIDEO_PLACE.save(&closing),
      // The Twitch chat's emotes can stay still while another window is in use (chat.js). Going from
      // one of the window's own pages to another (its bar, its menu) sends nothing.
      WindowEvent::Focused(in_use) => {
        if let Some(site) = moved.get_webview(VIDEO_SITE) {
          let _ = site.eval(format!("window.syncrInUse?.({in_use})"));
        }
      }
      _ => {}
    }
    match event {
      // Full screen from a maximized window: it stays the size of the screen without the taskbar,
      // and no resize comes to hide the bar (only this move). So full screen from a normal window.
      WindowEvent::Moved(_) if fullscreen && moved.is_maximized().unwrap_or(false) => {
        let _ = moved.set_fullscreen(false);
        let _ = moved.unmaximize();
        let _ = moved.set_fullscreen(true);
        was_maximized.store(true, Ordering::SeqCst);
      }
      WindowEvent::Resized(new) => {
        if !fullscreen && was_maximized.swap(false, Ordering::SeqCst) {
          let _ = moved.maximize();
        }
        place_video_pages(&moved, bar_height);
        settle_video_window(&moved, *new);
        crate::widget_menu::keyboard_when_back(&moved, VIDEO_SITE, &was_down);
        if let Some(bar) = moved.get_webview(VIDEO_BAR) {
          let maximized = moved.is_maximized().unwrap_or(false);
          let _ = bar.eval(format!("window.setMaximized?.({maximized})"));
        }
      }
      // On another screen (the button or dragged there): the bar's screen button points again
      WindowEvent::Moved(_) => {
        let here = moved.current_monitor().ok().flatten().map(|screen| (screen.position().x, screen.position().y));
        let changed = VIDEO_SCREEN.lock().map(|mut last| std::mem::replace(&mut *last, here) != here).unwrap_or(false);
        if let (true, Some(bar)) = (changed, moved.get_webview(VIDEO_BAR)) {
          show_screens(&moved, &bar);
        }
      }
      // A screen plugged in or out while away: the bar's screen button follows
      WindowEvent::Focused(true) => {
        if let Some(bar) = moved.get_webview(VIDEO_BAR) {
          show_screens(&moved, &bar);
        }
      }
      // Out of full screen first, so the window closes as a normal one
      WindowEvent::CloseRequested { api, .. } if fullscreen => {
        api.prevent_close();
        let _ = moved.set_fullscreen(false);
        let _ = moved.close();
      }
      _ => {}
    }
  });
  window.show().map_err(|e| e.to_string())?;
  if maximize {
    let _ = window.maximize();
  }
  fit_video_window(&window, false); // a shape already told (nothing yet: later, by /fit)
  let _ = window.set_focus();
  let _ = site.set_focus();
  // The site holds the extensions' storage now (video_extensions.rs)
  if let Some(host) = app.get_webview_window(video_extensions::HOST) {
    let _ = host.destroy();
  }
  Ok(())
}

// The clicks on the video bar. What needs the notes' database goes on to the main window
// (videoPlayer.ts).
#[tauri::command]
pub fn video_bar(
  app: tauri::AppHandle,
  webview: tauri::Webview,
  action: String,
  on: Option<bool>,
  left: Option<f64>,
  at: Option<f64>,
) -> Result<(), String> {
  use tauri::Emitter;
  if webview.label() != VIDEO_BAR {
    return Err("Only for the video bar".to_string());
  }
  let window = webview.window();
  let result = match action.as_str() {
    // on: Settings → Video → Dim the bar when the mouse is away
    "ready" => {
      let maximized = window.is_maximized().unwrap_or(false);
      watch_mouse(app.clone(), on == Some(true));
      video_extensions::bar_ready(app);
      show_screens(&window, &webview);
      return webview.eval(format!("window.setMaximized({maximized})")).map_err(|e| e.to_string());
    }
    // left, at: the button's left edge and middle, in pixels from the window's left edge
    "menu" => {
      let (Some(left), Some(at)) = (left, at) else {
        return Err("Where's the button?".to_string());
      };
      std::thread::spawn(move || video_extensions::toggle_menu(&app, left, at));
      return Ok(());
    }
    "drag" => window.start_dragging(),
    // No keyboard for its page now: it gets it once back (keyboard_when_back)
    "minimize" => return window.minimize().map_err(|e| e.to_string()),
    "next-screen" => move_to_next_screen(&window),
    "maximize" => {
      if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() }
    }
    "close" => return window.close().map_err(|e| e.to_string()),
    // back: the chip while another streamer's POV plays
    "always-on-top" | "watched" | "browser" | "another-way" | "back" => {
      if action == "always-on-top" {
        window.set_always_on_top(on.unwrap_or(false)).map_err(|e| e.to_string())?;
      }
      app.emit_to("main", "video-bar", serde_json::json!({ "action": action, "on": on }))
    }
    _ => return Err("Unknown action".to_string()),
  };
  // The keyboard goes back to the video (space, arrows)
  if let Some(site) = window.get_webview(VIDEO_SITE) {
    let _ = site.set_focus();
  }
  result.map_err(|e| e.to_string())
}

// The screen the window goes to next: left to right, then back to the first. None with one screen.
fn next_screen(window: &tauri::Window) -> Option<(Option<tauri::Monitor>, tauri::Monitor)> {
  let mut screens = window.available_monitors().ok()?;
  if screens.len() < 2 {
    return None;
  }
  screens.sort_by_key(|screen| (screen.position().x, screen.position().y));
  let here = window.current_monitor().ok().flatten();
  let next = here
    .as_ref()
    .and_then(|here| screens.iter().position(|screen| screen.position() == here.position()))
    .map_or(0, |index| (index + 1) % screens.len());
  Some((here, screens.swap_remove(next)))
}

// Which way the bar's screen button points: "left", "right", "up" or "down" (from the middle of
// this screen to the middle of the next), "" when unknown
fn next_screen_way(window: &tauri::Window) -> &'static str {
  let Some((Some(here), next)) = next_screen(window) else {
    return "";
  };
  let middle = |screen: &tauri::Monitor| {
    (screen.position().x as i64 * 2 + screen.size().width as i64, screen.position().y as i64 * 2 + screen.size().height as i64)
  };
  let ((x, y), (to_x, to_y)) = (middle(&here), middle(&next));
  let (dx, dy) = (to_x - x, to_y - y);
  if dx.abs() >= dy.abs() {
    if dx >= 0 { "right" } else { "left" }
  } else if dy > 0 {
    "down"
  } else {
    "up"
  }
}

// The bar's screen button: shown with two screens or more, pointing to the next one
fn show_screens(window: &tauri::Window, bar: &tauri::Webview) {
  let screens = window.available_monitors().map(|all| all.len()).unwrap_or(1);
  let way = next_screen_way(window);
  let _ = bar.eval(format!("window.setScreens?.({screens}, '{way}')"));
}

// The window to the next screen, always maximized there. Out of maximized first: a maximized
// window can't be moved.
fn move_to_next_screen(window: &tauri::Window) -> tauri::Result<()> {
  let Some((_, next)) = next_screen(window) else {
    return Ok(());
  };
  if window.is_maximized()? {
    window.unmaximize()?;
  }
  let corner = next.position();
  window.set_position(tauri::PhysicalPosition::new(corner.x + 40, corner.y + 40))?;
  window.maximize()
}

// Where to send the site's page: one of SyncR's own pages (next to the bar's), or an https address
fn video_site_url(bar: &tauri::Webview, address: &str) -> Result<tauri::Url, String> {
  if is_video_page(address) {
    return bar.url().map_err(|e| e.to_string())?.join(address).map_err(|e| e.to_string());
  }
  let url = tauri::Url::parse(address).map_err(|e| e.to_string())?;
  if url.scheme() != "https" {
    return Err("Not a web address".to_string());
  }
  Ok(url)
}

fn show_video_way(bar: &tauri::Webview, via: &str, note: &str, note_stays: bool) -> Result<(), String> {
  let via = serde_json::to_string(via).map_err(|e| e.to_string())?;
  let note = serde_json::to_string(note).map_err(|e| e.to_string())?;
  bar.eval(format!("window.setVia?.({via}, {note}, {note_stays})")).map_err(|e| e.to_string())
}

// Opens the same video another way (videoPlayer.ts), and the bar says which
#[tauri::command]
pub fn video_player_way(app: tauri::AppHandle, address: String, via: String, note: String, note_stays: bool) -> Result<(), String> {
  let (Some(site), Some(bar)) = (app.get_webview(VIDEO_SITE), app.get_webview(VIDEO_BAR)) else {
    return Ok(()); // closed in the meantime
  };
  site.navigate(video_site_url(&bar, &address)?).map_err(|e| e.to_string())?;
  show_video_way(&bar, &via, &note, note_stays)
}

// A note on the bar while the video plays (videoPlayer.ts), gone after a moment
#[tauri::command]
pub fn video_player_note(app: tauri::AppHandle, via: String, note: String) -> Result<(), String> {
  let Some(bar) = app.get_webview(VIDEO_BAR) else {
    return Ok(()); // closed in the meantime
  };
  show_video_way(&bar, &via, &note, false)
}

// The bar's Live badge: the stream turned out to be live, or is over (videoPlayer.ts)
#[tauri::command]
pub fn video_player_live(app: tauri::AppHandle, live: bool) -> Result<(), String> {
  match app.get_webview(VIDEO_BAR) {
    Some(bar) => bar.eval(format!("window.setLive?.({live})")).map_err(|e| e.to_string()),
    None => Ok(()),
  }
}

// The next video of a playlist (videoPlayer.ts): in the same window, which stays where it is. A new
// page would leave full screen, so while in it YouTube's page plays the video itself (video-watch.js);
// where it can't, as on another site, a new page it is. in_place: the next video opens the same way
// as this one (our own YouTube page), so the bar's "via" stays true.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
// upcoming: what the new video's ⏭ shows (controls.js), start_skip its waiting screen's search
// (video-watch.js) compressor, volume and speed its channel's, for a page that plays it in place. site: the new video's, for the taskbar
// button's icon (a next video can be from the other site). back: the bar's chip back to the first
// streamer while another one's POV plays ({ text, tip }), null otherwise. Gives back whether the
// window is still open.
pub fn video_player_next(app: tauri::AppHandle, address: String, video: String, start: u64, subtitles: bool, in_place: bool, upcoming: serde_json::Value, start_skip: serde_json::Value, compressor: serde_json::Value, volume: serde_json::Value, speed: serde_json::Value, site: String, title: String, live: bool, back: serde_json::Value, via: String, note: String, note_stays: bool) -> Result<bool, String> {
  let (Some(window), Some(page), Some(bar)) = (app.get_window(VIDEO_WINDOW), app.get_webview(VIDEO_SITE), app.get_webview(VIDEO_BAR)) else {
    return Ok(false); // closed in the meantime
  };
  let url = video_site_url(&bar, &address)?;
  site_icon(&window, &site);
  let site = page;
  let _ = window.set_title(&title);
  *VIDEO_SHAPE.lock().unwrap() = None;
  let title = serde_json::to_string(&title).map_err(|e| e.to_string())?;
  bar.eval(format!("window.setTitle?.({title})")).map_err(|e| e.to_string())?;
  bar.eval(format!("window.setLive?.({live})")).map_err(|e| e.to_string())?;
  bar.eval(format!("window.setBack?.({back})")).map_err(|e| e.to_string())?;
  if in_place && window.is_fullscreen().unwrap_or(false) {
    let video = serde_json::to_string(&video).map_err(|e| e.to_string())?;
    let url = serde_json::to_string(url.as_str()).map_err(|e| e.to_string())?;
    site.eval(format!("if (!window.syncrNextVideo?.({video}, {start}, {subtitles}, {upcoming}, {start_skip}, {compressor}, {volume}, {speed})) location.href = {url}")).map_err(|e| e.to_string())?;
  } else {
    site.navigate(url).map_err(|e| e.to_string())?;
  }
  show_video_way(&bar, &via, &note, note_stays).map(|()| true)
}

// The main window tells the bar when a video's Watched mark changes (also from the list)
#[tauri::command]
pub fn video_player_watched(app: tauri::AppHandle, watched: bool) -> Result<(), String> {
  match app.get_webview(VIDEO_BAR) {
    Some(bar) => bar.eval(format!("window.setWatched?.({watched})")).map_err(|e| e.to_string()),
    None => Ok(()),
  }
}

// "Fit the window to the video" turned on or off: from the ⋯ menu (video_extensions.rs) or from
// Settings → Video while the window is open. Turned on, the black bars go at once.
pub(crate) fn set_video_fit(app: &tauri::AppHandle, on: bool) {
  VIDEO_FIT.store(on, std::sync::atomic::Ordering::SeqCst);
  let Some(window) = app.get_window(VIDEO_WINDOW) else {
    return;
  };
  if on {
    fit_video_window(&window, false);
  }
  if let Some(menu) = window.get_webview(VIDEO_MENU) {
    let _ = menu.eval(format!("window.setFit?.({on})"));
  }
}

#[tauri::command]
pub fn video_player_fit(app: tauri::AppHandle, on: bool) {
  set_video_fit(&app, on);
}

// The open video's ⏭ changed while it plays (videoPlayer.ts: a Twitch stream's next part was
// found). Only our own player's page gets it (player.js): it's our data, not a site's. Gives back
// whether the window is still open, as a video waiting at its end sends no reports.
#[tauri::command]
pub fn video_player_upcoming(app: tauri::AppHandle, upcoming: serde_json::Value) -> Result<bool, String> {
  let Some(site) = app.get_webview(VIDEO_SITE) else {
    return Ok(false);
  };
  let own = site.url().map(|url| url.host_str() == Some("syncr-video.localhost")).unwrap_or(false);
  if own {
    site.eval(format!("window.syncrUpcoming?.({upcoming})")).map_err(|e| e.to_string())?;
  }
  Ok(true)
}

#[tauri::command]
pub async fn close_video_player(app: tauri::AppHandle) -> Result<(), String> {
  close_video_window(&app).await
}

#[cfg(test)]
mod tests {
  use serde_json::json;

  #[test]
  fn leaves_out_removed_fields() {
    let query = "query($id: ID!) { video(id: $id) { seekPreviewsURL animatedPreviewURL previewThumbnailURL(width: 320, height: 180) broadcastType } }";
    let error = |name: &str| json!([{ "message": format!("Cannot query field \"{name}\" on type \"Video\".") }]);
    let without = |name: &str| super::without_removed(query, &error(name));
    assert_eq!(without("seekPreviewsURL").unwrap(), query.replace("seekPreviewsURL ", " "));
    assert_eq!(without("previewThumbnailURL").unwrap(), query.replace("previewThumbnailURL(width: 320, height: 180)", ""));
    // A field with parts of its own stays (taking it out would break the question), as does a
    // longer name, other errors and no errors
    assert_eq!(without("video"), None);
    assert_eq!(without("Previews"), None);
    assert_eq!(super::without_removed(query, &json!([{ "message": "service timeout" }])), None);
    assert_eq!(super::without_removed(query, &json!(null)), None);
    // Two at once
    let both = json!([{ "message": "Cannot query field \"seekPreviewsURL\" on type \"Video\"." }, { "message": "Cannot query field \"animatedPreviewURL\" on type \"Video\"." }]);
    assert_eq!(super::without_removed(query, &both).unwrap(), query.replace("seekPreviewsURL animatedPreviewURL ", "  "));
  }

  // Against Twitch: cargo test --lib video_window -- --ignored --nocapture, with SYNCR_TEST_VIDEO=<a
  // public video's id>. A made-up field is left out and asked again; the early list comes.
  #[test]
  #[ignore]
  fn asks_twitch_without_removed_fields() {
    let video = std::env::var("SYNCR_TEST_VIDEO").expect("SYNCR_TEST_VIDEO");
    let query = "query($id: ID!) { video(id: $id) { madeUpField broadcastType madeUpToo(width: 1) } }";
    let answer = tauri::async_runtime::block_on(super::ask_twitch(query, &video, "video")).unwrap();
    println!("{answer}");
    assert!(answer["data"]["video"]["broadcastType"].is_string());
    let (status, list) = tauri::async_runtime::block_on(super::early_list(video)).unwrap();
    println!("early list: {status}, {} bytes", list.len());
    assert_eq!(status, 200);
  }
}
