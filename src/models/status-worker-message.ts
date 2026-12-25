import CombinedStatus from './combined-status';
import type { SlackProfile } from './slack-status';
import type { SlackAccountName, SlackPresence, SlackStatusKey } from './slack-status-command';

export type StatusWorkerRequest =
  | {
      type: 'refresh';
      combinedStatus: CombinedStatus;
      refreshWorkProfile: boolean;
      refreshWorkPresence: boolean;
      refreshHomeProfile: boolean;
      refreshHomePresence: boolean;
    }
  | {
      type: 'profile_update';
      combinedStatus: CombinedStatus;
      account: SlackAccountName;
      profile: SlackProfile;
    }
  | {
      type: 'set_slack_status';
      requestId: string;
      combinedStatus: CombinedStatus;
      accounts: SlackAccountName[];
      statusKey: SlackStatusKey;
      presence: SlackPresence;
    };

export type StatusWorkerResponse =
  | { type: 'status_update'; combinedStatus: CombinedStatus }
  | { type: 'slack_status_result'; requestId: string; errors: string[] };
