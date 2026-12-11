//! S4: Bob cannot modify Alice's data — neither through the coordinator nor by
//! committing raw actions (test-only probe coordinator `tm_qa_probe`, same DNA hash).
//! A raw commit on Bob's own chain is validated by Bob's conductor before it is
//! accepted (inline app validation with the production integrity zome); the zome call
//! must therefore fail with `TM_INVALID:<CODE>`. Afterwards Alice's records must be
//! unchanged on every conductor.

use holochain::prelude::*;
use std::time::Duration;
use trailmesh_sweettest::api::*;
use trailmesh_sweettest::*;

const A: usize = 0;
const B: usize = 1;
const C: usize = 2;
const T: u64 = 90;

#[derive(serde::Serialize, Debug)]
struct RawUpdatePublic {
    original_action_hash: ActionHash,
    entry: integrity::PublicActivity,
}

#[derive(serde::Serialize, Debug)]
struct RawLink {
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    link_type: String,
    tag: Vec<u8>,
}

async fn get(net: &Net, who: usize, h: &ActionHash) -> Result<Option<ActivityRecord>, String> {
    net.call(
        who,
        "activities",
        "get_activity",
        GetActivityInput {
            original_action_hash: h.clone(),
            strategy: api::GetStrategy::Network,
        },
    )
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn s4_bob_cannot_update_or_delete_alices_data() {
    let net = Net::start(3, true).await;
    let mut sc = Scenarios::default();
    sc.record(
        "network: peers discovered",
        net.await_peers_visible(Duration::from_secs(60)).await,
    );
    net.full_arcs().await;

    let rec: ActivityRecord = net
        .call(
            A,
            "activities",
            "create_activity",
            create_input(summary("S4 Alice original"), ActivityVisibility::Public),
        )
        .await
        .expect("alice creates public activity");
    let h = rec.meta.original_action_hash.clone();
    let private: ActivityRecord = net
        .call(
            A,
            "activities",
            "create_activity",
            create_input(summary("S4 Alice private"), ActivityVisibility::Private),
        )
        .await
        .expect("alice creates private activity");
    // Alice also follows Charlie and Bob gives kudos, so there are links to attack.
    let _: () = net
        .call(A, "social", "follow", net.agent(C))
        .await
        .expect("follow");
    let seen = eventually!(
        "bob sees alice's activity",
        T,
        async { get(&net, B, &h).await }.await
    );
    sc.record("precondition: bob sees activity", seen.map(|_| ()));
    let _ = net.consistency(60).await;

    // ---- coordinator path ----
    let mut forged = rec.summary.clone();
    forged.title = "HIJACKED by bob".into();
    sc.record(
        "S4a coordinator update by non-author refused",
        expect_err(
            "update_activity by bob",
            net.call::<_, UpdateActivityOutput>(
                B,
                "activities",
                "update_activity",
                UpdateActivityInput {
                    original_action_hash: h.clone(),
                    previous_action_hash: rec.meta.action_hash.clone(),
                    summary: forged.clone(),
                    visibility: ActivityVisibility::Public,
                    club_hash: None,
                    confirm_public: true,
                },
            )
            .await,
            &["NOT_AUTHOR", "NOT_FOUND"],
        )
        .map(|e| println!("S4a evidence: {}", first_line(&e))),
    );
    sc.record(
        "S4b coordinator delete by non-author refused",
        expect_err(
            "delete_activity by bob",
            net.call::<_, ()>(B, "activities", "delete_activity", h.clone())
                .await,
            &["NOT_AUTHOR", "NOT_FOUND"],
        )
        .map(|e| println!("S4b evidence: {}", first_line(&e))),
    );

    // ---- raw path: integrity validation is the only guard ----
    sc.record(
        "S4c raw update_entry by bob rejected by validation",
        expect_err(
            "raw update",
            net.call::<_, ActionHash>(
                B,
                "tm_qa_probe",
                "raw_update_public_activity",
                RawUpdatePublic {
                    original_action_hash: h.clone(),
                    entry: integrity::PublicActivity {
                        summary: forged.clone(),
                    },
                },
            )
            .await,
            &["TM_INVALID"],
        )
        .map(|e| println!("S4c evidence: {}", extract_tm(&e))),
    );
    sc.record(
        "S4d raw delete_entry by bob rejected by validation",
        expect_err(
            "raw delete",
            net.call::<_, ActionHash>(B, "tm_qa_probe", "raw_delete", h.clone())
                .await,
            &["TM_INVALID"],
        )
        .map(|e| println!("S4d evidence: {}", extract_tm(&e))),
    );
    sc.record(
        "S4e raw delete of alice's PRIVATE activity by bob rejected",
        expect_err(
            "raw delete private",
            net.call::<_, ActionHash>(
                B,
                "tm_qa_probe",
                "raw_delete",
                private.meta.original_action_hash.clone(),
            )
            .await,
            &["TM_INVALID", "TM_ERR"],
        )
        .map(|e| println!("S4e evidence: {}", extract_tm(&e))),
    );
    // Bob forges an index link claiming Alice's authorship.
    sc.record(
        "S4f raw AgentToPublicActivities link on alice's base by bob rejected",
        expect_err(
            "forged author index link",
            net.call::<_, ActionHash>(
                B,
                "tm_qa_probe",
                "raw_create_link",
                RawLink {
                    base: net.agent(A).into(),
                    target: h.clone().into(),
                    link_type: "AgentToPublicActivities".into(),
                    tag: vec![],
                },
            )
            .await,
            &["TM_INVALID"],
        )
        .map(|e| println!("S4f evidence: {}", extract_tm(&e))),
    );
    // Bob forges a follow link as if Alice followed him.
    sc.record(
        "S4g raw FollowerToFollowing with base=alice by bob rejected",
        expect_err(
            "forged follow",
            net.call::<_, ActionHash>(
                B,
                "tm_qa_probe",
                "raw_create_link",
                RawLink {
                    base: net.agent(A).into(),
                    target: net.agent(B).into(),
                    link_type: "FollowerToFollowing".into(),
                    tag: vec![],
                },
            )
            .await,
            &["TM_INVALID"],
        )
        .map(|e| println!("S4g evidence: {}", extract_tm(&e))),
    );
    // Bob forges a kudos link attributed to Charlie.
    sc.record(
        "S4h raw kudos link with giver=charlie by bob rejected",
        expect_err(
            "forged kudos",
            net.call::<_, ActionHash>(
                B,
                "tm_qa_probe",
                "raw_create_link",
                RawLink {
                    base: h.clone().into(),
                    target: net.agent(C).into(),
                    link_type: "ActivityToKudos".into(),
                    tag: vec![],
                },
            )
            .await,
            &["TM_INVALID"],
        )
        .map(|e| println!("S4h evidence: {}", extract_tm(&e))),
    );
    // Bob tries to delete Alice's follow link.
    let alice_follow_links: Result<Vec<Link>, String> = net
        .call(
            B,
            "tm_qa_probe",
            "raw_get_links",
            serde_get_links(net.agent(A).into(), "FollowerToFollowing"),
        )
        .await;
    sc.record(
        "S4i raw delete_link of alice's follow link by bob rejected",
        match alice_follow_links {
            Ok(links) if !links.is_empty() => expect_err(
                "raw delete link",
                net.call::<_, ActionHash>(
                    B,
                    "tm_qa_probe",
                    "raw_delete_link",
                    links[0].create_link_hash.clone(),
                )
                .await,
                &["TM_INVALID"],
            )
            .map(|e| println!("S4i evidence: {}", extract_tm(&e))),
            Ok(_) => Err("bob could not see alice's follow link (precondition)".into()),
            Err(e) => Err(e),
        },
    );

    // ---- Alice's record unchanged everywhere ----
    let _ = net.consistency(60).await;
    for who in [A, B, C] {
        let r = get(&net, who, &h).await;
        let hist: Result<Vec<ActivityRecord>, String> = net
            .call(who, "activities", "get_activity_history", h.clone())
            .await;
        sc.record(
            &format!("S4z alice's record unchanged on {}", net.name(who)),
            match (r, hist) {
                (Ok(Some(r)), Ok(hist)) => check(
                    r.summary.title == "S4 Alice original"
                        && r.meta.action_hash == rec.meta.action_hash
                        && hist.len() == 1,
                    format!("title={} versions={}", r.summary.title, hist.len()),
                ),
                (r, hist) => Err(format!("get={r:?} history={hist:?}")),
            },
        );
    }
    sc.finish();
}

#[derive(serde::Serialize, Debug)]
struct GetLinks {
    base: AnyLinkableHash,
    link_type: String,
}

fn serde_get_links(base: AnyLinkableHash, lt: &str) -> GetLinks {
    GetLinks {
        base,
        link_type: lt.into(),
    }
}

fn first_line(e: &str) -> String {
    extract_tm(e)
}

/// Pull out the `TM_ERR:...`/`TM_INVALID:...` code for the report (never print the
/// full conductor error).
fn extract_tm(e: &str) -> String {
    for tag in ["TM_INVALID:", "TM_ERR:"] {
        if let Some(i) = e.find(tag) {
            let rest = &e[i..];
            let end = rest.find(['"', '\\', ')']).unwrap_or(rest.len()).min(120);
            return rest[..end].to_string();
        }
    }
    "(no TM_ code)".into()
}
