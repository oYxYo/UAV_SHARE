'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const ROUTE_EGRESS_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$target = $env:UAV_ROUTE_IP
if (-not $target) { '{"kind":"none"}'; exit 0 }
try {
  $found = @(Find-NetRoute -RemoteIPAddress $target | Where-Object { $_.InterfaceAlias } | Select-Object -First 1)
} catch {
  '{"kind":"none"}'
  exit 0
}
if (-not $found -or $found.Count -eq 0) { '{"kind":"none"}'; exit 0 }
@{
  interfaceAlias = [string]$found[0].InterfaceAlias
} | ConvertTo-Json -Compress
`;

function isSafeRouteTarget(value) {
  const target = String(value || '').trim();
  if (!target || target.length > 253) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(target)) {
    return target.split('.').every((part) => Number(part) <= 255);
  }
  return /^[A-Za-z0-9.-]+$/.test(target) && !target.startsWith('-') && !target.includes('..');
}

function classifyRouteMedium(fields = {}) {
  const medium = `${fields.mediaType || ''} ${fields.physicalMedium || ''}`.toLowerCase();
  if (/802\.?11|native802|wirelesslan|wi-?fi|wlan/.test(medium)) return 'wifi';
  if (/802\.?3|ethernet/.test(medium)) return 'ethernet';
  const alias = `${fields.interfaceAlias || ''} ${fields.interfaceDescription || ''}`.toLowerCase();
  if (/wi-?fi|wlan|无线/.test(alias)) return 'wifi';
  if (/ethernet|以太网/.test(alias)) return 'ethernet';
  if (String(fields.interfaceAlias || '').trim()) return 'other';
  return 'none';
}

function decodePowershellStdout(stdout) {
  if (typeof stdout === 'string') return stdout.replace(/^\uFEFF/, '');
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || []);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.toString('utf16le').replace(/^\uFEFF/, '');
  }
  const sample = buf.subarray(0, Math.min(buf.length, 80));
  let zeros = 0;
  for (const byte of sample) {
    if (byte === 0) zeros += 1;
  }
  if (sample.length > 0 && zeros > sample.length / 4) {
    return buf.toString('utf16le').replace(/^\uFEFF/, '');
  }
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

function parseRouteEgressPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return { kind: 'unknown', interfaceAlias: null };
  }
  if (payload.kind === 'none') {
    return { kind: 'none', interfaceAlias: null };
  }
  const interfaceAlias = String(payload.interfaceAlias || '').trim() || null;
  const kind = classifyRouteMedium(payload);
  if (kind === 'none') return { kind: 'none', interfaceAlias: null };
  return { kind, interfaceAlias };
}

function parseRouteEgressStdout(stdout) {
  const text = decodePowershellStdout(stdout);
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { kind: 'unknown', interfaceAlias: null };
  try {
    return parseRouteEgressPayload(JSON.parse(match[0]));
  } catch {
    return { kind: 'unknown', interfaceAlias: null };
  }
}

/**
 * Which local NIC Windows would use to reach this IP.
 * @returns {{ kind: 'ethernet'|'wifi'|'other'|'none'|'unknown'|'unsupported', interfaceAlias: string|null }}
 */
async function lookupRouteEgress(ip, options = {}) {
  const target = String(ip || '').trim();
  if (!isSafeRouteTarget(target)) {
    return { kind: 'unknown', interfaceAlias: null };
  }
  if (process.platform !== 'win32' && !options.force) {
    return { kind: 'unsupported', interfaceAlias: null };
  }
  const run = options.execFileAsync || execFileAsync;
  try {
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ROUTE_EGRESS_SCRIPT],
      {
        windowsHide: true,
        timeout: options.timeoutMs || 15000,
        encoding: options.encoding || 'buffer',
        env: { ...process.env, UAV_ROUTE_IP: target },
      },
    );
    return parseRouteEgressStdout(stdout);
  } catch {
    return { kind: 'unknown', interfaceAlias: null };
  }
}

module.exports = {
  isSafeRouteTarget,
  classifyRouteMedium,
  decodePowershellStdout,
  parseRouteEgressPayload,
  parseRouteEgressStdout,
  lookupRouteEgress,
};
