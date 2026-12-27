import Logger from './logger';
import SlackStatus, { type SlackProfile } from '../models/slack-status';
import {
  SlackAccount,
  SlackPresenceValue,
  type SlackAccountName,
  type SlackPresence
} from '../models/slack-status-command';
import Utilities from '../utilities/utilities';


export enum ACCOUNTS {
  WORK = 0,
  HOME = 1
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getSlackProfile(value: unknown): SlackProfile {
  if (!isRecord(value) || !isRecord(value.profile)) {
    throw new Error('Slack profile response was invalid');
  }

  const profile = value.profile;
  return {
    status_text: typeof profile.status_text === 'string' ? profile.status_text : '',
    status_emoji: typeof profile.status_emoji === 'string' ? profile.status_emoji : '',
    status_expiration: typeof profile.status_expiration === 'number' ? profile.status_expiration : 0,
    huddle_state: typeof profile.huddle_state === 'string' ? profile.huddle_state : ''
  };
}

function getSlackPresence(value: unknown): string {
  if (!isRecord(value) || typeof value.presence !== 'string') {
    throw new Error('Slack presence response was invalid');
  }

  return value.presence;
}


/**
 * Slack Service
 * 
 * Gets the status of a single Slack account
 */
export default class SlackService {
  static readonly ACCOUNTS = ACCOUNTS;

  
  private readonly SLACK_TOKENS = [process.env.SLACK_TOKEN_WORK, process.env.SLACK_TOKEN_HOME || ''];
  private readonly cachedProfiles: (SlackProfile | undefined)[] = [];
  private readonly cachedPresences: (string | undefined)[] = [];


  /**
   * Get the headers for the specified Slack account
   * 
   * @param account - The Slack account
   * @returns an object with the headers for the specified Slack account
   */
  private getHeaders(account: ACCOUNTS) {
    return {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': `Bearer ${this.SLACK_TOKENS[account]}`  
    };
  }


  private querySlackApi(
    accountName: string,
    endpoint: string,
    logLabel: string,
    requestOptions: RequestInit
  ): Promise<Response> {
    Logger.debug(`Querying Slack API for ${accountName}: ${endpoint}`);
    return Utilities.fetchWithRetry(`https://slack.com/api/${endpoint}`, requestOptions, logLabel);
  }


  /**
   * Get Slack status for a given account, which includes status and presence
   *
   * @param account - The Slack account to get
   *
   * @returns a SlackStatus object with the Slack status. If there is no security token, 
   * then an an object with empty values is returned.
   */
  public updateWorkProfile(profile: SlackProfile): void {
    this.updateProfile(SlackService.ACCOUNTS.WORK, profile);
  }


  public updateProfile(account: ACCOUNTS, profile: SlackProfile): void {
    this.cachedProfiles[account] = profile;
  }


