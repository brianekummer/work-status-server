import Logger from './logger';
import SlackStatus, { type SlackProfile } from '../models/slack-status';
import Utilities from '../utilities/utilities';


enum ACCOUNTS {
  WORK = 0,
  HOME = 1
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
    this.cachedProfiles[SlackService.ACCOUNTS.WORK] = profile;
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

    const accountName = account === SlackService.ACCOUNTS.WORK ? 'WORK' : 'HOME';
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
        const profileJson = await profileResponse.json();
        if (typeof profileJson.profile !== 'object' || profileJson.profile === null) {
          throw new Error(`Slack profile response was invalid for ${accountName}`);
        }
        this.cachedProfiles[account] = profileJson.profile;
      }

      if (presenceResponse) {
        const presenceJson = await presenceResponse.json();
        if (typeof presenceJson.presence !== 'string') {
          throw new Error(`Slack presence response was invalid for ${accountName}`);
        }
        this.cachedPresences[account] = presenceJson.presence;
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
  public setSlackStatus(account: ACCOUNTS, slackStatus: SlackStatus) {
    fetch('https://slack.com/api/users.profile.set', {
      method: 'POST',
      headers: this.getHeaders(account),
      body: `profile={'status_text': '${slackStatus.text}', 'status_emoji': '${slackStatus.emoji}', 'status_expiration': ${slackStatus.expiration}}`
    })
    .then(function(result) {
      const resultString = JSON.stringify(result);
      if (result.statusText == "OK") {
        Logger.debug(`Successfully changed my Slack status to ${slackStatus.emoji} ${slackStatus.text} (expires ${slackStatus.expiration})`);
      } else {
        Logger.error(`SlackService/setSlackStatus(), Error changing my Slack status to ${slackStatus.emoji} ${slackStatus.text} (expires ${slackStatus.expiration}), and this error occurred:\n${resultString}`);
      }
    })
  }
}