//! `sharing` coordinator (PROTOTYPE, not security-reviewed): approve followers, publish
//! encrypted records to them, and change the key when one is removed.
//!
//! Failed unsealing: in holochain 0.7.2 opening a libsodium box with the wrong key returns
//! a host error that aborts the whole zome call instead of `None`. So a follower never
//! guesses which slot is theirs (the slot code says so), and `approve_request` opens
//! exactly one request, so a malformed one can only fail its own call.

use hdk::prelude::*;
use sha2::{Digest, Sha256};
use sharing_integrity::*;

const MAX_LISTED: usize = 100;
/// Magic at the start of every sealed payload; bump when the format changes.
const PAYLOAD_VERSION: u8 = 1;

fn err(code: &str, msg: &str) -> WasmError {
    wasm_error!(WasmErrorInner::Guest(format!("TM_ERR:{code}: {msg}")))
}

fn me() -> ExternResult<AgentPubKey> {
    Ok(agent_info()?.agent_initial_pubkey)
}

fn random(n: u32) -> ExternResult<Vec<u8>> {
    Ok(random_bytes(n)?.to_vec())
}

fn app_entry<T: TryFrom<SerializedBytes, Error = SerializedBytesError>>(
    record: &Record,
) -> ExternResult<Option<T>> {
    record
        .entry()
        .to_app_option::<T>()
        .map_err(|e| wasm_error!(e))
}

// ---------------------------------------------------------- private state ---

fn remember(fact: PrivateFact) -> ExternResult<()> {
    create_entry(EntryTypes::PrivateNote(PrivateNote {
        salt: random(32)?,
        fact,
    }))?;
    Ok(())
}

/// This agent's private facts, oldest first.
fn facts() -> ExternResult<Vec<PrivateFact>> {
    let filter = ChainQueryFilter::new()
        .entry_type(EntryType::try_from(UnitEntryTypes::PrivateNote)?)
        .include_entries(true);
    let mut out = Vec::new();
    for record in query(filter)? {
        if let Some(note) = app_entry::<PrivateNote>(&record)? {
            out.push(note.fact);
        }
    }
    Ok(out)
}

/// `(epoch, key reference)` this device holds for `owner`, lowest epoch first.
fn held_keys(facts: &[PrivateFact], who: &AgentPubKey) -> Vec<(u32, XSalsa20Poly1305KeyRef)> {
    let mut keys: Vec<_> = facts
        .iter()
        .filter_map(|f| match f {
            PrivateFact::HeldKey {
                owner,
                epoch,
                key_ref,
            } if owner == who => Some((*epoch, key_ref.clone())),
            _ => None,
        })
        .collect();
    keys.sort_by_key(|(epoch, _)| *epoch);
    keys
}

struct Member {
    follower: AgentPubKey,
    key: X25519PubKey,
    mailbox: Vec<u8>,
}

/// Current audience: approvals in order, minus later removals.
fn members(facts: &[PrivateFact]) -> Vec<Member> {
    let mut out: Vec<Member> = Vec::new();
    for fact in facts {
        match fact {
            PrivateFact::Approved {
                follower,
                follower_key,
                mailbox,
                ..
            } => {
                out.retain(|m| &m.follower != follower);
                out.push(Member {
                    follower: follower.clone(),
                    key: *follower_key,
                    mailbox: mailbox.clone(),
                });
            }
            PrivateFact::Removed { follower } => out.retain(|m| &m.follower != follower),
            _ => {}
        }
    }
    out
}

// ------------------------------------------------------------ public keys ---

fn sharing_key_of(agent: &AgentPubKey) -> ExternResult<Option<X25519PubKey>> {
    let query =
        LinkQuery::try_new(agent.clone(), LinkTypes::AgentToSharingKey)?.author(agent.clone());
    let mut links = get_links(query, GetStrategy::Network)?;
    links.sort_by_key(|l| (l.timestamp, l.create_link_hash.clone()));
    let Some(target) = links
        .first()
        .and_then(|l| l.target.clone().into_action_hash())
    else {
        return Ok(None);
    };
    let Some(record) = get(target, GetOptions::network())? else {
        return Ok(None);
    };
    Ok(app_entry::<SharingKey>(&record)?.map(|k| k.public_key))
}

