const test = require('node:test');
const assert = require('node:assert/strict');

const SlackService = require('../dist/src/services/slack-service').default;

test('uses the event-cached work profile while polling presence', async () => {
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
  } finally {
    global.fetch = previousFetch;
    if (previousToken === undefined) {
      delete process.env.SLACK_TOKEN_WORK;
    } else {
      process.env.SLACK_TOKEN_WORK = previousToken;
    }
  }
});
