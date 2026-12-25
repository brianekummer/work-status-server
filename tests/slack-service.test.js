const test = require('node:test');
const assert = require('node:assert/strict');

const SlackService = require('../dist/src/services/slack-service').default;
const Logger = require('../dist/src/services/logger').default;

test('uses the event-cached work profile while polling presence', async () => {
  const previousToken = process.env.SLACK_TOKEN_WORK;
  const previousFetch = global.fetch;
  const previousDebug = Logger.debug;
  const requestedUrls = [];
  const debugMessages = [];

  process.env.SLACK_TOKEN_WORK = 'test-token';
  Logger.debug = message => debugMessages.push(message);
  global.fetch = async url => {
    requestedUrls.push(url);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ presence: 'away' })
    };
  };

  try {
    const service = new SlackService();
    service.updateWorkProfile({
      status_text: 'Working',
      status_emoji: ':computer:',
      status_expiration: 0
    });

    const status = await service.getSlackStatus(SlackService.ACCOUNTS.WORK, false);

    assert.deepEqual(requestedUrls, ['https://slack.com/api/users.getPresence']);
    assert.equal(status.text, 'Working');
    assert.equal(status.presence, 'away');
    assert.ok(debugMessages.includes('Querying Slack API for WORK: users.getPresence'));
    assert.ok(debugMessages.includes(
      'Resolved SLACK for WORK (profile: cache, presence: Slack API): :computer:/Working/0/away'
    ));

    service.updateWorkProfile({
      status_text: 'Lunch',
      status_emoji: ':sandwich:',
      status_expiration: 0
    });
    const eventUpdatedStatus = await service.getSlackStatus(SlackService.ACCOUNTS.WORK, false, false);

    assert.deepEqual(requestedUrls, ['https://slack.com/api/users.getPresence']);
    assert.equal(eventUpdatedStatus.text, 'Lunch');
    assert.equal(eventUpdatedStatus.presence, 'away');
    assert.equal(debugMessages.filter(message => message.startsWith('Querying Slack API')).length, 1);
    assert.ok(debugMessages.includes(
      'Resolved SLACK for WORK (profile: cache, presence: cache): :sandwich:/Lunch/0/away'
    ));
  } finally {
    global.fetch = previousFetch;
    Logger.debug = previousDebug;
    if (previousToken === undefined) {
      delete process.env.SLACK_TOKEN_WORK;
    } else {
      process.env.SLACK_TOKEN_WORK = previousToken;
    }
  }
});

test('refreshes the profile without querying presence', async () => {
  const previousToken = process.env.SLACK_TOKEN_WORK;
  const previousFetch = global.fetch;
  const requestedUrls = [];

  process.env.SLACK_TOKEN_WORK = 'test-token';
  global.fetch = async url => {
    requestedUrls.push(url);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        profile: { status_text: 'Meeting', status_emoji: ':spiral_calendar_pad:', status_expiration: 0 }
      })
    };
  };

  try {
    const service = new SlackService();
    const status = await service.getSlackStatus(SlackService.ACCOUNTS.WORK, true, false);

    assert.deepEqual(requestedUrls, ['https://slack.com/api/users.profile.get']);
    assert.equal(status.text, 'Meeting');
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) {
      delete process.env.SLACK_TOKEN_WORK;
    } else {
      process.env.SLACK_TOKEN_WORK = previousToken;
    }
  }
});

test('a home-account polling refresh still fetches profile and presence', async () => {
  const previousToken = process.env.SLACK_TOKEN_HOME;
  const previousFetch = global.fetch;
  const requestedUrls = [];

  process.env.SLACK_TOKEN_HOME = 'test-home-token';
  global.fetch = async url => {
    requestedUrls.push(url);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => url.includes('users.profile.get')
        ? { profile: { status_text: 'Playing', status_emoji: ':8bit:', status_expiration: 0 } }
        : { presence: 'away' }
    };
  };

  try {
    const service = new SlackService();
    const status = await service.getSlackStatus(SlackService.ACCOUNTS.HOME);

    assert.deepEqual(requestedUrls.sort(), [
      'https://slack.com/api/users.getPresence',
      'https://slack.com/api/users.profile.get'
    ]);
    assert.equal(status.text, 'Playing');
    assert.equal(status.presence, 'away');
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) {
      delete process.env.SLACK_TOKEN_HOME;
    } else {
      process.env.SLACK_TOKEN_HOME = previousToken;
    }
  }
});
