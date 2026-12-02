'use strict';

const fs = require('fs');
const path = require('path');
const tls = require('tls');

const SECURE_MODES = new Set(['off', 'tls']);

function normalizeSecureMode(raw, fallback = 'off') {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (SECURE_MODES.has(value)) return value;
  return SECURE_MODES.has(fallback) ? fallback : 'off';
}

function resolvePath(raw, cwd = process.cwd()) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed);
}

function readOptionalFile(filePath, { required = false, label = 'file' } = {}) {
  if (!filePath) {
    if (required) {
      const error = new Error(`missing_${label}`);
      error.code = `missing_${label}`;
      throw error;
    }
    return null;
  }
  try {
    return fs.readFileSync(filePath);
  } catch (error) {
    if (!required && error?.code === 'ENOENT') return null;
    const wrapped = new Error(`read_${label}_failed`);
    wrapped.code = `read_${label}_failed`;
    wrapped.cause = error;
    throw wrapped;
  }
}

function parseWarnDays(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [90, 30, 7];
  const days = raw
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.trunc(n));
  return days.length ? [...new Set(days)].sort((a, b) => b - a) : [90, 30, 7];
}

function loadDenylist(filePath) {
  if (!filePath) return { serialNumbers: new Set(), certSerials: new Set() };
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.entries)
        ? parsed.entries
        : [];
    const serialNumbers = new Set();
    const certSerials = new Set();
    for (const entry of list) {
      if (typeof entry === 'string') {
        const value = entry.trim().toUpperCase();
        if (value) serialNumbers.add(value);
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      const sn = typeof entry.serialNumber === 'string' ? entry.serialNumber.trim().toUpperCase() : '';
      const certSerial =
        typeof entry.certSerial === 'string'
          ? entry.certSerial.trim().toUpperCase().replace(/^0X/, '')
          : typeof entry.certificateSerial === 'string'
            ? entry.certificateSerial.trim().toUpperCase().replace(/^0X/, '')
            : '';
      if (sn) serialNumbers.add(sn);
      if (certSerial) certSerials.add(certSerial);
    }
    return { serialNumbers, certSerials };
  } catch (error) {
    if (error?.code === 'ENOENT') return { serialNumbers: new Set(), certSerials: new Set() };
    const wrapped = new Error('denylist_load_failed');
    wrapped.code = 'denylist_load_failed';
    wrapped.cause = error;
    throw wrapped;
  }
}

function extractIdentityCandidates(peerCert) {
  const out = new Set();
  if (!peerCert || typeof peerCert !== 'object') return out;
  const cn = peerCert.subject?.CN || peerCert.subject?.commonName;
  if (typeof cn === 'string' && cn.trim()) out.add(cn.trim());

  const san = peerCert.subjectaltname;
  if (typeof san === 'string' && san.trim()) {
    for (const part of san.split(',')) {
      const token = part.trim();
      if (!token) continue;
      const idx = token.indexOf(':');
      const value = (idx >= 0 ? token.slice(idx + 1) : token).trim();
      if (!value) continue;
      out.add(value);
      const urnMatch = /^urn:uav:sn:(.+)$/i.exec(value);
      if (urnMatch?.[1]) out.add(urnMatch[1].trim());
    }
  }
  return out;
}

function normalizePeerSerial(peerCert) {
  const candidates = extractIdentityCandidates(peerCert);
  for (const value of candidates) {
    const upper = String(value).trim().toUpperCase();
    if (/^[A-Z]{2}-[A-Z0-9]{4}-\d{4}-\d{6}-[A-Z0-9]$/.test(upper)) return upper;
  }
  const cn = peerCert?.subject?.CN || peerCert?.subject?.commonName;
  return typeof cn === 'string' && cn.trim() ? cn.trim().toUpperCase() : null;
}

function certSerialHex(peerCert) {
  const raw = peerCert?.serialNumber;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return raw.trim().toUpperCase().replace(/^0X/, '').replace(/:/g, '');
}

function hasServerAuthEku(peerCert) {
  const eku = peerCert?.ext_key_usage;
  if (!Array.isArray(eku) || eku.length === 0) return true; // tolerate missing EKU in some Node builds
  return eku.some((item) => {
    const text = String(item).toLowerCase();
    return text.includes('serverauth') || text === '1.3.6.1.5.5.7.3.1';
  });
}

