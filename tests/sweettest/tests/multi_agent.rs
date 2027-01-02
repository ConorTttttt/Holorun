//! Multi-agent scenarios: Alice, Bob and Charlie on three separate SweetConductors that
//! discover each other via an in-process loopback kitsune2 bootstrap/relay and exchange
//! data over the network. One network, many scenarios; each scenario reports
//! `TM_SCENARIO PASS|FAIL <name>` and the test fails if any scenario failed.

use holochain::prelude::*;
use std::collections::HashSet;
use std::time::Duration;
use trailmesh_sweettest::api::*;
use trailmesh_sweettest::*;

const A: usize = 0;
const B: usize = 1;
const C: usize = 2;
const T: u64 = 90; // seconds for eventual visibility

type R<T> = Result<T, String>;

async fn get_activity(net: &Net, who: usize, h: &ActionHash) -> R<Option<ActivityRecord>> {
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

async fn recent(net: &Net, who: usize) -> R<Vec<ActivityRecord>> {
    let page: ActivityPage = net
        .call(
            who,
            "activities",
            "list_recent_public_activities",
            DiscoveryInput {
                before: None,
                max_days: 3,
                limit: 100,
                activity_type: None,
                strategy: api::GetStrategy::Network,
            },
        )
        .await?;
    Ok(page.items)
}

async fn by_author(net: &Net, who: usize, author: AgentPubKey) -> R<Vec<ActivityRecord>> {
    net.call(
        who,
        "activities",
        "list_activities_by_author",
        ListByAuthorInput {
            author,
            activity_type: None,
            before: None,
            limit: 100,
            strategy: api::GetStrategy::Network,
        },
    )
    .await
}

async fn feed(net: &Net, who: usize) -> R<Vec<ActivityRecord>> {
    net.call(
        who,
        "social",
        "get_following_feed",
        FeedInput {
            before: None,
            limit: 100,
        },
    )
    .await
}

fn ids(v: &[ActivityRecord]) -> HashSet<ActionHash> {
    v.iter()
        .map(|r| r.meta.original_action_hash.clone())
        .collect()
}

async fn create(net: &Net, who: usize, title: &str, vis: ActivityVisibility) -> R<ActivityRecord> {
    net.call(
        who,
        "activities",
        "create_activity",
        create_input(summary(title), vis),
    )
    .await
}

// ------------------------------------------------------------------ S1 ----
async fn s1_identity(net: &Net) -> R<()> {
    let keys: HashSet<AgentPubKey> = (0..3).map(|i| net.agent(i)).collect();
    check(keys.len() == 3, "agent keys are not distinct")?;
    for cell in &net.cells {
        check(
            cell.dna_hash() == &net.dna_hash,
            "cells run different DNA hashes",
        )?;
    }
    for i in 0..3 {
        let p: ProfileRecord = net
            .call(i, "profiles", "upsert_profile", profile(net.name(i)))
            .await?;
        check(p.meta.author == net.agent(i), "profile author != caller")?;
        check(
            p.preferences.is_some(),
            "own profile must include private preferences",
        )?;
    }
    // Bob reads Alice's profile from his own conductor; no preferences for others.
    let alice = net.agent(A);
    let p: ProfileRecord = eventually!(
        "bob sees alice's profile",
        T,
        async {
            net.call::<_, Option<ProfileRecord>>(
                B,
                "profiles",
                "get_profile",
                GetProfileInput {
                    agent: alice.clone(),
                    strategy: api::GetStrategy::Network,
                },
            )
            .await
        }
        .await
    )?;
    check(p.profile.display_name == "alice", "wrong display name")?;
    check(p.meta.author == alice, "profile author")?;
    check(
        p.preferences.is_none(),
        "PRIVACY: Bob received Alice's private ProfilePreferences",
    )?;
    println!(
        "S1 evidence: dna={} alice={} bob={} charlie={}",
        net.dna_hash,
        net.agent(A),
        net.agent(B),
        net.agent(C)
    );
    Ok(())
}

// ------------------------------------------------------------------ S2 ----
async fn s2_public_visible(net: &Net) -> R<ActivityRecord> {
    let rec = create(net, A, "S2 Alice morning ride", ActivityVisibility::Public).await?;
    check(
        rec.sharing_status == SharingStatus::Published,
        "not published",
    )?;
    check(rec.visibility == ActivityVisibility::Public, "visibility")?;
    check(rec.meta.author == net.agent(A), "author")?;
    check(
        rec.meta.original_action_hash == rec.meta.action_hash,
        "fresh record: action_hash must equal original",
    )?;
    let h = rec.meta.original_action_hash.clone();
    for who in [B, C] {
        let got = eventually!(
            format!("{} get_activity", net.name(who)),
            T,
            async { get_activity(net, who, &h).await }.await
        )?;
        check(got.summary == rec.summary, "summary differs on peer")?;
        check(got.meta.author == net.agent(A), "author differs on peer")?;
        eventually!(
            format!("{} discovery feed", net.name(who)),
            T,
            async {
                recent(net, who)
                    .await
                    .map(|v| ids(&v).contains(&h).then_some(()))
            }
            .await
        )?;
        eventually!(
            format!("{} by-author list", net.name(who)),
            T,
            async {
                by_author(net, who, net.agent(A))
                    .await
                    .map(|v| ids(&v).contains(&h).then_some(()))
            }
            .await
        )?;
    }
    Ok(rec)
}

// ------------------------------------------------------------------ S3 ----
async fn s3_update(net: &Net, rec: &ActivityRecord) -> R<ActivityRecord> {
    let mut s = rec.summary.clone();
    s.title = "S2 Alice morning ride (edited)".into();
    let out: UpdateActivityOutput = net
        .call(
            A,
            "activities",
            "update_activity",
            UpdateActivityInput {
                original_action_hash: rec.meta.original_action_hash.clone(),
                previous_action_hash: rec.meta.action_hash.clone(),
                summary: s.clone(),
                visibility: ActivityVisibility::Public,
                club_hash: None,
                confirm_public: true,
            },
        )
        .await?;
    let new = out.record.clone();
    check(
        out.replaced_original_action_hash.is_none(),
        "same class must not replace",
    )?;
    check(
        new.meta.original_action_hash == rec.meta.original_action_hash,
        "identity changed on update",
    )?;
    check(
        new.meta.action_hash != rec.meta.action_hash,
        "action hash unchanged",
    )?;
    check(new.meta.updated_at.is_some(), "updated_at missing")?;
    // Stale update must be refused.
    let mut s2 = s.clone();
    s2.title = "stale".into();
    expect_err(
        "stale update",
        net.call::<_, UpdateActivityOutput>(
            A,
            "activities",
            "update_activity",
            UpdateActivityInput {
                original_action_hash: rec.meta.original_action_hash.clone(),
                previous_action_hash: rec.meta.action_hash.clone(),
                summary: s2,
                visibility: ActivityVisibility::Public,
                club_hash: None,
                confirm_public: true,
            },
        )
        .await,
        &["STALE_UPDATE"],
    )?;
    let h = rec.meta.original_action_hash.clone();
    for who in [B, C] {
        eventually!(
            format!("{} sees edited title + new action hash", net.name(who)),
            T,
            async {
                get_activity(net, who, &h).await.map(|o| {
                    o.filter(|r| {
                        r.summary.title == s.title && r.meta.action_hash == new.meta.action_hash
                    })
                })
            }
            .await
        )?;
        let hist: Vec<ActivityRecord> = eventually!(
            format!("{} history", net.name(who)),
            T,
            async {
                net.call::<_, Vec<ActivityRecord>>(
                    who,
                    "activities",
                    "get_activity_history",
                    h.clone(),
                )
                .await
                .map(|v| (v.len() == 2).then_some(v))
            }
            .await
        )?;
        check(
            hist[0].summary.title == rec.summary.title && hist[1].summary.title == s.title,
            "history not ordered oldest-first",
        )?;
        check(
            hist.iter().all(|r| r.meta.original_action_hash == h),
            "history entries carry a different original hash",
        )?;
    }
    Ok(new)
}

// ------------------------------------------------------------------ S5 ----
async fn s5_kudos(net: &Net, activity: &ActionHash) -> R<()> {
    let k1: Vec<KudosInfo> = net.call(B, "social", "add_kudos", activity.clone()).await?;
    let k2: Vec<KudosInfo> = net.call(B, "social", "add_kudos", activity.clone()).await?;
    check(
        k2.iter().filter(|k| k.giver == net.agent(B)).count() == 1,
        format!(
            "double kudos inflated Bob's count: {} then {}",
            k1.len(),
            k2.len()
        ),
    )?;
    if net.with_probe {
        // Forge a duplicate kudos link (bypassing the coordinator's idempotency): the
        // read path must still count Bob once.
        let _ = net
            .call::<_, ActionHash>(
                B,
                "tm_qa_probe",
                "raw_create_link",
                serde_json_like_link(activity, &net.agent(B), "ActivityToKudos"),
            )
            .await;
    }
    let _: Vec<KudosInfo> = net.call(C, "social", "add_kudos", activity.clone()).await?;
    let want: HashSet<AgentPubKey> = [net.agent(B), net.agent(C)].into_iter().collect();
    for who in [A, B, C] {
        eventually!(
            format!("{} sees kudos from bob+charlie, deduped", net.name(who)),
            T,
            async {
                net.call::<_, Vec<KudosInfo>>(who, "social", "get_kudos", activity.clone())
                    .await
                    .map(|v| {
                        let givers: HashSet<_> = v.iter().map(|k| k.giver.clone()).collect();
                        (givers == want && v.len() == 2).then_some(())
                    })
            }
            .await
        )?;
    }
    let sums: Vec<SocialSummary> = net
        .call(A, "social", "get_social_summaries", vec![activity.clone()])
        .await?;
    check(
        sums.len() == 1 && sums[0].kudos.len() == 2,
        format!("social summary kudos: {sums:?}"),
    )?;
    // Bob removes his kudos.
    let _: Vec<KudosInfo> = net
        .call(B, "social", "remove_kudos", activity.clone())
        .await?;
    for who in [A, C] {
        eventually!(
            format!("{} sees only charlie's kudos", net.name(who)),
            T,
            async {
                net.call::<_, Vec<KudosInfo>>(who, "social", "get_kudos", activity.clone())
                    .await
                    .map(|v| (v.len() == 1 && v[0].giver == net.agent(C)).then_some(()))
            }
            .await
        )?;
    }
    Ok(())
}

fn serde_json_like_link(base: &ActionHash, target: &AgentPubKey, lt: &str) -> ProbeLink {
    ProbeLink {
        base: base.clone().into(),
        target: target.clone().into(),
        link_type: lt.into(),
        tag: vec![],
    }
}

#[derive(serde::Serialize, Debug)]
struct ProbeLink {
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    link_type: String,
    tag: Vec<u8>,
}

// ------------------------------------------------------------------ S6 ----
async fn s6_comments(net: &Net, activity: &ActionHash, private: &ActionHash) -> R<()> {
    let c: CommentRecord = net
        .call(
            C,
            "social",
            "add_comment",
            AddCommentInput {
                activity_hash: activity.clone(),
                body: "  Great ride, Alice!  ".into(),
            },
        )
        .await?;
    check(c.meta.author == net.agent(C), "comment author")?;
    for who in [A, B] {
        eventually!(
            format!("{} sees charlie's comment", net.name(who)),
            T,
            async {
                net.call::<_, Vec<CommentRecord>>(who, "social", "list_comments", activity.clone())
                    .await
                    .map(|v| {
                        v.iter()
                            .any(|x| {
                                x.meta.original_action_hash == c.meta.original_action_hash
                                    && x.meta.author == net.agent(C)
                                    && x.body.trim() == "Great ride, Alice!"
                            })
                            .then_some(())
                    })
            }
            .await
        )?;
    }
    // Negative: empty, oversized, private target, non-existent target.
    for (what, target, body) in [
        ("empty body", activity.clone(), "   ".to_string()),
        ("oversized body", activity.clone(), "x".repeat(2001)),
        (
            "comment on private activity",
            private.clone(),
            "hi".to_string(),
        ),
        (
            "comment on missing activity",
            missing_action_hash(),
            "hi".to_string(),
        ),
    ] {
        expect_err(
            what,
            net.call::<_, CommentRecord>(
                B,
                "social",
                "add_comment",
                AddCommentInput {
                    activity_hash: target,
                    body,
                },
            )
            .await,
            &["TM_ERR", "TM_INVALID"],
        )?;
    }
    // Bob cannot delete Charlie's comment (coordinator path).
    expect_err(
        "bob deletes charlie's comment",
        net.call::<_, ()>(
            B,
            "social",
            "delete_comment",
            c.meta.original_action_hash.clone(),
        )
        .await,
        &["NOT_AUTHOR", "TM_ERR", "TM_INVALID"],
    )?;
    // Charlie deletes it; others eventually stop seeing it.
    let _: () = net
        .call(
            C,
            "social",
            "delete_comment",
            c.meta.original_action_hash.clone(),
        )
        .await?;
    for who in [A, B] {
        eventually!(
            format!("{} no longer sees deleted comment", net.name(who)),
            T,
            async {
                net.call::<_, Vec<CommentRecord>>(who, "social", "list_comments", activity.clone())
                    .await
                    .map(|v| {
                        (!v.iter()
                            .any(|x| x.meta.original_action_hash == c.meta.original_action_hash))
                        .then_some(())
                    })
            }
            .await
        )?;
    }
    Ok(())
}

// ------------------------------------------------------------------ S7 ----
async fn s7_follow(net: &Net, alice_activity: &ActionHash) -> R<()> {
    let charlie_rec = create(net, C, "S7 Charlie run", ActivityVisibility::Public).await?;
    let bob_rec = create(net, B, "S7 Bob own ride", ActivityVisibility::Public).await?;
    expect_err(
        "self follow",
        net.call::<_, ()>(B, "social", "follow", net.agent(B)).await,
        &["SELF_FOLLOW"],
    )?;
    let _: () = net.call(B, "social", "follow", net.agent(A)).await?;
    let _: () = net.call(B, "social", "follow", net.agent(A)).await?; // idempotent
    let following: Vec<AgentPubKey> = net.call(B, "social", "get_following", net.agent(B)).await?;
    check(
        following == vec![net.agent(A)],
        format!("following = {following:?}"),
    )?;
    eventually!(
        "alice sees bob as follower",
        T,
        async {
            net.call::<_, Vec<AgentPubKey>>(A, "social", "get_followers", net.agent(A))
                .await
                .map(|v| (v == vec![net.agent(B)]).then_some(()))
        }
        .await
    )?;
    eventually!(
        "bob's feed has alice's activity and his own, not charlie's",
        T,
        async {
            feed(net, B).await.map(|v| {
                let s = ids(&v);
                (s.contains(alice_activity)
                    && s.contains(&bob_rec.meta.original_action_hash)
                    && !s.contains(&charlie_rec.meta.original_action_hash))
                .then_some(())
            })
        }
        .await
    )?;
    let _: () = net.call(B, "social", "unfollow", net.agent(A)).await?;
    let following: Vec<AgentPubKey> = net.call(B, "social", "get_following", net.agent(B)).await?;
    check(following.is_empty(), "following not empty after unfollow")?;
    eventually!(
        "bob's feed drops alice after unfollow",
        T,
        async {
            feed(net, B)
                .await
                .map(|v| (!ids(&v).contains(alice_activity)).then_some(()))
        }
        .await
    )?;
    eventually!(
        "alice's followers drop bob",
        T,
        async {
            net.call::<_, Vec<AgentPubKey>>(A, "social", "get_followers", net.agent(A))
                .await
                .map(|v| v.is_empty().then_some(()))
        }
        .await
    )?;
    // Re-follow for the S8 feed check.
    let _: () = net.call(B, "social", "follow", net.agent(A)).await?;
    Ok(())
}

// --------------------------------------------------------------- S8/S9 ----
const PRIVATE_MARKER: &str = "QA-PRIVATE-MARKER-7f3c9e";

async fn s8_private(net: &Net, private: &ActivityRecord) -> R<()> {
    check(
        private.sharing_status == SharingStatus::Private,
        "sharing_status != private",
    )?;
    let h = private.meta.original_action_hash.clone();
    let own = get_activity(net, A, &h).await?;
    check(own.is_some(), "Alice cannot read her own private activity")?;
    let mine: Vec<ActivityRecord> = net
        .call(
            A,
            "activities",
            "list_my_activities",
            ListMyActivitiesInput {
                activity_type: None,
            },
        )
        .await?;
    check(
        ids(&mine).contains(&h),
        "private activity missing from list_my_activities",
    )?;
    // Let gossip run so that anything that could leak has had time to.
    net.consistency(60)
        .await
        .map_err(|e| format!("consistency: {e}"))?;
    tokio::time::sleep(Duration::from_secs(3)).await;
    for who in [B, C] {
        let got = get_activity(net, who, &h).await;
        check(
            matches!(got, Ok(None)) || got.as_ref().is_err_and(|e| e.contains("TM_ERR")),
            format!("PRIVACY: {} get_activity(private) = {got:?}", net.name(who)),
        )?;
        for (list, v) in [
            ("recent", recent(net, who).await?),
            ("by_author", by_author(net, who, net.agent(A)).await?),
            ("feed", feed(net, who).await?),
        ] {
            check(
                !ids(&v).contains(&h)
                    && !v.iter().any(|r| r.summary.title.contains(PRIVATE_MARKER)),
                format!("PRIVACY: private activity in {}'s {list}", net.name(who)),
            )?;
        }
        if net.with_probe {
            let bytes: Option<Vec<u8>> = net
                .call(who, "tm_qa_probe", "raw_get_entry_bytes", h.clone())
                .await?;
            check(
                bytes.is_none(),
                format!("PRIVACY: {} raw get returned entry content", net.name(who)),
            )?;
            let visible: bool = net
                .call(who, "tm_qa_probe", "raw_action_visible", h.clone())
                .await?;
            println!(
                "S8 evidence: {} raw get(action) -> record visible={visible}, entry content=None",
                net.name(who)
            );
        }
    }
    // Raw bytes on disk: Bob's and Charlie's conductor databases must not contain the
    // private marker. Alice's DB is the positive control for the scan.
    let alice_hits = scan_dir_for(net.conductors[A].db_path(), PRIVATE_MARKER.as_bytes());
    println!("S8 evidence: alice db files containing marker (positive control): {alice_hits:?}");
    for who in [B, C] {
        let hits = scan_dir_for(net.conductors[who].db_path(), PRIVATE_MARKER.as_bytes());
        println!(
            "S8 evidence: {} db files containing marker: {hits:?}",
            net.name(who)
        );
        check(
            hits.is_empty(),
            format!(
                "PRIVACY: private marker found in {}'s DB: {hits:?}",
                net.name(who)
            ),
        )?;
    }
    if alice_hits.is_empty() {
        println!("S8 note: marker not found in Alice's DB either (encrypted or compressed storage); disk scan inconclusive");
    }
    Ok(())
}

async fn s9_restricted(net: &Net) -> R<Vec<ActionHash>> {
    let mut out = vec![];
    for vis in [ActivityVisibility::Followers, ActivityVisibility::Club] {
        let mut input = create_input(summary(&format!("S9 {vis:?} only")), vis);
        input.confirm_public = false;
        let rec: ActivityRecord = net.call(A, "activities", "create_activity", input).await?;
        check(
            rec.sharing_status == SharingStatus::RestrictedUnavailable,
            format!("{vis:?} stored as {:?}", rec.sharing_status),
        )?;
        out.push(rec.meta.original_action_hash.clone());
    }
    net.consistency(60)
        .await
        .map_err(|e| format!("consistency: {e}"))?;
    for who in [B, C] {
        for h in &out {
            let got = get_activity(net, who, h).await;
            check(
                matches!(got, Ok(None)) || got.as_ref().is_err_and(|e| e.contains("TM_ERR")),
                format!(
                    "PRIVACY: {} reads restricted activity: {got:?}",
                    net.name(who)
                ),
            )?;
        }
        let all: HashSet<_> = [
            recent(net, who).await?,
            by_author(net, who, net.agent(A)).await?,
            feed(net, who).await?,
        ]
        .iter()
        .flat_map(|v| ids(v))
        .collect();
        check(
            out.iter().all(|h| !all.contains(h)),
            format!("PRIVACY: restricted activity listed for {}", net.name(who)),
        )?;
    }
    Ok(out)
}

// ----------------------------------------------------------------- S13 ----
async fn s13_delete(net: &Net) -> R<()> {
    let rec = create(net, A, "S13 to be deleted", ActivityVisibility::Public).await?;
    let h = rec.meta.original_action_hash.clone();
    for who in [B, C] {
        eventually!(
            format!("{} sees S13 activity", net.name(who)),
            T,
            async {
                recent(net, who)
                    .await
                    .map(|v| ids(&v).contains(&h).then_some(()))
            }
            .await
        )?;
    }
    expect_err(
        "bob deletes alice's activity (coordinator)",
        net.call::<_, ()>(B, "activities", "delete_activity", h.clone())
            .await,
        &["NOT_AUTHOR", "TM_ERR", "TM_INVALID"],
    )?;
    let _: () = net
        .call(A, "activities", "delete_activity", h.clone())
        .await?;
    check(
        get_activity(net, A, &h).await?.is_none(),
        "author still reads deleted activity",
    )?;
    for who in [A, B, C] {
        eventually!(
            format!("{} excludes deleted activity everywhere", net.name(who)),
            T,
            async {
                let r = recent(net, who).await?;
                let a = by_author(net, who, net.agent(A)).await?;
                let g = get_activity(net, who, &h).await?;
                Ok::<_, String>(
                    (!ids(&r).contains(&h) && !ids(&a).contains(&h) && g.is_none()).then_some(()),
                )
            }
            .await
        )?;
        if net.with_probe {
            eventually!(
                format!("{} sees index links withdrawn", net.name(who)),
                T,
                async {
                    let author_links: Vec<Link> = net
                        .call(
                            who,
                            "tm_qa_probe",
                            "raw_get_links",
                            ProbeGetLinks {
                                base: net.agent(A).into(),
                                link_type: "AgentToPublicActivities".into(),
                            },
                        )
                        .await?;
                    let day_links: Vec<Link> = net
                        .call(
                            who,
                            "tm_qa_probe",
                            "raw_day_bucket_links",
                            rec.summary.started_at,
                        )
                        .await?;
                    let target: AnyLinkableHash = h.clone().into();
                    Ok::<_, String>(
                        (!author_links.iter().any(|l| l.target == target)
                            && !day_links.iter().any(|l| l.target == target))
                        .then_some(()),
                    )
                }
                .await
            )?;
        }
    }
    Ok(())
}

#[derive(serde::Serialize, Debug)]
struct ProbeGetLinks {
    base: AnyLinkableHash,
    link_type: String,
}

// ------------------------------------------------------ visibility change ----
async fn s3b_class_change(net: &Net) -> R<()> {
    let rec = create(
        net,
        A,
        "S3b public then private",
        ActivityVisibility::Public,
    )
    .await?;
    let h = rec.meta.original_action_hash.clone();
    eventually!(
        "bob sees S3b",
        T,
        async { get_activity(net, B, &h).await }.await
    )?;
    let out: UpdateActivityOutput = net
        .call(
            A,
            "activities",
            "update_activity",
            UpdateActivityInput {
                original_action_hash: h.clone(),
                previous_action_hash: rec.meta.action_hash.clone(),
                summary: rec.summary.clone(),
                visibility: ActivityVisibility::Private,
                club_hash: None,
                confirm_public: false,
            },
        )
        .await?;
    check(
        out.replaced_original_action_hash.as_ref() == Some(&h),
        "replaced hash not reported",
    )?;
    check(
        out.record.sharing_status == SharingStatus::Private,
        "new record not private",
    )?;
    check(
        out.record.meta.original_action_hash != h,
        "class change must create a new identity",
    )?;
    eventually!(
        "bob no longer finds the downgraded public record",
        T,
        async {
            let g = get_activity(net, B, &h).await?;
            let r = recent(net, B).await?;
            Ok::<_, String>((g.is_none() && !ids(&r).contains(&h)).then_some(()))
        }
        .await
    )?;
    // Publishing without confirmation is refused.
    let mut input = create_input(summary("unconfirmed"), ActivityVisibility::Public);
    input.confirm_public = false;
    expect_err(
        "public without confirm",
        net.call::<_, ActivityRecord>(A, "activities", "create_activity", input)
            .await,
        &["CONFIRMATION_REQUIRED"],
    )?;
    Ok(())
}

// --------------------------------------------------------------- clubs ----
async fn clubs(net: &Net) -> R<ActionHash> {
    let club: ClubRecord = net
        .call(
            A,
            "clubs",
            "create_club",
            Club {
                name: "QA Riders".into(),
                description: "test club".into(),
                location: "Loopback".into(),
                sport: ActivityType::RoadCycling,
            },
        )
        .await?;
    check(
        club.is_member && club.member_count == 1,
        "creator auto-join",
    )?;
    let ch = club.meta.original_action_hash.clone();
    let _: ClubRecord = eventually!(
        "bob sees club",
        T,
        async {
            net.call::<_, Option<ClubRecord>>(B, "clubs", "get_club", ch.clone())
                .await
        }
        .await
    )?;
    let joined: ClubRecord = net.call(B, "clubs", "join_club", ch.clone()).await?;
    check(joined.is_member, "bob not member after join")?;
    eventually!(
        "charlie sees 2 members",
        T,
        async {
            net.call::<_, Vec<AgentPubKey>>(C, "clubs", "list_club_members", ch.clone())
                .await
                .map(|v| (v.len() == 2).then_some(()))
        }
        .await
    )?;
    eventually!(
        "club feed shows members' public activities only",
        T,
        async {
            net.call::<_, Vec<ActivityRecord>>(
                C,
                "clubs",
                "get_club_feed",
                ClubFeedInput {
                    club_hash: ch.clone(),
                    limit: 100,
                },
            )
            .await
            .map(|v| {
                (!v.is_empty()
                    && v.iter().all(|r| {
                        r.sharing_status == SharingStatus::Published
                            && (r.meta.author == net.agent(A) || r.meta.author == net.agent(B))
                    }))
                .then_some(())
            })
        }
        .await
    )?;
    expect_err(
        "bob updates alice's club",
        net.call::<_, ClubRecord>(
            B,
            "clubs",
            "update_club",
            UpdateClubInput {
                original_action_hash: ch.clone(),
                previous_action_hash: club.meta.action_hash.clone(),
                club: Club {
                    name: "hijacked".into(),
                    description: String::new(),
                    location: String::new(),
                    sport: ActivityType::Other,
                },
            },
        )
        .await,
        &["NOT_AUTHOR", "TM_ERR", "TM_INVALID"],
    )?;
    Ok(ch)
}

async fn club_members(net: &Net, who: usize, club: &ActionHash) -> R<HashSet<AgentPubKey>> {
    net.call::<_, Vec<AgentPubKey>>(who, "clubs", "list_club_members", club.clone())
        .await
        .map(|v| v.into_iter().collect())
}

async fn club_feed_authors(net: &Net, who: usize, club: &ActionHash) -> R<HashSet<AgentPubKey>> {
    net.call::<_, Vec<ActivityRecord>>(
        who,
        "clubs",
        "get_club_feed",
        ClubFeedInput {
            club_hash: club.clone(),
            limit: 100,
        },
    )
    .await
    .map(|v| v.into_iter().map(|r| r.meta.author).collect())
}

/// Bob leaves the club from `clubs`, and rejoins. Everyone else must see both changes.
async fn club_leave(net: &Net, club: &ActionHash) -> R<()> {
    let both: HashSet<AgentPubKey> = [net.agent(A), net.agent(B)].into_iter().collect();
    let only_alice: HashSet<AgentPubKey> = [net.agent(A)].into_iter().collect();
    create(net, B, "Club ride by Bob", ActivityVisibility::Public).await?;
    // Without this, "Bob's activities are gone" below could pass because they never arrived, and
    // Bob could leave before Alice's own membership has reached him.
    for who in [A, B, C] {
        eventually!(
            format!("{} sees both members in the club feed", net.name(who)),
            T,
            async {
                club_feed_authors(net, who, club)
                    .await
                    .map(|v| (v == both).then_some(()))
            }
            .await
        )?;
    }

    let left: ClubRecord = net.call(B, "clubs", "leave_club", club.clone()).await?;
    check(
        !left.is_member && left.member_count == 1,
        format!(
            "after leaving: is_member={} member_count={}",
            left.is_member, left.member_count
        ),
    )?;
    let again: ClubRecord = net.call(B, "clubs", "leave_club", club.clone()).await?;
    check(!again.is_member, "leaving twice must be harmless")?;
    let mine: Vec<ClubRecord> = net.call(B, "clubs", "list_my_clubs", ()).await?;
    check(
        !mine.iter().any(|c| &c.meta.original_action_hash == club),
        "club still in bob's own list",
    )?;
    for who in [A, C] {
        eventually!(
            format!("{} sees that bob left", net.name(who)),
            T,
            async {
                club_members(net, who, club)
                    .await
                    .map(|v| (v == only_alice).then_some(()))
            }
            .await
        )?;
        eventually!(
            format!(
                "{} no longer gets bob's activities in the club",
                net.name(who)
            ),
            T,
            async {
                club_feed_authors(net, who, club)
                    .await
                    .map(|v| (v == only_alice).then_some(()))
            }
            .await
        )?;
    }

    let rejoined: ClubRecord = net.call(B, "clubs", "join_club", club.clone()).await?;
    check(rejoined.is_member, "bob not a member after rejoining")?;
    for who in [A, C] {
        eventually!(
            format!("{} sees that bob rejoined", net.name(who)),
            T,
            async {
                club_members(net, who, club)
                    .await
                    .map(|v| (v == both).then_some(()))
            }
            .await
        )?;
    }
    Ok(())
}

#[tokio::test(flavor = "multi_thread")]
async fn three_agents_on_three_conductors() {
    let net = Net::start(3, true).await;
    let mut sc = Scenarios::default();
    sc.record(
        "network: peers discovered via loopback bootstrap",
        net.await_peers_visible(Duration::from_secs(60)).await,
    );
    net.full_arcs().await;

    sc.record("S1 identity", s1_identity(&net).await);
    let s2 = s2_public_visible(&net).await;
    let public = s2.as_ref().ok().cloned();
    sc.record("S2 public activity visible to bob+charlie", s2.map(|_| ()));
    let Some(public) = public else {
        sc.finish();
        return;
    };
    let h = public.meta.original_action_hash.clone();
    sc.record(
        "S3 update + history",
        s3_update(&net, &public).await.map(|_| ()),
    );
    sc.record(
        "S3b visibility class change replaces record",
        s3b_class_change(&net).await,
    );
    sc.record("S5 kudos add/remove/dedupe", s5_kudos(&net, &h).await);

    let mut private_input = create_input(
        summary(&format!("{PRIVATE_MARKER} secret ride")),
        ActivityVisibility::Private,
    );
    private_input.summary.description = format!("{PRIVATE_MARKER} description");
    let private: Result<ActivityRecord, String> = net
        .call(A, "activities", "create_activity", private_input)
        .await;
    let private_hash = private
        .as_ref()
        .map(|r| r.meta.original_action_hash.clone())
        .unwrap_or_else(|_| missing_action_hash());
    sc.record("S6 comments", s6_comments(&net, &h, &private_hash).await);
    sc.record("S7 follow/unfollow feed", s7_follow(&net, &h).await);
    sc.record(
        "S8 private activity never visible to others",
        match &private {
            Ok(p) => s8_private(&net, p).await,
            Err(e) => Err(format!("create private: {e}")),
        },
    );
    if let Ok(_p) = &private {
        // Kudos on a private target must be refused.
        sc.record(
            "S8b kudos on private activity refused",
            expect_err(
                "kudos on private",
                net.call::<_, Vec<KudosInfo>>(B, "social", "add_kudos", private_hash.clone())
                    .await,
                &["TM_ERR", "TM_INVALID"],
            )
            .map(|_| ()),
        );
    }
    sc.record(
        "S9 followers/club fail closed",
        s9_restricted(&net).await.map(|_| ()),
    );
    let club = clubs(&net).await;
    let club_hash = club.as_ref().ok().cloned();
    sc.record("clubs membership + feed", club.map(|_| ()));
    if let Some(club_hash) = club_hash {
        sc.record(
            "clubs leave + rejoin seen by others",
            club_leave(&net, &club_hash).await,
        );
    }
    sc.record(
        "S13 delete withdraws links on all peers",
        s13_delete(&net).await,
    );
    sc.finish();
}
