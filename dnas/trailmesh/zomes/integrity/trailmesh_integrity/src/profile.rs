//! Athlete profile entries and validation.
//!
//! OWNER: Agent 3 (social) owns the validation function BODIES. Struct
//! definitions are the shared contract (lead architect).

use crate::types::*;
use crate::UnitEntryTypes;
use hdi::prelude::*;

/// Public profile fields. Athlete identity is the authoring AgentPubKey.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct AthleteProfile {
    pub display_name: String,
    pub bio: String,
    /// Coarse, user-chosen public location label (e.g. a city). Optional.
    pub location: Option<String>,
    /// `https://` URL only; no data: or javascript: URLs.
    pub avatar_url: Option<String>,
    pub favourite_sports: Vec<ActivityType>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct WeeklySportGoals {
    pub running_km: f64,
    pub cycling_km: f64,
    pub hiking_walking_km: f64,
}

/// Personal preferences kept as a PRIVATE source-chain entry.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ProfilePreferences {
    pub unit_preference: UnitPreference,
    pub weekly_distance_goal_km: f64,
    pub weekly_goals_by_sport: Option<WeeklySportGoals>,
}

// ---------------------------------------------------------------------------
// Pure field checks shared by profile, social and club validation (and by the
// coordinators for private entries). They return a static (code, message) pair
// on failure so messages never echo user data, and they are host-free, so they
// are unit-tested natively below.
// ---------------------------------------------------------------------------

/// `Err((CODE, message))` on failure. Messages never contain user data.
pub(crate) type FieldCheck = Result<(), (&'static str, &'static str)>;

pub(crate) fn field_result(check: FieldCheck) -> ExternResult<ValidateCallbackResult> {
    match check {
        Ok(()) => Ok(ValidateCallbackResult::Valid),
        Err((code, msg)) => invalid(code, msg),
    }
}

/// Required single-line text: 1..=max UTF-8 bytes after trimming, the raw value
/// (including any surrounding whitespace) also at most `max` bytes, and no
/// control characters. Coordinators store the trimmed value.
pub(crate) fn required_line(value: &str, max: usize) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

/// Optional/free text bounded in UTF-8 bytes (may be empty).
pub(crate) fn bounded_text(value: &str, max: usize) -> bool {
    value.len() <= max
}

/// Avatar URLs: `https://` only (no `http:`, `data:`, `javascript:` or other
/// schemes), bounded, with a non-empty remainder and no whitespace/control chars.
pub(crate) fn valid_avatar_url(url: &str) -> bool {
    const SCHEME: &str = "https://";
    url.len() <= MAX_AVATAR_URL_BYTES
        && url.starts_with(SCHEME)
        && url.len() > SCHEME.len()
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}

pub(crate) fn check_profile(p: &AthleteProfile) -> FieldCheck {
    if !required_line(&p.display_name, MAX_DISPLAY_NAME_BYTES) {
        return Err((
            "DISPLAY_NAME_INVALID",
            "display name must be 1-64 bytes after trimming, single line",
        ));
    }
    if !bounded_text(&p.bio, MAX_BIO_BYTES) {
        return Err(("BIO_TOO_LONG", "bio exceeds the maximum length"));
    }
    if let Some(location) = &p.location {
        if !bounded_text(location, MAX_LOCATION_BYTES) || location.chars().any(char::is_control) {
            return Err((
                "LOCATION_INVALID",
                "location is too long or not a single line",
            ));
        }
    }
    if let Some(url) = &p.avatar_url {
        if !valid_avatar_url(url) {
            return Err((
                "AVATAR_URL_INVALID",
                "avatar URL must be an https:// URL within the maximum length",
            ));
        }
    }
    if p.favourite_sports.len() > MAX_FAVOURITE_SPORTS {
        return Err(("TOO_MANY_SPORTS", "too many favourite sports"));
    }
    for (i, sport) in p.favourite_sports.iter().enumerate() {
        if p.favourite_sports[..i].contains(sport) {
            return Err(("DUPLICATE_SPORT", "favourite sports must not repeat"));
        }
    }
    Ok(())
}

