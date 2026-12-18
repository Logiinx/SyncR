// The air purifier module (vesync.ts): sends one request to VeSync's servers and gives back the
// answer. Here and not in the page because VeSync's servers don't let web pages call them (CORS).
// Only VeSync's two servers (US, EU) and only the four addresses the module uses, so a page can't
// use this to reach anything else. The page builds the requests (sign-in, devices, the purifier's
// commands), as pyvesync does.

use std::sync::OnceLock;
use std::time::Duration;

const PATHS: [&str; 4] = [
  "/globalPlatform/api/accountAuth/v1/authByPWDOrOTM",
  "/user/api/accountManage/v1/loginByAuthorizeCode4Vesync",
  "/cloud/v1/deviceManaged/devices",
  "/cloud/v2/deviceManaged/bypassV2",
];

fn client() -> &'static reqwest::Client {
  static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
  CLIENT.get_or_init(|| {
    // Same as the updater and the video player, which may or may not have done this first
    if rustls::crypto::CryptoProvider::get_default().is_none() {
      let _ = rustls::crypto::ring::default_provider().install_default();
    }
    // Named like VeSync's Android app, as pyvesync does. VeSync answers a purifier that's out of
    // reach after 7 s, so 10 s leaves time for that answer.
    let builder = reqwest::Client::builder()
      .user_agent("okhttp/3.12.1")
      .connect_timeout(Duration::from_secs(10))
      .timeout(Duration::from_secs(10))
      .redirect(reqwest::redirect::Policy::none());
    // On Android, reqwest asks the system to check certificates, which must first be set up
    // from the Kotlin side, or the app crashes on the first request. Mozilla's list of trusted
    // authorities, built in, instead.
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(
      webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .filter_map(|cert| reqwest::Certificate::from_der(cert).ok()),
    );
    builder.build().unwrap_or_default()
  })
}

#[tauri::command]
pub async fn vesync_request(region: String, path: String, body: serde_json::Value) -> Result<serde_json::Value, String> {
  let server = match region.as_str() {
    "EU" => "https://smartapi.vesync.eu",
    _ => "https://smartapi.vesync.com",
  };
  if !PATHS.contains(&path.as_str()) {
    return Err("Not a VeSync address SyncR uses".to_string());
  }
  let response = client()
    .post(format!("{server}{path}"))
    .header(reqwest::header::CONTENT_TYPE, "application/json; charset=UTF-8")
    .body(body.to_string())
    .send()
    .await
    .map_err(|e| if e.is_timeout() { "timeout".to_string() } else { "offline".to_string() })?;
  let status = response.status();
  if !status.is_success() {
    return Err(format!("HTTP {}", status.as_u16()));
  }
  let bytes = response.bytes().await.map_err(|_| "offline".to_string())?;
  serde_json::from_slice(&bytes).map_err(|_| "Not an answer from VeSync".to_string())
}
