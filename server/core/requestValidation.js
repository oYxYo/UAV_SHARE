'use strict';

const { z } = require('zod');
const {
  isRtkMountpoint,
  isRtkPassword,
  isRtkServiceHost,
  isRtkUsername,
} = require('../features/uav/rtkConfig');

function isValidIpv4(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return false;
  }
  return true;
}

function isValidHostname(host) {
  const value = String(host || '').trim();
  if (!value) return false;
  if (value === 'localhost') return true;
  return /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(value);
}

const ipSchema = z
  .string()
  .trim()
  .min(1)
  .max(45)
  .refine((value) => isValidIpv4(value) || isValidHostname(value), 'ip must be valid IPv4 or hostname');
const portSchema = z.preprocess(
  (value) => String(value ?? '').trim(),
  z
    .string()
    .regex(/^\d{1,5}$/, 'port must be numeric')
    .refine((value) => {
      const port = Number(value);
      return port >= 1 && port <= 65535;
    }, 'port out of range'),
);
const taskIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .transform((value) => value.toUpperCase())
  .refine((value) => /^[A-Z0-9_:-]+$/.test(value), 'taskId format invalid');
const mapNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\w\u4e00-\u9fff.\- ]+$/, 'mapName format invalid');
const simpleNameSchema = z.string().trim().min(1).max(80);

const routeValidationRules = [
  {
    method: 'GET',
    path: '/uav/detail',
    query: z.object({ ip: ipSchema, port: portSchema }),
  },
  {
    method: 'POST',
    path: '/uav/rename',
    body: z.object({ ip: ipSchema, port: portSchema, id: simpleNameSchema }),
  },
  {
    method: 'POST',
    path: '/uav/low-battery-mode',
    body: z.object({ ip: ipSchema, port: portSchema, mode: z.enum(['return', 'land']) }),
  },
  {
    method: 'GET',
    path: '/uav/inspect-tasks',
    query: z.object({
      ip: ipSchema,
      port: portSchema,
      limit: z.preprocess(
        (value) => (value == null || String(value).trim() === '' ? undefined : Number(value)),
        z.number().int().min(1).max(500).optional(),
      ),
    }),
  },
  {
    method: 'POST',
    path: '/uav/light-intensity',
    body: z.object({
      ip: ipSchema,
      port: portSchema,
      level: z.number().int().min(0).max(5),
    }),
  },
  {
    method: 'POST',
    path: '/uav/rtk-config',
    body: z.object({
      ip: ipSchema,
      port: portSchema,
      host: z.string().trim().refine(isRtkServiceHost, 'host must be an IP or domain without scheme, port, or path'),
      servicePort: z.number().int().min(1).max(65535),
      mountpoint: z.string().trim().refine(isRtkMountpoint, 'mountpoint is required'),
      username: z.string().trim().refine(isRtkUsername, 'username is required'),
      password: z.string().refine(isRtkPassword, 'password is required'),
      tls: z.boolean().optional(),
    }),
  },
  { method: 'POST', path: '/uav/return', body: z.object({ ip: ipSchema, port: portSchema }) },
  { method: 'POST', path: '/uav/land', body: z.object({ ip: ipSchema, port: portSchema }) },
  {
    method: 'POST',
    path: '/uav/inspect',
    body: z.object({
      ip: ipSchema,
      port: portSchema,
      scene_name: simpleNameSchema,
      route_name: simpleNameSchema,
      exec_time: z.string().trim().min(1).max(80),
    }),
  },
  {
    method: 'POST',
    path: '/uav/start-mapping',
    body: z.object({
      ip: ipSchema,
      port: portSchema,
      mapName: mapNameSchema,
      record: z.boolean().optional(),
    }),
  },
  { method: 'POST', path: '/uav/end-mapping', body: z.object({ ip: ipSchema, port: portSchema }) },
  {
    method: 'GET',
    path: '/uav/mapping/history',
    query: z.object({ ip: ipSchema, port: portSchema }),
  },
  {
    method: 'GET',
    path: '/uav/mapping/check-name',
    query: z.object({ mapName: mapNameSchema }),
  },
  {
    method: 'GET',
    path: '/uav/video-stream/latest',
    query: z.object({ ip: ipSchema, port: portSchema }),
  },
  {
    method: 'GET',
    path: '/uav/task-video',
    query: z.object({ ip: ipSchema, port: portSchema, taskId: taskIdSchema }),
  },
  {
    method: 'GET',
    regex: /^\/uav\/mapping\/([^/]+)\/index$/,
    params: z.object({ taskId: taskIdSchema }),
  },
  {
    method: 'GET',
    regex: /^\/uav\/mapping\/([^/]+)\/snapshot$/,
    params: z.object({ taskId: taskIdSchema }),
  },
  {
    method: 'GET',
    regex: /^\/uav\/mapping\/([^/]+)\/chunk$/,
    params: z.object({ taskId: taskIdSchema }),
    query: z.object({
      chunkIndex: z.preprocess((value) => Number(value), z.number().int().min(0)),
    }),
  },
  {
    method: 'GET',
    regex: /^\/uav\/inspect\/([^/]+)\/pcd$/,
    params: z.object({ taskId: taskIdSchema }),
    query: z.object({
      scene_name: z.string().trim().max(80).optional(),
    }),
  },
  {
    method: 'GET',
    regex: /^\/uav\/inspect\/([^/]+)\/video$/,
    params: z.object({ taskId: taskIdSchema }),
    query: z.object({
      scene_name: z.string().trim().max(80).optional(),
    }),
  },
];

function getValidationRule(method, pathname) {
  const normalizedMethod = String(method || '').toUpperCase();
  for (const rule of routeValidationRules) {
    if (rule.method !== normalizedMethod) continue;
    if (rule.path && rule.path === pathname) return { rule, rawParams: null };
    if (rule.regex) {
      const match = pathname.match(rule.regex);
      if (!match) continue;
      return {
        rule,
        rawParams: { taskId: decodeURIComponent(match[1] || '') },
      };
    }
  }
  return null;
}

function requestValidationMiddleware(req, res, next) {
  const selected = getValidationRule(req.method, req.path);
  if (!selected) return next();
  try {
    const { rule, rawParams } = selected;
    if (rule.params) req.params = rule.params.parse(rawParams || req.params || {});
    if (rule.query) {
      const query = rule.query.parse(req.query || {});
      // Express 5 exposes req.query through a getter without a setter.
      Object.defineProperty(req, 'query', {
        configurable: true,
        enumerable: true,
        value: query,
        writable: true,
      });
    }
    if (rule.body) req.body = rule.body.parse(req.body || {});
    return next();
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.locals.logError = 'invalid_request';
      return res.status(400).json({
        ok: false,
        error: 'invalid_request',
        details: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    return next(error);
  }
}

module.exports = {
  getValidationRule,
  isValidHostname,
  isValidIpv4,
  requestValidationMiddleware,
};
