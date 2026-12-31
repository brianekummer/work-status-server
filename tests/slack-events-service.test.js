const test = require('node:test');
const assert = require('node:assert/strict');

const SlackEventsService = require('../dist/src/services/slack-events-service').default;
const Logger = require('../dist/src/services/logger').default;

test('acks user_change and forwards only the configured user profile', async () => {
  const profiles = [];
  let acks = 0;
  const service = new SlackEventsService('WORK', 'xapp-test', 'U_WORK', (account, profile) => profiles.push({ account, profile }), () => {});
  const ack = async () => { acks++; };

  service.client.emit('user_change', {
    ack,
    event: { user: { id: 'OTHER', profile: {} } }
  });
  service.client.emit('user_change', {
    ack,
    event: {
      user: {
        id: 'U_WORK',
        profile: {
          status_text: 'Lunch',
          status_emoji: ':sandwich:',
          status_expiration: 0
        }
      }
    }
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(acks, 2);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].account, 'WORK');
  assert.equal(profiles[0].profile.status_text, 'Lunch');
  assert.equal(profiles[0].profile.status_emoji, ':sandwich:');
});

test('tracks connection state and catches up on each connection', () => {
  let catchUps = 0;
  const service = new SlackEventsService('HOME', 'xapp-test', 'U_HOME', () => {}, () => catchUps++);

  service.client.emit('connected');
  assert.equal(service.isConnected, true);
  service.client.emit('reconnecting');
  assert.equal(service.isConnected, false);
  service.client.emit('connected');
  assert.equal(service.isConnected, true);
  assert.equal(catchUps, 2);
});

test('logs Socket Mode error details when the error message is empty', () => {
  const originalError = Logger.error;
  let loggedMessage;
  Logger.error = message => { loggedMessage = message; };

  try {
    const service = new SlackEventsService('WORK', 'xapp-test', 'U_WORK', () => {}, () => {});
    const error = Object.assign(new Error(''), { code: 'ECONNRESET', syscall: 'read' });
    service.client.emit('error', error);

    assert.match(loggedMessage, /Slack Socket Mode WORK error/);
    assert.match(loggedMessage, /ECONNRESET/);
    assert.match(loggedMessage, /syscall: 'read'/);
  } finally {
    Logger.error = originalError;
  }
});
