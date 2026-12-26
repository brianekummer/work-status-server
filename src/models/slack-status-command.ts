import SlackStatus from './slack-status';

export const SlackAccount = {
  WORK: 'WORK',
  HOME: 'HOME'
} as const;
export const SLACK_ACCOUNTS = [SlackAccount.WORK, SlackAccount.HOME] as const;
export type SlackAccountName = typeof SlackAccount[keyof typeof SlackAccount];

export const SlackPresenceValue = {
  AUTO: 'auto',
  AWAY: 'away',
  UNSPECIFIED: ''
} as const;
export type SlackPresence = typeof SlackPresenceValue[keyof typeof SlackPresenceValue];

export const SLACK_STATUS_KEYS = [
  'none',
  'meeting',
  'non-work-meeting',
  'office',
  'remote',
  'vacation',
  'lunch',
  'dinner',
  'brb',
  'playing',
  'focusing'
] as const;
export type SlackStatusKey = typeof SLACK_STATUS_KEYS[number];

interface StatusPreset {
  text: string;
  emoji: string;
  envVar?: string;
}

const STATUS_PRESETS: Record<SlackStatusKey, StatusPreset> = {
  none: { text: '', emoji: '' },
  meeting: { text: 'Meeting', emoji: ':spiral_calendar_pad:', envVar: 'SLACK_STATUS_MEETING' },
  'non-work-meeting': { text: 'Non-Work Meeting', emoji: ':non_work_meeting:', envVar: 'SLACK_STATUS_NON_WORK_MEETING' },
  office: { text: 'Office', emoji: ':cityscape:', envVar: 'SLACK_STATUS_WORKING_OFFICE' },
  remote: { text: 'Working remotely', emoji: ':house_with_garden:', envVar: 'SLACK_STATUS_WORKING_REMOTELY' },
  vacation: { text: 'Vacationing', emoji: ':palm_tree:', envVar: 'SLACK_STATUS_VACATION' },
  lunch: { text: 'Lunch', emoji: ':hamburger:', envVar: 'SLACK_STATUS_LUNCH' },
  dinner: { text: 'Dinner', emoji: ':poultry_leg:', envVar: 'SLACK_STATUS_DINNER' },
  brb: { text: 'Be Right Back', emoji: ':brb:', envVar: 'SLACK_STATUS_BRB' },
  playing: { text: 'Playing', emoji: ':8bit:', envVar: 'SLACK_STATUS_PLAYING' },
  focusing: { text: 'Focusing', emoji: ':heads-down:', envVar: 'SLACK_STATUS_FOCUSING' }
};

function isEmoji(value: string): boolean {
  return /^:.*:$/.test(value);
}

export function isSlackAccountName(value: unknown): value is SlackAccountName {
  return typeof value === 'string' && SLACK_ACCOUNTS.includes(value as SlackAccountName);
}

export function isSlackStatusKey(value: unknown): value is SlackStatusKey {
  return typeof value === 'string' && SLACK_STATUS_KEYS.includes(value as SlackStatusKey);
}

export function isSlackPresence(value: unknown): value is SlackPresence {
  return value === SlackPresenceValue.UNSPECIFIED
    || value === SlackPresenceValue.AUTO
    || value === SlackPresenceValue.AWAY;
}

export function getSlackStatusPreset(key: SlackStatusKey): SlackStatus {
  const preset = STATUS_PRESETS[key];
  const configuredValue = preset.envVar ? process.env[preset.envVar] : undefined;
  if (!configuredValue) {
    return new SlackStatus(preset.emoji, preset.text, 0);
  }

  const parts = configuredValue.split('|');
  if (parts.length !== 2 || parts.some(part => part.length === 0)) {
    throw new Error(`${preset.envVar} must contain status text and emoji separated by |`);
  }

  const [first, second] = parts;
  const emoji = isEmoji(first) ? first : second;
  const text = isEmoji(first) ? second : first;
  if (!isEmoji(emoji)) {
    throw new Error(`${preset.envVar} must contain a :emoji: value`);
  }

  return new SlackStatus(emoji, text, 0);
}

export interface SlackStatusCommand {
  accounts: SlackAccountName[];
  statusKey: SlackStatusKey;
  presence: SlackPresence;
}
