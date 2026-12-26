import { DateTime } from 'luxon';
import { Request, Response } from 'express';
import { Worker } from 'worker_threads';
import { randomUUID, timingSafeEqual } from 'node:crypto';

import Client from '../models/client';
import CombinedStatus from '../models/combined-status';
import {
  StatusWorkerRequestType,
  StatusWorkerResponseType,
  type StatusWorkerResponse
} from '../models/status-worker-message';
import {
  isSlackAccountName,
  isSlackPresence,
  isSlackStatusKey,
  SlackAccount,
  type SlackAccountName,
  type SlackStatusCommand
} from '../models/slack-status-command';
import EmojiService from '../services/emoji-service';
import Logger from '../services/logger';
import SlackEventsService from '../services/slack-events-service';
import SlackPollingSchedule from '../services/slack-polling-schedule';
import { PAGES } from '../constants';

function positiveIntegerEnv(name: string, value: string | undefined, defaultValue: number): number {
  const parsedValue = Number(value || defaultValue);
  if (!Number.isInteger(parsedValue) || parsedValue <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsedValue;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseSlackStatusCommand(body: unknown): SlackStatusCommand | undefined {
  if (!isRecord(body) || !Array.isArray(body.accounts) || body.accounts.length === 0) {
    return undefined;
  }

  if (!body.accounts.every(isSlackAccountName)
    || new Set(body.accounts).size !== body.accounts.length
    || !isSlackStatusKey(body.statusKey)) {
    return undefined;
  }

  const presence = body.presence === undefined ? '' : body.presence;
  if (!isSlackPresence(presence)) {
    return undefined;
  }

  return {
    accounts: body.accounts,
    statusKey: body.statusKey,
    presence
  };
}


/**
 * Status Controller
 * 
 * This controller is responsible for
 *   - Maintaining the combined status status (Slack + Home Assistant)
 *       - Periodically telling the worker thread to get my Slack statuses, 
 *         receiving it's response, and setting the new status
 *       - Getting webhook messages from Home Assistant with updates and
 *         applying those updates to the current status
 *   - Periodically sending the status to all the web clients
 */
export default class StatusController {
  private readonly slackPollingSchedule = new SlackPollingSchedule();
  private readonly SLACK_STATUS_RECONCILIATION_MS = positiveIntegerEnv(
    'SLACK_STATUS_RECONCILIATION_SECONDS',
    process.env.SLACK_STATUS_RECONCILIATION_SECONDS,
    21600
  ) * 1000;
  private readonly TEAMS_HEARTBEAT_TIMEOUT_MS: number = (parseInt(`${process.env.TEAMS_HEARTBEAT_TIMEOUT_SECONDS || 90}`, 10) || 90) * 1000;
  private readonly slackEventsServices: Partial<Record<SlackAccountName, SlackEventsService>> = {};
  private readonly pendingSlackStatusRequests = new Map<string, {
    resolve: (errors: string[]) => void;
    timeout: NodeJS.Timeout;
  }>();

  private clients: Map<string, Client> = new Map<string, Client>();
  private lastWorkPresencePollAt = 0;
  private lastHomePollAt = 0;
  private nextWorkProfileRefreshAt = 0;
  private nextHomeProfileRefreshAt = 0;
  
  // combinedStatus is required to be a module-level variable because it 
  // contains slack.statusStartTime. This does not come from Slack and is 
  // added by this code to keep track of when the current status started.
  // It is necessary for maintaining slack.times ("Started @ 3:50 PM").
  private combinedStatus: CombinedStatus = CombinedStatus.EMPTY_STATUS;


  /**
   * Constructor
   * 
   * @param worker 
   * @param emojiService 
   */
  constructor(
    private readonly worker: Worker, 
    private readonly emojiService: EmojiService
  ) {
    this.worker = worker;
    this.emojiService = emojiService;

    const eventConfigurations: Array<{
      account: SlackAccountName;
      appToken: string;
      userId: string;
    }> = [
      {
        account: SlackAccount.WORK,
        appToken: process.env.SLACK_APP_TOKEN_WORK || '',
        userId: process.env.SLACK_USER_ID_WORK || ''
      },
      {
        account: SlackAccount.HOME,
        appToken: process.env.SLACK_APP_TOKEN_HOME || '',
        userId: process.env.SLACK_USER_ID_HOME || ''
      }
    ];

    for (const configuration of eventConfigurations) {
      if (Boolean(configuration.appToken) !== Boolean(configuration.userId)) {
        throw new Error(`Slack app token and user ID must both be configured for ${configuration.account} Socket Mode`);
      }
      if (!configuration.appToken || !configuration.userId) {
        continue;
      }

      this.slackEventsServices[configuration.account] = new SlackEventsService(
        configuration.account,
        configuration.appToken,
        configuration.userId,
        (account, profile) => this.worker.postMessage({
          type: StatusWorkerRequestType.PROFILE_UPDATE,
          combinedStatus: this.combinedStatus,
          account,
          profile
        }),
        account => this.tellWorkerToGetLatestSlackStatus([account])
      );
    }

    this.worker.on('message', (message: StatusWorkerResponse) =>
      this.processWorkerThreadMessage(message));
  
    Object.values(this.slackEventsServices).forEach(service => service?.start());
    this.scheduleSlackPoll();
    setInterval(() => this.pushStatusToAllClients(), 60000);
  }


  /**
   * Start streaming status updates to a web client, using Server Sent Events (SSE)
   *
   * Notes
   *   - To get the page name (I want "desk" or "wall"), request.get('Referrer') returns
   *     the full URL of the referring site (i.e. "http://server_ip:3000/desk")
   *   - On an IP address, the prefix "::ffff:" means that the IP is an IPv4-mapped
   *     IPv6 address, which I don't care about and will strip off
   * 
   *   - FOR DEBUGGING, adding a UUID to track if I have multiple clients coming from the
   *     same IP (which would be a single app having multiple clients, which I obviously 
   *     don't want)
   * 
   * @param request - The HTTP request
   * @param response - The HTTP response
   */
  public async startStreamingStatusUpdates(
    request: Request, 
    response: Response
  ) {
    const ipAddress: string = (response.req.ip || '').replace('::ffff:', '');
    const pageName: string = response.req.get('Referrer')?.split('/').pop()?.toLowerCase() || '';
    const uuid: string = randomUUID();
    const clientKey: string = `${ipAddress}_${pageName}_${uuid}`;

    // Configure this client for Server Sent Events
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive'
    });
  
    // Save this new client to our list of clients that will get updates
    const client = new Client(ipAddress, pageName, response);
    this.clients.set(clientKey, client);
    
    // Push initial data to this new client
    this.pushStatusToClient(client, true, clientKey);

    // When the client closes its connection, remove it from our list of clients
    request.on('close', () => {
      Logger.debug(`StatusController.startStreamingStatusUpdates.close() for ${clientKey}`);
      this.clients.delete(clientKey);
    });
  }
  

  /**
   * Process an update from Home Assistant
   * 
   * Applies the update to the combinedStatus and pushes the updated combinedStatus
   * to all the web clients.
   * 
   * @param request - The HTTP request
   * @param response - the HTTP response
   */
  public homeAssistantUpdate(
    request: Request,
    response: Response
  ) {
    Logger.debug(`StatusController.homeAssistantUpdate()`);

    this.combinedStatus.updateHomeAssistantStatus(request.body);
    this.pushStatusToAllClients();
    response.status(200).end();
  }


  /**
   * Handle a Teams heartbeat from the laptop helper.
   */
  public handleTeamsCall(request: Request, response: Response) {
    const secret = process.env.WORK_STATUS_CALLBACK_SECRET || '';
    const token = (request.get('X-Auth-Token') || request.get('x-auth-token') || '');

    if (secret && token !== secret) {
      Logger.warn(`StatusController.handleTeamsCall(): unauthorized callback`);
      return response.status(401).end();
    }

    const rawInCall = request.body?.inCall;
    const inCall = rawInCall === true || rawInCall === 'true';
    Logger.debug(`StatusController.handleTeamsCall(), inCall=${inCall}`);

    if (inCall) {
      this.combinedStatus.updateTeamsOverrideState(true);
      this.pushStatusToAllClients();
      return response.status(200).end();
    }

    if (this.combinedStatus.teamsOverride.isActive) {
      this.combinedStatus.updateTeamsOverrideState(false);
      this.tellWorkerToGetLatestSlackStatus();
      this.pushStatusToAllClients();
    }

    return response.status(200).end();
  }


  /**
   * Check whether the Teams heartbeat has gone stale and clear the override if needed.
   */
  private refreshTeamsOverrideState() {
    const expired = this.combinedStatus.refreshTeamsOverrideState(this.TEAMS_HEARTBEAT_TIMEOUT_MS);
    if (expired) {
      Logger.debug(`StatusController.refreshTeamsOverrideState(), Teams heartbeat expired`);
      this.tellWorkerToGetLatestSlackStatus();
      this.pushStatusToAllClients();
    }
  }


  /**
   * Return the display status, prioritizing Slack meetings but falling back to Teams for other scenarios.
   */
  private getDisplayStatus() {
    // Only prioritize Slack if it's a meeting-type status
    const slackHasActiveMeeting = this.isMeetingStatusValue(this.combinedStatus.status.statusImageName);
    
    if (slackHasActiveMeeting) {
      // Show scheduled/Slack meeting with its calendar-driven expiration
      return {
        imageName: this.combinedStatus.status.statusImageName,
        text: this.combinedStatus.status.statusText,
        times: this.combinedStatus.status.statusTimes
      };
    }

    // Teams overrides everything except Slack meetings
    if (this.combinedStatus.teamsOverride.isActive) {
      const startTime = this.combinedStatus.teamsOverride.startedAt > 0
        ? DateTime.fromMillis(this.combinedStatus.teamsOverride.startedAt).toLocaleString(DateTime.TIME_SIMPLE)
        : DateTime.now().toLocaleString(DateTime.TIME_SIMPLE);
      return {
        imageName: 'meeting',
        text: 'Meeting',
        times: `Started @ ${startTime}`
      };
    }

    // Fall back to normal Slack status (lunch, vacation, etc.)
    return {
      imageName: this.combinedStatus.status.statusImageName,
      text: this.combinedStatus.status.statusText,
      times: this.combinedStatus.status.statusTimes
    };
  }


  /**
   * Check if a status value represents a meeting-type status.
   * Only meeting statuses take priority over Teams overrides.
   */
  private isMeetingStatusValue(statusValue: string): boolean {
    // Check both Slack emoji names and display image names (after status-conditions mapping)
    const meetingStatusValues = [':slack_call:', ':spiral_calendar_pad:', ':non_work_meeting:', 'meeting', 'telephone_receiver', 'non_work_meeting'];
    return meetingStatusValues.includes(statusValue);
  }


  /**
   * Apply an authenticated Slack status command and report its result.
   */
  public async setSlackStatus(request: Request, response: Response) {
    if (!this.authorizeSlackStatusUpdate(request, response)) {
      return;
    }

    const command = parseSlackStatusCommand(request.body);
    if (!command) {
      return response.status(400).json({ error: 'Invalid Slack status command' });
    }

    const requestId = randomUUID();
    const errors = await new Promise<string[]>(resolve => {
      const timeout = setTimeout(() => {
        this.pendingSlackStatusRequests.delete(requestId);
        resolve(['The Slack status update timed out']);
      }, 20000);

      this.pendingSlackStatusRequests.set(requestId, { resolve, timeout });
      this.worker.postMessage({
        type: StatusWorkerRequestType.SET_SLACK_STATUS,
        requestId,
        combinedStatus: this.combinedStatus,
        ...command
      });
    });

    this.turnScreenOn();
    if (errors.length > 0) {
      Logger.error(`StatusController.setSlackStatus(), Slack update failed: ${errors.join('; ')}`);
      return response.status(502).json({ errors });
    }

    return response.status(200).json({ ok: true });
  }


  private authorizeSlackStatusUpdate(request: Request, response: Response): boolean {
    const expectedToken = process.env.WORK_STATUS_CALLBACK_SECRET || '';
    const suppliedToken = request.get('X-Auth-Token') || '';

    if (!expectedToken) {
      Logger.error('StatusController.setSlackStatus(): no callback secret is configured');
      response.status(503).json({ error: 'Status updates are not configured' });
      return false;
    }

    const expectedBytes = Buffer.from(expectedToken);
    const suppliedBytes = Buffer.from(suppliedToken);
    const isAuthorized = expectedBytes.length === suppliedBytes.length
      && timingSafeEqual(expectedBytes, suppliedBytes);
    if (!isAuthorized) {
      Logger.warn('StatusController.setSlackStatus(): unauthorized callback');
      response.status(401).end();
      return false;
    }

    return true;
  }


  /**
   * Worker thread has a (potentially) new combined status
   * 
   * @param newCombinedStatus - The new combined status, which is passed as a
   *                            plain JSON object that needs converted to a real
   *                            CombinedStatus object
   */
  private processWorkerThreadMessage(message: StatusWorkerResponse) {
    if (message.type === StatusWorkerResponseType.SLACK_STATUS_RESULT) {
      const pendingRequest = this.pendingSlackStatusRequests.get(message.requestId);
      if (pendingRequest) {
        clearTimeout(pendingRequest.timeout);
        this.pendingSlackStatusRequests.delete(message.requestId);
        pendingRequest.resolve(message.errors);
      }
      return;
    }

    const newCombinedStatus = CombinedStatus.fromJsonObject(message.combinedStatus);

    const timeExceeded = this.combinedStatus.lastUpdatedDateTime.diffNow('seconds').seconds < -60;
    const statusChanged = !this.combinedStatus.equals(newCombinedStatus);

    if (timeExceeded || statusChanged) {
      if (timeExceeded) {
        Logger.debug(`StatusController.processWorkerThreadMessage(), pushing update because of time`);
      } else if (statusChanged) {
        Logger.info(`StatusController.processWorkerThreadMessage(), pushing update because status changed\n` +
          `   FROM ${this.combinedStatus.toString()}\n` +
          `     TO ${newCombinedStatus.toString()}`);
      }

      newCombinedStatus.lastUpdatedDateTime = DateTime.now();
      this.combinedStatus = newCombinedStatus;
      this.pushStatusToAllClients();
    }
  }


  /**
   * Tell the worker thread to go get the latest Slack status, instead of 
   * waiting for the polling to happen
   */
  private isSlackSocketConnected(account: SlackAccountName): boolean {
    return this.slackEventsServices[account]?.isConnected === true;
  }


  private tellWorkerToGetLatestSlackStatus(forceProfileAccounts: SlackAccountName[] = []) {
    const now = Date.now();
    const refreshWorkProfile = forceProfileAccounts.includes(SlackAccount.WORK)
      || !this.isSlackSocketConnected(SlackAccount.WORK)
      || now >= this.nextWorkProfileRefreshAt;
    const refreshHomeProfile = forceProfileAccounts.includes(SlackAccount.HOME)
      || !this.isSlackSocketConnected(SlackAccount.HOME)
      || now >= this.nextHomeProfileRefreshAt;
    if (refreshWorkProfile) {
      this.nextWorkProfileRefreshAt = now + this.SLACK_STATUS_RECONCILIATION_MS;
    }
    if (refreshHomeProfile) {
      this.nextHomeProfileRefreshAt = now + this.SLACK_STATUS_RECONCILIATION_MS;
    }

    this.worker.postMessage({
      type: StatusWorkerRequestType.REFRESH,
      combinedStatus: this.combinedStatus,
      refreshWorkProfile,
      refreshWorkPresence: true,
      refreshHomeProfile,
      refreshHomePresence: true
    });
  }


  private scheduleSlackPoll() {
    const now = Date.now();
    const workIntervalSeconds = this.slackPollingSchedule.getWorkIntervalSeconds();
    const homeIntervalSeconds = this.slackPollingSchedule.getHomeIntervalSeconds();
    const refreshWorkPresence = workIntervalSeconds > 0
      && now - this.lastWorkPresencePollAt >= workIntervalSeconds * 1000;
    const refreshHomePresence = now - this.lastHomePollAt >= homeIntervalSeconds * 1000;
    const workProfileReconciliationDue = now >= this.nextWorkProfileRefreshAt;
    const homeProfileReconciliationDue = now >= this.nextHomeProfileRefreshAt;
    const refreshWorkProfile = workProfileReconciliationDue
      && (this.isSlackSocketConnected(SlackAccount.WORK) || refreshWorkPresence);
    const refreshHomeProfile = homeProfileReconciliationDue
      && (this.isSlackSocketConnected(SlackAccount.HOME) || refreshHomePresence);

    if (refreshWorkPresence) {
      this.lastWorkPresencePollAt = now;
    }
    if (refreshHomePresence) {
      this.lastHomePollAt = now;
    }
    if (refreshWorkProfile) {
      this.nextWorkProfileRefreshAt = now + this.SLACK_STATUS_RECONCILIATION_MS;
    }

    if (refreshHomeProfile) {
      this.nextHomeProfileRefreshAt = now + this.SLACK_STATUS_RECONCILIATION_MS;
    }

    if (refreshWorkProfile || refreshWorkPresence || refreshHomeProfile || refreshHomePresence) {
      this.worker.postMessage({
        type: StatusWorkerRequestType.REFRESH,
        combinedStatus: this.combinedStatus,
        refreshWorkProfile,
        refreshWorkPresence,
        refreshHomeProfile,
        refreshHomePresence
      });
    }

    this.refreshTeamsOverrideState();

    const activeIntervals = [workIntervalSeconds, homeIntervalSeconds]
      .filter(intervalSeconds => intervalSeconds > 0)
      .map(intervalSeconds => intervalSeconds * 1000);
    setTimeout(
      () => this.scheduleSlackPoll(),
      Math.min(60000, ...activeIntervals)
    );
  }


  /**
   * Turn the screen on of the computer controlling the work status display
   */
  private async turnScreenOn() {
    try {
      const url = process.env.HOME_ASSISTANT_BASE_URL + '/api/services/switch/turn_on';
      const token = process.env.HOME_ASSISTANT_TOKEN;

      if (!url || !token) {
        Logger.debug(`StatusController: Missing Home Assistant URL or token, cannot turn screen on`);
        return;
      }

      await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'  
        },
        body: JSON.stringify({
          entity_id: 'switch.work_status_monitor'
        })
      });

      Logger.debug(`StatusController: Sent request to turn screen on via Home Assistant`);
    } catch (error) {
      Logger.debug(`StatusController: Error turning screen on: ${error}`);
    }
  }

  private pushStatusToAllClients() {
    this.clients.forEach((client: Client, clientKey: string) => this.pushStatusToClient(client, false, clientKey));
  }


  /**
   * Send a command object to all connected SSE clients as an `command` event.
   * @param commandObj - Any JSON-serializable command (e.g. { action: 'reload' })
   */
  public pushCommandToAllClients(response: Response, commandObj: unknown) {
    const payload = JSON.stringify(commandObj);

    this.clients.forEach((client: Client, clientKey: string) => {
      try {
        client.response.write('event: command\n');
        client.response.write(`data: ${payload}\n\n`);
      } catch (err) {
        Logger.debug(`StatusController.pushCommandToAllClients(): failed for ${clientKey}: ${err}`);
      }
    });

    response.status(200).end();
  }


  /**
   * Set the display image that will be sent to the clients.
   * 
   * The image path is randomly selected from a list of files available for the
   * chosen image name.
   * 
   * It's fine, even preferred, for the wall phone to have the image change 
   * for every push. For example, one time it's 8bit_1.png, the next time it's
   * 8bit_2.gif, etc. But I don't want my desk phone constantly changing and 
   * distracting me for no reason.
   *
   * @param client - The client 
   */
  private setDisplayImage(client: Client) {
    const displayStatus = this.getDisplayStatus();

    if (client.pageName !== PAGES.DESK || client.displayImageName !== displayStatus.imageName) {
      client.displayImageName = displayStatus.imageName;
      client.displayImagePath = this.emojiService.getRandomImagePath(displayStatus.imageName, client.pageName);
    }
  }


  /**
   * Push the latest status to a single client
   *
   * This builds the payload to send and pushes it
   *
   * @param client - The client to push to
   * @param initialPush - Is this the initial push for this client? Is used ONLY
   *                      for logging purposes
   * @param clientKey - The clientKey
   */
  private pushStatusToClient(
    client: Client,
    initialPush: boolean,
    clientKey: string
  ) {
    Logger.debug(`StatusController.pushStatusToClient(), pushing ${initialPush ? 'initial data' : 'data'} to ${clientKey}`);

    this.setDisplayImage(client);

    const displayStatus = this.getDisplayStatus();

    const statusToStream = {
      imagePath: client.displayImagePath,
      text: displayStatus.text,
      times: displayStatus.times,
      lastUpdatedTime: DateTime.now().toLocaleString(DateTime.TIME_SIMPLE),
      homeAssistant: {
        washerText: this.combinedStatus.homeAssistant.washerText,
        dryerText: this.combinedStatus.homeAssistant.dryerText,
        temperatureText: this.combinedStatus.homeAssistant.temperatureText
      }
    };
    
    client.response.write(`data: ${JSON.stringify(statusToStream)}\n\n`);
  }
}