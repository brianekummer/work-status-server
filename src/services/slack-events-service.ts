import { createHmac, timingSafeEqual } from 'node:crypto';
import type { SlackProfile } from '../models/slack-status';

type SlackEventResult =
  | { type: 'challenge'; challenge: string }
  | { type: 'work_profile_update'; profile: SlackProfile }
  | { type: 'ignored' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export default class SlackEventsService {
  constructor(
    private readonly signingSecret: string,
    private readonly userId: string
  ) {}

  public getResult(
    rawBody: Buffer | undefined,
    timestamp: string | undefined,
    signature: string | undefined,
    nowSeconds: number = Math.floor(Date.now() / 1000)
  ): SlackEventResult {
    if (!rawBody || !timestamp || !signature || !/^\d+$/.test(timestamp)) {
      throw new Error('Missing Slack request body or signature headers');
    }

    const requestTimestamp = Number(timestamp);
    if (Math.abs(nowSeconds - requestTimestamp) > 60 * 5) {
      throw new Error('Slack request timestamp is outside the allowed window');
    }

    const baseString = `v0:${timestamp}:${rawBody.toString('utf8')}`;
    const expectedSignature = `v0=${createHmac('sha256', this.signingSecret).update(baseString).digest('hex')}`;
    const expectedBuffer = Buffer.from(expectedSignature);
    const actualBuffer = Buffer.from(signature);
    if (expectedBuffer.length !== actualBuffer.length || !timingSafeEqual(expectedBuffer, actualBuffer)) {
      throw new Error('Invalid Slack request signature');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new Error('Slack request body is not valid JSON');
    }

    if (!isRecord(payload)) {
      throw new Error('Slack request body must be an object');
    }

    if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
      return { type: 'challenge', challenge: payload.challenge };
    }

    if (payload.type !== 'event_callback' || !isRecord(payload.event) || payload.event.type !== 'user_change') {
      return { type: 'ignored' };
    }

    const user = payload.event.user;
    if (!isRecord(user) || user.id !== this.userId || !isRecord(user.profile)) {
      return { type: 'ignored' };
    }

    const profile = user.profile;
    return {
      type: 'work_profile_update',
      profile: {
        status_text: typeof profile.status_text === 'string' ? profile.status_text : '',
        status_emoji: typeof profile.status_emoji === 'string' ? profile.status_emoji : '',
        status_expiration: typeof profile.status_expiration === 'number' ? profile.status_expiration : 0,
        huddle_state: typeof profile.huddle_state === 'string' ? profile.huddle_state : ''
      }
    };
  }
}