pub(crate) fn check_preferences(p: &ProfilePreferences) -> FieldCheck {
    let goal_ok = |km: f64| finite_in_range(km, MAX_WEEKLY_GOAL_KM);
    if !goal_ok(p.weekly_distance_goal_km) {
        return Err((
            "WEEKLY_GOAL_INVALID",
            "weekly goal must be finite and within range",
        ));
    }
    if let Some(g) = &p.weekly_goals_by_sport {
        if !(goal_ok(g.running_km) && goal_ok(g.cycling_km) && goal_ok(g.hiking_walking_km)) {
            return Err((
                "WEEKLY_GOAL_INVALID",
                "per-sport weekly goals must be finite and within range",
            ));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Shared action-shape checks (public action metadata only, never entry content).
// ---------------------------------------------------------------------------

/// An Update is valid only if its author wrote the original and the original is
/// the *Create* of an entry of the same type (updates always reference the
/// identity, never another update). Uses `must_get_action` only, so it works for
/// private entry types without their content.
pub(crate) fn check_update_of_own_create(
    action: &TypedAction<UpdateData>,
    unit: UnitEntryTypes,
) -> ExternResult<ValidateCallbackResult> {
    let original = must_get_action(action.data.original_action_address.clone())?;
    let original = original.action();
    if !matches!(original.data, ActionData::Create(_)) {
        return invalid(
            "UPDATE_OF_UPDATE",
            "updates must reference the original create",
        );
    }
    if crate::app_entry_unit(original)? != Some(unit) {
        return invalid(
            "UPDATE_TYPE_MISMATCH",
            "update must keep the original entry type",
        );
    }
    if original.author() != action.author() {
        return invalid(
            "NOT_AUTHOR",
            "only the original author may update this entry",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Deletes are valid only when made by the author of the deleted action and the
/// deleted action is a Create (the record identity).
pub(crate) fn check_delete_of_own_create(
    action: &TypedAction<DeleteData>,
    original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    if !matches!(original.data, ActionData::Create(_)) {
        return invalid(
            "DELETE_OF_UPDATE",
            "deletes must reference the original create",
        );
    }
    if original.author() != action.author() {
        return invalid(
            "NOT_AUTHOR",
            "only the original author may delete this entry",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Link deletes: only the creator of the link may delete it, and the delete
/// must name the same base as the link it removes.
pub(crate) fn check_link_delete_by_creator(
    original: &TypedAction<CreateLinkData>,
    action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if original.author() != action.author() {
        return invalid(
            "NOT_LINK_AUTHOR",
            "only the link creator may delete this link",
        );
    }
    if original.data.base_address != action.data.base_address {
        return invalid(
            "LINK_BASE_MISMATCH",
            "link delete base does not match the link",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// The link base/target as an agent key, if it is one.
pub(crate) fn as_agent(hash: &AnyLinkableHash) -> Option<AgentPubKey> {
    hash.clone().into_agent_pub_key()
}

/// The link base/target as an action hash, if it is one.
pub(crate) fn as_action(hash: &AnyLinkableHash) -> Option<ActionHash> {
    hash.clone().into_action_hash()
}

/// True when `hash` is the Create action of an entry of type `unit` authored by `author`.
pub(crate) fn is_create_of_by(
    hash: &ActionHash,
    unit: UnitEntryTypes,
    author: &AgentPubKey,
) -> ExternResult<bool> {
    let action = must_get_action(hash.clone())?;
    let action = action.action();
    Ok(matches!(action.data, ActionData::Create(_))
        && crate::app_entry_unit(action)? == Some(unit)
        && action.author() == author)
}

// ---------------------------------------------------------------------------
// Validation callbacks (signatures are the contract with lib.rs).
// ---------------------------------------------------------------------------

pub fn validate_profile_fields(p: &AthleteProfile) -> ExternResult<ValidateCallbackResult> {
    field_result(check_profile(p))
}

/// Preferences are a PRIVATE entry: network validators never see the content,
/// so the coordinator calls this before committing (and the author's own
/// validation of the create runs it too).
pub fn validate_preferences_fields(p: &ProfilePreferences) -> ExternResult<ValidateCallbackResult> {
    field_result(check_preferences(p))
}

pub fn validate_create_profile(
    _action: &TypedAction<CreateData>,
    entry: &AthleteProfile,
) -> ExternResult<ValidateCallbackResult> {
    // Identity is the signing author; nothing in the entry claims ownership.
    // "One profile per agent" is a coordinator rule: readers resolve the
    // earliest AgentToProfile link deterministically if a second one appears.
    validate_profile_fields(entry)
}

pub fn validate_update_profile(
    action: &TypedAction<UpdateData>,
    entry: &AthleteProfile,
) -> ExternResult<ValidateCallbackResult> {
    let shape = check_update_of_own_create(action, UnitEntryTypes::AthleteProfile)?;
    if shape != ValidateCallbackResult::Valid {
        return Ok(shape);
    }
    validate_profile_fields(entry)
}

/// Private entry: only authorship and action shape are checkable here.
pub fn validate_update_preferences(
    action: &TypedAction<UpdateData>,
) -> ExternResult<ValidateCallbackResult> {
    check_update_of_own_create(action, UnitEntryTypes::ProfilePreferences)
}

/// Profiles and preferences cannot be deleted (update them instead).
pub fn validate_delete_profile(
    _action: &TypedAction<DeleteData>,
    _original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    invalid(
        "PROFILE_DELETE_FORBIDDEN",
        "profiles cannot be deleted; update them instead",
    )
}

/// base = author AgentPubKey, target = AthleteProfile create authored by the same agent.
pub fn validate_create_agent_to_profile(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let author = action.author();
    if as_agent(&action.data.base_address).as_ref() != Some(author) {
        return invalid("BAD_LINK_BASE", "profile link base must be the author");
    }
    if !action.data.tag.as_ref().is_empty() {
        return invalid("BAD_LINK_TAG", "profile link tag must be empty");
    }
    let Some(target) = as_action(&action.data.target_address) else {
        return invalid(
            "BAD_LINK_TARGET",
            "profile link target must be an action hash",
        );
    };
    if !is_create_of_by(&target, UnitEntryTypes::AthleteProfile, author)? {
        return invalid(
            "BAD_LINK_TARGET",
            "profile link target must be the author's own profile create",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// base = profile_shard_path(profile_shard_for(author)), target = author AgentPubKey.
pub fn validate_create_profile_directory(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let author = action.author();
    if as_agent(&action.data.target_address).as_ref() != Some(author) {
        return invalid(
            "BAD_LINK_TARGET",
            "directory link target must be the author",
        );
    }
    if !action.data.tag.as_ref().is_empty() {
        return invalid("BAD_LINK_TAG", "directory link tag must be empty");
    }
    let expected: AnyLinkableHash = profile_shard_path(profile_shard_for(author))
        .path_entry_hash()?
        .into();
    if action.data.base_address != expected {
        return invalid(
            "BAD_LINK_BASE",
            "directory link base must be the author's shard",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> AthleteProfile {
        AthleteProfile {
            display_name: "Ada".into(),
            bio: String::new(),
            location: Some("Leeds".into()),
            avatar_url: Some("https://example.org/a.png".into()),
            favourite_sports: vec![ActivityType::Running, ActivityType::Hiking],
        }
    }

    fn code(check: FieldCheck) -> &'static str {
        match check {
            Ok(()) => "OK",
            Err((code, _)) => code,
        }
    }

    #[test]
    fn valid_profile_passes() {
        assert_eq!(code(check_profile(&profile())), "OK");
        let mut p = profile();
        p.location = None;
        p.avatar_url = None;
        p.favourite_sports.clear();
        assert_eq!(code(check_profile(&p)), "OK");
    }

    #[test]
    fn display_name_bounds() {
        let mut p = profile();
        p.display_name = "   ".into();
        assert_eq!(code(check_profile(&p)), "DISPLAY_NAME_INVALID");
        p.display_name = "a".repeat(MAX_DISPLAY_NAME_BYTES);
        assert_eq!(code(check_profile(&p)), "OK");
        p.display_name = "a".repeat(MAX_DISPLAY_NAME_BYTES + 1);
        assert_eq!(code(check_profile(&p)), "DISPLAY_NAME_INVALID");
        // Multi-byte characters count in bytes: 22 x 3 bytes = 66 > 64.
        p.display_name = "€".repeat(22);
        assert_eq!(code(check_profile(&p)), "DISPLAY_NAME_INVALID");
        p.display_name = "Ada\nLovelace".into();
        assert_eq!(code(check_profile(&p)), "DISPLAY_NAME_INVALID");
    }

    #[test]
    fn bio_and_location_limits() {
        let mut p = profile();
        p.bio = "b".repeat(MAX_BIO_BYTES);
        assert_eq!(code(check_profile(&p)), "OK");
        p.bio.push('b');
        assert_eq!(code(check_profile(&p)), "BIO_TOO_LONG");
        let mut p = profile();
        p.location = Some("l".repeat(MAX_LOCATION_BYTES + 1));
        assert_eq!(code(check_profile(&p)), "LOCATION_INVALID");
    }

    #[test]
    fn avatar_url_must_be_https() {
        for bad in [
            "http://example.org/a.png",
            "javascript:alert(1)",
            "data:image/png;base64,AAAA",
            "HTTPS://example.org",
            "https://",
            "https://exa mple.org",
            "ftp://example.org",
        ] {
            let mut p = profile();
            p.avatar_url = Some(bad.into());
            assert_eq!(code(check_profile(&p)), "AVATAR_URL_INVALID", "{bad}");
        }
        let mut p = profile();
        p.avatar_url = Some(format!("https://{}", "a".repeat(MAX_AVATAR_URL_BYTES)));
        assert_eq!(code(check_profile(&p)), "AVATAR_URL_INVALID");
    }

    #[test]
    fn favourite_sports_rules() {
        let mut p = profile();
        p.favourite_sports = vec![ActivityType::Running, ActivityType::Running];
        assert_eq!(code(check_profile(&p)), "DUPLICATE_SPORT");
        p.favourite_sports = vec![ActivityType::Other; MAX_FAVOURITE_SPORTS + 1];
        assert_eq!(code(check_profile(&p)), "TOO_MANY_SPORTS");
    }

    #[test]
    fn preferences_goals() {
        let mut prefs = ProfilePreferences {
            unit_preference: UnitPreference::Metric,
            weekly_distance_goal_km: 50.0,
            weekly_goals_by_sport: Some(WeeklySportGoals {
                running_km: 20.0,
                cycling_km: 100.0,
                hiking_walking_km: 0.0,
            }),
        };
        assert_eq!(code(check_preferences(&prefs)), "OK");
        for bad in [f64::NAN, f64::INFINITY, -1.0, MAX_WEEKLY_GOAL_KM + 1.0] {
            prefs.weekly_distance_goal_km = bad;
            assert_eq!(code(check_preferences(&prefs)), "WEEKLY_GOAL_INVALID");
        }
        prefs.weekly_distance_goal_km = MAX_WEEKLY_GOAL_KM;
        assert_eq!(code(check_preferences(&prefs)), "OK");
        prefs.weekly_goals_by_sport = Some(WeeklySportGoals {
            running_km: f64::NAN,
            cycling_km: 0.0,
            hiking_walking_km: 0.0,
        });
        assert_eq!(code(check_preferences(&prefs)), "WEEKLY_GOAL_INVALID");
    }
}
