import { inspect } from 'node:util';
import { SocketModeClient } from '@slack/socket-mode';
import Logger from './logger';
import type { SlackProfile } from '../models/slack-status';
import type { SlackAccountName } from '../models/slack-status-command';

const SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS = Number(
  process.env.SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS ?? 45
);

if (
  !Number.isInteger(SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS)
  || SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS <= 0
  || SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS * 1000 > 2_147_483_647
) {
  throw new Error(
    'SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS must be a positive integer that fits within the timer limit'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export default class SlackEventsService {
  private connected = false;
  private reconnectTimeout: NodeJS.Timeout | undefined;
  private reconnectStartedAt: number | undefined;
  private reconnectErrorLogged = false;
  public readonly client: SocketModeClient;

  constructor(
    private readonly account: SlackAccountName,
    appToken: string,
    private readonly userId: string,
    private readonly onProfile: (account: SlackAccountName, profile: SlackProfile) => void,
    private readonly onConnected: (account: SlackAccountName) => void
  ) {
    this.client = new SocketModeClient({ appToken });

    this.client.on('user_change', async ({ ack, event }) => {
      try {
        await ack();
        const profile = this.getTargetProfile(event);
        if (profile) {
          this.onProfile(this.account, profile);
        }
      } catch (error: unknown) {
        Logger.error(`SlackEventsService ${this.account}, user_change failed: ${error}`);
      }
    });

    this.client.on('connected', () => {
      this.connected = true;
      this.clearReconnectWait();
      Logger.debug(`Slack Socket Mode connected for ${this.account}`);
      this.onConnected(this.account);
    });

    for (const state of ['reconnecting', 'disconnecting', 'disconnected']) {
      this.client.on(state, () => {
        this.connected = false;
        if (state === 'reconnecting' || state === 'disconnected') {
          this.beginReconnectWait(state);
        }
        Logger.debug(`Slack Socket Mode ${this.account} ${state}`);
      });
    }

    this.client.on('error', (error: Error) => {
      this.connected = false;
      this.beginReconnectWait(`error: ${inspect(error, { depth: 3, breakLength: Infinity })}`);
    });
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public start(): void {
    this.client.start().catch((error: unknown) =>
      Logger.error(`Slack Socket Mode failed to start for ${this.account}, polling instead: ${error}`));
  }

  private beginReconnectWait(reason: string): void {
    if (this.reconnectStartedAt !== undefined) {
      return;
    }

    this.reconnectStartedAt = Date.now();
    Logger.warn(
      `Slack Socket Mode ${this.account} connection interrupted; waiting for reconnect: ${reason}`
    );

    const reconnectStartedAt = this.reconnectStartedAt;
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = undefined;
      if (this.connected || this.reconnectStartedAt !== reconnectStartedAt) {
        return;
      }

      this.reconnectErrorLogged = true;
      Logger.error(
        `Slack Socket Mode ${this.account} did not reconnect within ${SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS} seconds`
      );
    }, SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS * 1000);
  }

  private clearReconnectWait(): void {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
    }

    if (this.reconnectErrorLogged && this.reconnectStartedAt !== undefined) {
      const outageSeconds = Math.round((Date.now() - this.reconnectStartedAt) / 1000);
      Logger.info(`Slack Socket Mode ${this.account} reconnected after ${outageSeconds} seconds`);
    }

    this.reconnectTimeout = undefined;
    this.reconnectStartedAt = undefined;
    this.reconnectErrorLogged = false;
  }

  private getTargetProfile(event: unknown): SlackProfile | undefined {
    const user = isRecord(event) ? event.user : undefined;
    if (!isRecord(user) || user.id !== this.userId || !isRecord(user.profile)) {
      return undefined;
    }

    const profile = user.profile;
    return {
      status_text: typeof profile.status_text === 'string' ? profile.status_text : '',
      status_emoji: typeof profile.status_emoji === 'string' ? profile.status_emoji : '',
      status_expiration: typeof profile.status_expiration === 'number' ? profile.status_expiration : 0,
      huddle_state: typeof profile.huddle_state === 'string' ? profile.huddle_state : ''
    };
  }
}
