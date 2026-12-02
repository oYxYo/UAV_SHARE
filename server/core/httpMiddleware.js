'use strict';

const cors = require('cors');
const crypto = require('crypto');

function parseCorsOrigins(raw) {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function createCorsOptions(corsOrigins) {
  const origins = Array.isArray(corsOrigins) ? corsOrigins : [];
  const allowAll = origins.length === 0 || origins.includes('*');
  return {
    origin(origin, callback) {
      if (!origin || allowAll || origins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
  };
}

function createCorsMiddleware(corsOrigins) {
  return cors(createCorsOptions(corsOrigins));
}

function extractTokenFromAuthHeader(authHeader) {
  const auth = typeof authHeader === 'string' ? authHeader.trim() : '';
  if (!auth) return '';
  const bearerPrefix = 'Bearer ';
  return auth.startsWith(bearerPrefix) ? auth.slice(bearerPrefix.length).trim() : auth;
}

function extractTokenFromRequest(req) {
  const headerToken = extractTokenFromAuthHeader(req.headers.authorization);
  if (headerToken) return headerToken;
  try {
    const full = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const queryToken = full.searchParams.get('token');
    return typeof queryToken === 'string' ? queryToken.trim() : '';
  } catch {
    return '';
  }
}

function shouldGuardHttpRequest(req) {
  const method = String(req.method || '').toUpperCase();
  const requestPath = String(req.path || '');
  if (requestPath === '/health') return false;
  if (requestPath.startsWith('/uav/ble/')) return true;
  if (requestPath.startsWith('/uav/')) return true;
  if (requestPath.startsWith('/library/')) return true;
  if (requestPath.startsWith('/uav/scenes') || requestPath.startsWith('/scenes')) return true;
  if (method === 'POST' && requestPath === '/library/upload') return true;
  if (method === 'DELETE' && /^\/library\/assets\/[^/]+$/.test(requestPath)) return true;
  return false;
}

function createAuthMiddleware(authToken) {
  return function authMiddleware(req, res, next) {
    if (!authToken || !shouldGuardHttpRequest(req)) return next();
    const token = extractTokenFromAuthHeader(req.headers.authorization);
    if (token !== authToken) {
      res.locals.logError = 'unauthorized';
      return res.status(401).json({ ok: false, error: 'unauthorized' });
    }
    return next();
  };
}

function normalizeNonEmpty(value) {
  if (value == null) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

function deriveTaskId(req, res) {
  const fromResponse = normalizeNonEmpty(res?.locals?.logTaskId);
  if (fromResponse) return fromResponse;
  return normalizeNonEmpty(
    req?.params?.taskId ||
      req?.query?.taskId ||
      req?.body?.taskId ||
      req?.query?.mappingTaskId ||
      req?.body?.mappingTaskId,
  );
}

function deriveRoute(req) {
  const routePath = req?.route?.path ? String(req.route.path) : req?.path || '/';
  return `${String(req?.method || 'GET').toUpperCase()} ${routePath}`;
}

function createRequestLogging({
  logger,
  normalizeSerialNumber,
  findUavStateByEndpoint,
  getUavKey,
}) {
  function deriveUavKey(req) {
    const serialNumber = normalizeSerialNumber(
      req?.params?.serialNumber ||
        req?.query?.serialNumber ||
        req?.body?.serialNumber ||
        req?.params?.uavKey ||
        req?.query?.uavKey ||
        req?.body?.uavKey,
    );
    if (serialNumber) return serialNumber;
    const ip = normalizeNonEmpty(req?.params?.ip || req?.query?.ip || req?.body?.ip);
    const port = normalizeNonEmpty(req?.params?.port || req?.query?.port || req?.body?.port);
    if (!ip || !port) return null;
    const state = findUavStateByEndpoint(ip, port);
    return state ? getUavKey(state.meta) : null;
  }

  function requestLogFields(req, res) {
    const status = Number(res?.statusCode || 200);
    const errorText =
      normalizeNonEmpty(res?.locals?.logError) || (status >= 400 ? `HTTP_${status}` : null);
    return {
      requestId: normalizeNonEmpty(req?.requestId),
      uavKey: deriveUavKey(req),
      taskId: deriveTaskId(req, res),
      route: deriveRoute(req),
      status,
      error: errorText,
    };
  }

  function requestLoggingMiddleware(req, res, next) {
    const headerRequestId = req.headers['x-request-id'];
    const requestId =
      typeof headerRequestId === 'string' && headerRequestId.trim()
        ? headerRequestId.trim()
        : crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    res.locals.logError = null;
    res.locals.logTaskId = null;

    const startedAt = Date.now();
    const rawJson = res.json.bind(res);
    res.json = (payload) => {
      if (payload && typeof payload === 'object') {
        if (typeof payload.error === 'string') {
          res.locals.logError = payload.error;
        }
        const responseTaskId = normalizeNonEmpty(
          payload.taskId ||
            (payload.data && typeof payload.data === 'object'
              ? payload.data.taskId || payload.data.mappingTaskId
              : null),
        );
        if (responseTaskId) {
          res.locals.logTaskId = responseTaskId;
        }
      }
      return rawJson(payload);
    };

    res.on('finish', () => {
      const fields = requestLogFields(req, res);
      const durationMs = Date.now() - startedAt;
      const level = fields.status >= 500 ? 'error' : fields.status >= 400 ? 'warn' : 'info';
      logger[level]({ ...fields, durationMs }, 'request_complete');
    });

    next();
  }

  return {
    middleware: requestLoggingMiddleware,
    requestLogFields,
  };
}

module.exports = {
  createAuthMiddleware,
  createCorsMiddleware,
  createCorsOptions,
  createRequestLogging,
  deriveRoute,
  extractTokenFromAuthHeader,
  extractTokenFromRequest,
  normalizeNonEmpty,
  parseCorsOrigins,
  shouldGuardHttpRequest,
};
