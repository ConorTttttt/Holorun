import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Lock, RefreshCw, Users } from 'lucide-react';
import type { AgentPubKeyB64, FollowRequest } from '../domain/types';
import { userSafeMessage } from '../holochain/errors';
import { useApp } from '../repositories/AppContext';
import { AthleteAvatar } from './AthleteAvatar';
import { useRequestGuard } from './useRequestGuard';

type Confirming = 'private' | 'public' | AgentPubKeyB64 | null;

const buttonBase =
  'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50';
const plainButton = `${buttonBase} border border-[#CBD5E1] dark:border-[#25313D] text-[#0F172A] dark:text-[#F1F5F9]`;
const primaryButton = `${buttonBase} bg-[#FF6B35] hover:bg-[#FF7E4F] font-semibold text-[#0B1015]`;

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Network Mode: private profile switch, follow requests and approved followers. */
export function FollowerSharingPanel() {
  const { holochainRepository, followerSharing, currentProfile, dataVersion, showToast } = useApp();
  const [requests, setRequests] = useState<FollowRequest[]>([]);
  const [followers, setFollowers] = useState<AgentPubKeyB64[]>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const beginRequest = useRequestGuard();
  const enabled = followerSharing?.enabled ?? false;
  const isPrivate = followerSharing?.privateProfile ?? false;

  const load = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!enabled) return;
    setLoading(true);
    try {
      const [nextRequests, nextFollowers, profiles] = await Promise.all([
        holochainRepository.listFollowRequests(),
        holochainRepository.listApprovedFollowers(),
        holochainRepository.listProfiles(),
      ]);
      if (!isCurrent()) return;
      setRequests(nextRequests);
      setFollowers(nextFollowers);
      setNames(new Map(profiles.map((p) => [p.meta.author, p.entry.displayName])));
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(userSafeMessage(err, 'Unable to load your followers.'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [beginRequest, enabled, holochainRepository]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const run = async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setConfirming(null);
      showToast(done);
    } catch (err) {
      setError(userSafeMessage(err, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
      void load();
    }
  };

  /** Names are chosen by their owners and are not unique, so the key is always shown too. */
  const athlete = (agent: AgentPubKeyB64) => {
    const name = names.get(agent) ?? 'Athlete without a profile';
    return (
      <>
        <AthleteAvatar name={name} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9] truncate">{name}</div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-mono truncate" title={agent}>
            {agent.slice(0, 12)}…{agent.slice(-6)}
          </div>
        </div>
      </>
    );
  };

  if (!followerSharing) return null;

  return (
    <section
      data-testid="follower-sharing"
      className="rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] p-5 sm:p-6 space-y-5"
    >
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          <Lock className="h-4 w-4 text-[#2DD4BF]" aria-hidden="true" />
          Privacy &amp; Followers
        </h2>
        <p className="mt-1 text-xs text-[#64748B] dark:text-[#94A3B8]">
          Activities you share with followers are encrypted. Only people you approve can open them.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-[#E2E8F0] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div id="private-profile-label" className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Private profile
            </div>
            <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
              {isPrivate
                ? 'On. Everyone sees your name only. Approved followers see your full profile.'
                : 'Off. Anyone on the network can see your profile.'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isPrivate}
            aria-labelledby="private-profile-label"
            data-testid="private-profile-switch"
            disabled={busy || !currentProfile}
            onClick={() => setConfirming(isPrivate ? 'public' : 'private')}
            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
              isPrivate ? 'bg-[#2DD4BF]' : 'bg-[#CBD5E1] dark:bg-[#364758]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${isPrivate ? 'translate-x-5' : ''}`}
            />
          </button>
        </div>
        {!currentProfile && (
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">Create your athlete profile below first.</p>
        )}

        {confirming === 'private' && (
          <div data-testid="private-profile-confirm" className="space-y-2 border-t border-[#E2E8F0] dark:border-[#25313D] pt-3">
            <ul className="list-disc pl-4 space-y-1 text-xs text-[#475569] dark:text-[#94A3B8]">
              <li>Your bio, location, picture and sports are hidden from people you have not approved.</li>
              <li>New followers have to ask, and you cannot publish new public activities.</li>
              <li>Your name, clubs, kudos, comments and who you follow publicly stay visible.</li>
              <li>Activities that are already public stay public until you change them.</li>
            </ul>
            <Warning>Other peers may keep copies of what was public before. Those cannot be erased.</Warning>
            <div className="flex gap-2">
              <button
                type="button"
                className={primaryButton}
                data-testid="private-profile-confirm-button"
                disabled={busy}
                onClick={() => void run(() => holochainRepository.setPrivateProfile(true), 'Your profile is now private.')}
              >
                {busy ? 'Saving…' : 'Make my profile private'}
              </button>
              <button type="button" className={plainButton} disabled={busy} onClick={() => setConfirming(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {confirming === 'public' && (
          <div data-testid="public-profile-confirm" className="space-y-2 border-t border-[#E2E8F0] dark:border-[#25313D] pt-3">
            <Warning>
              Your bio, location, picture and sports will be published. Any peer can read and keep a copy, even if you
              go private again. Activities shared with followers stay encrypted.
            </Warning>
            <div className="flex gap-2">
              <button
                type="button"
                className={primaryButton}
                data-testid="public-profile-confirm-button"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => holochainRepository.setPrivateProfile(false, { confirmPublic: true }),
                    'Your profile is now public.',
                  )
                }
              >
                {busy ? 'Saving…' : 'Publish my profile'}
              </button>
              <button type="button" className={plainButton} disabled={busy} onClick={() => setConfirming(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {!enabled ? (
        <div className="space-y-2">
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            You can also keep a public profile and share single activities with followers. Turning this on lets people
            ask for access. Nothing is shared until you choose “Followers” on an activity.
          </p>
          <button
            type="button"
            className={plainButton}
            data-testid="enable-follower-sharing"
            disabled={busy}
            onClick={() => void run(() => holochainRepository.enableFollowerSharing(), 'Sharing with followers is on.')}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            Turn on sharing with followers
          </button>
        </div>
      ) : (
        <>
          <div data-testid="follow-requests" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                Follow requests ({requests.length})
              </h3>
              <button type="button" className={plainButton} disabled={loading} onClick={() => void load()}>
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Check for new
              </button>
            </div>
            {requests.length === 0 ? (
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">No one is waiting for an answer.</p>
            ) : (
              <>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                  Approving someone lets them open everything you share with followers, including earlier activities.
                  Anyone can pick any name, so check that it is really them.
                </p>
                <ul className="space-y-2">
                  {requests.map((r) => (
                    <li
                      key={r.request}
                      data-testid="follow-request"
                      className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] px-3 py-2"
                    >
                      {athlete(r.requester)}
                      <button
                        type="button"
                        className={primaryButton}
                        disabled={busy}
                        onClick={() => void run(() => holochainRepository.approveFollowRequest(r.request), 'Follower approved.')}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className={plainButton}
                        disabled={busy}
                        onClick={() => void run(() => holochainRepository.dismissFollowRequest(r.request), 'Request ignored.')}
                      >
                        Ignore
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          <div data-testid="approved-followers" className="space-y-2">
            <h3 className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Approved followers ({followers.length})
            </h3>
            {followers.length === 0 ? (
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                Nobody yet. Only you can open what you share with followers.
              </p>
            ) : (
              <ul className="space-y-2">
                {followers.map((agent) => (
                  <li
                    key={agent}
                    data-testid="approved-follower"
                    className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E2E8F0] dark:border-[#25313D] px-3 py-2"
                  >
                    {athlete(agent)}
                    {confirming === agent ? (
                      <div className="basis-full space-y-2">
                        <Warning>
                          They will not be able to open anything you share from now on. They can still open everything
                          you shared before, and your public posts.
                        </Warning>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            data-testid="remove-follower-confirm"
                            className={`${buttonBase} bg-red-600 hover:bg-red-700 font-semibold text-white`}
                            disabled={busy}
                            onClick={() => void run(() => holochainRepository.removeApprovedFollower(agent), 'Follower removed.')}
                          >
                            {busy ? 'Removing…' : 'Remove follower'}
                          </button>
                          <button type="button" className={plainButton} disabled={busy} onClick={() => setConfirming(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" className={plainButton} disabled={busy} onClick={() => setConfirming(agent)}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