  public async getSlackStatus(
    account: ACCOUNTS,
    refreshProfile: boolean = true,
    refreshPresence: boolean = true
  ): Promise<SlackStatus> {
    if (!this.SLACK_TOKENS[account]) {
      // We do not have a token for this Slack account, so return an empty status
      return SlackStatus.EMPTY_STATUS;
    }

    const accountName = this.getAccountName(account);
    const headers = this.getHeaders(account);
    const requestOptions = { method: 'GET', headers };

    try {
      const [profileResponse, presenceResponse] = await Promise.all([
        refreshProfile
          ? this.querySlackApi(accountName, 'users.profile.get', `${accountName} profile fetch`, requestOptions)
          : Promise.resolve(undefined),
        refreshPresence
          ? this.querySlackApi(accountName, 'users.getPresence', `${accountName} presence fetch`, requestOptions)
          : Promise.resolve(undefined)
      ]);

      if ((profileResponse && !profileResponse.ok) || (presenceResponse && !presenceResponse.ok)) {
        Logger.error(`SlackService.getSlackStatus(), API error for ${accountName}: 
          Profile status: ${profileResponse?.status || 'cached'} ${profileResponse?.statusText || ''},
          Presence status: ${presenceResponse?.status || 'cached'} ${presenceResponse?.statusText || ''}`);
        return SlackStatus.ERROR_STATUS;
      }

      if (profileResponse) {
        this.cachedProfiles[account] = getSlackProfile(await profileResponse.json());
      }

      if (presenceResponse) {
        this.cachedPresences[account] = getSlackPresence(await presenceResponse.json());
      }

      const profile = this.cachedProfiles[account];
      if (!profile) {
        return SlackStatus.EMPTY_STATUS;
      }

      const slackStatus = SlackStatus.fromProfile(profile, this.cachedPresences[account] || '');
      const profileSource = profileResponse ? 'Slack API' : 'cache';
      const presenceSource = presenceResponse ? 'Slack API' : 'cache';
      Logger.debug(
        `Resolved SLACK for ${accountName} (profile: ${profileSource}, presence: ${presenceSource}): ${slackStatus.toString()}`
      );
      return slackStatus;

    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      Logger.error(`SlackService.getSlackStatus(), FINAL ERROR for ${accountName}: ${errorMessage}`);
      return SlackStatus.ERROR_STATUS;
    }
  }

  
  /**
   * Set the Slack status for a single account. This does not set the presence, only the status,
   * since that's all I need right now.
   * 
   * @param account - The Slack account to set
   * @param slackStatus - The Slack status
   */
  public async setSlackStatus(account: ACCOUNTS, slackStatus: SlackStatus): Promise<void> {
    const accountName = this.getAccountName(account);
    const response = await this.querySlackApi(accountName, 'users.profile.set', `${accountName} profile update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.getRequiredToken(account)}`
      },
      body: JSON.stringify({
        profile: {
          status_text: slackStatus.text,
          status_emoji: slackStatus.emoji,
          status_expiration: slackStatus.expiration
        }
      })
    });

    await this.assertSlackSuccess(response, `${accountName} profile update`);
    this.cachedProfiles[account] = {
      ...this.cachedProfiles[account],
      status_text: slackStatus.text,
      status_emoji: slackStatus.emoji,
      status_expiration: slackStatus.expiration
    };
    Logger.info(`Successfully changed ${accountName} Slack status to ${slackStatus.emoji} ${slackStatus.text}`);
  }


  public async setPresence(
    account: ACCOUNTS,
    presence: Exclude<SlackPresence, ''>,
    refreshAfterSet: boolean = true
  ): Promise<void> {
    const accountName = this.getAccountName(account);
    const response = await this.querySlackApi(accountName, 'users.setPresence', `${accountName} presence update`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.getRequiredToken(account)}`
      },
      body: JSON.stringify({ presence })
    });

    await this.assertSlackSuccess(response, `${accountName} presence update`);
    if (presence === SlackPresenceValue.AWAY) {
      this.cachedPresences[account] = SlackPresenceValue.AWAY;
      return;
    }

    if (refreshAfterSet) {
      const status = await this.getSlackStatus(account, false, true);
      if (status === SlackStatus.ERROR_STATUS) {
        throw new Error(`Could not refresh ${accountName} presence after setting it to auto`);
      }
    }
  }


  private getRequiredToken(account: ACCOUNTS): string {
    const token = this.SLACK_TOKENS[account];
    if (!token) {
      throw new Error(`No Slack token configured for ${this.getAccountName(account)}`);
    }
    return token;
  }

  private getAccountName(account: ACCOUNTS): SlackAccountName {
    return account === SlackService.ACCOUNTS.WORK ? SlackAccount.WORK : SlackAccount.HOME;
  }


  private async assertSlackSuccess(response: Response, logLabel: string): Promise<void> {
    if (!response.ok) {
      throw new Error(`${logLabel} returned HTTP ${response.status} ${response.statusText}`);
    }

    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null || !('ok' in body) || body.ok !== true) {
      const error = typeof body === 'object' && body !== null && 'error' in body
        ? String(body.error)
        : 'invalid Slack response';
      throw new Error(`${logLabel} failed: ${error}`);
    }
  }
}