function isCertExpired(peerCert, nowMs = Date.now()) {
  if (!peerCert?.valid_to) return false;
  const expiresAt = Date.parse(peerCert.valid_to);
  return Number.isFinite(expiresAt) && expiresAt <= nowMs;
}

/**
 * Verify UAV peer certificate against expected SN + denylist.
 * @returns {{ ok: true, peerSerial: string, certSerial: string|null } | { ok: false, reason: string }}
 */
function verifyUavPeerCert(peerCert, { expectedSerial, denylist, nowMs = Date.now() } = {}) {
  if (!peerCert || !peerCert.subject) {
    return { ok: false, reason: 'tls_handshake_failed' };
  }
  if (isCertExpired(peerCert, nowMs)) {
    return { ok: false, reason: 'cert_expired' };
  }
  if (!hasServerAuthEku(peerCert)) {
    return { ok: false, reason: 'cert_not_trusted' };
  }

  const peerSerial = normalizePeerSerial(peerCert);
  const certSerial = certSerialHex(peerCert);
  const expected = typeof expectedSerial === 'string' ? expectedSerial.trim().toUpperCase() : '';

  if (denylist) {
    if (expected && denylist.serialNumbers?.has(expected)) {
      return { ok: false, reason: 'cert_revoked' };
    }
    if (peerSerial && denylist.serialNumbers?.has(peerSerial)) {
      return { ok: false, reason: 'cert_revoked' };
    }
    if (certSerial && denylist.certSerials?.has(certSerial)) {
      return { ok: false, reason: 'cert_revoked' };
    }
  }

  if (expected && peerSerial && peerSerial !== expected) {
    return { ok: false, reason: 'cert_mismatch' };
  }
  if (expected && !peerSerial) {
    return { ok: false, reason: 'cert_mismatch' };
  }

  return { ok: true, peerSerial: peerSerial || expected || null, certSerial };
}

function daysUntilExpiry(peerCert, nowMs = Date.now()) {
  if (!peerCert?.valid_to) return null;
  const expiresAt = Date.parse(peerCert.valid_to);
  if (!Number.isFinite(expiresAt)) return null;
  return Math.floor((expiresAt - nowMs) / (24 * 60 * 60 * 1000));
}

function checkCertExpiryWarnings(certs, warnDays = [90, 30, 7], nowMs = Date.now()) {
  const warnings = [];
  const thresholds = [...warnDays].sort((a, b) => a - b);
  for (const entry of certs || []) {
    if (!entry?.cert) continue;
    const daysLeft = daysUntilExpiry(entry.cert, nowMs);
    if (daysLeft == null) continue;
    if (daysLeft < 0) {
      warnings.push({ label: entry.label || 'cert', daysLeft, level: 'error', reason: 'cert_expired' });
      continue;
    }
    const hit = thresholds.find((day) => daysLeft <= day);
    if (hit != null) {
      warnings.push({
        label: entry.label || 'cert',
        daysLeft,
        level: daysLeft <= 7 ? 'error' : 'warn',
        threshold: hit,
      });
    }
  }
  return warnings;
}

function parsePemCert(pemBuffer) {
  if (!pemBuffer) return null;
  try {
    return new tls.X509Certificate(pemBuffer);
  } catch {
    return null;
  }
}

