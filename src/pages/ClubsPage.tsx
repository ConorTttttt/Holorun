import React, { useCallback, useEffect, useState } from 'react';
import { MapPin, Milestone, Plus, Shield, Users } from 'lucide-react';
import { getActivityTypeLabel } from '../domain/analytics';
import { ALL_ACTIVITY_TYPES, type ActionHashB64, type ActivityType, type ClubEntry, type HolochainRecord } from '../domain/types';
import { useRequestGuard } from '../components/useRequestGuard';
import { userSafeMessage } from '../holochain/errors';
import { useApp } from '../repositories/AppContext';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { SportIcon } from '../components/SportIcon';

export function ClubsPage() {
  const { repository, backendMode, isRepositoryReady, activeDemoHub, dataVersion, showToast } = useApp();
  const [clubs, setClubs] = useState<Array<HolochainRecord<ClubEntry>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [sport, setSport] = useState<ActivityType>('running');
  const [busyHash, setBusyHash] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const beginRequest = useRequestGuard();
  const isNetwork = backendMode === 'holochain_network';

  const loadClubs = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isRepositoryReady) {
      setClubs([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await repository.listClubs();
      if (!isCurrent()) return;
      setClubs([...list].sort((a, b) => a.entry.name.localeCompare(b.entry.name)));
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load clubs.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, isRepositoryReady, repository]);

  const handleCreate = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      await repository.createClub({ name, description, location, sport });
      setName('');
      setDescription('');
      setLocation('');
      setCreateOpen(false);
      showToast(isNetwork ? 'Club published to the network.' : 'Club created locally.');
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to create club.'));
    } finally {
      setCreating(false);
    }
  };

  const handleMembership = async (club: HolochainRecord<ClubEntry>) => {
    const hash: ActionHashB64 = club.meta.originalActionHash;
    setBusyHash(hash);
    try {
      const updated = club.entry.isMember ? await repository.leaveClub(hash) : await repository.joinClub(hash);
      setClubs((prev) => prev.map((c) => (c.meta.originalActionHash === hash ? updated : c)));
      showToast(updated.entry.isMember ? `Joined ${club.entry.name}` : `Left ${club.entry.name}`);
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to update club membership.'));
    } finally {
      setBusyHash(null);
    }
  };

  useEffect(() => {
    void loadClubs();
  }, [loadClubs, dataVersion]);

  if (!isRepositoryReady) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Clubs</h1>
        <HolochainDisconnectedState />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9]">
            Clubs
          </h1>
          <p className="text-sm text-[#64748B] dark:text-[#94A3B8] mt-0.5">
            {isNetwork
              ? 'Public club directory on your TrailMesh network. Club names, descriptions and member lists are public.'
              : <>Local club previews dynamically seeded for{' '}
                {activeDemoHub ? `${activeDemoHub.name} (${activeDemoHub.region})` : 'your demo region'}.</>}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {!isNetwork && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
              <Milestone className="h-4 w-4" aria-hidden="true" />
              Interactive Club DNAs scheduled for v0.5
            </span>
          )}
          <button
            type="button"
            data-testid="club-create-open"
            onClick={() => setCreateOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] px-3.5 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Club
          </button>
        </div>
      </div>

      {createOpen && (
        <form
          onSubmit={handleCreate}
          data-testid="club-create-form"
          className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 grid grid-cols-1 md:grid-cols-2 gap-3"
        >
          <label className="text-xs font-medium text-[#475569] dark:text-[#94A3B8] space-y-1">
            <span>Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              required
              className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-transparent px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9]"
            />
          </label>
          <label className="text-xs font-medium text-[#475569] dark:text-[#94A3B8] space-y-1">
            <span>Location</span>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              maxLength={80}
              className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-transparent px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9]"
            />
          </label>
          <label className="text-xs font-medium text-[#475569] dark:text-[#94A3B8] space-y-1 md:col-span-2">
            <span>Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={1000}
              rows={2}
              className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-transparent px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9]"
            />
          </label>
          <label className="text-xs font-medium text-[#475569] dark:text-[#94A3B8] space-y-1">
            <span>Sport</span>
            <select
              value={sport}
              onChange={(e) => setSport(e.target.value as ActivityType)}
              className="w-full rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-white dark:bg-[#141C24] px-3 py-2 text-sm text-[#0F172A] dark:text-[#F1F5F9]"
            >
              {ALL_ACTIVITY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {getActivityTypeLabel(t)}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end justify-end gap-2">
            {isNetwork && (
              <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mr-auto">
                Publishing a club is public and cannot be fully retracted from peers.
              </span>
            )}
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-xl border border-[#CBD5E1] dark:border-[#25313D] px-3.5 py-2 text-sm cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating || !name.trim()}
              data-testid="club-create-submit"
              className="rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-3.5 py-2 text-sm font-semibold text-[#0B1015] cursor-pointer"
            >
              {creating ? 'Creating…' : 'Create Club'}
            </button>
          </div>
        </form>
      )}

      {error ? (
        <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-6 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : !loading && clubs.length === 0 ? (
        <div className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-8 text-center text-sm text-[#64748B] dark:text-[#94A3B8]">
          No clubs found yet. Create one to start a public club directory entry.
        </div>
      ) : loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-44 rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {clubs.map((club) => (
            <article
              key={club.meta.originalActionHash}
              data-testid="club-card"
              className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#334155] dark:text-[#CBD5E1]">
                    <SportIcon type={club.entry.sport} className="h-3.5 w-3.5 text-[#FF6B35]" />
                    {getActivityTypeLabel(club.entry.sport)}
                  </span>
                  {isNetwork ? (
                    club.entry.isMember ? <span className="text-[#0F766E] dark:text-[#2DD4BF] font-medium">Member</span> : null
                  ) : (
                    <span>Demo Preview</span>
                  )}
                </div>
                <h2 className="mt-2 text-lg font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                  {club.entry.name}
                </h2>
                <p className="mt-1.5 text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                  {club.entry.description}
                </p>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] dark:border-[#25313D] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5 text-[#FF6B35]" aria-hidden="true" />
                    {club.entry.location}
                  </span>
                  <span className="inline-flex items-center gap-1 tabular-nums font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                    <Users className="h-3.5 w-3.5 text-[#2DD4BF]" aria-hidden="true" />
                    {club.entry.memberCount} members
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="club-membership-button"
                  disabled={busyHash === club.meta.originalActionHash}
                  onClick={() => void handleMembership(club)}
                  className={`w-full rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                    club.entry.isMember
                      ? 'border-[#CBD5E1] dark:border-[#25313D] text-[#475569] dark:text-[#94A3B8]'
                      : 'border-[#FF6B35]/50 bg-[#FF6B35]/10 text-[#D94E1F] dark:text-[#FF8559]'
                  }`}
                >
                  {club.entry.isMember ? 'Leave club' : 'Join club'}
                </button>
                {club.entry.networkSeed && (
                  <div className="text-[11px] font-mono text-[#64748B] dark:text-[#94A3B8] truncate">
                    Planned DNA Seed: {club.entry.networkSeed}
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <section className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-6">
        <div className="flex items-start gap-3">
          <Shield className="h-5 w-5 text-[#2DD4BF] mt-0.5 shrink-0" aria-hidden="true" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              How Clubs Work in Holochain {isNetwork ? '' : '(v0.5)'}
            </h2>
            {isNetwork && (
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed max-w-3xl">
                In this release clubs are public directory entries with public membership links.
                Club-only activity sharing is not available yet: activities marked “Club” are kept
                private on your source chain and are never published.
              </p>
            )}
            <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed max-w-3xl">
              Each TrailMesh club will operate as an isolated cloned Holochain DNA with its own unique <code className="font-mono text-xs">networkSeed</code> and membrane proof. Club-only rides, group events, and member lists stay strictly within the club&apos;s peer group rather than on a centralised platform server.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
