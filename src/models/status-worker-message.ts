import CombinedStatus from './combined-status';
import type { SlackProfile } from './slack-status';
import type { SlackAccountName, SlackPresence, SlackStatusKey } from './slack-status-command';

export const StatusWorkerRequestType = {
  REFRESH: 'refresh',
  PROFILE_UPDATE: 'profile_update',
  SET_SLACK_STATUS: 'set_slack_status'
} as const;

export const StatusWorkerResponseType = {
  STATUS_UPDATE: 'status_update',
  SLACK_STATUS_RESULT: 'slack_status_result'
} as const;

export type StatusWorkerRequest =
  | {
      type: typeof StatusWorkerRequestType.REFRESH;
      combinedStatus: CombinedStatus;
      refreshWorkProfile: boolean;
      refreshWorkPresence: boolean;
      refreshHomeProfile: boolean;
      refreshHomePresence: boolean;
    }
  | {
      type: typeof StatusWorkerRequestType.PROFILE_UPDATE;
      combinedStatus: CombinedStatus;
      account: SlackAccountName;
      profile: SlackProfile;
    }
  | {
      type: typeof StatusWorkerRequestType.SET_SLACK_STATUS;
      requestId: string;
      combinedStatus: CombinedStatus;
      accounts: SlackAccountName[];
      statusKey: SlackStatusKey;
      presence: SlackPresence;
    };

export type StatusWorkerResponse =
  | { type: typeof StatusWorkerResponseType.STATUS_UPDATE; combinedStatus: CombinedStatus }
  | { type: typeof StatusWorkerResponseType.SLACK_STATUS_RESULT; requestId: string; errors: string[] };
