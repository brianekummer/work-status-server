/**
 * Slack Status
 * 
 * Defines my status from Slack
 */


export default class SlackStatus {
  public static readonly EMOJI = {
    CALL: ':slack_call:',
    VACATION: ':palm_tree:',
    UNAVAILABLE: ':no_entry:'
  };
  public static readonly EMPTY_STATUS = new SlackStatus();
  public static readonly ERROR_STATUS = new SlackStatus('ERROR', 'ERROR', 0, 'ERROR');

  
  constructor(
    public readonly emoji: string = '', 
    public readonly text: string = '', 
    public readonly expiration: number = 0, 
    public readonly presence: string = '') {}

  public static fromProfile(profile: SlackProfile, presence: string): SlackStatus {
    return new SlackStatus(
      profile.huddle_state === 'in_a_huddle'
        ? this.EMOJI.CALL
        : profile.status_emoji || '',
      profile.status_text || '',
      profile.status_expiration || 0,
      presence
    );
  }


  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public static fromApi(slackApiProfileResponse: any, slackApiPresenceResponse: any): SlackStatus {
    // Slack huddles don't set an emoji, they only set the "huddle_state" property.
    // For my purposes, while in a huddle, changing the emoji to be the same as the emoji
    // for a Slack call is fine.
    return this.fromProfile(slackApiProfileResponse.profile, slackApiPresenceResponse.presence);
  }

  public toString(): string {
    return `${this.emoji}/${this.text}/${this.expiration}/${this.presence}`;
  }
}

export interface SlackProfile {
  status_text?: string;
  status_emoji?: string;
  status_expiration?: number;
  huddle_state?: string;
}