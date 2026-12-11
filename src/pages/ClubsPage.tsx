import { useCallback, useEffect, useState } from 'react';
import { MapPin, Milestone, Shield, Users } from 'lucide-react';
import { getActivityTypeLabel } from '../domain/analytics';
import type { ClubEntry, HolochainRecord } from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { HolochainDisconnectedState } from '../components/HolochainDisconnectedState';
import { SportIcon } from '../components/SportIcon';

export function ClubsPage() {
  const { repository, backendMode, activeDemoHub, dataVersion } = useApp();
  const [clubs, setClubs] = useState<Array<HolochainRecord<ClubEntry>>>([]);
  const [loading, setLoading] = useState(true);

  const loadClubs = useCallback(async () => {
    if (backendMode !== 'local_demo') {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await repository.listClubs();
      setClubs(list);
    } finally {
      setLoading(false);
    }
  }, [backendMode, repository]);

  useEffect(() => {
    void loadClubs();
  }, [loadClubs, dataVersion]);

  if (backendMode === 'holochain_network') {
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
            Local club previews dynamically seeded for{' '}
            {activeDemoHub ? `${activeDemoHub.name} (${activeDemoHub.region})` : 'your demo region'}.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF]">
          <Milestone className="h-4 w-4" aria-hidden="true" />
          Interactive Club DNAs scheduled for v0.5
        </span>
      </div>

      {loading ? (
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
              className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#334155] dark:text-[#CBD5E1]">
                    <SportIcon type={club.entry.sport} className="h-3.5 w-3.5 text-[#FF6B35]" />
                    {getActivityTypeLabel(club.entry.sport)}
                  </span>
                  <span>Demo Preview</span>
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
              How Clubs Work in Holochain (v0.5)
            </h2>
            <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed max-w-3xl">
              Each TrailMesh club will operate as an isolated cloned Holochain DNA with its own unique <code className="font-mono text-xs">networkSeed</code> and membrane proof. Club-only rides, group events, and member lists stay strictly within the club&apos;s peer group rather than on a centralised platform server.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
