//! Integrity rules of the `sharing` DNA (PROTOTYPE, not security-reviewed).
//!
//! A separate network from `trailmesh`, so nothing here changes the TrailMesh DNA hash.
//! It carries only public encryption keys, sealed keys and ciphertext. Validators cannot
//! read any content; they check authorship, sizes and that links match their target.
//!
//! Everything private (own key references, approved followers, mailboxes) lives in ONE
//! private entry type, [`PrivateNote`]. The entry type of a private entry is public
//! metadata, so separate "Member" and "Removed" types would announce every block.

use hdi::prelude::*;

/// Slots per envelope are padded to a multiple of this, hiding the exact audience size.
pub const SLOT_PADDING: usize = 32;
pub const MAX_SLOTS: usize = 256;
/// A 32-byte secret in a libsodium box: secret + 16-byte tag.
pub const SEALED_SECRET_BYTES: usize = 48;
pub const SLOT_CODE_BYTES: usize = 32;
pub const MAILBOX_BYTES: usize = 32;
/// Plaintext sizes after padding. The largest holds a 64 KiB activity plus framing.
pub const PADDED_SIZES: [usize; 4] = [1_024, 4 * 1_024, 16 * 1_024, 72 * 1_024];
pub const SECRETBOX_TAG_BYTES: usize = 16;

/// The key others use to seal requests to this athlete. One per agent (earliest wins).
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct SharingKey {
    pub public_key: X25519PubKey,
}

/// Published once an athlete turns sharing on, and whether their profile is private. Public, so
/// others know to send a request instead of following. The newest one linked from the agent wins.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct SharingSettings {
    pub private_profile: bool,
}

/// A request to follow `owner` privately. The mailbox number is readable by `owner` only.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct AccessRequest {
    pub owner: AgentPubKey,
    /// The owner's sharing key this request was sealed to.
    pub owner_key: X25519PubKey,
    pub requester_key: X25519PubKey,
    pub sealed_mailbox: XSalsa20Poly1305EncryptedData,
}

/// One audience key sealed to one follower, or random padding that looks the same.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct KeySlot {
    #[serde(with = "serde_bytes")]
    pub code: Vec<u8>,
    pub sealed_key: XSalsa20Poly1305EncryptedData,
}

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct KeyEnvelope {
    pub epoch: u32,
    pub owner_key: X25519PubKey,
    pub slots: Vec<KeySlot>,
}

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct SealedRecord {
    pub epoch: u32,
    pub sealed: XSalsa20Poly1305EncryptedData,
}

/// Owner-only state, append-only. `salt` is random: the hash of a private entry is public,
/// so guessable content such as "removed Bob" could otherwise be confirmed by hashing.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PrivateNote {
    #[serde(with = "serde_bytes")]
    pub salt: Vec<u8>,
    pub fact: PrivateFact,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub enum PrivateFact {
    /// An audience key this device can use. The secret itself stays in Lair.
    HeldKey {
        owner: AgentPubKey,
        epoch: u32,
        key_ref: XSalsa20Poly1305KeyRef,
    },
    Requested {
        request: ActionHash,
        owner: AgentPubKey,
        owner_key: X25519PubKey,
        #[serde(with = "serde_bytes")]
        mailbox: Vec<u8>,
    },
    Approved {
        request: ActionHash,
        follower: AgentPubKey,
        follower_key: X25519PubKey,
        #[serde(with = "serde_bytes")]
        mailbox: Vec<u8>,
    },
    Removed {
        follower: AgentPubKey,
    },
    /// The owner chose not to answer this request.
    Dismissed {
        request: ActionHash,
    },
    /// This agent withdrew its requests to `owner` and no longer reads their records.
    Withdrawn {
        owner: AgentPubKey,
    },
    /// Which sealed record carries which of the owner's items, so that a new version or a
    /// withdrawal can remove the old one.
    Published {
        record: ActionHash,
        link: ActionHash,
        #[serde(with = "serde_bytes")]
        reference: Vec<u8>,
    },
    Unpublished {
        record: ActionHash,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
#[hdk_entry_types]
#[unit_enum(UnitEntryTypes)]
pub enum EntryTypes {
    SharingKey(SharingKey),
    SharingSettings(SharingSettings),
    AccessRequest(AccessRequest),
    KeyEnvelope(KeyEnvelope),
    SealedRecord(SealedRecord),
    #[entry_type(visibility = "private")]
    PrivateNote(PrivateNote),
}

#[derive(Serialize, Deserialize)]
#[hdk_link_types]
pub enum LinkTypes {
    /// athlete -> their SharingKey.
    AgentToSharingKey,
    /// athlete -> their SharingSettings.
    AgentToSettings,
    /// owner -> AccessRequest, created by the requester.
    OwnerToRequest,
    /// owner -> KeyEnvelope.
    OwnerToEnvelope,
    /// owner -> SealedRecord holding an activity.
    OwnerToSealed,
    /// owner -> SealedRecord holding their profile. Separate so that a profile is found without
    /// opening every activity; it reveals when a private profile was edited, as a public one does.
    OwnerToSealedProfile,
}

fn invalid(code: &str, msg: &str) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Invalid(format!(
        "TM_INVALID:{code}: {msg}"
    )))
}

