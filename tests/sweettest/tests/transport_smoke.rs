//! Minimal 2-conductor transport smoke test: does a public record authored on one
//! SweetConductor reach another over the loopback rendezvous? Used to separate transport
//! problems from application bugs. Run with RUST_LOG=... for diagnostics.

use std::time::Duration;
use trailmesh_sweettest::api::*;
use trailmesh_sweettest::*;

#[tokio::test(flavor = "multi_thread")]
async fn two_conductors_exchange_a_public_record() {
    let net = Net::start(2, false).await;
    let mut sc = Scenarios::default();
    sc.record(
        "peers visible",
        net.await_peers_visible(Duration::from_secs(60)).await,
    );
    let rec: ActivityRecord = net
        .call(
            0,
            "activities",
            "create_activity",
            create_input(summary("smoke"), ActivityVisibility::Public),
        )
        .await
        .expect("create");
    sc.record(
        "await_consistency (60s)",
        net.consistency(60)
            .await
            .map_err(|e| e.chars().take(300).collect()),
    );
    let h = rec.meta.original_action_hash.clone();
    let got = eventually!(
        "peer 1 get_activity",
        60,
        async {
            net.call::<_, Option<ActivityRecord>>(
                1,
                "activities",
                "get_activity",
                GetActivityInput {
                    original_action_hash: h.clone(),
                    strategy: api::GetStrategy::Network,
                },
            )
            .await
        }
        .await
    );
    sc.record("peer 1 reads record", got.map(|_| ()));
    sc.finish();
}
