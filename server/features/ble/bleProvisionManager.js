'use strict';

const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { logger, baseLogFields } = require('../../core/logger');
const { runtimeDir, repoDir } = require('../../runtimePaths');

const MAX_STDOUT_BUFFER = 1024 * 1024;

function parseBoolean(raw, fallback = false) {
  if (raw == null || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

function requestId(prefix) {
  return `${prefix}-${crypto.randomBytes(8).toString('hex')}`;
}

function publicEvent(event) {
  if (!event || typeof event !== 'object') return event;
  const { password: _password, ...safe } = event;
  return safe;
}

class BleProvisionError extends Error {
  constructor(reason, details = {}) {
    super(reason);
    this.name = 'BleProvisionError';
    this.reason = reason;
    this.details = details;
  }
}

class BleProvisionManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.runtimeDir = options.runtimeDir || runtimeDir;
    this.spawnImpl = options.spawnImpl || spawn;
    this.onProvisioned = options.onProvisioned || (async () => null);
    this.enabled =
      options.enabled != null ? Boolean(options.enabled) : parseBoolean(process.env.BLE_ENABLED, false);
    this.wifiSsid = options.wifiSsid != null ? String(options.wifiSsid) : String(process.env.BLE_WIFI_SSID || '');
    this.wifiPassword =
      options.wifiPassword != null ? String(options.wifiPassword) : String(process.env.BLE_WIFI_PASSWORD || '');
    this.scanTimeoutMs =
      options.scanTimeoutMs || parsePositiveInt(process.env.BLE_SCAN_TIMEOUT_MS, 5000);
    this.scanIntervalMs =
      options.scanIntervalMs || parsePositiveInt(process.env.BLE_SCAN_INTERVAL_MS, 30000);
    this.provisionTimeoutMs =
      options.provisionTimeoutMs || parsePositiveInt(process.env.BLE_PROVISION_TIMEOUT_MS, 90000);
    this.operationGraceMs = options.operationGraceMs == null ? 5000 : options.operationGraceMs;
    this.stopTimeoutMs = options.stopTimeoutMs || 3000;
    this.sidecarPath = options.sidecarPath || process.env.BLE_SIDECAR_PATH || '';
    this.pythonCommand = options.pythonCommand || process.env.BLE_PYTHON_COMMAND || '';
    this.sourceScript =
      options.sourceScript ||
      path.resolve(repoDir, 'tools', 'ble-provision', 'windows', 'ble_provision_sidecar.py');

    this.child = null;
    this.stdoutBuffer = '';
    this.pending = new Map();
    this.devices = new Map();
    this.scanTimer = null;
    this.scanInFlight = null;
    this.ready = false;
    this.stopping = false;
    this.lastError = null;
  }

  /** Sidecar bounds radio time within timeoutSeconds; grace covers stop/IPC overhead. */
  _scanWaitMs() {
    return this.scanTimeoutMs + this.operationGraceMs;
  }

  _resolveCommand() {
    if (this.sidecarPath) {
      const executable = path.isAbsolute(this.sidecarPath)
        ? this.sidecarPath
        : path.resolve(this.runtimeDir, this.sidecarPath);
      return { executable, args: [] };
    }

    if (process.pkg) {
      return {
        executable: path.join(this.runtimeDir, 'tools', 'ble-provision.exe'),
        args: [],
      };
    }

    const executable = this.pythonCommand || (process.platform === 'win32' ? 'py' : 'python3');
    const args = executable.toLowerCase().endsWith('py') ? ['-3', this.sourceScript] : [this.sourceScript];
    return { executable, args };
  }

  async start() {
    if (!this.enabled || this.child) return this.getStatus();
    const command = this._resolveCommand();
    if (
      (this.sidecarPath || process.pkg) &&
      !fs.existsSync(command.executable)
    ) {
      this.lastError = 'sidecar_not_found';
      this._emitEvent({ type: 'error', operation: 'startup', reason: this.lastError });
      return this.getStatus();
    }

    this.stopping = false;
    try {
      this.child = this.spawnImpl(command.executable, command.args, {
        cwd: this.runtimeDir,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.child = null;
      this.lastError = error && error.message ? error.message : 'sidecar_spawn_failed';
      this._emitEvent({ type: 'error', operation: 'startup', reason: 'sidecar_spawn_failed' });
      return this.getStatus();
    }

    this.child.stdout.on('data', (chunk) => this._consumeStdout(chunk));
    this.child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      // Sidecar diagnostics never include Wi-Fi passwords; surface short excerpts for BLE debugging.
      logger.warn(
        baseLogFields({
          route: 'BLE_SIDECAR_STDERR',
          error: text.slice(0, 300) || 'sidecar_diagnostic',
          bytes: Buffer.byteLength(chunk),
        }),
        'BLE sidecar diagnostic',
      );
    });
    this.child.on('error', (error) => this._handleChildError(error));
    this.child.on('close', (code, signal) => this._handleChildClose(code, signal));
    return this.getStatus();
  }

  _consumeStdout(chunk) {
    this.stdoutBuffer += String(chunk);
    if (this.stdoutBuffer.length > MAX_STDOUT_BUFFER) {
      this.stdoutBuffer = '';
      this._emitEvent({ type: 'error', operation: 'protocol', reason: 'stdout_buffer_overflow' });
      return;
    }
    let newline = this.stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          const event = JSON.parse(line);
          void this._handleEvent(event);
        } catch {
          this._emitEvent({ type: 'error', operation: 'protocol', reason: 'invalid_json' });
        }
      }
      newline = this.stdoutBuffer.indexOf('\n');
    }
  }

  async _handleEvent(rawEvent) {
    const event = publicEvent(rawEvent);
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;

    if (event.type === 'ready') {
      this.ready = true;
      this.lastError = null;
      this._scheduleScan(0);
    } else if (event.type === 'device_found' && event.address) {
      const previous = this.devices.get(String(event.address)) || {};
      this.devices.set(String(event.address), {
        ...previous,
        address: String(event.address),
        name: String(event.name || previous.name || ''),
        rssi: event.rssi == null ? previous.rssi ?? null : event.rssi,
        lastSeenAt: new Date().toISOString(),
      });
    } else if (event.type === 'error') {
      this.lastError = String(event.reason || 'ble_error');
    }

    let finalEvent = event;
    if (event.type === 'provision_result' && event.ok === true) {
      try {
        const registration = await this.onProvisioned(event);
        finalEvent = { ...event, registration: registration || null };
      } catch (error) {
        finalEvent = {
          ...event,
          ok: false,
          reason: error && (error.reason || error.code || error.message)
            ? String(error.reason || error.code || error.message)
            : 'register_failed',
        };
      }
    }

    this._emitEvent(finalEvent);
    this._settlePending(finalEvent);
  }

  _emitEvent(event) {
    this.emit('event', publicEvent(event));
  }

  _settlePending(event) {
    const id = event && event.requestId ? String(event.requestId) : '';
    const pending = id ? this.pending.get(id) : null;
    if (!pending) return;
    const isTerminal =
      (pending.operation === 'scan' &&
        (event.type === 'scan_complete' || (event.type === 'error' && event.operation === 'scan'))) ||
      (pending.operation === 'provision' && event.type === 'provision_result');
    if (!isTerminal) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (event.type === 'error' || event.ok === false) {
      pending.reject(new BleProvisionError(String(event.reason || 'ble_operation_failed'), event));
    } else {
      pending.resolve(event);
    }
  }

  _send(operation, payload, timeoutMs) {
    if (!this.child || !this.ready || !this.child.stdin || this.child.stdin.destroyed) {
      return Promise.reject(new BleProvisionError('sidecar_not_ready'));
    }
    const id = payload.requestId || requestId(operation);
    const command = { ...payload, type: operation, requestId: id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BleProvisionError(`${operation}_timeout`));
      }, timeoutMs);
      this.pending.set(id, { operation, resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(command)}\n`, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BleProvisionError('sidecar_write_failed'));
      });
    });
  }

  scan() {
    if (this.scanInFlight) return this.scanInFlight;
    this.scanInFlight = this._send(
      'scan',
      { timeoutSeconds: this.scanTimeoutMs / 1000 },
      this._scanWaitMs(),
    ).finally(() => {
      this.scanInFlight = null;
      this._scheduleScan(this.scanIntervalMs);
    });
    return this.scanInFlight;
  }

  provision({ address, ssid, password = '', security = 'wpa2' } = {}) {
    const cleanAddress = String(address || '').trim();
    const cleanSsid = String(ssid || '').trim();
    if (!cleanAddress) return Promise.reject(new BleProvisionError('missing_address'));
    if (!cleanSsid) return Promise.reject(new BleProvisionError('missing_ssid'));

    // Pause background scans so WinRT is not busy when connecting.
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    const waitForScan = this.scanInFlight
      ? Promise.race([
          this.scanInFlight.catch(() => null),
          new Promise((resolve) => {
            setTimeout(resolve, Math.min(this._scanWaitMs(), 8000));
          }),
        ])
      : Promise.resolve(null);

    return waitForScan
      .then(() =>
        this._send(
          'provision',
          {
            address: cleanAddress,
            ssid: cleanSsid,
            password: String(password || ''),
            security: String(security || 'wpa2'),
            timeoutSeconds: this.provisionTimeoutMs / 1000,
          },
          this.provisionTimeoutMs + this.operationGraceMs,
        ),
      )
      .finally(() => {
        this._scheduleScan(this.scanIntervalMs);
      });
  }

  _scheduleScan(delayMs) {
    if (!this.enabled || this.stopping || !this.ready) return;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null;
      void this.scan().catch(() => {});
    }, delayMs);
  }

  _handleChildError(error) {
    this.lastError = error && error.message ? error.message : 'sidecar_error';
    this._emitEvent({ type: 'error', operation: 'sidecar', reason: 'sidecar_error' });
  }

  _handleChildClose(code, signal) {
    const unexpected = !this.stopping;
    this.child = null;
    this.ready = false;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    this.scanInFlight = null;
    const reason = unexpected ? 'sidecar_exited' : 'sidecar_stopped';
    if (unexpected) this.lastError = reason;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new BleProvisionError(reason, { code, signal }));
    }
    this.pending.clear();
    this._emitEvent({ type: 'sidecar_exit', reason, code, signal });
  }

  getStatus() {
    return {
      enabled: this.enabled,
      running: Boolean(this.child),
      ready: this.ready,
      autoProvision: false,
      autoProvisionConfigured: Boolean(this.wifiSsid),
      defaultSsid: this.wifiSsid || null,
      hasDefaultPassword: Boolean(this.wifiPassword),
      lastError: this.lastError,
      devices: Array.from(this.devices.values()),
    };
  }

  async stop() {
    this.stopping = true;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    const child = this.child;
    if (!child) return;
    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify({ type: 'shutdown' })}\n`);
      }
    } catch {
      // fall through to termination timer
    }
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          if (this.child === child) child.kill('SIGTERM');
        } catch {
          // ignore
        }
        finish();
      }, this.stopTimeoutMs);
      child.once('close', finish);
    });
  }
}

module.exports = {
  BleProvisionManager,
  BleProvisionError,
  parseBoolean,
  publicEvent,
};