const VALID: ExternResult<ValidateCallbackResult> = Ok(ValidateCallbackResult::Valid);

fn sealed_secret_ok(data: &XSalsa20Poly1305EncryptedData) -> bool {
    data.as_encrypted_data_ref().len() == SEALED_SECRET_BYTES
}

fn validate_entry(
    author: &AgentPubKey,
    entry: &EntryTypes,
) -> ExternResult<ValidateCallbackResult> {
    match entry {
        EntryTypes::SharingKey(_) | EntryTypes::SharingSettings(_) => VALID,
        EntryTypes::AccessRequest(r) => {
            if &r.owner == author {
                return invalid("SELF_REQUEST", "agents cannot request access to themselves");
            }
            if !sealed_secret_ok(&r.sealed_mailbox) {
                return invalid("BAD_SEALED_SIZE", "sealed mailbox has the wrong size");
            }
            VALID
        }
        EntryTypes::KeyEnvelope(e) => {
            if e.epoch == 0 {
                return invalid("BAD_EPOCH", "epochs start at 1");
            }
            if e.slots.is_empty() || e.slots.len() > MAX_SLOTS || e.slots.len() % SLOT_PADDING != 0
            {
                return invalid("BAD_SLOT_COUNT", "slot count is out of range or not padded");
            }
            if e.slots
                .iter()
                .any(|s| s.code.len() != SLOT_CODE_BYTES || !sealed_secret_ok(&s.sealed_key))
            {
                return invalid("BAD_SLOT", "a key slot has the wrong size");
            }
            VALID
        }
        EntryTypes::SealedRecord(r) => {
            if r.epoch == 0 {
                return invalid("BAD_EPOCH", "epochs start at 1");
            }
            let len = r.sealed.as_encrypted_data_ref().len();
            if !PADDED_SIZES.iter().any(|p| p + SECRETBOX_TAG_BYTES == len) {
                return invalid("NOT_PADDED", "sealed content is not a standard size");
            }
            VALID
        }
        // Only the author's own conductor sees this content.
        EntryTypes::PrivateNote(_) => VALID,
    }
}

fn validate_create_link(
    link_type: LinkTypes,
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if !action.data.tag.as_ref().is_empty() {
        return invalid("BAD_LINK_TAG", "links in this network carry no tag");
    }
    let Some(base) = action.data.base_address.clone().into_agent_pub_key() else {
        return invalid("BAD_LINK_BASE", "link base must be an agent");
    };
    let Some(target) = action.data.target_address.clone().into_action_hash() else {
        return invalid("BAD_LINK_TARGET", "link target must be an action");
    };
    let record = must_get_valid_record(target)?;
    if record.action().author() != action.author() {
        return invalid("NOT_AUTHOR", "agents may only link their own records");
    }
    let expected = match link_type {
        LinkTypes::AgentToSharingKey => UnitEntryTypes::SharingKey,
        LinkTypes::OwnerToRequest => UnitEntryTypes::AccessRequest,
        LinkTypes::OwnerToEnvelope => UnitEntryTypes::KeyEnvelope,
        LinkTypes::AgentToSettings => UnitEntryTypes::SharingSettings,
        LinkTypes::OwnerToSealed | LinkTypes::OwnerToSealedProfile => UnitEntryTypes::SealedRecord,
    };
    if record.action().entry_type() != Some(&EntryType::try_from(expected)?) {
        return invalid("BAD_LINK_TARGET", "link target has the wrong type");
    }
    if matches!(link_type, LinkTypes::OwnerToRequest) {
        let request = record
            .entry()
            .to_app_option::<AccessRequest>()
            .map_err(|e| wasm_error!(e))?;
        if request.map(|r| r.owner) != Some(base) {
            return invalid(
                "BAD_LINK_BASE",
                "request link must sit on the requested owner",
            );
        }
    } else if &base != action.author() {
        return invalid("BAD_LINK_BASE", "link base must be its author");
    }
    VALID
}

