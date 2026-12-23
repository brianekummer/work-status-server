import { DateTime } from 'luxon';

function readPositiveInteger(name: string, value: string | undefined, defaultValue: number): number {
  if (value === undefined) {
    return defaultValue;
  }

  const parsedValue = Number(value);
  if (!Number.isInteger(parsedValue) || parsedValue <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsedValue;
}

function readTime(name: string, value: string | undefined, defaultValue: string): number {
  const time = value || defaultValue;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) {
    throw new Error(`${name} must be in HH:mm format`);
  }

  return Number(match[1]) * 60 + Number(match[2]);
}

export default class SlackPollingSchedule {
  private readonly activeIntervalSeconds: number;
  private readonly inactiveIntervalSeconds: number;
  private readonly activeStartMinute: number;
  private readonly activeEndMinute: number;
  private readonly timezone: string;

  constructor() {
    const legacyInterval = process.env.SERVER_POLLING_SECONDS;
    this.activeIntervalSeconds = readPositiveInteger(
      'SLACK_POLLING_ACTIVE_SECONDS',
      process.env.SLACK_POLLING_ACTIVE_SECONDS || legacyInterval,
      30
    );
    this.inactiveIntervalSeconds = readPositiveInteger(
      'SLACK_POLLING_INACTIVE_SECONDS',
      process.env.SLACK_POLLING_INACTIVE_SECONDS,
      300
    );
    this.activeStartMinute = readTime('SLACK_POLLING_START_TIME', process.env.SLACK_POLLING_START_TIME, '07:00');
    this.activeEndMinute = readTime('SLACK_POLLING_END_TIME', process.env.SLACK_POLLING_END_TIME, '19:00');
    this.timezone = process.env.SLACK_POLLING_TIMEZONE || DateTime.local().zoneName;

    if (this.activeStartMinute >= this.activeEndMinute) {
      throw new Error('SLACK_POLLING_START_TIME must be earlier than SLACK_POLLING_END_TIME');
    }

    if (!DateTime.now().setZone(this.timezone).isValid) {
      throw new Error(`SLACK_POLLING_TIMEZONE is not a valid IANA timezone: ${this.timezone}`);
    }
  }

  public getIntervalSeconds(now: DateTime = DateTime.now()): number {
    const localNow = now.setZone(this.timezone);
    const currentMinute = localNow.hour * 60 + localNow.minute;
    const isWeekday = localNow.weekday >= 1 && localNow.weekday <= 5;
    const isWithinActiveHours = currentMinute >= this.activeStartMinute && currentMinute < this.activeEndMinute;

    return isWeekday && isWithinActiveHours
      ? this.activeIntervalSeconds
      : this.inactiveIntervalSeconds;
  }
}
