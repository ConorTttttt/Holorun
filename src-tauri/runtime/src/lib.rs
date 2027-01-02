//! Runs the Holochain conductor inside the TrailMesh app process.
//!
//! A phone cannot start the separate `holochain` program that the desktop dev tooling uses, so
//! the conductor is linked in as a library. No admin interface is opened. The UI gets one app
//! interface on loopback, limited to the UI's own origin and a single-use token, and asks this
//! crate to sign its zome calls. The agent's key therefore never leaves the keystore.
//!
//! Errors carry a fixed code only: conductor error text can contain secrets.

mod keystore;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use holochain::conductor::{Conductor, ConductorHandle};
use holochain_conductor_api::conductor::paths::{DataRootPath, KEYSTORE_DIRECTORY};
use holochain_conductor_api::conductor::{ConductorConfig, NetworkConfig};
use holochain_conductor_api::{CellInfo, IssueAppAuthenticationTokenPayload, ZomeCallParamsSigned};
use holochain_types::app::{AppBundleSource, AppStatus, InstallAppPayload};
use holochain_types::prelude::{CellId, ExternIO, Timestamp, ZomeCallParams};
use holochain_types::websocket::AllowedOrigins;
use serde::Serialize;
use tokio::sync::OnceCell;

pub const APP_ID: &str = "trailmesh";
pub const ROLE_NAME: &str = "trailmesh";
/// Private profiles and followers-only activities, on a network of their own.
pub const SHARING_ROLE_NAME: &str = "sharing";
const TOKEN_EXPIRY_SECONDS: u64 = 30;
const SIGNATURE_LIFETIME: Duration = Duration::from_secs(5 * 60);
/// Nothing listens here, so a build without servers stays on the device. Leaving the URLs unset
/// would make Holochain use its public test servers.
const NO_SERVER_URL: &str = "http://127.0.0.1:9";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeError {
    /// The configuration built into the app is unusable.
    InvalidConfiguration,
    /// The conductor, its databases or its keystore could not be opened.
    ConductorStart,
    /// The bundled hApp could not be installed or enabled.
    AppInstall,
    /// The app interface or its token could not be created.
    Session,
    /// The UI asked to call a function it is not allowed to call.
    FunctionNotAllowed,
    /// The keystore refused to sign.
    Signing,
}

impl RuntimeError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidConfiguration => "INVALID_CONFIGURATION",
            Self::ConductorStart => "CONDUCTOR_UNAVAILABLE",
            Self::AppInstall => "APP_NOT_INSTALLED",
            Self::Session => "SESSION_REJECTED",
            Self::FunctionNotAllowed => "FUNCTION_NOT_ALLOWED",
            Self::Signing => "SIGNING_FAILED",
        }
    }
}

impl std::fmt::Display for RuntimeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for RuntimeError {}

pub struct RuntimeOptions {
    /// App-private directory for the conductor databases and keystore.
    pub data_dir: PathBuf,
    /// The packed hApp.
    pub happ: Vec<u8>,
    /// Every device that should see each other's activities must share this.
    pub network_seed: String,
    /// Peer discovery and relay servers. `None` keeps this device offline.
    pub servers: Option<Servers>,
    /// The exact origin the UI is served from.
    pub ui_origin: String,
}

pub struct Servers {
    pub bootstrap_url: String,
    pub relay_url: String,
}

/// What the UI needs to open its app WebSocket.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub app_websocket_url: String,
    pub token: Vec<u8>,
    pub cell_id: (String, String),
    pub sharing: SharingSession,
    pub installed_app_id: &'static str,
    pub role_name: &'static str,
    /// False when this build cannot reach anyone else.
    pub has_servers: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharingSession {
    pub cell_id: (String, String),
}

#[derive(Serialize)]
pub struct SignedCall {
    pub bytes: Vec<u8>,
    pub signature: Vec<u8>,
}

pub struct Runtime {
    conductor: ConductorHandle,
    happ: Vec<u8>,
    network_seed: String,
    ui_origin: AllowedOrigins,
    has_servers: bool,
    app: OnceCell<App>,
}

struct App {
    cells: Cells,
    port: u16,
}

struct Cells {
    main: CellId,
    sharing: CellId,
}

