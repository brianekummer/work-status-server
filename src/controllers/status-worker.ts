import { parentPort, workerData } from 'worker_threads';
import { DateTime } from 'luxon';

import CombinedStatus from '../models/combined-status';
import Logger from '../services/logger';
import SlackStatus from '../models/slack-status';
import SlackService, { ACCOUNTS } from '../services/slack-service';
import StatusCondition from '../models/status-condition';
import StatusConditionService from '../services/status-condition-service';
import type {
  SlackAccountName,
  SlackStatusCommand
} from '../models/slack-status-command';
import { getSlackStatusPreset, SlackAccount } from '../models/slack-status-command';
import {
  StatusWorkerRequestType,
  StatusWorkerResponseType,
  type StatusWorkerRequest
} from '../models/status-worker-message';


/**
 * Status worker thread
 *
 * This module is responsible for
 *   - Collecting up-to-date status information from my Slack accounts
 *   - Determining the new status
 *   - Returning it back to the caller
 * 
 * This worker thread runs in a separate process than the main thread, so all
 * of the services are new instances.
 */
const OUT_OF_OFFICE_STATUS_REGEX = new RegExp(process.env.OUT_OF_OFFICE_STATUS_REGEX || 'Out of Office.*Outlook Calendar');  // Reasonable default
const OUT_OF_OFFICE_MIN_HOURS = process.env.OUT_OF_OFFICE_MIN_HOURS || 9999; // Defaults to over a year, so is essentially disabled unless user intentionally enables it

const slackService = new SlackService();
const statusConditionService = new StatusConditionService(workerData.statusConditionsFilename);

/**
 * The main thread sent the current combined status and is requesting
 * the new combined status be calculated and sent back
 *
 * @param oldCombinedStatus - The current/old combined status, which is
 *                            received as a simple JSON object, not a
 *                            JavaScript class, so we must convert it so
 *                            we can later use its methods
 */
parentPort!.on('message', (request: StatusWorkerRequest) => {
  void handleWorkerRequest(request);
});


async function handleWorkerRequest(request: StatusWorkerRequest): Promise<void> {
  const oldCombinedStatus = CombinedStatus.fromJsonObject(request.combinedStatus);
  const refreshWorkProfile = request.type === StatusWorkerRequestType.REFRESH && request.refreshWorkProfile;
  const refreshWorkPresence = request.type === StatusWorkerRequestType.REFRESH && request.refreshWorkPresence;
  const refreshHomeProfile = request.type === StatusWorkerRequestType.REFRESH && request.refreshHomeProfile;
  const refreshHomePresence = request.type === StatusWorkerRequestType.REFRESH && request.refreshHomePresence;
  let errors: string[] = [];

  if (request.type === StatusWorkerRequestType.PROFILE_UPDATE) {
    slackService.updateProfile(getSlackAccount(request.account), request.profile);
  } else if (request.type === StatusWorkerRequestType.SET_SLACK_STATUS) {
    errors = await setSlackStatus(request);
  }

  const refreshPresenceAfterCommand = request.type === StatusWorkerRequestType.SET_SLACK_STATUS;
  const newCombinedStatus = await getLatestStatus(
    oldCombinedStatus,
    refreshWorkProfile,
    refreshWorkPresence || refreshPresenceAfterCommand,
    refreshHomeProfile,
    refreshHomePresence || refreshPresenceAfterCommand
  );
  parentPort!.postMessage({
    type: StatusWorkerResponseType.STATUS_UPDATE,
    combinedStatus: newCombinedStatus
  });

  if (request.type === StatusWorkerRequestType.SET_SLACK_STATUS) {
    parentPort!.postMessage({
      type: StatusWorkerResponseType.SLACK_STATUS_RESULT,
      requestId: request.requestId,
      errors
    });
  }
}


function getSlackAccount(account: SlackAccountName): ACCOUNTS {
  return account === SlackAccount.WORK ? SlackService.ACCOUNTS.WORK : SlackService.ACCOUNTS.HOME;
}


