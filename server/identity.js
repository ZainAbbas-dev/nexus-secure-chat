const jwt = require('jsonwebtoken');
const pool = require('./config/db');

function isDatabaseId(id) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

async function authenticate(token) {
  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
  if (!isDatabaseId(claims?.id)) return null;
  const { rows } = await pool.query('SELECT id, email, full_name FROM users WHERE id = $1', [claims.id]);
  return rows[0] ?? null;
}

async function requireUser(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const bearer = req.get('Authorization')?.match(/^Bearer (\S+)$/i);
  const user = bearer && await authenticate(bearer[1]);
  if (!user) return res.status(401).json({ error: 'Authentication required' });
  res.locals.user = user;
  next();
}

async function getRoomParticipantIds(room) {
  if (typeof room !== 'string' || room.length > 255) return [];

  // Room IDs concatenate the two sorted email addresses. Check every possible
  // delimiter because an email address can itself contain underscores.
  const candidates = [];
  for (let index = room.indexOf('_'); index !== -1; index = room.indexOf('_', index + 1)) {
    const first = room.slice(0, index);
    const second = room.slice(index + 1);
    if (first && first < second) candidates.push([first, second]);
  }
  if (!candidates.length) return [];

  const { rows } = await pool.query(
    'SELECT id, lower(email) AS email FROM users WHERE lower(email) = ANY($1::text[])',
    [[...new Set(candidates.flat())]]
  );
  const idsByEmail = new Map();
  for (const { id, email } of rows) {
    if (!idsByEmail.has(email)) idsByEmail.set(email, []);
    idsByEmail.get(email).push(id);
  }
  const pairs = candidates.filter(([first, second]) => idsByEmail.has(first) && idsByEmail.has(second));
  if (pairs.length !== 1) return [];
  const [first, second] = pairs[0];
  const participants = [...idsByEmail.get(first), ...idsByEmail.get(second)];
  return participants.length === 2 ? participants : [];
}

async function isRoomMember(room, userId) {
  return (await getRoomParticipantIds(room)).includes(userId);
}

async function requireRoom(req, res, next) {
  if (!await isRoomMember(req.params.room_id, res.locals.user.id)) {
    return res.status(403).json({ error: 'Conversation unavailable' });
  }
  next();
}

module.exports = { authenticate, getRoomParticipantIds, isDatabaseId, isRoomMember, requireRoom, requireUser };