/// This agent's own sharing key, from the source chain only.
fn my_sharing_key() -> ExternResult<Option<X25519PubKey>> {
    let filter = ChainQueryFilter::new()
        .entry_type(EntryType::try_from(UnitEntryTypes::SharingKey)?)
        .include_entries(true);
    match query(filter)?.first() {
        Some(record) => Ok(app_entry::<SharingKey>(record)?.map(|k| k.public_key)),
        None => Ok(None),
    }
}

/// Turn on sharing with approved followers. Idempotent. Sending a request also creates a sharing
/// key, so the published settings, not the key, say that this athlete takes requests.
#[hdk_extern]
pub fn enable_sharing(_: ()) -> ExternResult<()> {
    ensure_sharing_key()?;
    let facts = facts()?;
    if held_keys(&facts, &me()?).is_empty() {
        new_epoch(&facts)?;
    }
    if private_profile_of(&me()?)?.is_none() {
        publish_settings(false)?;
    }
    Ok(())
}

fn publish_settings(private_profile: bool) -> ExternResult<()> {
    let hash = create_entry(EntryTypes::SharingSettings(SharingSettings {
        private_profile,
    }))?;
    create_link(me()?, hash, LinkTypes::AgentToSettings, ())?;
    Ok(())
}

/// Mark this athlete's profile private or public. Making it private enables sharing first.
#[hdk_extern]
pub fn set_private_profile(private_profile: bool) -> ExternResult<()> {
    if private_profile {
        enable_sharing(())?;
    }
    publish_settings(private_profile)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SharingInfo {
    pub agent: AgentPubKey,
    /// The athlete turned sharing on, so they can receive requests.
    pub enabled: bool,
    pub private_profile: bool,
}

/// Public sharing status of up to [`MAX_LISTED`] athletes, in the order asked.
#[hdk_extern]
pub fn get_sharing_info(agents: Vec<AgentPubKey>) -> ExternResult<Vec<SharingInfo>> {
    if agents.len() > MAX_LISTED {
        return Err(err("LIMIT_EXCEEDED", "too many items in one request"));
    }
    agents
        .into_iter()
        .map(|agent| {
            let private_profile = private_profile_of(&agent)?;
            Ok(SharingInfo {
                enabled: private_profile.is_some(),
                private_profile: private_profile.unwrap_or(false),
                agent,
            })
        })
        .collect()
}

/// `None` when this athlete never turned sharing on.
fn private_profile_of(agent: &AgentPubKey) -> ExternResult<Option<bool>> {
    let query =
        LinkQuery::try_new(agent.clone(), LinkTypes::AgentToSettings)?.author(agent.clone());
    let mut links = get_links(query, GetStrategy::Network)?;
    links.sort_by_key(|l| (l.timestamp, l.create_link_hash.clone()));
    let Some(target) = links
        .last()
        .and_then(|l| l.target.clone().into_action_hash())
    else {
        return Ok(None);
    };
    // The link says a setting exists. If its entry has not arrived yet, treat the profile as
    // private: the only effect is that a follow is sent as a request.
    let Some(record) = get(target, GetOptions::network())? else {
        return Ok(Some(true));
    };
    Ok(Some(
        app_entry::<SharingSettings>(&record)?.is_none_or(|s| s.private_profile),
    ))
}

fn ensure_sharing_key() -> ExternResult<X25519PubKey> {
    if let Some(key) = my_sharing_key()? {
        return Ok(key);
    }
    let public_key = create_x25519_keypair()?;
    let hash = create_entry(EntryTypes::SharingKey(SharingKey { public_key }))?;
    create_link(me()?, hash, LinkTypes::AgentToSharingKey, ())?;
    Ok(public_key)
}

// ---------------------------------------------------------------- requests ---

/// Ask `owner` for access. Replaces any earlier request from this agent to `owner`, so a
/// removed follower who asks again starts from a fresh mailbox.
#[hdk_extern]
pub fn request_access(owner: AgentPubKey) -> ExternResult<ActionHash> {
    let me = me()?;
    if owner == me {
        return Err(err(
            "SELF_REQUEST",
            "agents cannot request access to themselves",
        ));
    }
    let owner_key = sharing_key_of(&owner)?
        .ok_or_else(|| err("NOT_FOUND", "this athlete has not enabled sharing"))?;
    let requester_key = ensure_sharing_key()?;
    delete_request_links(&owner)?;
    let mailbox = random(MAILBOX_BYTES as u32)?;
    let sealed_mailbox =
        x_25519_x_salsa20_poly1305_encrypt(requester_key, owner_key, mailbox.clone().into())?;
    let request = create_entry(EntryTypes::AccessRequest(AccessRequest {
        owner: owner.clone(),
        owner_key,
        requester_key,
        sealed_mailbox,
    }))?;
    create_link(
        owner.clone(),
        request.clone(),
        LinkTypes::OwnerToRequest,
        (),
    )?;
    remember(PrivateFact::Requested {
        request: request.clone(),
        owner,
        owner_key,
        mailbox,
    })?;
    Ok(request)
}

fn delete_request_links(owner: &AgentPubKey) -> ExternResult<()> {
    let query = LinkQuery::try_new(owner.clone(), LinkTypes::OwnerToRequest)?.author(me()?);
    for link in get_links(query, GetStrategy::Network)? {
        delete_link(link.create_link_hash, GetOptions::network())?;
    }
    Ok(())
}

/// Stop following `owner` privately: withdraw the request and stop reading their records.
/// Peers may keep copies of the request, and the owner still lists this agent as approved.
#[hdk_extern]
pub fn withdraw_request(owner: AgentPubKey) -> ExternResult<()> {
    delete_request_links(&owner)?;
    if requested(&facts()?).iter().any(|a| a.owner == owner) {
        remember(PrivateFact::Withdrawn { owner })?;
    }
    Ok(())
}

/// One athlete this agent asked for access.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Access {
    pub owner: AgentPubKey,
    /// The owner has approved at least once. They may have removed this agent since.
    pub approved: bool,
}