async function setSlackStatus(request: SlackStatusCommand): Promise<string[]> {
  const errors: string[] = [];
  await Promise.all(request.accounts.map(async account => {
    try {
      const slackAccount = getSlackAccount(account);
      await slackService.setSlackStatus(slackAccount, getSlackStatusPreset(request.statusKey));
      if (request.presence) {
        await slackService.setPresence(slackAccount, request.presence, false);
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      Logger.error(`status-worker.setSlackStatus(), ${account} update failed: ${errorMessage}`);
      errors.push(`${account}: ${errorMessage}`);
    }
  }));
  return errors;
}


/**
 * Check if the Slack status is from the Out of Office app in Slack, and the user's Slack status
 * should be changed to "PTO".
 * 
 * @param workSlackStatus - The Slack status for the work account
 * @param statusStartTime - The time the status started, in the format 'h:mm a'
 * @param minimumPtoDurationHours - The minimum duration in hours to be considered PTO
 * @returns true if the status is Out of Office for PTO, false otherwise
 */
function isStatusOutOfOfficeForPto(workSlackStatus: SlackStatus, statusStartTime: string, minimumPtoDurationHours: number): boolean {
  const startTime = DateTime.fromFormat(statusStartTime, 'h:mm a');
  if (!statusStartTime) {
    return false;
  } else if (!startTime.isValid) {
    Logger.error(`Invalid time format for slack.statusStartTime: ${statusStartTime}`);
    return false;
  } else {
    const durationInHours = DateTime.fromSeconds(workSlackStatus.expiration).diff(startTime, 'hours').hours;
    return workSlackStatus.emoji === SlackStatus.EMOJI.UNAVAILABLE && OUT_OF_OFFICE_STATUS_REGEX.test(workSlackStatus.text) && durationInHours >= minimumPtoDurationHours;
  }
}


/**
 * Get the latest Slack status
 *
 * @param oldCombinedStatus - The old/current combined status
 * @returns a promise for a CombinedStatus
 */
function getLatestStatus(
  oldCombinedStatus: CombinedStatus,
  refreshWorkProfile: boolean,
  refreshWorkPresence: boolean,
  refreshHomeProfile: boolean,
  refreshHomePresence: boolean
): Promise<CombinedStatus> {
  return Promise.resolve(
    Promise.all([
      slackService.getSlackStatus(SlackService.ACCOUNTS.WORK, refreshWorkProfile, refreshWorkPresence),
      slackService.getSlackStatus(SlackService.ACCOUNTS.HOME, refreshHomeProfile, refreshHomePresence)
    ])
    .then(async statuses => {
      // Statuses are returned in the same order they were called in Promises.all() 
      const [ workSlackStatus, homeSlackStatus ] = statuses;

      if (oldCombinedStatus.isBlankStatus() && (workSlackStatus === SlackStatus.ERROR_STATUS || homeSlackStatus === SlackStatus.ERROR_STATUS)) {
        // When getting a Slack status fails, it returns the status as "ERROR". In the middle of the night when
        // there is no status, which means my desk phone is off, I do not want a Slack status of ERROR to turn
        // the phone on just to display a Slack status of "ERROR". In this case, just ignore that Slack status.
        Logger.debug(`status-worker.getLatestStatus(), ignoring Slack status of ERROR because current status is blank`);
        return oldCombinedStatus;
      }

      const matchingCondition: StatusCondition|undefined = statusConditionService.getFirstMatchingCondition(workSlackStatus, homeSlackStatus);
      if (matchingCondition) {
        // Update the combined status with the new Slack status
        const updatedCombinedStatus: CombinedStatus = oldCombinedStatus.updateSlackStatus(
          matchingCondition,
          workSlackStatus,
          homeSlackStatus,
          statusConditionService.matchesCondition(matchingCondition.conditionsHomeEmoji, homeSlackStatus.emoji));
  
        // If this Slack status is from Slack's Outlook app changing me to be Out Of Office for at least x hours,
        // then set my Slack status to PTO.
        //   - My work status phones will display nothing instead of the Outlook Out Of Office status
        //   - It's a little more clear to my co-workers on Slack
        if (isStatusOutOfOfficeForPto(workSlackStatus, updatedCombinedStatus.status.statusStartTime, OUT_OF_OFFICE_MIN_HOURS)) {
          Logger.debug(`status-worker.getLatestStatus(), changing Out Of Office status to PTO`);
          try {
            await slackService.setSlackStatus(
              SlackService.ACCOUNTS.WORK,
              new SlackStatus(SlackStatus.EMOJI.VACATION, 'PTO', workSlackStatus.expiration));
          } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            Logger.error(`status-worker.getLatestStatus(), failed to update Slack PTO status: ${errorMessage}`);
          }
        }
          
        return updatedCombinedStatus;
      } else {
        return oldCombinedStatus;
      }
    })
    .catch(ex => {
      Logger.error(`status-worker.getLatestStatus(), ERROR: ${ex}`);
      return CombinedStatus.ERROR_STATUS;
    })
  );
};