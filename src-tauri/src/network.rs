//! Commands the UI uses to reach the conductor. They return error codes, never error text.

use std::sync::Arc;
use std::time::Instant;

use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_trailmesh_device::DeviceExt;
use tokio::sync::Mutex;
use trailmesh_runtime::{Runtime, RuntimeOptions, Servers, Session, SignedCall};

static HAPP: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../workdir/trailmesh.happ"
));

/// Builds with a different seed, or a different DNA, cannot see each other.
const NETWORK_SEED: &str = match option_env!("TRAILMESH_NETWORK_SEED") {
    Some(seed) => seed,
    None => "trailmesh-mobile-preview-1",
};
const BOOTSTRAP_URL: Option<&str> = option_env!("TRAILMESH_BOOTSTRAP_URL");
const RELAY_URL: Option<&str> = option_env!("TRAILMESH_RELAY_URL");

#[derive(Default)]
pub struct Network {
    runtime: Mutex<Option<Arc<Runtime>>>,
}

/// Starts the conductor if it is not running yet. The first launch also creates the user's keys.
#[tauri::command]
pub async fn network_session(
    app: AppHandle,
    webview: Webview,
    network: State<'_, Network>,
) -> Result<Session, String> {
    let mut slot = network.runtime.lock().await;
    // Kept even if the next step fails: the same data cannot be opened twice in one process.
    let runtime = match slot.as_ref() {
        Some(runtime) => runtime.clone(),
        None => {
            let runtime = Arc::new(start(&app, &webview).await?);
            *slot = Some(runtime.clone());
            runtime
        }
    };
    let started = Instant::now();
    let session = runtime.session().await.map_err(|e| e.code().to_string());
    let step = if session.is_ok() {
        "session ready"
    } else {
        "session failed"
    };
    log_step(step, started);
    session
}

#[tauri::command]
pub async fn sign_zome_call(
    network: State<'_, Network>,
    zome_name: String,
    fn_name: String,
    payload: Vec<u8>,
) -> Result<SignedCall, String> {
    let runtime = network.runtime.lock().await.clone();
    let runtime = runtime.ok_or_else(|| "CONDUCTOR_UNAVAILABLE".to_string())?;
    runtime
        .sign_zome_call(&zome_name, &fn_name, payload)
        .await
        .map_err(|e| e.code().to_string())
}

async fn start(app: &AppHandle, webview: &Webview) -> Result<Runtime, String> {
    let unavailable = || "CONDUCTOR_UNAVAILABLE".to_string();
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|_| unavailable())?
        .join("holochain");
    let origin = webview
        .url()
        .map_err(|_| unavailable())?
        .origin()
        .ascii_serialization();
    let servers = match (BOOTSTRAP_URL, RELAY_URL) {
        (Some(bootstrap_url), Some(relay_url)) => Some(Servers {
            bootstrap_url: bootstrap_url.to_string(),
            relay_url: relay_url.to_string(),
        }),
        (None, None) => None,
        _ => return Err("INVALID_CONFIGURATION".to_string()),
    };
    let started = Instant::now();
    let secret = app
        .device()
        .keystore_secret()
        .await
        .map_err(|_| "DEVICE_KEY_UNAVAILABLE".to_string())?;
    log_step("device key read", started);
    let runtime = Runtime::start(
        RuntimeOptions {
            data_dir,
            happ: HAPP.to_vec(),
            network_seed: NETWORK_SEED.to_string(),
            servers,
            ui_origin: origin,
        },
        secret.into_bytes(),
    )
    .await
    .map_err(|e| e.code().to_string())?;
    log_step("conductor started", started);
    Ok(runtime)
}

/// Test builds only. Fixed text, never error text.
fn log_step(step: &str, started: Instant) {
    if cfg!(debug_assertions) {
        println!("TrailMesh: {step} after {:.1?}", started.elapsed());
    }
}
