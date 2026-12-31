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

test('logs Socket Mode errors as warnings and escalates prolonged reconnects', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originalWarn = Logger.warn;
  const originalError = Logger.error;
  const warnings = [];
  const errors = [];
  Logger.warn = message => warnings.push(message);
  Logger.error = message => errors.push(message);

  try {
    const service = new SlackEventsService('WORK', 'xapp-test', 'U_WORK', () => {}, () => {});
    service.client.emit('connected');
    const error = Object.assign(new Error(''), { code: 'ECONNRESET', syscall: 'read' });
    service.client.emit('error', error);

    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Slack Socket Mode WORK connection interrupted/);
    assert.match(warnings[0], /ECONNRESET/);
    assert.match(warnings[0], /syscall: 'read'/);
    assert.equal(errors.length, 0);

    t.mock.timers.tick(44_999);
    assert.equal(errors.length, 0);
    t.mock.timers.tick(1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /did not reconnect within 45 seconds/);

    service.client.emit('connected');
    assert.match(warnings[0], /ECONNRESET/);
  } finally {
    Logger.warn = originalWarn;
    Logger.error = originalError;
  }
});

test('clears the reconnect deadline when Socket Mode reconnects', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const originalWarn = Logger.warn;
  const originalError = Logger.error;
  const errors = [];
  Logger.warn = () => {};
  Logger.error = message => errors.push(message);

  try {
    const service = new SlackEventsService('HOME', 'xapp-test', 'U_HOME', () => {}, () => {});
    service.client.emit('connected');
    service.client.emit('error', new Error('socket closed'));
    t.mock.timers.tick(10_000);
    service.client.emit('connected');
    t.mock.timers.tick(45_000);

    assert.equal(errors.length, 0);
  } finally {
    Logger.warn = originalWarn;
    Logger.error = originalError;
  }
});

test('uses the configured Socket Mode reconnect error timeout', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const envName = 'SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS';
  const previousTimeout = process.env[envName];
  const modulePath = require.resolve('../dist/src/services/slack-events-service');
  const cachedModule = require.cache[modulePath];
  const originalWarn = Logger.warn;
  const originalError = Logger.error;
  const errors = [];
  process.env[envName] = '2';
  delete require.cache[modulePath];
  Logger.warn = () => {};
  Logger.error = message => errors.push(message);

  try {
    const ConfiguredSlackEventsService = require(modulePath).default;
    const service = new ConfiguredSlackEventsService('WORK', 'xapp-test', 'U_WORK', () => {}, () => {});
    service.client.emit('connected');
    service.client.emit('error', new Error('socket closed'));

    t.mock.timers.tick(1_999);
    assert.equal(errors.length, 0);
    t.mock.timers.tick(1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /did not reconnect within 2 seconds/);
  } finally {
    Logger.warn = originalWarn;
    Logger.error = originalError;
    if (previousTimeout === undefined) {
      delete process.env[envName];
    } else {
      process.env[envName] = previousTimeout;
    }
    delete require.cache[modulePath];
    if (cachedModule) {
      require.cache[modulePath] = cachedModule;
    }
  }
});
