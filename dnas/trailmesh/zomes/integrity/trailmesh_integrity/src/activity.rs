//! Activity entries and their validation.
//!
//! OWNER: Agent 2 (activity engine) owns the validation function BODIES in this
//! file. The struct definitions are the shared contract (lead architect):
//! changing a field changes the DNA hash and the frontend mapping.

use crate::types::*;
use crate::UnitEntryTypes;
use hdi::prelude::*;

/// Public route preview: disconnected polyline segments of `[lng, lat]` pairs.
/// Segments are split wherever a privacy zone (or gap) removed points so a
/// masked section is never bridged by a straight connecting line.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PublicRoute {
    pub segments: Vec<Vec<[f64; 2]>>,
}

/// Shareable activity summary. Never contains raw GPS samples, per-sample
/// biometrics, original files or privacy-zone coordinates. Author and
/// timestamps come from the signed action, never from this struct.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ActivitySummary {
    pub title: String,
    pub description: String,
    pub activity_type: ActivityType,
    /// When the activity started (user data, not action time).
    pub started_at: Timestamp,
    pub distance_metres: f64,
    pub moving_time_sec: f64,
    pub elapsed_time_sec: f64,
    pub elevation_gain_metres: f64,
    pub avg_speed_mps: f64,
    pub max_speed_mps: f64,
    /// Must be `None` when `hide_biometrics` is true.
    pub avg_heart_rate_bpm: Option<f64>,
    pub avg_power_watts: Option<f64>,
    pub avg_cadence_rpm: Option<f64>,
    /// Must be `None` when `hide_map` is true.
    pub route: Option<PublicRoute>,
    /// Must be empty when `hide_map` is true.
    pub elevation_profile: Vec<f64>,
    pub source_device: Option<String>,
    pub edited_totals: bool,
    pub hide_biometrics: bool,
    pub hide_map: bool,
}

/// Explicitly approved, sanitised summary published to the public DHT.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PublicActivity {
    pub summary: ActivitySummary,
}

/// Owner-only summary kept as a PRIVATE source-chain entry (content is not
/// published; the action metadata is). Used for `private`, and for
/// `followers`/`club` which fail closed in this release.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PrivateActivity {
    pub summary: ActivitySummary,
    pub visibility: RestrictedVisibility,
    /// Club the owner intended to share with (only meaningful for `Club`).
    pub club_hash: Option<ActionHash>,
}

/// Field-level validation shared by integrity (public) and coordinator (private).
///
/// Pure function (no host calls), so it is deterministic and unit-testable natively.
/// Error messages name the offending field but never echo its value.
pub fn validate_activity_summary(
    summary: &ActivitySummary,
) -> ExternResult<ValidateCallbackResult> {
    match check_summary(summary) {
        Ok(()) => Ok(ValidateCallbackResult::Valid),
        Err((code, msg)) => invalid(code, msg),
    }
}

pub fn validate_create_public_activity(
    _action: &TypedAction<CreateData>,
    entry: &PublicActivity,
) -> ExternResult<ValidateCallbackResult> {
    validate_public_entry(entry)
}

pub fn validate_update_public_activity(
    action: &TypedAction<UpdateData>,
    entry: &PublicActivity,
) -> ExternResult<ValidateCallbackResult> {
    let shape = validate_update_shape(action, UnitEntryTypes::PublicActivity)?;
    if !matches!(shape, ValidateCallbackResult::Valid) {
        return Ok(shape);
    }
    validate_public_entry(entry)
}

/// Private entry ops reach validators WITHOUT content: only authorship and
/// action shape can be checked here.
pub fn validate_update_private_activity(
    action: &TypedAction<UpdateData>,
) -> ExternResult<ValidateCallbackResult> {
    validate_update_shape(action, UnitEntryTypes::PrivateActivity)
}

/// `original` is the action being deleted (already fetched by the dispatcher).
pub fn validate_delete_activity(
    action: &TypedAction<DeleteData>,
    original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    if !matches!(original.data, ActionData::Create(_)) {
        return invalid(
            "DELETE_TARGET_NOT_CREATE",
            "an activity delete must reference the original create action",
        );
    }
    if original.author() != action.author() {
        return invalid("NOT_AUTHOR", "only the activity author may delete it");
    }
    Ok(ValidateCallbackResult::Valid)
}

