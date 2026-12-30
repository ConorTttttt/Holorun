import { Clock, UserCheck, UserPlus } from 'lucide-react';

/** Icon and text of a follow button. A private athlete has to approve a request first. */
export function FollowLabel({ following, requested }: { following: boolean; requested: boolean }) {
  const Icon = following ? UserCheck : requested ? Clock : UserPlus;
  return (
    <>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {following ? 'Following' : requested ? 'Requested' : 'Follow'}
    </>
  );
}

export function followToast(name: string, nowOn: boolean, following: boolean): string {
  if (!nowOn) return `Unfollowed ${name}`;
  return following ? `Following ${name}` : `Request sent. ${name} has to approve it.`;
}