impl Runtime {
    /// Opens the databases and the keystore.
    ///
    /// Keep the result for as long as the process lives. Holochain gives no moment after which
    /// the same data can be opened again in the same process, because its background tasks keep
    /// the keystore locked.
    pub async fn start(options: RuntimeOptions, passphrase: Vec<u8>) -> Result<Self, RuntimeError> {
        let origin = options.ui_origin.trim();
        if origin.is_empty() || origin == "*" || origin.contains(',') {
            return Err(RuntimeError::InvalidConfiguration);
        }
        let ui_origin = AllowedOrigins::from(origin.to_string());
        let has_servers = options.servers.is_some();
        let keystore_dir = options.data_dir.join(KEYSTORE_DIRECTORY);
        let config = conductor_config(options.data_dir, options.servers)?;
        let passphrase = Arc::new(Mutex::new(sodoken::LockedArray::from(passphrase)));
        let keystore = keystore::open(&keystore_dir, passphrase.clone())
            .await
            .map_err(|_| RuntimeError::ConductorStart)?;

        let conductor = Conductor::builder()
            .config(config)
            .passphrase(Some(passphrase))
            .with_keystore(keystore)
            .no_print_setup()
            .build()
            .await
            .map_err(|_| RuntimeError::ConductorStart)?;
        Ok(Self {
            conductor,
            happ: options.happ,
            network_seed: options.network_seed,
            ui_origin,
            has_servers,
            app: OnceCell::new(),
        })
    }

    /// Installs the hApp on first launch, then issues a token. After an error, call it again.
    pub async fn session(&self) -> Result<Session, RuntimeError> {
        let app = self
            .app
            .get_or_try_init(|| async {
                let cells = ensure_app(&self.conductor, &self.happ, &self.network_seed).await?;
                let port = self
                    .conductor
                    .clone()
                    .add_app_interface(
                        either::Either::Left(0),
                        None,
                        self.ui_origin.clone(),
                        Some(APP_ID.to_string()),
                    )
                    .await
                    .map_err(|_| RuntimeError::Session)?;
                Ok(App { cells, port })
            })
            .await?;
        let issued = self
            .conductor
            .issue_app_authentication_token(IssueAppAuthenticationTokenPayload {
                installed_app_id: APP_ID.to_string(),
                expiry_seconds: TOKEN_EXPIRY_SECONDS,
                single_use: true,
            })
            .map_err(|_| RuntimeError::Session)?;
        Ok(Session {
            app_websocket_url: format!("ws://127.0.0.1:{}", app.port),
            token: issued.token,
            cell_id: cell_id_strings(&app.cells.main),
            sharing: SharingSession {
                cell_id: cell_id_strings(&app.cells.sharing),
            },
            installed_app_id: APP_ID,
            role_name: ROLE_NAME,
            has_servers: self.has_servers,
        })
    }

    /// Signs a call as this device's agent. `payload` is the MessagePack-encoded argument.
    pub async fn sign_zome_call(
        &self,
        zome_name: &str,
        fn_name: &str,
        payload: Vec<u8>,
    ) -> Result<SignedCall, RuntimeError> {
        // Each list is for one cell only, and the lists share no zome name.
        let function = (zome_name, fn_name);
        let for_sharing = trailmesh_api::SHARING_CALLABLE_FUNCTIONS.contains(&function);
        if !for_sharing && !trailmesh_api::UI_CALLABLE_FUNCTIONS.contains(&function) {
            return Err(RuntimeError::FunctionNotAllowed);
        }
        let cells = &self.app.get().ok_or(RuntimeError::Session)?.cells;
        let cell_id = if for_sharing {
            &cells.sharing
        } else {
            &cells.main
        };
        let (nonce, expires_at) = fresh_call_window().ok_or(RuntimeError::Signing)?;
        let params = ZomeCallParams {
            provenance: cell_id.agent_pubkey().clone(),
            cell_id: cell_id.clone(),
            zome_name: zome_name.into(),
            fn_name: fn_name.into(),
            cap_secret: None,
            payload: ExternIO::from(payload),
            nonce,
            expires_at,
        };
        let signed = ZomeCallParamsSigned::try_from_params(self.conductor.keystore(), params)
            .await
            .map_err(|_| RuntimeError::Signing)?;
        Ok(SignedCall {
            bytes: signed.bytes.into_vec(),
            signature: signed.signature.0.to_vec(),
        })
    }
}

fn cell_id_strings(cell_id: &CellId) -> (String, String) {
    (
        cell_id.dna_hash().to_string(),
        cell_id.agent_pubkey().to_string(),
    )
}

fn fresh_call_window() -> Option<(holochain_nonce::Nonce256Bits, Timestamp)> {
    let now = Timestamp::now();
    let (nonce, _) = holochain_nonce::fresh_nonce(now).ok()?;
    let expires_at = (now + SIGNATURE_LIFETIME).ok()?;
    Some((nonce, expires_at))
}

