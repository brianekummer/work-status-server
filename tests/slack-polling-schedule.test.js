const test = require('node:test');
const assert = require('node:assert/strict');
const { DateTime } = require('luxon');

const SlackPollingSchedule = require('../dist/src/services/slack-polling-schedule').default;

const settingNames = [
  'SERVER_POLLING_SECONDS',
  'SLACK_POLLING_ACTIVE_SECONDS',
  'SLACK_POLLING_INACTIVE_SECONDS',
  'SLACK_WORK_POLLING_ACTIVE_SECONDS',
  'SLACK_WORK_POLLING_INACTIVE_SECONDS',
  'SLACK_POLLING_START_TIME',
  'SLACK_POLLING_END_TIME',
  'SLACK_POLLING_TIMEZONE'
];

function withSettings(settings, callback) {
  const previous = Object.fromEntries(settingNames.map(name => [name, process.env[name]]));
  for (const name of settingNames) {
    delete process.env[name];
  }
  Object.assign(process.env, settings);

  try {
    callback();
  } finally {
    for (const name of settingNames) {
      if (previous[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = previous[name];
      }
    }
  }
}

test('work and home accounts use independent intervals within configured work hours', () => {
  withSettings({
    SLACK_POLLING_ACTIVE_SECONDS: '45',
    SLACK_POLLING_INACTIVE_SECONDS: '300',
    SLACK_WORK_POLLING_ACTIVE_SECONDS: '120',
    SLACK_WORK_POLLING_INACTIVE_SECONDS: '0',
    SLACK_POLLING_START_TIME: '07:00',
    SLACK_POLLING_END_TIME: '19:00',
    SLACK_POLLING_TIMEZONE: 'UTC'
  }, () => {
    const schedule = new SlackPollingSchedule();
    const at = value => DateTime.fromISO(value, { zone: 'UTC' });

    assert.equal(schedule.getWorkIntervalSeconds(at('2026-12-21T07:00:00')), 120);
    assert.equal(schedule.getHomeIntervalSeconds(at('2026-12-21T07:00:00')), 45);
    assert.equal(schedule.getWorkIntervalSeconds(at('2026-12-21T18:59:00')), 120);
    assert.equal(schedule.getWorkIntervalSeconds(at('2026-12-21T19:00:00')), 0);
    assert.equal(schedule.getHomeIntervalSeconds(at('2026-12-21T19:00:00')), 300);
    assert.equal(schedule.getWorkIntervalSeconds(at('2026-12-20T12:00:00')), 0);
    assert.equal(schedule.getHomeIntervalSeconds(at('2026-12-20T12:00:00')), 300);
  });
});

test('work polling defaults to two minutes during active hours and is disabled outside them', () => {
  withSettings({ SLACK_POLLING_TIMEZONE: 'UTC' }, () => {
    const schedule = new SlackPollingSchedule();
    const at = value => DateTime.fromISO(value, { zone: 'UTC' });

    assert.equal(schedule.getWorkIntervalSeconds(at('2026-12-21T12:00:00')), 120);
    assert.equal(schedule.getWorkIntervalSeconds(at('2026-12-20T12:00:00')), 0);
    assert.equal(schedule.getHomeIntervalSeconds(at('2026-12-21T12:00:00')), 30);
    assert.equal(schedule.getHomeIntervalSeconds(at('2026-12-20T12:00:00')), 300);
  });
});

test('polling schedule rejects invalid time windows', () => {
  withSettings({
    SLACK_POLLING_START_TIME: '19:00',
    SLACK_POLLING_END_TIME: '07:00'
  }, () => {
    assert.throws(() => new SlackPollingSchedule(), /must be earlier than/);
  });
});