function loadUavTlsConfig(env = process.env, { cwd = process.cwd() } = {}) {
  const mode = normalizeSecureMode(env.UAV_SECURE_MODE, 'off');
  const rejectUnauthorized = String(env.UAV_TLS_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false';
  const handshakeTimeoutMs = (() => {
    const n = Number(env.UAV_TLS_HANDSHAKE_TIMEOUT_MS);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 10000;
  })();
  const warnDays = parseWarnDays(env.UAV_TLS_CERT_EXPIRY_WARN_DAYS);
  const caPath = resolvePath(env.UAV_TLS_CA || './certs/ca.crt', cwd);
  const certPath = resolvePath(env.UAV_TLS_CLIENT_CERT || './certs/server-client.crt', cwd);
  const keyPath = resolvePath(env.UAV_TLS_CLIENT_KEY || './certs/server-client.key', cwd);
  const denylistPath = resolvePath(env.UAV_TLS_DENYLIST || './certs/uav-cert-denylist.json', cwd);

  const config = {
    mode,
    rejectUnauthorized,
    handshakeTimeoutMs,
    warnDays,
    caPath,
    certPath,
    keyPath,
    denylistPath,
    ca: null,
    cert: null,
    key: null,
    denylist: { serialNumbers: new Set(), certSerials: new Set() },
  };

  if (mode === 'tls') {
    config.ca = readOptionalFile(caPath, { required: true, label: 'uav_tls_ca' });
    config.cert = readOptionalFile(certPath, { required: true, label: 'uav_tls_client_cert' });
    config.key = readOptionalFile(keyPath, { required: true, label: 'uav_tls_client_key' });
    config.denylist = loadDenylist(denylistPath);
  } else {
    config.ca = readOptionalFile(caPath, { required: false, label: 'uav_tls_ca' });
    config.cert = readOptionalFile(certPath, { required: false, label: 'uav_tls_client_cert' });
    config.key = readOptionalFile(keyPath, { required: false, label: 'uav_tls_client_key' });
    config.denylist = loadDenylist(denylistPath);
  }

  return config;
}

function buildUavWebSocketTlsOptions(tlsConfig, { expectedSerial, servername } = {}) {
  if (!tlsConfig || tlsConfig.mode !== 'tls') return {};
  const expected = typeof expectedSerial === 'string' ? expectedSerial.trim().toUpperCase() : '';
  return {
    ca: tlsConfig.ca,
    cert: tlsConfig.cert,
    key: tlsConfig.key,
    rejectUnauthorized: tlsConfig.rejectUnauthorized !== false,
    servername: servername || expected || 'uav',
    checkServerIdentity: (host, cert) => {
      const verified = verifyUavPeerCert(cert, {
        expectedSerial: expected,
        denylist: tlsConfig.denylist,
      });
      if (verified.ok) return undefined;
      const error = new Error(verified.reason || 'cert_not_trusted');
      error.code = verified.reason || 'cert_not_trusted';
      error.reason = verified.reason || 'cert_not_trusted';
      return error;
    },
  };
}

function getPeerCertificateFromSocket(socket) {
  if (!socket) return null;
  const tlsSocket = socket._socket || socket.socket || socket;
  if (!tlsSocket || typeof tlsSocket.getPeerCertificate !== 'function') return null;
  try {
    const peer = tlsSocket.getPeerCertificate(true);
    if (!peer || !Object.keys(peer).length) return null;
    return peer;
  } catch {
    return null;
  }
}

function loadBrowserTlsOptions(env = process.env, { cwd = process.cwd() } = {}) {
  const enabled = String(env.TLS_ENABLED || '').toLowerCase() === 'true';
  if (!enabled) return { enabled: false, cert: null, key: null, certPath: null, keyPath: null };
  const certPath = resolvePath(env.TLS_CERT || './certs/tls.crt', cwd);
  const keyPath = resolvePath(env.TLS_KEY || './certs/tls.key', cwd);
  return {
    enabled: true,
    certPath,
    keyPath,
    cert: readOptionalFile(certPath, { required: true, label: 'tls_cert' }),
    key: readOptionalFile(keyPath, { required: true, label: 'tls_key' }),
  };
}

function collectLocalCertExpiryWarnings(tlsConfig, browserTls, nowMs = Date.now()) {
  const entries = [];
  if (tlsConfig?.ca) {
    const x509 = parsePemCert(tlsConfig.ca);
    if (x509) entries.push({ label: 'ca.crt', cert: { valid_to: x509.validTo } });
  }
  if (tlsConfig?.cert) {
    const x509 = parsePemCert(tlsConfig.cert);
    if (x509) entries.push({ label: 'server-client.crt', cert: { valid_to: x509.validTo } });
  }
  if (browserTls?.cert) {
    const x509 = parsePemCert(browserTls.cert);
    if (x509) entries.push({ label: 'tls.crt', cert: { valid_to: x509.validTo } });
  }
  return checkCertExpiryWarnings(entries, tlsConfig?.warnDays || [90, 30, 7], nowMs);
}

module.exports = {
  SECURE_MODES,
  normalizeSecureMode,
  loadUavTlsConfig,
  loadBrowserTlsOptions,
  buildUavWebSocketTlsOptions,
  verifyUavPeerCert,
  getPeerCertificateFromSocket,
  extractIdentityCandidates,
  normalizePeerSerial,
  checkCertExpiryWarnings,
  collectLocalCertExpiryWarnings,
  loadDenylist,
  parseWarnDays,
};