fn conductor_config(
    data_dir: PathBuf,
    servers: Option<Servers>,
) -> Result<ConductorConfig, RuntimeError> {
    let servers = servers.unwrap_or_else(|| Servers {
        bootstrap_url: NO_SERVER_URL.to_string(),
        relay_url: NO_SERVER_URL.to_string(),
    });
    let parse = |url: &str| {
        let url = url2::Url2::try_parse(url).map_err(|_| RuntimeError::InvalidConfiguration)?;
        // Plain HTTP would show who is online to anyone on the same Wi-Fi.
        let allowed = url.scheme() == "https" || is_local_test_host(&url);
        allowed
            .then_some(url)
            .ok_or(RuntimeError::InvalidConfiguration)
    };
    let relay_url = parse(&servers.relay_url)?;
    let advanced = (relay_url.scheme() == "http")
        .then(|| serde_json::json!({ "irohTransport": { "relayAllowPlainText": true } }));
    Ok(ConductorConfig {
        data_root_path: Some(DataRootPath::from(data_dir)),
        admin_interfaces: None,
        network: NetworkConfig {
            bootstrap_url: parse(&servers.bootstrap_url)?,
            relay_url,
            advanced,
            ..Default::default()
        },
        ..Default::default()
    })
}

/// This device itself, or the computer an Android emulator runs on.
fn is_local_test_host(url: &url2::Url2) -> bool {
    url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "10.0.2.2"))
}

