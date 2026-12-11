//! Shared Sweettest harness for TrailMesh (QA, Agent 6).
//!
//! * Loads the real bundle `workdir/trailmesh.dna` (built by `npm run holochain:build`
//!   + `npm run holochain:pack`).
//! * Optionally adds the TEST-ONLY coordinator `tm_qa_probe` (tests/sweettest/probe_zome)
//!   to an in-memory copy of the DnaFile. Coordinator zomes are excluded from the DNA
//!   hash; [`load_dna`] asserts that the probe DNA hash equals the bundle's DNA hash, so
//!   probe calls are validated by exactly the production integrity zome.
//! * [`Net::start`] creates one `SweetConductor` per agent via
//!   `SweetConductorBatch::from_config_rendezvous`, which (holochain 0.7.2,
//!   `sweettest/sweet_rendezvous.rs`) starts an in-process kitsune2 bootstrap+relay
//!   server bound to loopback. Peers discover each other through that bootstrap server
//!   and exchange data over the real kitsune2 transport; nothing is injected unless a
//!   test explicitly calls `exchange_peer_info`.
//!
//! Visibility across agents is always awaited with bounded polling ([`eventually!`]);
//! nothing assumes immediate consistency.

use holochain::prelude::*;
use holochain::sweettest::*;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub use trailmesh_api as api;
pub use trailmesh_integrity as integrity;

pub const APP_ID: &str = "trailmesh";
pub const ROLE: &str = "trailmesh";
pub const PROBE_ZOME: &str = "tm_qa_probe";
pub const AGENT_NAMES: [&str; 3] = ["alice", "bob", "charlie"];

pub fn trailmesh_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

pub fn dna_path() -> PathBuf {
    std::env::var_os("TM_DNA_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| trailmesh_root().join("workdir/trailmesh.dna"))
}

pub fn probe_wasm_path() -> PathBuf {
    std::env::var_os("TM_QA_PROBE_WASM")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            trailmesh_root().join("target/qa-probe/wasm32-unknown-unknown/release/tm_qa_probe.wasm")
        })
}

/// Load the bundle; with `with_probe` also add the test-only probe coordinator and
/// assert the DNA hash is unchanged.
pub async fn load_dna(with_probe: bool) -> DnaFile {
    let path = dna_path();
    let mut dna = SweetDnaFile::from_bundle(&path).await.unwrap_or_else(|e| {
        panic!(
            "DNA bundle {} missing or invalid ({e:?}): run `npm run holochain:build && npm run holochain:pack`",
            path.display()
        )
    });
    if !with_probe {
        return dna;
    }
    let original_hash = dna.dna_hash().clone();
    let probe_path = probe_wasm_path();
    let code = std::fs::read(&probe_path).unwrap_or_else(|e| {
        panic!(
            "probe wasm {} missing ({e}); build it with scripts/test-holochain.sh",
            probe_path.display()
        )
    });
    let wasm = DnaWasm::from(code);
    let wasm_hash = WasmHash::with_data(&wasm).await;
    let integrity_name = dna
        .dna_def()
        .integrity_zomes
        .first()
        .map(|(name, _)| name.clone())
        .expect("DNA has an integrity zome");
    let def = CoordinatorZomeDef::from(ZomeDef::Wasm(WasmZomeDef {
        wasm_hash,
        dependencies: vec![integrity_name],
    }));
    dna.update_coordinators(vec![(ZomeName::from(PROBE_ZOME), def)], vec![wasm])
        .await
        .expect("add probe coordinator");
    // Recompute from content: coordinators must not affect the DNA hash.
    let recomputed = DnaDefHashed::from_content_sync(dna.dna_def().clone());
    assert_eq!(
        recomputed.as_hash(),
        &original_hash,
        "adding a coordinator changed the DNA hash; probe results would not apply to the real DNA"
    );
    assert_eq!(dna.dna_hash(), &original_hash);
    dna
}

/// Minimal valid public summary. `started_at` one hour ago so it falls in today's
/// discovery bucket (or yesterday's just after midnight; discovery scans >= 2 days).
pub fn summary(title: &str) -> api::ActivitySummary {
    let started_at = Timestamp::from_micros(Timestamp::now().as_micros() - 3_600_000_000);
    api::ActivitySummary {
        title: title.to_string(),
        description: "QA fixture activity".to_string(),
        activity_type: api::ActivityType::RoadCycling,
        started_at,
        distance_metres: 42_195.0,
        moving_time_sec: 5_400.0,
        elapsed_time_sec: 5_700.0,
        elevation_gain_metres: 320.0,
        avg_speed_mps: 7.8,
        max_speed_mps: 15.2,
        avg_heart_rate_bpm: Some(141.0),
        avg_power_watts: Some(201.0),
        avg_cadence_rpm: Some(86.0),
        route: Some(integrity::PublicRoute {
            segments: vec![
                vec![[-0.1278, 51.5074], [-0.1270, 51.5080], [-0.1260, 51.5090]],
                vec![[-0.1200, 51.5120], [-0.1190, 51.5130]],
            ],
        }),
        elevation_profile: vec![10.0, 12.0, 15.0, 13.0],
        source_device: Some("QA fixture".to_string()),
        edited_totals: false,
        hide_biometrics: false,
        hide_map: false,
    }
}

