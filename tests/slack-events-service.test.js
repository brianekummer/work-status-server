const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const SlackEventsService = require('../dist/src/services/slack-events-service').default;

function signedRequest(secret, payload, timestamp) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const baseString = `v0:${timestamp}:${rawBody.toString('utf8')}`;
  const signature = `v0=${createHmac('sha256', secret).update(baseString).digest('hex')}`;
  return { rawBody, signature };
}

test('accepts a signed user_change event for the configured user', () => {
  const secret = 'test-secret';
  const timestamp = '1800000000';
  const payload = {
    type: 'event_callback',
    event: {
      type: 'user_change',
      user: {
        id: 'U_WORK',
        profile: {
          status_text: 'Working',
          status_emoji: ':computer:',
          status_expiration: 0
        }
      }
    }
  };
  const { rawBody, signature } = signedRequest(secret, payload, timestamp);

  const result = new SlackEventsService(secret, 'U_WORK').getResult(
    rawBody,
    timestamp,
    signature,
    Number(timestamp)
  );

  assert.deepEqual(result, {
    type: 'work_profile_update',
    profile: {
      status_text: 'Working',
      status_emoji: ':computer:',
      status_expiration: 0,
      huddle_state: ''
    }
  });
});

test('rejects invalid signatures and ignores other users', () => {
  const secret = 'test-secret';
  const timestamp = '1800000000';
  const payload = {
    type: 'event_callback',
    event: {
      type: 'user_change',
      user: { id: 'SOMEONE_ELSE', profile: {} }
    }
  };
  const { rawBody, signature } = signedRequest(secret, payload, timestamp);
  const service = new SlackEventsService(secret, 'U_WORK');

  assert.throws(
    () => service.getResult(rawBody, timestamp, 'v0=invalid', Number(timestamp)),
    /Invalid Slack request signature/
  );
  assert.deepEqual(
    service.getResult(rawBody, timestamp, signature, Number(timestamp)),
    { type: 'ignored' }
  );
});