async fn ensure_app(
    conductor: &ConductorHandle,
    happ: &[u8],
    network_seed: &str,
) -> Result<Cells, RuntimeError> {
    let app_id = APP_ID.to_string();
    let info = conductor
        .get_app_info(&app_id)
        .await
        .map_err(|_| RuntimeError::AppInstall)?;
    let enabled = match info {
        Some(info) => matches!(info.status, AppStatus::Enabled),
        None => {
            conductor
                .clone()
                .install_app_bundle(InstallAppPayload {
                    source: AppBundleSource::Bytes(bytes::Bytes::copy_from_slice(happ)),
                    agent_key: None,
                    installed_app_id: Some(app_id.clone()),
                    network_seed: Some(network_seed.to_string()),
                    roles_settings: None,
                    ignore_genesis_failure: false,
                    restore_from_dht: false,
                })
                .await
                .map_err(|_| RuntimeError::AppInstall)?;
            false
        }
    };
    if !enabled {
        conductor
            .clone()
            .enable_app(app_id.clone())
            .await
            .map_err(|_| RuntimeError::AppInstall)?;
    }
    let info = conductor
        .get_app_info(&app_id)
        .await
        .map_err(|_| RuntimeError::AppInstall)?
        .ok_or(RuntimeError::AppInstall)?;
    let cell = |role: &str| {
        info.cell_info
            .get(role)
            .into_iter()
            .flatten()
            .find_map(|cell| match cell {
                CellInfo::Provisioned(cell) => Some(cell.cell_id.clone()),
                _ => None,
            })
            .ok_or(RuntimeError::AppInstall)
    };
    Ok(Cells {
        main: cell(ROLE_NAME)?,
        // Missing in an app installed before the sharing network existed. Never run without it:
        // followers-only activities would have nowhere safe to go.
        sharing: cell(SHARING_ROLE_NAME)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use holochain_types::prelude::ZomeCallResponse;

    // Built by `npm run holochain:build` and `npm run holochain:pack`.
    const HAPP_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../workdir/trailmesh.happ");

    fn options(dir: &std::path::Path) -> RuntimeOptions {
        RuntimeOptions {
            data_dir: dir.to_path_buf(),
            // The variable is for running this test on a phone.
            happ: std::fs::read(std::env::var("TM_TEST_HAPP").unwrap_or(HAPP_PATH.into()))
                .expect("run holochain:build and holochain:pack first"),
            network_seed: "trailmesh-runtime-test".into(),
            servers: None,
            ui_origin: "http://tauri.localhost".into(),
        }
    }

    async fn call(runtime: &Runtime, zome: &str, function: &str, payload: ExternIO) -> ExternIO {
        let signed = runtime
            .sign_zome_call(zome, function, payload.into_vec())
            .await
            .unwrap();
        let signature: [u8; 64] = signed.signature.try_into().unwrap();
        let response = runtime
            .conductor
            .handle_external_zome_call(ZomeCallParamsSigned::new(signed.bytes, signature.into()))
            .await
            .unwrap()
            .unwrap();
        match response {
            ZomeCallResponse::Ok(output) => output,
            other => panic!("{other:?}"),
        }
    }

    /// Runs one step below in its own process and returns what it printed. The process ends
    /// without any cleanup, as when a phone kills the app.
    fn launch(step: &str, dir: &std::path::Path) -> String {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "tests::app_process", "--ignored", "--nocapture"])
            .env("TM_TEST_STEP", step)
            .env("TM_TEST_DIR", dir)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{step}: {stdout}\n{stderr}");
        let result = stdout.split("RESULT ").nth(1).expect("no result");
        result.lines().next().unwrap().to_string()
    }

    #[test]
    fn keeps_identity_and_data_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let identity = launch("create", dir.path());
        assert_eq!(launch("wrong passphrase", dir.path()), "refused");
        assert_eq!(launch("reopen", dir.path()), identity);
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "started by keeps_identity_and_data_across_restarts"]
    async fn app_process() {
        let dir = PathBuf::from(std::env::var("TM_TEST_DIR").unwrap());
        let step = std::env::var("TM_TEST_STEP").unwrap();
        let result = match step.as_str() {
            "create" => create(&dir).await,
            "reopen" => reopen(&dir).await,
            _ => {
                let error = Runtime::start(options(&dir), b"wrong".to_vec()).await.err();
                assert_eq!(error, Some(RuntimeError::ConductorStart));
                "refused".to_string()
            }
        };
        println!("\nRESULT {result}");
        std::process::exit(0);
    }

    async fn create(dir: &std::path::Path) -> String {
        let runtime = Runtime::start(options(dir), b"secret".to_vec())
            .await
            .unwrap();
        assert_eq!(
            runtime
                .sign_zome_call("profiles", "get_my_profile", vec![0xc0])
                .await
                .err(),
            Some(RuntimeError::Session)
        );
        let session = runtime.session().await.unwrap();
        assert!(!session.has_servers);
        assert!(session.app_websocket_url.starts_with("ws://127.0.0.1:"));
        assert_ne!(session.token, runtime.session().await.unwrap().token);
        assert!(runtime
            .conductor
            .get_arbitrary_admin_websocket_port()
            .is_none());

        let profile = serde_json::json!({
            "profile": {
                "display_name": "Phone", "bio": "", "location": null,
                "avatar_url": null, "favourite_sports": [],
            },
            "preferences": {
                "unit_preference": "metric",
                "weekly_distance_goal_km": 0.0,
                "weekly_goals_by_sport": null,
            },
        });
        let profile = ExternIO::encode(profile).unwrap();
        call(&runtime, "profiles", "upsert_profile", profile).await;
        assert_eq!(
            runtime
                .sign_zome_call("profiles", "recv_remote_signal", vec![0xc0])
                .await
                .err(),
            Some(RuntimeError::FunctionNotAllowed)
        );

        // Same identity, separate network, and only the released sharing functions.
        assert_ne!(session.sharing.cell_id.0, session.cell_id.0);
        assert_eq!(session.sharing.cell_id.1, session.cell_id.1);
        let nothing = || ExternIO::encode(()).unwrap();
        call(&runtime, "sharing", "enable_sharing", nothing()).await;
        for (zome, function) in [
            ("sharing", "probe_try_all_keys"),
            ("sharing", "get_my_profile"),
            ("profiles", "enable_sharing"),
        ] {
            assert_eq!(
                runtime
                    .sign_zome_call(zome, function, vec![0xc0])
                    .await
                    .err(),
                Some(RuntimeError::FunctionNotAllowed)
            );
        }
        format!("{:?} {:?}", session.cell_id, session.sharing.cell_id)
    }

    async fn reopen(dir: &std::path::Path) -> String {
        let runtime = Runtime::start(options(dir), b"secret".to_vec())
            .await
            .unwrap();
        let session = runtime.session().await.unwrap();
        let nothing = ExternIO::encode(()).unwrap();
        let mine = call(&runtime, "profiles", "get_my_profile", nothing).await;
        assert!(String::from_utf8_lossy(mine.as_bytes()).contains("Phone"));
        let nobody = ExternIO::encode(()).unwrap();
        let followers = call(&runtime, "sharing", "list_followers", nobody).await;
        assert!(followers.decode::<Vec<String>>().unwrap().is_empty());
        format!("{:?} {:?}", session.cell_id, session.sharing.cell_id)
    }

    #[tokio::test]
    async fn refuses_a_wildcard_origin_and_unencrypted_servers() {
        let dir = tempfile::tempdir().unwrap();
        for origin in ["", "*", "http://a,http://b"] {
            let options = RuntimeOptions {
                ui_origin: origin.into(),
                ..options(dir.path())
            };
            let result = Runtime::start(options, b"secret".to_vec()).await;
            assert_eq!(result.err(), Some(RuntimeError::InvalidConfiguration));
        }
        let plain = Servers {
            bootstrap_url: "http://example.org".into(),
            relay_url: "https://example.org".into(),
        };
        assert!(conductor_config(dir.path().into(), Some(plain)).is_err());
    }
}
