const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcrypt');
const pool = require('../config/db');

const confirmation = 'If an account exists for that address, we’ll email you a reset link.';
const invalidLink = 'This link is invalid or has expired. Request a new reset link.';
const digest = (token) => createHash('sha256').update(token).digest('hex');

function validatePassword(password) {
  return typeof password === 'string' && password.length >= 8 && Buffer.byteLength(password) <= 72;
}

function resetLink(clientUrl, token) {
  const link = new URL('/reset-password', clientUrl);
  link.hash = new URLSearchParams({ token }).toString();
  return link.toString();
}

async function sendResetEmail(email, link) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      from: process.env.PASSWORD_RESET_FROM,
      to: [email],
      subject: 'Reset your Nexus Secure Chat password',
      text: `Reset your password using this link within 30 minutes.\n\n${link}\n\nIf you did not request this, ignore this email.`,
    }),
  });
  if (!response.ok) throw new Error('Password reset email provider rejected delivery');
}

function createPasswordReset({ db = pool, sendEmail = sendResetEmail } = {}) {
  async function requestReset(req, res) {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 100) {
      return res.status(400).json({ error: 'Enter a valid email address.' });
    }
    const { CLIENT_URL, RESEND_API_KEY, PASSWORD_RESET_FROM } = process.env;
    if (!CLIENT_URL || !RESEND_API_KEY || !PASSWORD_RESET_FROM) {
      return res.status(503).json({ error: 'Password reset email is currently unavailable.' });
    }

    const token = randomBytes(32).toString('base64url');
    const link = resetLink(CLIENT_URL, token);
    const tokenHash = digest(token);
    const { rows } = await db.query(
      `WITH account AS (
         SELECT id, email FROM users WHERE email = $1 OR email = lower($1)
         ORDER BY (email = $1) DESC LIMIT 1
       ), issued AS (
         INSERT INTO password_resets (user_id, token_hash, expires_at)
         SELECT id, $2, NOW() + INTERVAL '30 minutes' FROM account
         ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash,
           expires_at = EXCLUDED.expires_at, requested_at = NOW()
         WHERE password_resets.requested_at <= NOW() - INTERVAL '1 minute'
         RETURNING user_id
       )
       SELECT email FROM account JOIN issued ON issued.user_id = account.id`,
      [email, tokenHash],
    );
    if (rows.length) {
      void sendEmail(rows[0].email, link).catch(async () => {
        console.error('Password reset email delivery failed');
        await db.query('DELETE FROM password_resets WHERE token_hash = $1', [tokenHash]).catch(() => {});
      });
    }
    res.status(202).json({ message: confirmation });
  }

  async function completeReset(req, res) {
    const { token, password } = req.body ?? {};
    if (!validatePassword(password)) {
      return res.status(400).json({ error: 'Use at least 8 characters and at most 72 UTF-8 bytes.' });
    }
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      return res.status(400).json({ error: invalidLink });
    }

    const tokenHash = digest(token);
    const valid = await db.query(
      'SELECT 1 FROM password_resets WHERE token_hash = $1 AND expires_at > NOW()',
      [tokenHash],
    );
    if (!valid.rowCount) return res.status(400).json({ error: invalidLink });

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await db.query(
      `WITH consumed AS (
         DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > NOW()
         RETURNING user_id
       )
       UPDATE users SET password_hash = $2 FROM consumed WHERE users.id = consumed.user_id`,
      [tokenHash, passwordHash],
    );
    if (!result.rowCount) return res.status(400).json({ error: invalidLink });
    res.json({ message: 'Password updated. You can now sign in.' });
  }

  return { requestReset, completeReset };
}

module.exports = { createPasswordReset, validatePassword, resetLink };
