//! Private profiles prototype: the `sharing` DNA on three real conductors.
//!
//! Alice shares privately, Bob stays approved, Charlie gets removed. Run through
//! scripts/test-holochain.sh, which builds the zomes; TM_SWEETTEST_FILTER=sharing runs only these.
//! The `probe` feature adds raw calls that stand in for a modified client.

use holochain::prelude::*;
use holochain::sweettest::*;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use trailmesh_sweettest::*;

const ALICE: usize = 0;
const BOB: usize = 1;
const CHARLIE: usize = 2;
const ZOME: &str = "sharing";
const SECRET: &str = "TM-SECRET-harbour-loop";

#[derive(Serialize, Deserialize, Debug, Clone)]
struct RequestInfo {
    request: ActionHash,
    requester: AgentPubKey,
    requested_at: Timestamp,
}

/// `kind` and `body` as the zome's `Opened`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
struct Content {
    kind: String,
    #[serde(with = "serde_bytes")]
    body: Vec<u8>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct PublishInput {
    kind: String,
    #[serde(with = "serde_bytes")]
    reference: Vec<u8>,
    #[serde(with = "serde_bytes")]
    body: Vec<u8>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct ListSealedInput {
    owner: AgentPubKey,
    kind: String,
    limit: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct SharingInfo {
    agent: AgentPubKey,
    enabled: bool,
    private_profile: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct Access {
    owner: AgentPubKey,
    approved: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
struct SealedView {
    record: ActionHash,
    entry_hash: EntryHash,
    created_at: Timestamp,
    epoch: u32,
    opened: Option<Content>,
}

fn activity(text: &str) -> Content {
    Content {
        kind: "activity".into(),
        body: format!("{SECRET} {text}").into_bytes(),
    }
}

async fn sharing_dna() -> DnaFile {
    let dir = std::env::var_os("TM_SHARING_WASM_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            trailmesh_root().join("target/qa-sharing/wasm32-unknown-unknown/release")
        });
    let read = |name: &str| {
        let path = dir.join(name);
        DnaWasm::from(
            std::fs::read(&path).unwrap_or_else(|e| panic!("{} missing ({e})", path.display())),
        )
    };
    let integrity = read("sharing_integrity.wasm");
    let coordinator = read("sharing.wasm");
    let integrity_name = ZomeName::from("sharing_integrity");
    let iz = IntegrityZome::new(
        integrity_name.clone(),
        IntegrityZomeDef::from(ZomeDef::Wasm(WasmZomeDef {
            wasm_hash: WasmHash::with_data(&integrity).await,
            dependencies: vec![],
        })),
    );
    let cz = CoordinatorZome::new(
        ZomeName::from(ZOME),
        CoordinatorZomeDef::from(ZomeDef::Wasm(WasmZomeDef {
            wasm_hash: WasmHash::with_data(&coordinator).await,
            dependencies: vec![integrity_name],
        })),
    );
    SweetDnaFile::unique_from_zomes(vec![iz], vec![cz], vec![integrity, coordinator])
        .await
        .0
}

async fn start(n: usize) -> Net {
    let dna = sharing_dna().await;
    let dna_hash = dna.dna_hash().clone();
    let mut conductors = SweetConductorBatch::from_config_rendezvous(n, sweet_config()).await;
    let apps = conductors
        .setup_app("sharing", &[(RoleName::from("sharing"), dna)])
        .await
        .expect("install app on every conductor");
    let cells = apps
        .into_inner()
        .into_iter()
        .map(|app| app.into_cells().remove(0))
        .collect();
    let net = Net {
        conductors,
        cells,
        dna_hash,
        with_probe: true,
    };
    if n > 1 {
        net.await_peers_visible(Duration::from_secs(60))
            .await
            .expect("peers visible");
    }
    net.full_arcs().await;
    net
}

impl Sharing for Net {}

#[allow(async_fn_in_trait)]
trait Sharing: AsNet {
    /// `who` asks Alice for access and Alice sees exactly that request.
    async fn request(&self, who: usize) -> Result<ActionHash, String> {
        let net = self.net();
        let alice = net.agent(ALICE);
        let request: ActionHash = eventually!(
            "owner key reaches the requester",
            60,
            net.call(who, ZOME, "request_access", alice.clone())
                .await
                .map(Some)
        )?;
        let requester = net.agent(who);
        eventually!(
            "request reaches the owner",
            60,
            net.call::<_, Vec<RequestInfo>>(ALICE, ZOME, "list_requests", ())
                .await
                .map(|l| l
                    .iter()
                    .any(|r| r.request == request && r.requester == requester)
                    .then_some(()))
        )?;
        Ok(request)
    }

    async fn approve(&self, who: usize) -> Result<(), String> {
        let request = self.request(who).await?;
        self.net()
            .call(ALICE, ZOME, "approve_request", request)
            .await
    }

    /// Each text is its own item.
    async fn publish(&self, text: &str) -> Result<ActionHash, String> {
        self.publish_as(text, text).await
    }

    async fn publish_as(&self, reference: &str, text: &str) -> Result<ActionHash, String> {
        let Content { kind, body } = activity(text);
        let input = PublishInput {
            kind,
            reference: reference.as_bytes().to_vec(),
            body,
        };
        self.net().call(ALICE, ZOME, "publish_sealed", input).await
    }

    async fn list(&self, who: usize, owner: usize) -> Result<Vec<SealedView>, String> {
        let input = ListSealedInput {
            owner: self.net().agent(owner),
            kind: "activity".into(),
            limit: 100,
        };
        self.net().call(who, ZOME, "list_sealed", input).await
    }

    /// Collect keys, then list `owner`'s records as `who`.
    async fn read(&self, who: usize, owner: usize) -> Result<Vec<SealedView>, String> {
        let net = self.net();
        let _: u32 = net
            .call(who, ZOME, "collect_keys", net.agent(owner))
            .await?;
        self.list(who, owner).await
    }

    /// Wait until `who` has received `record`, then report what they can open.
    async fn sees(&self, who: usize, record: &ActionHash) -> Result<SealedView, String> {
        eventually!(
            "record arrives",
            60,
            self.read(who, ALICE)
                .await
                .map(|l| l.into_iter().find(|v| &v.record == record))
        )
    }

    /// Wait until `who` can open `record` and it has the expected text.
    async fn opens(&self, who: usize, record: &ActionHash, text: &str) -> Result<(), String> {
        let content = eventually!(
            format!("{} opens the record", self.net().name(who)),
            60,
            self.read(who, ALICE).await.map(|l| l
                .into_iter()
                .find(|v| &v.record == record)
                .and_then(|v| v.opened))
        )?;
        check(content == activity(text), "opened content differs")
    }
}

trait AsNet {
    fn net(&self) -> &Net;
}
impl AsNet for Net {
    fn net(&self) -> &Net {
        self
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn blocking_cuts_off_new_records_only() {
    let net = start(3).await;
    let mut sc = Scenarios::default();

    let r = net.publish("too early").await;
    sc.record(
        "publishing with sharing off fails closed",
        expect_err("publish", r, &["NOT_FOUND"]).map(|_| ()),
    );
    let _: () = net
        .call(ALICE, ZOME, "enable_sharing", ())
        .await
        .expect("enable");

    sc.record("approve Bob", net.approve(BOB).await);
    let first = net.publish("first").await.expect("publish first");
    sc.record(
        "Bob opens the first record",
        net.opens(BOB, &first, "first").await,
    );

    // Charlie has asked but is not approved yet.
    let request = net.request(CHARLIE).await.expect("Charlie's request");
    let before = net.sees(CHARLIE, &first).await;
    sc.record(
        "Charlie sees a locked record before approval",
        before.and_then(|v| check(v.opened.is_none(), "opened without approval")),
    );
    let raw: Result<Option<Record>, String> =
        net.call(CHARLIE, ZOME, "probe_raw", first.clone()).await;
    sc.record(
        "the stored record contains no plaintext",
        raw.and_then(|r| {
            let r = r.ok_or("record missing")?;
            let bytes = holochain_serialized_bytes_of(&r)?;
            check(bytes.len() > 1_000, "entry content missing")?;
            check(
                !bytes.windows(SECRET.len()).any(|w| w == SECRET.as_bytes()),
                "plaintext found",
            )
        }),
    );
    let r: Result<(), String> = net.call(ALICE, ZOME, "approve_request", request).await;
    sc.record("approve Charlie", r);
    sc.record(
        "Charlie opens a record from before approval",
        net.opens(CHARLIE, &first, "first").await,
    );

    let r: Result<(), String> = net
        .call(ALICE, ZOME, "remove_follower", net.agent(CHARLIE))
        .await;
    sc.record("Alice removes Charlie", r);
    let second = net.publish("second").await.expect("publish second");
    // Bob opening it proves the new envelope and record are both on the network, so
    // Charlie's failure below is not just a slow network.
    sc.record(
        "Bob opens the record after the block",
        net.opens(BOB, &second, "second").await,
    );
    sc.record(
        "network is consistent",
        net.consistency(60)
            .await
            .map_err(|e| e.chars().take(200).collect()),
    );
    sc.record(
        "Charlie receives the new record but cannot open it",
        net.sees(CHARLIE, &second).await.and_then(|v| {
            check(v.epoch == 2, "key did not change")?;
            check(v.opened.is_none(), "removed follower opened a new record")
        }),
    );
    let r: Result<(u32, u32), String> = net
        .call(CHARLIE, ZOME, "probe_try_all_keys", second.clone())
        .await;
    sc.record(
        "no key Charlie holds decrypts the new record",
        r.and_then(|(tried, opened)| {
            check(
                tried == 1 && opened == 0,
                format!("tried {tried}, opened {opened}"),
            )
        }),
    );
    // Control for the check above: the same probe does succeed with the right key.
    let r: Result<(u32, u32), String> = net
        .call(CHARLIE, ZOME, "probe_try_all_keys", first.clone())
        .await;
    sc.record(
        "documented limit: Charlie still opens the old record",
        r.and_then(|(_, opened)| check(opened == 1, "old key no longer works")),
    );

    // Asking again gives nothing until Alice approves.
    let again = net.request(CHARLIE).await;
    sc.record(
        "asking again does not restore access",
        match again {
            Ok(_) => net
                .sees(CHARLIE, &second)
                .await
                .and_then(|v| check(v.opened.is_none(), "re-request restored access")),
            Err(e) => Err(e),
        },
    );
    let followers: Result<Vec<AgentPubKey>, String> =
        net.call(ALICE, ZOME, "list_followers", ()).await;
    sc.record(
        "only Bob is left in the audience",
        followers.and_then(|f| check(f == vec![net.agent(BOB)], "wrong audience")),
    );
    sc.finish();
}

fn holochain_serialized_bytes_of(record: &Record) -> Result<Vec<u8>, String> {
    match record.entry().as_option() {
        Some(Entry::App(bytes)) => Ok(bytes.clone().into_sb().bytes().to_vec()),
        _ => Err("no app entry".into()),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn modified_clients_are_rejected() {
    let net = start(3).await;
    let mut sc = Scenarios::default();
    let _: () = net
        .call(ALICE, ZOME, "enable_sharing", ())
        .await
        .expect("enable");
    net.approve(BOB).await.expect("approve Bob");
    let record = net.publish("original").await.expect("publish");
    net.opens(BOB, &record, "original")
        .await
        .expect("Bob reads");

    // Charlie republishes Alice's ciphertext as his own.
    eventually!(
        "record reaches Charlie",
        60,
        net.call::<_, Option<Record>>(CHARLIE, ZOME, "probe_raw", record.clone())
            .await
    )
    .expect("record reaches Charlie");
    let copy: ActionHash = net
        .call(CHARLIE, ZOME, "probe_copy_sealed", record.clone())
        .await
        .expect("copy");
    let views = eventually!(
        "copy reaches Bob",
        60,
        net.list(BOB, CHARLIE)
            .await
            .map(|l| l.into_iter().find(|v| v.record == copy))
    );
    sc.record(
        "a copied record does not open as Charlie's",
        views.and_then(|v| check(v.opened.is_none(), "copy opened")),
    );

    let r: Result<ActionHash, String> = net
        .call(
            CHARLIE,
            ZOME,
            "probe_link_onto",
            (net.agent(ALICE), copy.clone()),
        )
        .await;
    sc.record(
        "Charlie cannot list a record under Alice",
        expect_err("link", r, &["BAD_LINK_BASE"]).map(|_| ()),
    );
    let r: Result<ActionHash, String> = net.call(CHARLIE, ZOME, "probe_unpadded", ()).await;
    sc.record(
        "unpadded content is rejected",
        expect_err("unpadded", r, &["NOT_PADDED"]).map(|_| ()),
    );

    // A garbage request fails alone and does not stop a real one from the same person.
    let bad: ActionHash = net
        .call(CHARLIE, ZOME, "probe_garbage_request", net.agent(ALICE))
        .await
        .expect("garbage request");
    let r = eventually!(
        "garbage request reaches Alice",
        60,
        net.call::<_, Option<Record>>(ALICE, ZOME, "probe_raw", bad.clone())
            .await
    );
    sc.record("garbage request arrives", r.map(|_| ()));
    let r: Result<(), String> = net.call(ALICE, ZOME, "approve_request", bad).await;
    println!("TM_NOTE garbage approve is_err={}", r.is_err());
    sc.record(
        "garbage request cannot be approved",
        check(r.is_err(), "approved garbage"),
    );
    let followers: Result<Vec<AgentPubKey>, String> =
        net.call(ALICE, ZOME, "list_followers", ()).await;
    sc.record(
        "the failed approval changed nothing",
        followers.and_then(|f| check(f == vec![net.agent(BOB)], "wrong audience")),
    );
    sc.record(
        "a real request still works afterwards",
        net.approve(CHARLIE).await,
    );
    sc.record(
        "Charlie reads once approved",
        net.opens(CHARLIE, &record, "original").await,
    );
    sc.finish();
}

/// What the app relies on: replacing, withdrawing, the private flag and request bookkeeping.
#[tokio::test(flavor = "multi_thread")]
async fn app_flows() {
    let net = start(2).await;
    let mut sc = Scenarios::default();
    let info = |private: bool| {
        let net = &net;
        async move {
            eventually!(
                "flag reaches Bob",
                60,
                net.call::<_, Vec<SharingInfo>>(
                    BOB,
                    ZOME,
                    "get_sharing_info",
                    vec![net.agent(ALICE), net.agent(BOB)]
                )
                .await
                .map(|l| {
                    (l.len() == 2
                        && l[0].agent == net.agent(ALICE)
                        && l[0].enabled
                        && l[0].private_profile == private
                        && !l[1].enabled
                        && !l[1].private_profile)
                        .then_some(())
                })
            )
        }
    };
    let access = |who: usize| {
        let net = &net;
        async move {
            net.call::<_, Vec<Access>>(who, ZOME, "list_my_access", ())
                .await
        }
    };

    let r: Result<(), String> = net.call(ALICE, ZOME, "set_private_profile", true).await;
    sc.record("Alice goes private, which turns sharing on", r);
    sc.record("Bob sees that Alice is private", info(true).await);
    let first = net.publish_as("run", "v1").await.expect("publish");
    let second = net.publish_as("run", "v2").await.expect("republish");

    let request = net.request(BOB).await.expect("request");
    sc.record(
        "Bob's request is pending",
        access(BOB)
            .await
            .and_then(|a| check(a.len() == 1 && !a[0].approved, "wrong access")),
    );
    let r: Result<(), String> = net.call(ALICE, ZOME, "dismiss_request", request).await;
    let left: Result<Vec<RequestInfo>, String> = net.call(ALICE, ZOME, "list_requests", ()).await;
    sc.record(
        "a dismissed request leaves the list",
        r.and(left)
            .and_then(|l| check(l.is_empty(), "still listed")),
    );
    sc.record("a new request can be approved", net.approve(BOB).await);
    sc.record(
        "Bob opens a record from before he followed",
        net.opens(BOB, &second, "v2").await,
    );
    sc.record(
        "Bob is approved",
        access(BOB)
            .await
            .and_then(|a| check(a.len() == 1 && a[0].approved, "wrong access")),
    );
    sc.record(
        "the replaced version is no longer listed",
        eventually!(
            "old version gone",
            60,
            net.list(BOB, ALICE)
                .await
                .map(|l| (l.len() == 1 && l.iter().all(|v| v.record != first)).then_some(()))
        ),
    );
    let published: Result<Vec<serde_bytes::ByteBuf>, String> =
        net.call(ALICE, ZOME, "list_published", ()).await;
    sc.record(
        "Alice's list has one item",
        published.and_then(|p| check(p == vec![b"run".to_vec()], "wrong list")),
    );
    let reference = serde_bytes::ByteBuf::from(b"run".to_vec());
    let r: Result<(), String> = net.call(ALICE, ZOME, "withdraw_sealed", reference).await;
    sc.record("Alice withdraws the item", r);
    sc.record(
        "Bob no longer finds it",
        eventually!(
            "withdrawn",
            60,
            net.list(BOB, ALICE)
                .await
                .map(|l| l.is_empty().then_some(()))
        ),
    );
    let r: Result<(), String> = net
        .call(BOB, ZOME, "withdraw_request", net.agent(ALICE))
        .await;
    let after = access(BOB).await;
    sc.record(
        "Bob stops following",
        r.and(after)
            .and_then(|a| check(a.is_empty(), "still following")),
    );
    let r: Result<(), String> = net.call(ALICE, ZOME, "set_private_profile", false).await;
    sc.record("Alice goes public again", r);
    sc.record("Bob sees that Alice is public", info(false).await);
    sc.finish();
}

/// Not a pass/fail speed test: prints how long a block takes with a large audience.
#[tokio::test(flavor = "multi_thread")]
async fn block_with_a_large_audience() {
    let net = start(1).await;
    let _: () = net
        .call(ALICE, ZOME, "enable_sharing", ())
        .await
        .expect("enable");
    for n in [32u32, 256, 1_000] {
        let t = Instant::now();
        let _: () = net
            .call(ALICE, ZOME, "probe_big_rotation", n)
            .await
            .expect("rotate");
        println!(
            "TM_TIMING audience={n} rotation_ms={}",
            t.elapsed().as_millis()
        );
    }
}