pub fn create_input(
    summary: api::ActivitySummary,
    visibility: api::ActivityVisibility,
) -> api::CreateActivityInput {
    api::CreateActivityInput {
        summary,
        visibility,
        club_hash: None,
        confirm_public: visibility == api::ActivityVisibility::Public,
    }
}

pub fn profile(name: &str) -> api::UpsertProfileInput {
    api::UpsertProfileInput {
        profile: api::AthleteProfile {
            display_name: name.to_string(),
            bio: format!("{name} (QA fixture)"),
            location: None,
            avatar_url: None,
            favourite_sports: vec![api::ActivityType::Running],
        },
        preferences: api::ProfilePreferences {
            unit_preference: api::UnitPreference::Metric,
            weekly_distance_goal_km: 50.0,
            weekly_goals_by_sport: None,
        },
    }
}

/// A syntactically valid ActionHash that does not exist on the DHT.
pub fn missing_action_hash() -> ActionHash {
    ActionHash::from_raw_36(vec![0xdb; 36])
}

/// `SweetConductorConfig::standard()` without the admin websocket interface.
///
/// holochain 0.7.2 `WebsocketListener::dual_bind` always binds 127.0.0.1 AND ::1 and only
/// falls back to IPv4 on `AddrNotAvailable`; on kernels without IPv6 support (this CI/sandbox
/// host: no /proc/net/if_inet6) the bind fails with EAFNOSUPPORT. The tests drive the
/// conductor in-process and never use the admin websocket, so it is removed. Networking
/// (kitsune2 bootstrap/relay/transport) is unaffected.
pub fn sweet_config() -> SweetConductorConfig {
    let mut cfg = SweetConductorConfig::standard();
    if std::env::var_os("TM_SWEET_KEEP_ADMIN_WS").is_none() {
        cfg.admin_interfaces = None;
    }
    cfg
}

/// Three (or N) agents on separate conductors sharing one loopback rendezvous.
pub struct Net {
    pub conductors: SweetConductorBatch,
    pub cells: Vec<SweetCell>,
    pub dna_hash: DnaHash,
    pub with_probe: bool,
}

impl Net {
    pub async fn start(n: usize, with_probe: bool) -> Net {
        holochain_trace::test_run();
        let dna = load_dna(with_probe).await;
        let dna_hash = dna.dna_hash().clone();
        let mut conductors = SweetConductorBatch::from_config_rendezvous(n, sweet_config()).await;
        let apps = conductors
            .setup_app(APP_ID, &[(RoleName::from(ROLE), dna)])
            .await
            .expect("install app on every conductor");
        let cells: Vec<SweetCell> = apps
            .into_inner()
            .into_iter()
            .map(|app| app.into_cells().remove(0))
            .collect();
        Net {
            conductors,
            cells,
            dna_hash,
            with_probe,
        }
    }

    /// Wait (bounded) until every conductor's peer store lists every agent; discovery
    /// happens through the loopback bootstrap server, nothing is injected.
    pub async fn await_peers_visible(&self, max_wait: Duration) -> Result<(), String> {
        let agents: Vec<AgentPubKey> = self
            .cells
            .iter()
            .map(|c| c.agent_pubkey().clone())
            .collect();
        for (i, conductor) in self.conductors.iter().enumerate() {
            conductor
                .wait_for_peer_visible(
                    agents.clone(),
                    Some(self.cells[i].cell_id().clone()),
                    max_wait,
                )
                .await
                .map_err(|e| format!("{} does not see all peers: {e:?}", self.name(i)))?;
        }
        Ok(())
    }

    /// Every agent stores the full DHT arc (realistic for a 3-peer network and makes
    /// privacy checks stronger: Bob/Charlie are authorities for everything Alice
    /// publishes, so leaked private content would be stored by them).
    pub async fn full_arcs(&self) {
        for c in self.conductors.iter() {
            c.declare_full_storage_arcs(&self.dna_hash).await;
        }
    }

