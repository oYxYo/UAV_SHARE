const test = require('node:test');
const assert = require('node:assert/strict');
const { createUavAlertManager } = require('../features/uav/uavAlertManager');

function createFixture(overrides = {}) {
  const broadcasts = [];
  const flightLogs = [];
  const manager = createUavAlertManager({
    ttlMs: 10000,
    sweepIntervalMs: 100,
    broadcastToClients: (payload) => broadcasts.push(payload),
    recordFlightLogEvent: (event) => {
      flightLogs.push(event);
      return { ...event, id: `log-${flightLogs.length}` };
    },
    resolveUavEndpoint: () => ({ ip: '192.168.1.10', port: '8072' }),
    ...overrides,
  });
  return { manager, broadcasts, flightLogs };
}

function uavAlertBroadcasts(broadcasts) {
  return broadcasts.filter((payload) => payload.type === 'uav_alert');
}

test('processAlert marks only first active:true for flight log transition', () => {
  const { manager } = createFixture();
  const data = {
    ip: '192.168.1.10',
    port: '8072',
    level: 'warning',
    code: 'weak_communication',
    message: '通信信号差',
    active: true,
    timestamp: new Date().toISOString(),
  };

  const first = manager.processAlert('SN-001', data);
  assert.equal(first.broadcast, true);
  assert.equal(first.logTransition, true);

  const second = manager.processAlert('SN-001', {
    ...data,
    timestamp: new Date().toISOString(),
  });
  assert.equal(second.broadcast, true);
  assert.equal(second.logTransition, false);
});

test('active:false clears slot and broadcasts cleared alert', () => {
  const { manager, broadcasts, flightLogs } = createFixture();
  const data = {
    ip: '192.168.1.10',
    port: '8072',
    level: 'error',
    code: 'battery_low',
    message: '电量低',
    active: true,
    timestamp: new Date().toISOString(),
  };
  manager.processAlert('SN-001', data);

  manager.processAlert('SN-001', { ...data, active: false });
  assert.equal(uavAlertBroadcasts(broadcasts).length, 1);
  assert.equal(uavAlertBroadcasts(broadcasts)[0].data.active, false);
  assert.equal(flightLogs.at(-1).payload.active, false);
  assert.equal(manager._getActiveAlerts().size, 0);
});

test('sweepExpiredAlerts removes stale alerts and broadcasts active:false', () => {
  const { manager, broadcasts } = createFixture({ ttlMs: 10000 });
  const staleTs = new Date(Date.now() - 15000).toISOString();
  manager.processAlert('SN-001', {
    ip: '192.168.1.10',
    port: '8072',
    level: 'warning',
    code: 'weak_communication',
    message: '通信信号差',
    active: true,
    timestamp: staleTs,
  });

  manager.sweepExpiredAlerts();
  assert.equal(uavAlertBroadcasts(broadcasts).length, 1);
  assert.equal(uavAlertBroadcasts(broadcasts)[0].data.active, false);
  assert.equal(uavAlertBroadcasts(broadcasts)[0].data.code, 'weak_communication');
  assert.equal(manager._getActiveAlerts().size, 0);
});

test('fresh heartbeat resend keeps alert alive across sweep', () => {
  const { manager, broadcasts } = createFixture({ ttlMs: 10000 });
  const data = {
    ip: '192.168.1.10',
    port: '8072',
    level: 'warning',
    code: 'weak_communication',
    message: '通信信号差',
    active: true,
    timestamp: new Date().toISOString(),
  };
  manager.processAlert('SN-001', data);

  manager.sweepExpiredAlerts();
  assert.equal(uavAlertBroadcasts(broadcasts).length, 0);
  assert.equal(manager._getActiveAlerts().get('SN-001')?.size, 1);
});
