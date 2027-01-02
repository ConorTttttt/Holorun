import type { AgentPubKeyB64 } from '../domain/types';
import type { FitnessRepository } from './FitnessRepository';
import type { HolochainFitnessRepository } from './HolochainFitnessRepository';

type FollowerAccess = Pick<HolochainFitnessRepository, 'listApprovedFollowers' | 'removeApprovedFollower'>;

/** What could not be ended; the block itself holds either way. */
export interface UnfinishedBlock {
  /** They may still open what the user shares with followers. */
  stillFollower: boolean;
  /** The user may still follow them, or still have a follow request waiting with them. */
  stillFollowing: boolean;
}

/**
 * Network side of a block: stops sharing with `agent`, then unfollows them and takes back any
 * follow request. Each part runs even if the other fails. `access` is null in demo mode.
 */
export async function endRelationship(
  repository: Pick<FitnessRepository, 'getCurrentAgent' | 'listFollowing' | 'listRequestedFollows' | 'toggleFollow'>,
  access: FollowerAccess | null,
  agent: AgentPubKeyB64,
): Promise<UnfinishedBlock> {
  const result: UnfinishedBlock = { stillFollower: false, stillFollowing: false };
  if (access) {
    try {
      if ((await access.listApprovedFollowers()).includes(agent)) await access.removeApprovedFollower(agent);
    } catch {
      result.stillFollower = true;
    }
  }
  try {
    const following = await repository.listFollowing(await repository.getCurrentAgent());
    const requested = following.includes(agent) ? [] : await repository.listRequestedFollows();
    if (following.includes(agent) || requested.includes(agent)) await repository.toggleFollow(agent);
  } catch {
    result.stillFollowing = true;
  }
  return result;
}