fn validate_delete(action: &TypedAction<DeleteData>) -> ExternResult<ValidateCallbackResult> {
    let original = must_get_action(action.data.deletes_address.clone())?;
    let original = original.action();
    if original.author() != action.author() {
        return invalid("NOT_AUTHOR", "only the author may delete a record");
    }
    match original.entry_type() {
        // Session signing grants stay revocable, as in the trailmesh DNA (ADR 0004).
        Some(EntryType::CapGrant) => VALID,
        Some(et)
            if et == &EntryType::try_from(UnitEntryTypes::SealedRecord)?
                || et == &EntryType::try_from(UnitEntryTypes::AccessRequest)? =>
        {
            VALID
        }
        _ => invalid("DELETE_FORBIDDEN", "this entry type cannot be deleted"),
    }
}

fn validate_delete_link(
    action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let original = must_get_action(action.data.link_add_address.clone())?;
    let original = original.action();
    if original.author() != action.author() {
        return invalid(
            "NOT_LINK_AUTHOR",
            "only the link creator may delete this link",
        );
    }
    let ActionData::CreateLink(data) = &original.data else {
        return invalid(
            "MALFORMED_LINK_DELETE",
            "link_add_address is not a CreateLink",
        );
    };
    match LinkTypes::from_type(data.zome_index, data.link_type)? {
        Some(
            LinkTypes::OwnerToRequest | LinkTypes::OwnerToSealed | LinkTypes::OwnerToSealedProfile,
        ) => VALID,
        _ => invalid("DELETE_FORBIDDEN", "this link type cannot be deleted"),
    }
}

fn no_updates() -> ExternResult<ValidateCallbackResult> {
    invalid(
        "UPDATE_FORBIDDEN",
        "records in this network are append-only",
    )
}

#[hdk_extern]
pub fn validate(op: Op) -> ExternResult<ValidateCallbackResult> {
    match op.flattened::<EntryTypes, LinkTypes>()? {
        FlatOp::CreateEntry(OpEntry::CreateEntry { app_entry, action }) => {
            validate_entry(action.author(), &app_entry)
        }
        FlatOp::CreateEntry(OpEntry::UpdateEntry { .. })
        | FlatOp::Update(OpUpdate::Entry { .. })
        | FlatOp::Update(OpUpdate::PrivateEntry { .. }) => no_updates(),
        FlatOp::CreateEntry(_) | FlatOp::Update(_) => VALID,
        FlatOp::Delete(OpDelete { action }) => validate_delete(&action),
        FlatOp::Link(OpLink::CreateLink { link_type, action }) => {
            validate_create_link(link_type, &action)
        }
        FlatOp::Link(OpLink::DeleteLink { action, .. }) => validate_delete_link(&action),
        FlatOp::CreateRecord(record) => match record {
            OpRecord::CreateEntry { app_entry, action } => {
                validate_entry(action.author(), &app_entry)
            }
            OpRecord::UpdateEntry { .. } | OpRecord::UpdatePrivateEntry { .. } => no_updates(),
            OpRecord::DeleteEntry { action } => validate_delete(&action),
            OpRecord::CreateLink { link_type, action } => validate_create_link(link_type, &action),
            OpRecord::DeleteLink { action } => validate_delete_link(&action),
            _ => VALID,
        },
        FlatOp::AgentActivity(_) => VALID,
    }
}