    pub fn name(&self, i: usize) -> &'static str {
        AGENT_NAMES.get(i).copied().unwrap_or("agent")
    }

    pub fn agent(&self, i: usize) -> AgentPubKey {
        self.cells[i].agent_pubkey().clone()
    }

    pub async fn call<I, O>(
        &self,
        who: usize,
        zome: &str,
        func: &str,
        input: I,
    ) -> Result<O, String>
    where
        I: serde::Serialize + std::fmt::Debug,
        O: serde::de::DeserializeOwned + std::fmt::Debug,
    {
        let z = self.cells[who].zome(zome);
        self.conductors[who]
            .call_fallible::<I, O>(&z, func, input)
            .await
            .map_err(|e| format!("{e:?}"))
    }

    pub async fn consistency(&self, secs: u64) -> Result<(), String> {
        await_consistency_s(secs, self.cells.iter()).await
    }
}

/// Bounded polling. `$body` is an expression evaluating to `Result<Option<T>, String>`
/// (typically `async { ... }.await`). Returns `Result<T, String>`.
#[macro_export]
macro_rules! eventually {
    ($desc:expr, $secs:expr, $body:expr) => {{
        let __deadline = std::time::Instant::now() + std::time::Duration::from_secs($secs);
        let mut __last: String = String::from("never evaluated");
        loop {
            match $body {
                Ok(Some(v)) => break Ok(v),
                Ok(None) => __last = String::from("condition not met"),
                Err(e) => __last = e,
            }
            if std::time::Instant::now() >= __deadline {
                break Err(format!(
                    "timeout after {}s waiting for: {} (last: {})",
                    $secs, $desc, __last
                ));
            }
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
    }};
}

/// `Err` unless `cond`.
pub fn check(cond: bool, msg: impl Into<String>) -> Result<(), String> {
    if cond {
        Ok(())
    } else {
        Err(msg.into())
    }
}

/// The call must fail and its error text must contain one of `needles`.
pub fn expect_err<T: std::fmt::Debug>(
    what: &str,
    r: Result<T, String>,
    needles: &[&str],
) -> Result<String, String> {
    match r {
        Ok(v) => Err(format!("{what}: expected an error, got Ok({v:?})")),
        Err(e) => {
            if needles.iter().any(|n| e.contains(n)) {
                Ok(e)
            } else {
                Err(format!(
                    "{what}: error does not contain any of {needles:?}: {}",
                    describe_error(&e)
                ))
            }
        }
    }
}

/// Typed, redacted description of a conductor error for test output. Raw conductor error text is
/// never printed (it can carry capability secrets in other contexts): only a `TM_` code, or the
/// outer error variant plus known benign markers.
pub fn describe_error(e: &str) -> String {
    if let Some(i) = e.find("TM_") {
        let code: String = e[i..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == ':')
            .collect();
        return code.trim_end_matches(':').to_string();
    }
    let variant: String = e
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric())
        .collect();
    let markers: Vec<&str> = [
        "mandatory record is missing",
        "DepMissingFromDht",
        "Timeout",
        "NotFound",
    ]
    .into_iter()
    .filter(|m| e.contains(m))
    .collect();
    format!("untyped conductor error (variant {variant}, markers {markers:?})")
}

/// Collects per-scenario outcomes so one network setup can report several scenarios.
#[derive(Default)]
pub struct Scenarios {
    results: Vec<(String, Result<(), String>)>,
}

impl Scenarios {
    pub fn record(&mut self, name: &str, r: Result<(), String>) {
        match &r {
            Ok(()) => println!("TM_SCENARIO PASS {name}"),
            Err(e) => println!("TM_SCENARIO FAIL {name}: {e}"),
        }
        self.results.push((name.to_string(), r));
    }

    pub fn finish(self) {
        let failed: Vec<_> = self.results.iter().filter(|(_, r)| r.is_err()).collect();
        println!(
            "TM_SCENARIO SUMMARY passed={} failed={}",
            self.results.len() - failed.len(),
            failed.len()
        );
        if !failed.is_empty() {
            let msg: Vec<String> = failed
                .iter()
                .map(|(n, r)| format!("{n}: {}", r.as_ref().err().cloned().unwrap_or_default()))
                .collect();
            panic!("{} scenario(s) failed:\n{}", failed.len(), msg.join("\n"));
        }
    }
}

/// Recursively scan every file below `dir` for `needle` (raw bytes). Returns the
/// relative paths of files that contain it.
pub fn scan_dir_for(dir: &Path, needle: &[u8]) -> Vec<PathBuf> {
    let mut hits = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else {
            continue;
        };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Ok(bytes) = std::fs::read(&p) {
                if !needle.is_empty() && bytes.windows(needle.len()).any(|w| w == needle) {
                    hits.push(p.strip_prefix(dir).unwrap_or(&p).to_path_buf());
                }
            }
        }
    }
    hits
}
