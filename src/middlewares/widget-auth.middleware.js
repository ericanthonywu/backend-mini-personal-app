'use strict';

const crypto = require('crypto');
const env = require('../config/env');
const authService = require('../services/auth.service');

/**
 * Constant-time string comparison to avoid timing side-channels on static tokens.
 *
 * @param {string} provided
 * @param {string} expected
 * @returns {boolean}
 */
function matchesStaticToken(provided, expected) {
  if (!expected || !provided) return false;
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Read-only widget authentication middleware for GET /api/widget/summary.
 *
 * Accepts either:
 *   1. The dedicated static GARMIN_WIDGET_TOKEN (scoped strictly to this route), or
 *   2. A valid standard user JWT.
 */
function widgetAuthMiddleware(req, res, next) {
  const authHeader = req.headers['authorization'];
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice('Bearer '.length).trim();
  } else if (typeof req.headers['x-widget-token'] === 'string') {
    token = req.headers['x-widget-token'].trim();
  }

  if (!token) {
    return res.status(401).json({ error: 'Authorization header missing or malformed' });
  }

  if (matchesStaticToken(token, env.GARMIN_WIDGET_TOKEN)) {
    req.user = { sub: 'garmin-widget', scope: 'widget:read' };
    return next();
  }

  try {
    req.user = authService.verifyToken(token);
    return next();
  } catch (err) {
    return res.status(err.statusCode || 401).json({ error: err.message });
  }
}

module.exports = widgetAuthMiddleware;
