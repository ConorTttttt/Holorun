//! Negative validation on one real conductor.
//! Each invalid activity summary is sent (1) through the coordinator
//! (`activities.create_activity`, public and private) and (2) as a raw `create_entry`
//! through the test-only probe zome, which bypasses every coordinator check so that only
//! the production integrity zome can reject it.

use holochain::prelude::*;
use trailmesh_sweettest::api::*;
use trailmesh_sweettest::*;

#[derive(serde::Serialize, Debug)]
struct RawLink {
    base: AnyLinkableHash,
    target: AnyLinkableHash,
    link_type: String,
    tag: Vec<u8>,
}

fn bad_summaries() -> Vec<(&'static str, ActivitySummary)> {
    let ok = summary("valid");
    let mut v = vec![];
    let mut s = ok.clone();
    s.title = "t".repeat(integrity::MAX_TITLE_BYTES + 1);
    v.push(("oversized title", s));
    let mut s = ok.clone();
    s.description = "d".repeat(integrity::MAX_DESCRIPTION_BYTES + 1);
    v.push(("oversized description", s));
    let mut s = ok.clone();
    s.distance_metres = f64::NAN;
    v.push(("NaN distance", s));
    let mut s = ok.clone();
    s.distance_metres = -1.0;
    v.push(("negative distance", s));
    let mut s = ok.clone();
    s.moving_time_sec = f64::INFINITY;
    v.push(("infinite moving time", s));
    let mut s = ok.clone();
    s.avg_heart_rate_bpm = Some(1000.0);
    v.push(("heart rate out of range", s));
    let mut s = ok.clone();
    s.route = Some(integrity::PublicRoute {
        segments: vec![vec![[200.0, 51.5], [0.0, 51.5]]],
    });
    v.push(("longitude out of range", s));
    let mut s = ok.clone();
    s.route = Some(integrity::PublicRoute {
        segments: vec![vec![[0.0, -91.0], [0.0, 51.5]]],
    });
    v.push(("latitude out of range", s));
    let mut s = ok.clone();
    s.route = Some(integrity::PublicRoute {
        segments: vec![vec![[0.0, 0.0], [0.001, 0.001]]; integrity::MAX_ROUTE_SEGMENTS + 1],
    });
    v.push(("too many route segments", s));
    let mut s = ok.clone();
    s.route = Some(integrity::PublicRoute {
        segments: vec![(0..integrity::MAX_ROUTE_POINTS_TOTAL + 1)
            .map(|i| [0.0001 * i as f64, 0.0])
            .collect()],
    });
    v.push(("too many route points", s));
    let mut s = ok.clone();
    s.route = Some(integrity::PublicRoute {
        segments: vec![vec![[0.0, 0.0]]],
    });
    v.push(("route segment with one point", s));
    let mut s = ok.clone();
    s.hide_map = true; // but route still present
    v.push(("hide_map with route", s));
    let mut s = ok.clone();
    s.hide_map = true;
    s.route = None; // elevation profile still present
    v.push(("hide_map with elevation profile", s));
    let mut s = ok.clone();
    s.hide_biometrics = true; // HR/power/cadence still present
    v.push(("hide_biometrics with heart rate", s));
    let mut s = ok.clone();
    s.elevation_profile = vec![1.0; integrity::MAX_ELEVATION_SAMPLES + 1];
    v.push(("too many elevation samples", s));
    let mut s = ok.clone();
    s.source_device = Some("x".repeat(integrity::MAX_SOURCE_DEVICE_BYTES + 1));
    v.push(("oversized source device", s));
    v
}