/// base = author AgentPubKey, target = PublicActivity create, tag = ActivityIndexTag.
pub fn validate_create_agent_to_public_activities(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if action.data.base_address != AnyLinkableHash::from(action.author().clone()) {
        return invalid(
            "LINK_BASE_NOT_AUTHOR",
            "activity index base must be the link author",
        );
    }
    if ActivityIndexTag::decode(&action.data.tag).is_none() {
        return invalid(
            "MALFORMED_ACTIVITY_TAG",
            "link tag is not a valid activity index tag",
        );
    }
    validate_activity_link_target(action)
}

/// base = activity_day_bucket_hash(started_at), target = PublicActivity create,
/// tag = ActivityIndexTag matching the entry.
///
/// Deterministic rule actually enforced: the base must be the day bucket of the
/// tag's `started_at`, and the target must be a PublicActivity *Create* authored
/// by the link author. The tag is not compared with the Create's entry content:
/// after an update that changes `started_at`/`activity_type` the author re-indexes
/// the same identity (the original Create), whose entry still holds the old
/// values. Readers verify tags against the resolved latest version instead.
pub fn validate_create_activity_day_bucket(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let Some(tag) = ActivityIndexTag::decode(&action.data.tag) else {
        return invalid(
            "MALFORMED_ACTIVITY_TAG",
            "link tag is not a valid activity index tag",
        );
    };
    let expected = activity_day_bucket_hash(tag.started_at)?;
    if action.data.base_address != AnyLinkableHash::from(expected) {
        return invalid(
            "WRONG_DAY_BUCKET",
            "day bucket base does not match the tag's start day",
        );
    }
    validate_activity_link_target(action)
}

