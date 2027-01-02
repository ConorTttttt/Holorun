import React, { useEffect, useState } from 'react';
import {
  ChevronRight,
  Globe,
  Heart,
  Lock,
  MessageSquare,
  Send,
} from 'lucide-react';
import {
  formatDistance,
  formatDuration,
  formatElevation,
  formatPaceOrSpeed,
  formatRelativeDate,
  getActivityTypeLabel,
  isPaceSport,
} from '../domain/analytics';
import type {
  AgentPubKeyB64,
  AthleteProfileEntry,
  CommentRecord,
  FeedItem,
  HolochainRecord,
} from '../domain/types';
import { useApp } from '../repositories/AppContext';
import { getEntrySyncStatus } from './syncStatus';
import { userSafeMessage } from '../holochain/errors';
import { AthleteActionsMenu } from './AthleteActionsMenu';
import { AthleteAvatar } from './AthleteAvatar';
import { FollowLabel } from './FollowLabel';
import { RoutePolylineSvg } from './RoutePolylineSvg';
import { SportIcon } from './SportIcon';

interface ActivityFeedCardProps {
  item: FeedItem;
  isFollowingAuthor: boolean;
  /** A follow request is waiting for this athlete's approval. */
  hasRequestedAuthor?: boolean;
  profilesByAgent: Map<string, HolochainRecord<AthleteProfileEntry>>;
  onToggleFollow: (agent: AgentPubKeyB64) => Promise<void>;
  onToggleKudos: (item: FeedItem) => Promise<void>;
}