#[tokio::test(flavor = "multi_thread")]
async fn negative_validation_single_conductor() {
    let net = Net::start(1, true).await;
    let mut sc = Scenarios::default();

    // Baseline: a valid summary passes both paths (otherwise the negatives prove nothing).
    let ok = summary("valid baseline");
    sc.record(
        "baseline valid public create (coordinator)",
        net.call::<_, ActivityRecord>(
            0,
            "activities",
            "create_activity",
            create_input(ok.clone(), ActivityVisibility::Public),
        )
        .await
        .map(|_| ()),
    );
    sc.record(
        "baseline valid public create (raw, integrity only)",
        net.call::<_, ActionHash>(
            0,
            "tm_qa_probe",
            "raw_create_public_activity",
            integrity::PublicActivity {
                summary: ok.clone(),
            },
        )
        .await
        .map(|_| ()),
    );

    for (name, s) in bad_summaries() {
        sc.record(
            &format!("V coordinator rejects public: {name}"),
            expect_err(
                name,
                net.call::<_, ActivityRecord>(
                    0,
                    "activities",
                    "create_activity",
                    create_input(s.clone(), ActivityVisibility::Public),
                )
                .await,
                &["TM_ERR:INVALID_INPUT", "TM_INVALID"],
            )
            .map(|_| ()),
        );
        sc.record(
            &format!("V coordinator rejects private: {name}"),
            expect_err(
                name,
                net.call::<_, ActivityRecord>(
                    0,
                    "activities",
                    "create_activity",
                    create_input(s.clone(), ActivityVisibility::Private),
                )
                .await,
                &["TM_ERR:INVALID_INPUT", "TM_INVALID"],
            )
            .map(|_| ()),
        );
        sc.record(
            &format!("V integrity rejects raw public: {name}"),
            expect_err(
                name,
                net.call::<_, ActionHash>(
                    0,
                    "tm_qa_probe",
                    "raw_create_public_activity",
                    integrity::PublicActivity { summary: s },
                )
                .await,
                &["TM_INVALID"],
            )
            .map(|_| ()),
        );
    }

    // Profiles.
    let mut p = profile("x");
    p.profile.display_name = "n".repeat(integrity::MAX_DISPLAY_NAME_BYTES + 1);
    sc.record(
        "V oversized display name",
        expect_err(
            "display name",
            net.call::<_, ProfileRecord>(0, "profiles", "upsert_profile", p)
                .await,
            &["TM_ERR", "TM_INVALID"],
        )
        .map(|_| ()),
    );
    let mut p = profile("x");
    p.profile.avatar_url = Some("javascript:alert(1)".into());
    sc.record(
        "V non-https avatar url",
        expect_err(
            "avatar",
            net.call::<_, ProfileRecord>(0, "profiles", "upsert_profile", p)
                .await,
            &["TM_ERR", "TM_INVALID"],
        )
        .map(|_| ()),
    );
    let mut p = profile("x");
    p.preferences.weekly_distance_goal_km = f64::NAN;
    sc.record(
        "V NaN weekly goal",
        expect_err(
            "goal",
            net.call::<_, ProfileRecord>(0, "profiles", "upsert_profile", p)
                .await,
            &["TM_ERR", "TM_INVALID"],
        )
        .map(|_| ()),
    );

    // Social, raw (integrity only).
    let me = net.agent(0);
    sc.record(
        "V raw self-follow link rejected",
        expect_err(
            "self follow",
            net.call::<_, ActionHash>(
                0,
                "tm_qa_probe",
                "raw_create_link",
                RawLink {
                    base: me.clone().into(),
                    target: me.clone().into(),
                    link_type: "FollowerToFollowing".into(),
                    tag: vec![],
                },
            )
            .await,
            &["TM_INVALID"],
        )
        .map(|_| ()),
    );
    sc.record(
        "V coordinator self-follow rejected",
        expect_err(
            "self follow",
            net.call::<_, ()>(0, "social", "follow", me.clone()).await,
            &["SELF_FOLLOW"],
        )
        .map(|_| ()),
    );
    sc.record(
        "V raw comment on non-existent activity rejected",
        expect_err(
            "comment missing",
            net.call::<_, ActionHash>(
                0,
                "tm_qa_probe",
                "raw_create_comment",
                integrity::Comment {
                    activity_hash: missing_action_hash(),
                    body: "hello".into(),
                },
            )
            .await,
            // A missing dependency may surface as an unresolved-dependency error
            // rather than TM_INVALID; both mean the commit was refused.
            &[
                "TM_INVALID",
                "DepMissingFromDht",
                "nresolved",
                "NotFound",
                "not found",
            ],
        )
        .map(|e| {
            println!(
                "evidence: {}",
                if e.contains("TM_INVALID") {
                    "TM_INVALID"
                } else {
                    "unresolved dependency"
                }
            )
        }),
    );
    let private: Result<ActivityRecord, String> = net
        .call(
            0,
            "activities",
            "create_activity",
            create_input(summary("private target"), ActivityVisibility::Private),
        )
        .await;
    if let Ok(private) = &private {
        sc.record(
            "V raw comment on private activity rejected",
            expect_err(
                "comment private",
                net.call::<_, ActionHash>(
                    0,
                    "tm_qa_probe",
                    "raw_create_comment",
                    integrity::Comment {
                        activity_hash: private.meta.original_action_hash.clone(),
                        body: "hello".into(),
                    },
                )
                .await,
                &["TM_INVALID"],
            )
            .map(|_| ()),
        );
        sc.record(
            "V raw kudos link on private activity rejected",
            expect_err(
                "kudos private",
                net.call::<_, ActionHash>(
                    0,
                    "tm_qa_probe",
                    "raw_create_link",
                    RawLink {
                        base: private.meta.original_action_hash.clone().into(),
                        target: me.clone().into(),
                        link_type: "ActivityToKudos".into(),
                        tag: vec![],
                    },
                )
                .await,
                &["TM_INVALID"],
            )
            .map(|_| ()),
        );
    } else {
        sc.record("V private target precondition", private.map(|_| ()));
    }
    sc.finish();
}