/// Shared rule for deleting any activity index link: only its creator.
pub fn validate_delete_activity_link(
    original: &TypedAction<CreateLinkData>,
    action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if original.author() != action.author() {
        return invalid(
            "NOT_AUTHOR",
            "only the link creator may delete an activity index link",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

// ------------------------------------------------------------ helpers ---

type Violation = (&'static str, &'static str);

/// Summary rules + serialised-size cap for a public entry.
fn validate_public_entry(entry: &PublicActivity) -> ExternResult<ValidateCallbackResult> {
    if let Err((code, msg)) = check_summary(&entry.summary) {
        return invalid(code, msg);
    }
    let bytes = SerializedBytes::try_from(entry).map_err(|e| wasm_error!(e))?;
    if bytes.bytes().len() > MAX_ACTIVITY_ENTRY_BYTES {
        return invalid(
            "ENTRY_TOO_LARGE",
            "serialised activity exceeds the size limit",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Update rules shared by public and private activities (action metadata only, so
/// it never needs private entry content): the original must be a *Create* of the
/// same entry type and the updater must be its author.
fn validate_update_shape(
    action: &TypedAction<UpdateData>,
    unit: UnitEntryTypes,
) -> ExternResult<ValidateCallbackResult> {
    let original = must_get_action(action.data.original_action_address.clone())?;
    let original = original.action();
    if !matches!(original.data, ActionData::Create(_)) {
        return invalid(
            "UPDATE_TARGET_NOT_CREATE",
            "updates must reference the original create action",
        );
    }
    if crate::app_entry_unit(original)? != Some(unit) {
        return invalid(
            "UPDATE_TYPE_MISMATCH",
            "update changes the activity entry type",
        );
    }
    if original.author() != action.author() {
        return invalid("NOT_AUTHOR", "only the activity author may update it");
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Target of an activity index link: a PublicActivity Create authored by the
/// link author. Uses public action metadata only.
fn validate_activity_link_target(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let Some(target) = action.data.target_address.clone().into_action_hash() else {
        return invalid(
            "LINK_TARGET_NOT_ACTION",
            "activity index target must be an action hash",
        );
    };
    let target = must_get_action(target)?;
    let target = target.action();
    if !matches!(target.data, ActionData::Create(_))
        || crate::app_entry_unit(target)? != Some(UnitEntryTypes::PublicActivity)
    {
        return invalid(
            "LINK_TARGET_NOT_PUBLIC_ACTIVITY",
            "activity index target must be a public activity create",
        );
    }
    if target.author() != action.author() {
        return invalid("NOT_AUTHOR", "only the activity author may index it");
    }
    Ok(ValidateCallbackResult::Valid)
}

fn check(ok: bool, violation: Violation) -> Result<(), Violation> {
    if ok {
        Ok(())
    } else {
        Err(violation)
    }
}

fn check_opt(value: Option<f64>, max: f64, violation: Violation) -> Result<(), Violation> {
    match value {
        Some(v) => check(finite_in_range(v, max), violation),
        None => Ok(()),
    }
}

/// All field rules. Returns the first violation found.
fn check_summary(s: &ActivitySummary) -> Result<(), Violation> {
    // Strings (UTF-8 byte lengths).
    check(
        !s.title.trim().is_empty(),
        ("TITLE_EMPTY", "title must not be empty"),
    )?;
    check(
        s.title.len() <= MAX_TITLE_BYTES,
        ("TITLE_TOO_LONG", "title exceeds the size limit"),
    )?;
    check(
        s.description.len() <= MAX_DESCRIPTION_BYTES,
        ("DESCRIPTION_TOO_LONG", "description exceeds the size limit"),
    )?;
    if let Some(device) = &s.source_device {
        check(
            device.len() <= MAX_SOURCE_DEVICE_BYTES,
            (
                "SOURCE_DEVICE_TOO_LONG",
                "source device exceeds the size limit",
            ),
        )?;
    }

    // Totals: finite, non-negative, bounded. moving <= elapsed is deliberately not
    // required (imports and manual edits can be inconsistent).
    check(
        finite_in_range(s.distance_metres, MAX_DISTANCE_METRES),
        ("INVALID_DISTANCE", "distance is out of range"),
    )?;
    check(
        finite_in_range(s.moving_time_sec, MAX_DURATION_SEC),
        ("INVALID_MOVING_TIME", "moving time is out of range"),
    )?;
    check(
        finite_in_range(s.elapsed_time_sec, MAX_DURATION_SEC),
        ("INVALID_ELAPSED_TIME", "elapsed time is out of range"),
    )?;
    check(
        finite_in_range(s.elevation_gain_metres, MAX_ELEVATION_METRES),
        ("INVALID_ELEVATION_GAIN", "elevation gain is out of range"),
    )?;
    check(
        finite_in_range(s.avg_speed_mps, MAX_SPEED_MPS),
        ("INVALID_AVG_SPEED", "average speed is out of range"),
    )?;
    check(
        finite_in_range(s.max_speed_mps, MAX_SPEED_MPS),
        ("INVALID_MAX_SPEED", "maximum speed is out of range"),
    )?;

    // Biometrics.
    check_opt(
        s.avg_heart_rate_bpm,
        MAX_HEART_RATE_BPM,
        ("INVALID_HEART_RATE", "average heart rate is out of range"),
    )?;
    check_opt(
        s.avg_power_watts,
        MAX_POWER_WATTS,
        ("INVALID_POWER", "average power is out of range"),
    )?;
    check_opt(
        s.avg_cadence_rpm,
        MAX_CADENCE_RPM,
        ("INVALID_CADENCE", "average cadence is out of range"),
    )?;
    if s.hide_biometrics {
        check(
            s.avg_heart_rate_bpm.is_none()
                && s.avg_power_watts.is_none()
                && s.avg_cadence_rpm.is_none(),
            (
                "BIOMETRICS_NOT_HIDDEN",
                "hide_biometrics requires heart rate, power and cadence to be absent",
            ),
        )?;
    }

    // Route preview.
    if let Some(route) = &s.route {
        check(
            route.segments.len() <= MAX_ROUTE_SEGMENTS,
            ("TOO_MANY_ROUTE_SEGMENTS", "route has too many segments"),
        )?;
        let mut total = 0usize;
        for segment in &route.segments {
            check(
                segment.len() >= MIN_POINTS_PER_SEGMENT,
                (
                    "ROUTE_SEGMENT_TOO_SHORT",
                    "route segment has too few points",
                ),
            )?;
            total = total.saturating_add(segment.len());
            check(
                total <= MAX_ROUTE_POINTS_TOTAL,
                ("TOO_MANY_ROUTE_POINTS", "route has too many points"),
            )?;
            check(
                segment.iter().all(valid_lng_lat),
                (
                    "INVALID_ROUTE_POINT",
                    "route contains an invalid coordinate",
                ),
            )?;
        }
    }

    // Elevation profile.
    check(
        s.elevation_profile.len() <= MAX_ELEVATION_SAMPLES,
        (
            "TOO_MANY_ELEVATION_SAMPLES",
            "elevation profile has too many samples",
        ),
    )?;
    check(
        s.elevation_profile
            .iter()
            .all(|e| e.is_finite() && e.abs() <= MAX_ELEVATION_METRES),
        (
            "INVALID_ELEVATION_SAMPLE",
            "elevation profile contains an out-of-range sample",
        ),
    )?;
    if s.hide_map {
        check(
            s.route.is_none() && s.elevation_profile.is_empty(),
            (
                "MAP_NOT_HIDDEN",
                "hide_map requires no route and an empty elevation profile",
            ),
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> ActivitySummary {
        ActivitySummary {
            title: "Morning run".into(),
            description: String::new(),
            activity_type: ActivityType::Running,
            started_at: Timestamp::from_micros(1_700_000_000_000_000),
            distance_metres: 10_000.0,
            moving_time_sec: 3_000.0,
            elapsed_time_sec: 3_100.0,
            elevation_gain_metres: 120.0,
            avg_speed_mps: 3.3,
            max_speed_mps: 5.0,
            avg_heart_rate_bpm: Some(150.0),
            avg_power_watts: None,
            avg_cadence_rpm: Some(170.0),
            route: Some(PublicRoute {
                segments: vec![vec![[13.4, 52.5], [13.41, 52.51]]],
            }),
            elevation_profile: vec![34.0, 40.0, -5.0],
            source_device: Some("Manual Entry".into()),
            edited_totals: false,
            hide_biometrics: false,
            hide_map: false,
        }
    }

    fn code(s: &ActivitySummary) -> Option<&'static str> {
        check_summary(s).err().map(|(c, _)| c)
    }

    #[test]
    fn valid_summary_passes() {
        assert_eq!(code(&base()), None);
        assert!(matches!(
            validate_activity_summary(&base()),
            Ok(ValidateCallbackResult::Valid)
        ));
    }

    #[test]
    fn invalid_result_has_prefix_and_no_values() {
        let mut s = base();
        s.distance_metres = 1.0e12;
        match validate_activity_summary(&s) {
            Ok(ValidateCallbackResult::Invalid(msg)) => {
                assert!(msg.starts_with("TM_INVALID:INVALID_DISTANCE: "));
                assert!(!msg.contains("1000000000000"));
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn title_rules() {
        let mut s = base();
        s.title = "   ".into();
        assert_eq!(code(&s), Some("TITLE_EMPTY"));
        s.title = "x".repeat(MAX_TITLE_BYTES);
        assert_eq!(code(&s), None);
        s.title = "x".repeat(MAX_TITLE_BYTES + 1);
        assert_eq!(code(&s), Some("TITLE_TOO_LONG"));
        // Multi-byte characters count as bytes.
        s.title = "é".repeat(MAX_TITLE_BYTES / 2 + 1);
        assert_eq!(code(&s), Some("TITLE_TOO_LONG"));
    }

    #[test]
    fn string_limits() {
        let mut s = base();
        s.description = "d".repeat(MAX_DESCRIPTION_BYTES + 1);
        assert_eq!(code(&s), Some("DESCRIPTION_TOO_LONG"));
        let mut s = base();
        s.source_device = Some("d".repeat(MAX_SOURCE_DEVICE_BYTES + 1));
        assert_eq!(code(&s), Some("SOURCE_DEVICE_TOO_LONG"));
    }

    #[test]
    fn numeric_edge_cases() {
        type Setter = fn(&mut ActivitySummary, f64);
        let fields: [(Setter, f64, &str); 6] = [
            (
                |s, v| s.distance_metres = v,
                MAX_DISTANCE_METRES,
                "INVALID_DISTANCE",
            ),
            (
                |s, v| s.moving_time_sec = v,
                MAX_DURATION_SEC,
                "INVALID_MOVING_TIME",
            ),
            (
                |s, v| s.elapsed_time_sec = v,
                MAX_DURATION_SEC,
                "INVALID_ELAPSED_TIME",
            ),
            (
                |s, v| s.elevation_gain_metres = v,
                MAX_ELEVATION_METRES,
                "INVALID_ELEVATION_GAIN",
            ),
            (
                |s, v| s.avg_speed_mps = v,
                MAX_SPEED_MPS,
                "INVALID_AVG_SPEED",
            ),
            (
                |s, v| s.max_speed_mps = v,
                MAX_SPEED_MPS,
                "INVALID_MAX_SPEED",
            ),
        ];
        for (set, max, expected) in fields {
            for bad in [
                f64::NAN,
                f64::INFINITY,
                f64::NEG_INFINITY,
                -0.001,
                max * 1.0001,
            ] {
                let mut s = base();
                set(&mut s, bad);
                assert_eq!(code(&s), Some(expected), "value {bad} for {expected}");
            }
            for good in [0.0, max] {
                let mut s = base();
                set(&mut s, good);
                assert_eq!(code(&s), None, "value {good} for {expected}");
            }
        }
    }

    #[test]
    fn moving_time_may_exceed_elapsed() {
        let mut s = base();
        s.moving_time_sec = 5_000.0;
        s.elapsed_time_sec = 10.0;
        assert_eq!(code(&s), None);
    }

    #[test]
    fn optional_biometrics() {
        type Setter = fn(&mut ActivitySummary, Option<f64>);
        let fields: [(Setter, f64, &str); 3] = [
            (
                |s, v| s.avg_heart_rate_bpm = v,
                MAX_HEART_RATE_BPM,
                "INVALID_HEART_RATE",
            ),
            (
                |s, v| s.avg_power_watts = v,
                MAX_POWER_WATTS,
                "INVALID_POWER",
            ),
            (
                |s, v| s.avg_cadence_rpm = v,
                MAX_CADENCE_RPM,
                "INVALID_CADENCE",
            ),
        ];
        for (set, max, expected) in fields {
            for bad in [f64::NAN, f64::INFINITY, -1.0, max + 1.0] {
                let mut s = base();
                set(&mut s, Some(bad));
                assert_eq!(code(&s), Some(expected));
            }
            let mut s = base();
            set(&mut s, None);
            assert_eq!(code(&s), None);
            set(&mut s, Some(max));
            assert_eq!(code(&s), None);
        }
    }

    #[test]
    fn hide_biometrics_consistency() {
        let mut s = base();
        s.hide_biometrics = true;
        assert_eq!(code(&s), Some("BIOMETRICS_NOT_HIDDEN"));
        s.avg_heart_rate_bpm = None;
        s.avg_cadence_rpm = None;
        assert_eq!(code(&s), None);
        s.avg_power_watts = Some(200.0);
        assert_eq!(code(&s), Some("BIOMETRICS_NOT_HIDDEN"));
    }

    #[test]
    fn hide_map_consistency() {
        let mut s = base();
        s.hide_map = true;
        assert_eq!(code(&s), Some("MAP_NOT_HIDDEN"));
        s.route = None;
        assert_eq!(code(&s), Some("MAP_NOT_HIDDEN"));
        s.elevation_profile.clear();
        assert_eq!(code(&s), None);
        s.route = Some(PublicRoute { segments: vec![] });
        assert_eq!(code(&s), Some("MAP_NOT_HIDDEN"));
    }

    #[test]
    fn route_limits() {
        let seg =
            |n: usize| -> Vec<[f64; 2]> { (0..n).map(|i| [i as f64 * 0.001, 45.0]).collect() };

        let mut s = base();
        s.route = Some(PublicRoute {
            segments: vec![seg(2); MAX_ROUTE_SEGMENTS],
        });
        assert_eq!(code(&s), None);
        s.route = Some(PublicRoute {
            segments: vec![seg(2); MAX_ROUTE_SEGMENTS + 1],
        });
        assert_eq!(code(&s), Some("TOO_MANY_ROUTE_SEGMENTS"));

        s.route = Some(PublicRoute {
            segments: vec![seg(MIN_POINTS_PER_SEGMENT - 1)],
        });
        assert_eq!(code(&s), Some("ROUTE_SEGMENT_TOO_SHORT"));

        s.route = Some(PublicRoute {
            segments: vec![seg(MAX_ROUTE_POINTS_TOTAL)],
        });
        assert_eq!(code(&s), None);
        s.route = Some(PublicRoute {
            segments: vec![
                seg(MAX_ROUTE_POINTS_TOTAL / 2),
                seg(MAX_ROUTE_POINTS_TOTAL / 2 + 1),
            ],
        });
        assert_eq!(code(&s), Some("TOO_MANY_ROUTE_POINTS"));

        // Empty route (no segments) is allowed when the map is not hidden.
        s.route = Some(PublicRoute { segments: vec![] });
        assert_eq!(code(&s), None);
    }

    #[test]
    fn route_coordinates() {
        for bad in [
            [181.0, 0.0],
            [-180.5, 0.0],
            [0.0, 90.01],
            [0.0, -91.0],
            [f64::NAN, 0.0],
            [0.0, f64::INFINITY],
        ] {
            let mut s = base();
            s.route = Some(PublicRoute {
                segments: vec![vec![[0.0, 0.0], bad]],
            });
            assert_eq!(code(&s), Some("INVALID_ROUTE_POINT"));
        }
        let mut s = base();
        s.route = Some(PublicRoute {
            segments: vec![vec![[-180.0, -90.0], [180.0, 90.0]]],
        });
        assert_eq!(code(&s), None);
    }

    #[test]
    fn elevation_profile_limits() {
        let mut s = base();
        s.elevation_profile = vec![1.0; MAX_ELEVATION_SAMPLES];
        assert_eq!(code(&s), None);
        s.elevation_profile = vec![1.0; MAX_ELEVATION_SAMPLES + 1];
        assert_eq!(code(&s), Some("TOO_MANY_ELEVATION_SAMPLES"));
        for bad in [
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            MAX_ELEVATION_METRES + 1.0,
            -MAX_ELEVATION_METRES - 1.0,
        ] {
            let mut s = base();
            s.elevation_profile = vec![10.0, bad];
            assert_eq!(code(&s), Some("INVALID_ELEVATION_SAMPLE"));
        }
        let mut s = base();
        s.elevation_profile = vec![-MAX_ELEVATION_METRES, MAX_ELEVATION_METRES];
        assert_eq!(code(&s), None);
    }

    #[test]
    fn max_size_summary_fits_entry_cap() {
        // Largest summary that passes field validation must still fit the entry cap,
        // otherwise valid inputs would be rejected only by the size rule.
        let mut s = base();
        s.title = "t".repeat(MAX_TITLE_BYTES);
        s.description = "d".repeat(MAX_DESCRIPTION_BYTES);
        s.source_device = Some("s".repeat(MAX_SOURCE_DEVICE_BYTES));
        let per_seg = MAX_ROUTE_POINTS_TOTAL / MAX_ROUTE_SEGMENTS;
        s.route = Some(PublicRoute {
            segments: vec![vec![[-179.123456789, -89.123456789]; per_seg]; MAX_ROUTE_SEGMENTS],
        });
        s.elevation_profile = vec![-12345.6789; MAX_ELEVATION_SAMPLES];
        assert_eq!(code(&s), None);
        let entry = PublicActivity { summary: s };
        let bytes = SerializedBytes::try_from(&entry).expect("serialise");
        assert!(bytes.bytes().len() <= MAX_ACTIVITY_ENTRY_BYTES);
    }
}