export function ActivityFeedCard({
  item,
  isFollowingAuthor,
  hasRequestedAuthor = false,
  profilesByAgent,
  onToggleFollow,
  onToggleKudos,
}: ActivityFeedCardProps) {
  const { currentAgent, backendMode, unit, openActivityDetail, repository, showToast, hiddenByAgent } =
    useApp();
  const { record, authorProfile, kudos, commentCount, isDemoData } = item;
  const { entry, meta } = record;

  const isOwnActivity = currentAgent === meta.author;
  const hasGivenKudos = Boolean(currentAgent && kudos.some((k) => k.author === currentAgent));

  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [commentsLoaded, setCommentsLoaded] = useState(false);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentBody, setCommentBody] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);

  // In Network Mode the total comes from the zome and still counts blocked athletes, until the
  // comments themselves are loaded.
  const shownCommentCount = commentsLoaded ? comments.length : commentCount;
  const commentsHidden =
    commentsLoaded &&
    commentCount > comments.length &&
    [...hiddenByAgent.values()].some((a) => a.level === 'blocked');

  const authorName = authorProfile?.entry.displayName ?? 'TrailMesh Athlete';
  const syncStatus = getEntrySyncStatus(entry, backendMode);
  const mapHiddenInFeed = !isOwnActivity && Boolean(entry.hideMap);
  // Kudos and comments attach to PUBLIC records only (they are public links/entries).
  const socialAvailable = backendMode === 'local_demo' || entry.sharingStatus === 'published';

  useEffect(() => {
    if (!commentsOpen) return;
    let cancelled = false;
    setLoadingComments(true);
    repository
      .listComments(meta.originalActionHash)
      .then((list) => {
        if (cancelled) return;
        setComments(list);
        setCommentsLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setComments([]);
        setCommentsLoaded(false);
      })
      .finally(() => {
        if (!cancelled) setLoadingComments(false);
      });
    return () => {
      cancelled = true;
    };
  }, [commentsOpen, commentCount, meta.originalActionHash, repository]);

  const handleAddComment = async (ev: React.FormEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!commentBody.trim()) return;
    setSubmittingComment(true);
    try {
      const created = await repository.addComment(meta.originalActionHash, commentBody);
      setComments((prev) => [...prev, created]);
      setCommentBody('');
      showToast('Comment posted.');
    } catch (err) {
      showToast(userSafeMessage(err, 'Unable to add comment.'));
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleOpenDetail = () => {
    openActivityDetail(meta.originalActionHash);
  };

  const handleCardKeyDown = (ev: React.KeyboardEvent<HTMLElement>) => {
    if (ev.target !== ev.currentTarget) return;
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      handleOpenDetail();
    }
  };

  return (
    <article
      data-testid="feed-card"
      data-activity-hash={meta.originalActionHash}
      tabIndex={0}
      role="link"
      aria-label={`Open ${entry.title} by ${authorName}`}
      onClick={handleOpenDetail}
      onKeyDown={handleCardKeyDown}
      className="group rounded-2xl border border-[#E2E8F0] dark:border-[#25313D] bg-white dark:bg-[#141C24] hover:border-[#FF6B35]/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6B35] p-4 sm:p-5 transition-colors cursor-pointer"
    >
      {/* Row 1: Athlete Identity, Sport & Timestamp (unencumbered on mobile) */}
      <div className="flex items-start gap-3">
        <AthleteAvatar name={authorName} avatarUrl={authorProfile?.entry.avatarUrl} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F5F9] leading-snug">
              {authorName}
            </span>
            {isDemoData && (
              <span className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                · Demo
              </span>
            )}
          </div>
          <div className="flex items-center gap-x-1.5 gap-y-0.5 text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 flex-wrap">
            <span className="inline-flex items-center gap-1 text-[#334155] dark:text-[#CBD5E1] font-medium">
              <SportIcon type={entry.activityType} className="h-3.5 w-3.5 text-[#FF6B35]" />
              {getActivityTypeLabel(entry.activityType)}
            </span>
            <span aria-hidden="true">·</span>
            <time dateTime={new Date(entry.startedAt).toISOString()}>
              {formatRelativeDate(entry.startedAt)}
            </time>
            {authorProfile?.entry.location && (
              <>
                <span aria-hidden="true">·</span>
                <span>{authorProfile.entry.location}</span>
              </>
            )}
          </div>
        </div>
        <AthleteActionsMenu agent={meta.author} name={authorName} />
      </div>

      {/* Row 2: Dedicated Secondary Row for Honest Sync/Visibility Status & Follow Button */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${
              syncStatus.isPrivate
                ? 'border-[#2DD4BF]/35 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]'
                : 'border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] text-[#475569] dark:text-[#94A3B8]'
            }`}
          >
            {syncStatus.isPrivate ? (
              <Lock className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Globe className="h-3 w-3" aria-hidden="true" />
            )}
            {syncStatus.shortLabel}
          </span>
          {entry.editedTotals && (
            <span className="inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              Edited totals
            </span>
          )}
        </div>

        {!isOwnActivity && (
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              void onToggleFollow(meta.author);
            }}
            aria-label={
              isFollowingAuthor
                ? `Unfollow ${authorName}`
                : hasRequestedAuthor
                  ? `Withdraw follow request to ${authorName}`
                  : `Follow ${authorName}`
            }
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              isFollowingAuthor || hasRequestedAuthor
                ? 'border-[#CBD5E1] dark:border-[#25313D] text-[#475569] dark:text-[#94A3B8] hover:border-[#FF6B35]/50 hover:text-[#0F172A] dark:hover:text-[#F1F5F9]'
                : 'border-[#FF6B35]/50 bg-[#FF6B35]/10 text-[#D94E1F] dark:text-[#FF8559] hover:bg-[#FF6B35]/20'
            }`}
          >
            <FollowLabel following={isFollowingAuthor} requested={hasRequestedAuthor} />
          </button>
        )}
      </div>

      {/* Title & Description */}
      <div className="mt-3">
        <h3 className="text-base sm:text-lg font-bold tracking-tight text-[#0F172A] dark:text-[#F1F5F9] group-hover:text-[#D94E1F] dark:group-hover:text-[#FF8559] transition-colors">
          {entry.title}
        </h3>
        {entry.description && (
          <p className="mt-1 text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed line-clamp-2">
            {entry.description}
          </p>
        )}
      </div>

      {/* Metrics Strip */}
      <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-y border-[#E2E8F0] dark:border-[#25313D]">
        <div>
          <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">Distance</div>
          <div className="text-base sm:text-[17px] font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatDistance(entry.distanceMetres, unit)}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">Moving Time</div>
          <div className="text-base sm:text-[17px] font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatDuration(entry.movingTimeSec)}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">Elevation Gain</div>
          <div className="text-base sm:text-[17px] font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatElevation(entry.elevationGainMetres, unit)}
          </div>
        </div>
        <div>
          <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
            {isPaceSport(entry.activityType) ? 'Avg Pace' : 'Avg Speed'}
          </div>
          <div className="text-base sm:text-[17px] font-bold text-[#0F172A] dark:text-[#F1F5F9] tabular-nums mt-0.5">
            {formatPaceOrSpeed(entry.avgSpeedMps, entry.activityType, unit)}
          </div>
        </div>
      </div>

      {/* Lightweight Inline SVG Route Preview (never mounts WebGL in feed) */}
      {(mapHiddenInFeed || (entry.publicRoutePoints && entry.publicRoutePoints.length >= 2)) && (
        <div className="mt-4">
          <RoutePolylineSvg
            points={entry.publicRoutePoints}
            segments={entry.publicRouteSegments}
            elevationProfile={entry.elevationProfile}
            hiddenByPrivacy={mapHiddenInFeed}
            height={152}
            label={`Shared route preview for ${entry.title}`}
            className="group-hover:border-[#FF6B35]/45 transition-colors"
          />
        </div>
      )}

      {/* Footer Actions: Kudos, Comments, Inspect */}
      <div className="mt-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              void onToggleKudos(item);
            }}
            disabled={!socialAvailable}
            title={socialAvailable ? undefined : 'Kudos are only available on published (public) activities'}
            data-testid="kudos-button"
            aria-pressed={hasGivenKudos}
            aria-label={`Give kudos to ${entry.title} (${kudos.length})`}
            className={`inline-flex items-center gap-1.5 min-h-[36px] rounded-xl border px-3 py-1.5 text-xs font-medium tabular-nums transition-colors cursor-pointer ${
              hasGivenKudos
                ? 'border-[#FF6B35]/50 bg-[#FF6B35]/12 text-[#D94E1F] dark:text-[#FF8559]'
                : 'border-[#E2E8F0] dark:border-[#25313D] text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:border-[#CBD5E1] dark:hover:border-[#364758]'
            }`}
          >
            <Heart
              className={`h-3.5 w-3.5 ${hasGivenKudos ? 'fill-[#FF6B35] text-[#FF6B35]' : ''}`}
              aria-hidden="true"
            />
            <span>Kudos</span>
            <span>{kudos.length}</span>
          </button>

          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              setCommentsOpen((prev) => !prev);
            }}
            disabled={!socialAvailable}
            title={socialAvailable ? undefined : 'Comments are only available on published (public) activities'}
            data-testid="comments-toggle"
            aria-expanded={commentsOpen}
            aria-label={`Toggle comments for ${entry.title} (${shownCommentCount})`}
            className={`inline-flex items-center gap-1.5 min-h-[36px] rounded-xl border px-3 py-1.5 text-xs font-medium tabular-nums transition-colors cursor-pointer ${
              commentsOpen
                ? 'border-[#2DD4BF]/50 bg-[#2DD4BF]/10 text-[#0F766E] dark:text-[#2DD4BF]'
                : 'border-[#E2E8F0] dark:border-[#25313D] text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F1F5F9] hover:border-[#CBD5E1] dark:hover:border-[#364758]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Comments</span>
            <span>{shownCommentCount}</span>
          </button>
        </div>

        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#475569] dark:text-[#94A3B8] group-hover:text-[#D94E1F] dark:group-hover:text-[#FF8559] transition-colors">
          <span>View Details</span>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </div>

      {/* Expandable Comments Drawer */}
      {commentsOpen && (
        <div
          onClick={(ev) => ev.stopPropagation()}
          className="mt-4 pt-4 border-t border-[#E2E8F0] dark:border-[#25313D] space-y-3 cursor-default"
        >
          {loadingComments ? (
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">Loading comments...</p>
          ) : comments.length === 0 ? (
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              No comments yet. Leave a note for {authorName.split(' ')[0]}.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {comments.map((comment) => {
                const cProfile = profilesByAgent.get(comment.meta.author);
                const cName = cProfile?.entry.displayName ?? 'Athlete';
                return (
                  <li
                    key={comment.meta.originalActionHash}
                    className="flex items-start gap-2.5 text-sm"
                  >
                    <AthleteAvatar name={cName} avatarUrl={cProfile?.entry.avatarUrl} size="sm" />
                    <div className="min-w-0 flex-1 rounded-xl bg-[#F8FAFC] dark:bg-[#0B1015] border border-[#E2E8F0] dark:border-[#25313D] px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                          {cName}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                          {formatRelativeDate(comment.meta.createdAt)}
                          <AthleteActionsMenu agent={comment.meta.author} name={cName} />
                        </span>
                      </div>
                      <p className="text-xs text-[#334155] dark:text-[#CBD5E1] mt-1 leading-relaxed">
                        {comment.entry.body}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {commentsHidden && (
            <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
              Comments from athletes you blocked are hidden.
            </p>
          )}

          <form onSubmit={handleAddComment} data-testid="comment-form" className="flex items-center gap-2">
            <input
              type="text"
              value={commentBody}
              onChange={(ev) => setCommentBody(ev.target.value)}
              placeholder="Write a comment..."
              aria-label={`Add a comment to ${entry.title}`}
              className="flex-1 rounded-xl border border-[#CBD5E1] dark:border-[#25313D] bg-[#F8FAFC] dark:bg-[#0B1015] px-3 py-2 text-xs text-[#0F172A] dark:text-[#F1F5F9] placeholder:text-[#94A3B8]/65 focus:border-[#FF6B35] focus:outline-none"
            />
            <button
              type="submit"
              disabled={submittingComment || !commentBody.trim()}
              aria-label="Post comment"
              className="inline-flex items-center gap-1 rounded-xl bg-[#FF6B35] hover:bg-[#FF7E4F] disabled:opacity-50 px-3 py-2 text-xs font-semibold text-[#0B1015] transition-colors cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              Post
            </button>
          </form>
        </div>
      )}
    </article>
  );
}
