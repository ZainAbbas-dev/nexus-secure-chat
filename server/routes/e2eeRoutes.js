const { createPublicKey } = require('node:crypto');
const express = require('express');
const pool = require('../config/db');
const { isDatabaseId, requireUser } = require('../identity');

const router = express.Router();
const deviceIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isCoordinate(value) {
  return typeof value === 'string' && value.length === 43 && Buffer.from(value, 'base64url').toString('base64url') === value;
}

function readPublicKey(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { kty, crv, x, y } = value;
  if (Object.hasOwn(value, 'd') || kty !== 'EC' || crv !== 'P-256' || !isCoordinate(x) || !isCoordinate(y)) return null;

  const key = { kty, crv, x, y };
  try {
    createPublicKey({ key, format: 'jwk' });
    return key;
  } catch {
    return null;
  }
}

router.use(requireUser);

router.put('/devices/:deviceId', async (req, res) => {
  const { deviceId } = req.params;
  const publicKey = readPublicKey(req.body?.publicKey);
  if (!deviceIdPattern.test(deviceId) || !publicKey) {
    return res.status(400).json({ error: 'A valid device ID and P-256 public key are required' });
  }

  const userId = res.locals.user.id;
  await pool.query(
    `INSERT INTO e2ee_device_keys (user_id, device_id, public_key)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [userId, deviceId, JSON.stringify(publicKey)]
  );
  const { rows } = await pool.query(
    `SELECT device_id AS "deviceId", public_key AS "publicKey" FROM e2ee_device_keys
     WHERE user_id = $1 AND device_id = $2 AND public_key = $3`,
    [userId, deviceId, JSON.stringify(publicKey)]
  );
  if (!rows.length) return res.status(409).json({ error: 'This device ID is already registered' });
  res.json(rows[0]);
});

router.get('/users/:userId/devices', async (req, res) => {
  const { userId } = req.params;
  if (!/^\d+$/.test(userId) || !isDatabaseId(Number(userId))) {
    return res.status(400).json({ error: 'A valid user ID is required' });
  }

  const { rows } = await pool.query(
    `SELECT device_id AS "deviceId", public_key AS "publicKey"
     FROM e2ee_device_keys WHERE user_id = $1 ORDER BY device_id`,
    [Number(userId)]
  );
  res.json({ devices: rows });
});

router.use((error, _req, res, _next) => {
  console.error('Device key registry error:', error.message);
  res.status(500).json({ error: 'Device key registry unavailable' });
});

module.exports = router;