/// Athletes with a request that was not withdrawn. `approved` means a key is held for them, so it
/// stays true for someone who was removed later: they can still open the older records.
fn requested(facts: &[PrivateFact]) -> Vec<Access> {
    let mut out: Vec<Access> = Vec::new();
    for fact in facts {
        match fact {
            PrivateFact::Requested { owner, .. } => {
                if !out.iter().any(|a| &a.owner == owner) {
                    out.push(Access {
                        owner: owner.clone(),
                        approved: false,
                    });
                }
            }
            PrivateFact::Withdrawn { owner } => out.retain(|a| &a.owner != owner),
            _ => {}
        }
    }
    for access in &mut out {
        access.approved = !held_keys(facts, &access.owner).is_empty();
    }
    out
}

/// Athletes this agent has asked for private access, oldest request first.
#[hdk_extern]
pub fn list_my_access(_: ()) -> ExternResult<Vec<Access>> {
    Ok(requested(&facts()?))
}

/// Leave a request unanswered. The requester is not told.
#[hdk_extern]
pub fn dismiss_request(request: ActionHash) -> ExternResult<()> {
    remember(PrivateFact::Dismissed { request })
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RequestInfo {
    pub request: ActionHash,
    pub requester: AgentPubKey,
    pub requested_at: Timestamp,
}

/// Unanswered requests: the newest per requester, oldest first, at most [`MAX_LISTED`].
#[hdk_extern]
pub fn list_requests(_: ()) -> ExternResult<Vec<RequestInfo>> {
    let handled: Vec<ActionHash> = facts()?
        .into_iter()
        .filter_map(|f| match f {
            PrivateFact::Approved { request, .. } | PrivateFact::Dismissed { request } => {
                Some(request)
            }
            _ => None,
        })
        .collect();
    let mut links = get_links(
        LinkQuery::try_new(me()?, LinkTypes::OwnerToRequest)?,
        GetStrategy::Network,
    )?;
    links.sort_by_key(|l| (l.timestamp, l.create_link_hash.clone()));
    let mut out: Vec<RequestInfo> = Vec::new();
    for link in links {
        let Some(request) = link.target.into_action_hash() else {
            continue;
        };
        out.retain(|r| r.requester != link.author);
        out.push(RequestInfo {
            request,
            requester: link.author,
            requested_at: link.timestamp,
        });
    }
    out.retain(|r| !handled.contains(&r.request));
    out.truncate(MAX_LISTED);
    Ok(out)
}

// ----------------------------------------------------------- audience keys ---

/// Where a follower finds their key: unlinkable across epochs without the mailbox number.
fn slot_code(mailbox: &[u8], owner: &AgentPubKey, epoch: u32) -> Vec<u8> {
    let mut hash = Sha256::new();
    hash.update(b"trailmesh.sharing.slot.v1");
    hash.update(mailbox);
    hash.update(owner.get_raw_39());
    hash.update(epoch.to_be_bytes());
    hash.finalize().to_vec()
}

fn padding_slot() -> ExternResult<KeySlot> {
    let nonce: [u8; 24] = random(24)?
        .try_into()
        .map_err(|_| err("INTERNAL", "unexpected random length"))?;
    Ok(KeySlot {
        code: random(SLOT_CODE_BYTES as u32)?,
        sealed_key: XSalsa20Poly1305EncryptedData::new(
            nonce.into(),
            random(SEALED_SECRET_BYTES as u32)?,
        ),
    })
}

fn publish_envelopes(
    epoch: u32,
    key_ref: &XSalsa20Poly1305KeyRef,
    to: &[Member],
) -> ExternResult<()> {
    let me = me()?;
    let owner_key = ensure_sharing_key()?;
    for chunk in to.chunks(MAX_SLOTS) {
        let mut slots = Vec::with_capacity(chunk.len().next_multiple_of(SLOT_PADDING));
        for member in chunk {
            slots.push(KeySlot {
                code: slot_code(&member.mailbox, &me, epoch),
                sealed_key: x_salsa20_poly1305_shared_secret_export(
                    owner_key,
                    member.key,
                    key_ref.clone(),
                )?,
            });
        }
        while slots.len() % SLOT_PADDING != 0 {
            slots.push(padding_slot()?);
        }
        // Codes are uniformly random, so this shuffles real slots and padding together. In a
        // fixed order, followers would see their position shift when someone was removed.
        slots.sort_by(|a, b| a.code.cmp(&b.code));
        let hash = create_entry(EntryTypes::KeyEnvelope(KeyEnvelope {
            epoch,
            owner_key,
            slots,
        }))?;
        create_link(me.clone(), hash, LinkTypes::OwnerToEnvelope, ())?;
    }
    Ok(())
}

/// Make the next audience key and return it. Callers must seal it to the audience in the
/// same zome call, so a failure leaves neither behind.
fn new_epoch(facts: &[PrivateFact]) -> ExternResult<(u32, XSalsa20Poly1305KeyRef)> {
    let owner = me()?;
    let epoch = held_keys(facts, &owner).last().map_or(1, |(e, _)| e + 1);
    let key_ref = x_salsa20_poly1305_shared_secret_create_random(None)?;
    remember(PrivateFact::HeldKey {
        owner,
        epoch,
        key_ref: key_ref.clone(),
    })?;
    Ok((epoch, key_ref))
}

/// Give one requester every audience key so far, so they can open past records too.
#[hdk_extern]
pub fn approve_request(request: ActionHash) -> ExternResult<()> {
    let me = me()?;
    let my_key = my_sharing_key()?.ok_or_else(|| err("NOT_FOUND", "sharing is not enabled"))?;
    let record = get(request.clone(), GetOptions::network())?
        .ok_or_else(|| err("NOT_FOUND", "request not found"))?;
    let access: AccessRequest =
        app_entry(&record)?.ok_or_else(|| err("INVALID_INPUT", "not an access request"))?;
    if access.owner != me || access.owner_key != my_key {
        return Err(err("INVALID_INPUT", "this request is for someone else"));
    }
    let facts = facts()?;
    if facts
        .iter()
        .any(|f| matches!(f, PrivateFact::Approved { request: r, .. } if r == &request))
    {
        return Err(err("INVALID_INPUT", "this request was already answered"));
    }
    let mailbox =
        x_25519_x_salsa20_poly1305_decrypt(my_key, access.requester_key, access.sealed_mailbox)?
            .ok_or_else(|| err("INVALID_INPUT", "the request could not be opened"))?
            .as_ref()
            .to_vec();
    if mailbox.len() != MAILBOX_BYTES {
        return Err(err("INVALID_INPUT", "the request is malformed"));
    }
    let member = Member {
        follower: record.action().author().clone(),
        key: access.requester_key,
        mailbox: mailbox.clone(),
    };
    let keys = held_keys(&facts, &me);
    if keys.is_empty() {
        return Err(err("NOT_FOUND", "sharing is not enabled"));
    }
    remember(PrivateFact::Approved {
        request,
        follower: member.follower.clone(),
        follower_key: member.key,
        mailbox,
    })?;
    let member = [member];
    for (epoch, key_ref) in keys {
        publish_envelopes(epoch, &key_ref, &member)?;
    }
    Ok(())
}

/// Remove a follower and change the key in one atomic call: either both happen or neither.
/// Records published before this stay readable to them.
#[hdk_extern]
pub fn remove_follower(follower: AgentPubKey) -> ExternResult<()> {
    let facts = facts()?;
    let mut remaining = members(&facts);
    let before = remaining.len();
    remaining.retain(|m| m.follower != follower);
    if remaining.len() == before {
        return Err(err("NOT_FOUND", "not an approved follower"));
    }
    remember(PrivateFact::Removed { follower })?;
    let (epoch, key_ref) = new_epoch(&facts)?;
    publish_envelopes(epoch, &key_ref, &remaining)
}

#[hdk_extern]
pub fn list_followers(_: ()) -> ExternResult<Vec<AgentPubKey>> {
    Ok(members(&facts()?).into_iter().map(|m| m.follower).collect())
}

/// Collect any audience keys `owner` has left for this agent. Returns how many were new.
#[hdk_extern]
pub fn collect_keys(owner: AgentPubKey) -> ExternResult<u32> {
    let facts = facts()?;
    let requests: Vec<(X25519PubKey, Vec<u8>)> = facts
        .iter()
        .filter_map(|f| match f {
            PrivateFact::Requested {
                owner: o,
                owner_key,
                mailbox,
                ..
            } if o == &owner => Some((*owner_key, mailbox.clone())),
            _ => None,
        })
        .collect();
    if requests.is_empty() {
        return Ok(0);
    }
    let my_key = my_sharing_key()?.ok_or_else(|| err("NOT_FOUND", "sharing is not enabled"))?;
    let mut held: Vec<u32> = held_keys(&facts, &owner)
        .into_iter()
        .map(|(e, _)| e)
        .collect();
    let mut new = 0;
    let query =
        LinkQuery::try_new(owner.clone(), LinkTypes::OwnerToEnvelope)?.author(owner.clone());
    for link in get_links(query, GetStrategy::Network)? {
        let Some(target) = link.target.into_action_hash() else {
            continue;
        };
        let Some(record) = get(target, GetOptions::network())? else {
            continue;
        };
        let Some(envelope) = app_entry::<KeyEnvelope>(&record)? else {
            continue;
        };
        if held.contains(&envelope.epoch) {
            continue;
        }
        let slot = requests
            .iter()
            .filter(|(owner_key, _)| owner_key == &envelope.owner_key)
            .map(|(_, mailbox)| slot_code(mailbox, &owner, envelope.epoch))
            .find_map(|code| envelope.slots.iter().find(|s| s.code == code));
        let Some(slot) = slot else {
            continue;
        };
        let key_ref = x_salsa20_poly1305_shared_secret_ingest(
            my_key,
            envelope.owner_key,
            slot.sealed_key.clone(),
            None,
        )?;
        remember(PrivateFact::HeldKey {
            owner: owner.clone(),
            epoch: envelope.epoch,
            key_ref,
        })?;
        held.push(envelope.epoch);
        new += 1;
    }
    Ok(new)
}

// ---------------------------------------------------------- sealed records ---

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SealedKind {
    Profile,
    Activity,
}

/// What gets encrypted. Owner and epoch are inside so a copied ciphertext is rejected.
#[derive(Serialize, Deserialize, Debug, SerializedBytes)]
struct Payload {
    version: u8,
    owner: AgentPubKey,
    epoch: u32,
    kind: SealedKind,
    #[serde(with = "serde_bytes")]
    body: Vec<u8>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PublishInput {
    pub kind: SealedKind,
    /// The owner's own name for this item. A new version replaces the one with the same name.
    #[serde(with = "serde_bytes")]
    pub reference: Vec<u8>,
    #[serde(with = "serde_bytes")]
    pub body: Vec<u8>,
}

/// `[length u32 BE][payload][zeros]` up to the next standard size.
fn pad(payload: &[u8]) -> ExternResult<Vec<u8>> {
    let size = PADDED_SIZES
        .into_iter()
        .find(|s| *s >= payload.len() + 4)
        .ok_or_else(|| err("LIMIT_EXCEEDED", "content is too large"))?;
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(payload);
    out.resize(size, 0);
    Ok(out)
}

fn unpad(padded: &[u8]) -> Option<&[u8]> {
    let (len, rest) = padded.split_first_chunk::<4>()?;
    rest.get(..u32::from_be_bytes(*len) as usize)
}

const MAX_REFERENCE_BYTES: usize = 64;

/// The owner's live sealed records as `(reference, record, link)`.
fn published(facts: &[PrivateFact]) -> Vec<(Vec<u8>, ActionHash, ActionHash)> {
    let mut out = Vec::new();
    for fact in facts {
        match fact {
            PrivateFact::Published {
                record,
                link,
                reference,
            } => out.push((reference.clone(), record.clone(), link.clone())),
            PrivateFact::Unpublished { record } => out.retain(|(_, r, _)| r != record),
            _ => {}
        }
    }
    out
}

fn unpublish(facts: &[PrivateFact], reference: &[u8]) -> ExternResult<()> {
    for (_, record, link) in published(facts)
        .into_iter()
        .filter(|(r, ..)| r == reference)
    {
        delete_link(link, GetOptions::network())?;
        delete_entry(record.clone())?;
        remember(PrivateFact::Unpublished { record })?;
    }
    Ok(())
}

/// Encrypt `body` for the current audience, replacing any earlier version of the same item.
/// Fails if sharing is off: there is deliberately no unencrypted path in this zome.
#[hdk_extern]
pub fn publish_sealed(input: PublishInput) -> ExternResult<ActionHash> {
    if input.reference.is_empty() || input.reference.len() > MAX_REFERENCE_BYTES {
        return Err(err("INVALID_INPUT", "reference length is out of range"));
    }
    let owner = me()?;
    let facts = facts()?;
    let (epoch, key_ref) = held_keys(&facts, &owner)
        .pop()
        .ok_or_else(|| err("NOT_FOUND", "sharing is not enabled"))?;
    unpublish(&facts, &input.reference)?;
    let payload = SerializedBytes::try_from(Payload {
        version: PAYLOAD_VERSION,
        owner: owner.clone(),
        epoch,
        kind: input.kind,
        body: input.body,
    })
    .map_err(|e| wasm_error!(e))?;
    let sealed = x_salsa20_poly1305_encrypt(key_ref, pad(payload.bytes())?.into())?;
    let record = create_entry(EntryTypes::SealedRecord(SealedRecord { epoch, sealed }))?;
    let link = create_link(owner, record.clone(), link_type_of(input.kind), ())?;
    remember(PrivateFact::Published {
        record: record.clone(),
        link,
        reference: input.reference,
    })?;
    Ok(record)
}

fn link_type_of(kind: SealedKind) -> LinkTypes {
    match kind {
        SealedKind::Activity => LinkTypes::OwnerToSealed,
        SealedKind::Profile => LinkTypes::OwnerToSealedProfile,
    }
}

/// Stop sharing one item. Followers who already fetched it may keep a copy. Idempotent.
#[hdk_extern]
pub fn withdraw_sealed(reference: serde_bytes::ByteBuf) -> ExternResult<()> {
    unpublish(&facts()?, &reference)
}

/// References of every item this agent currently shares.
#[hdk_extern]
pub fn list_published(_: ()) -> ExternResult<Vec<serde_bytes::ByteBuf>> {
    Ok(published(&facts()?)
        .into_iter()
        .map(|(reference, ..)| serde_bytes::ByteBuf::from(reference))
        .collect())
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Opened {
    pub kind: SealedKind,
    #[serde(with = "serde_bytes")]
    pub body: Vec<u8>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SealedView {
    pub record: ActionHash,
    pub entry_hash: EntryHash,
    pub created_at: Timestamp,
    pub epoch: u32,
    /// `None` when this agent holds no key for it, or it is not genuine.
    pub opened: Option<Opened>,
}

fn open(
    record: &SealedRecord,
    author: &AgentPubKey,
    key_ref: XSalsa20Poly1305KeyRef,
) -> ExternResult<Option<Opened>> {
    let Some(padded) = x_salsa20_poly1305_decrypt(key_ref, record.sealed.clone())? else {
        return Ok(None);
    };
    let Some(bytes) = unpad(padded.as_ref()) else {
        return Ok(None);
    };
    let Ok(payload) = Payload::try_from(SerializedBytes::from(UnsafeBytes::from(bytes.to_vec())))
    else {
        return Ok(None);
    };
    let genuine = payload.version == PAYLOAD_VERSION
        && &payload.owner == author
        && payload.epoch == record.epoch;
    Ok(genuine.then_some(Opened {
        kind: payload.kind,
        body: payload.body,
    }))
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ListSealedInput {
    pub owner: AgentPubKey,
    pub kind: SealedKind,
    pub limit: u32,
}

/// `owner`'s newest sealed records of one kind, opened where this agent holds the key. Call
/// `collect_keys` first. Opened content is untrusted input: no peer has validated it.
#[hdk_extern]
pub fn list_sealed(input: ListSealedInput) -> ExternResult<Vec<SealedView>> {
    let ListSealedInput { owner, kind, limit } = input;
    if limit == 0 || limit as usize > MAX_LISTED {
        return Err(err("INVALID_INPUT", "limit is out of range"));
    }
    let keys = held_keys(&facts()?, &owner);
    let query = LinkQuery::try_new(owner.clone(), link_type_of(kind))?.author(owner.clone());
    let mut links = get_links(query, GetStrategy::Network)?;
    links.sort_by_key(|l| std::cmp::Reverse((l.timestamp, l.create_link_hash.clone())));
    let mut out = Vec::new();
    for link in links.into_iter().take(limit as usize) {
        let Some(hash) = link.target.into_action_hash() else {
            continue;
        };
        let Some(record) = get(hash.clone(), GetOptions::network())? else {
            continue;
        };
        let (Some(sealed), Some(entry_hash)) = (
            app_entry::<SealedRecord>(&record)?,
            record.action().entry_hash().cloned(),
        ) else {
            continue;
        };
        let key_ref = keys
            .iter()
            .find(|(e, _)| *e == sealed.epoch)
            .map(|(_, k)| k.clone());
        let opened = match key_ref {
            Some(key_ref) => open(&sealed, record.action().author(), key_ref)?,
            None => None,
        }
        .filter(|o| o.kind == kind);
        out.push(SealedView {
            record: hash,
            entry_hash,
            created_at: record.action().timestamp(),
            epoch: sealed.epoch,
            opened,
        });
    }
    Ok(out)
}

// --------------------------------------------------------- test-only probe ---

/// Raw access for tests: what a modified client could try.
#[cfg(feature = "probe")]
mod probe {
    use super::*;

    /// Try every key this agent holds for anyone against `record`, ignoring its epoch.
    /// Returns `(keys tried, keys that decrypted it)`.
    #[hdk_extern]
    pub fn probe_try_all_keys(record: ActionHash) -> ExternResult<(u32, u32)> {
        let record =
            get(record, GetOptions::network())?.ok_or_else(|| err("NOT_FOUND", "no record"))?;
        let sealed: SealedRecord =
            app_entry(&record)?.ok_or_else(|| err("NOT_FOUND", "no entry"))?;
        let (mut tried, mut opened) = (0, 0);
        for fact in facts()? {
            if let PrivateFact::HeldKey { key_ref, .. } = fact {
                tried += 1;
                if x_salsa20_poly1305_decrypt(key_ref, sealed.sealed.clone())?.is_some() {
                    opened += 1;
                }
            }
        }
        Ok((tried, opened))
    }

    /// Republish someone else's ciphertext as this agent's own record.
    #[hdk_extern]
    pub fn probe_copy_sealed(record: ActionHash) -> ExternResult<ActionHash> {
        let record =
            get(record, GetOptions::network())?.ok_or_else(|| err("NOT_FOUND", "no record"))?;
        let sealed: SealedRecord =
            app_entry(&record)?.ok_or_else(|| err("NOT_FOUND", "no entry"))?;
        let hash = create_entry(EntryTypes::SealedRecord(sealed))?;
        create_link(me()?, hash.clone(), LinkTypes::OwnerToSealed, ())?;
        Ok(hash)
    }

    /// Put an envelope or record on another athlete's index.
    #[hdk_extern]
    pub fn probe_link_onto(input: (AgentPubKey, ActionHash)) -> ExternResult<ActionHash> {
        create_link(input.0, input.1, LinkTypes::OwnerToSealed, ())
    }

    #[hdk_extern]
    pub fn probe_unpadded(_: ()) -> ExternResult<ActionHash> {
        let nonce: [u8; 24] = [7; 24];
        create_entry(EntryTypes::SealedRecord(SealedRecord {
            epoch: 1,
            sealed: XSalsa20Poly1305EncryptedData::new(nonce.into(), vec![0; 100]),
        }))
    }

    /// A request whose sealed mailbox is garbage.
    #[hdk_extern]
    pub fn probe_garbage_request(owner: AgentPubKey) -> ExternResult<ActionHash> {
        let owner_key = sharing_key_of(&owner)?.ok_or_else(|| err("NOT_FOUND", "no key"))?;
        let request = create_entry(EntryTypes::AccessRequest(AccessRequest {
            owner: owner.clone(),
            owner_key,
            requester_key: ensure_sharing_key()?,
            sealed_mailbox: padding_slot()?.sealed_key,
        }))?;
        create_link(owner, request.clone(), LinkTypes::OwnerToRequest, ())?;
        Ok(request)
    }

    /// Everything a stranger can fetch for a record, as raw entry bytes.
    #[hdk_extern]
    pub fn probe_raw(record: ActionHash) -> ExternResult<Option<Record>> {
        get(record, GetOptions::network())
    }

    /// Seal the current key to `n` extra made-up members, to time large audiences.
    #[hdk_extern]
    pub fn probe_big_rotation(n: u32) -> ExternResult<()> {
        let facts = facts()?;
        let mut audience = members(&facts);
        let key = ensure_sharing_key()?;
        let follower = me()?;
        for _ in 0..n {
            audience.push(Member {
                follower: follower.clone(),
                key,
                mailbox: random(MAILBOX_BYTES as u32)?,
            });
        }
        let (epoch, key_ref) = new_epoch(&facts)?;
        publish_envelopes(epoch, &key_ref, &audience)
    }
}
