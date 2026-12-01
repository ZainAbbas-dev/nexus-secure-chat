const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const dotenv = require('dotenv');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('node:crypto');
const authRoutes = require('./routes/authRoutes');
const e2eeRoutes = require('./routes/e2eeRoutes');
const pool = require('./config/db');
const { attachCodeCollaboration } = require('./codeCollaboration');
const { attachCallSignaling } = require('./callSignaling');
const { authenticate, requireRoom, requireUser } = require('./identity');
const { attachMessageEvents, saveEncryptedMessage } = require('./messageEvents');

dotenv.config();
const app = express();
const server = http.createServer(app); 

const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();
    cb(null, randomUUID() + (/^\.[a-z0-9]{1,12}$/.test(extension) ? extension : ''));
  }
});
const upload = multer({ storage, limits: { fileSize: 20 * 1024 * 1024 } });

const corsOptions = {
  origin: (process.env.CLIENT_URL || "http://localhost:5173").replace(/\/$/, ""),
  methods: ["GET", "POST", "PUT", "DELETE"],
  credentials: true
};

const io = new Server(server, {
  cors: corsOptions,
});

io.use(async (socket, next) => {
  try {
    const user = await authenticate(socket.handshake.auth?.token);
    if (!user) return next(new Error('Authentication required'));
    socket.data.user = user;
    next();
  } catch (error) {
    console.error('Socket authentication failed:', error.message);
    next(new Error('Authentication unavailable'));
  }
});

const onlineUsers = new Map(); 

io.on('connection', (socket) => {
  attachMessageEvents(socket);
  
  // BULLETPROOF ONLINE STATUS
  socket.on('register_user', () => {
    const email = socket.data.user.email.toLowerCase();
    socket.data.email = email; 

    // Create a Set for this user if it doesn't exist
    if (!onlineUsers.has(email)) {
      onlineUsers.set(email, new Set());
    }

    const userSockets = onlineUsers.get(email);
    const wasOffline = userSockets.size === 0;

    // Add this specific browser connection ID
    userSockets.add(socket.id);

    // If they were completely offline before this, tell everyone they are online
    if (wasOffline) {
      socket.broadcast.emit('user_online', email);
    }

    // Tell the newly connected user who else is online
    socket.emit('online_users', Array.from(onlineUsers.keys()));
  });

  socket.on('disconnect', () => {
    const email = socket.data.email;
    if (!email) return;

    const userSockets = onlineUsers.get(email);
    if (userSockets) {
      // Remove this specific browser connection ID
      userSockets.delete(socket.id); 

      // If they have no more active tabs/connections open, completely log them out
      if (userSockets.size === 0) {
        onlineUsers.delete(email);
        socket.broadcast.emit('user_offline', email);
      }
    }
  });

  const relay = (room, event, ...args) => {
    if (typeof room === 'string' && room !== socket.id && socket.rooms.has(room)) {
      socket.to(room).emit(event, ...args);
    }
  };

  socket.on('whiteboard_draw', (request) => relay(request?.room, 'receive_whiteboard_draw', request?.data));
  socket.on('whiteboard_clear', (room) => relay(room, 'receive_whiteboard_clear'));

  socket.on('typing', (room) => relay(room, 'user_typing'));
  socket.on('stop_typing', (room) => relay(room, 'user_stopped_typing'));
});

attachCodeCollaboration(io);
attachCallSignaling(io);

const PORT = process.env.PORT || 5000;

app.use(cors(corsOptions));
app.use(express.json({ limit: '8mb' }));
app.use('/uploads', express.static(uploadDir, {
  setHeaders(res, filename) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!/\.(?:jpe?g|png|gif|webp)$/i.test(filename)) {
      res.setHeader('Content-Disposition', 'attachment');
    }
  }
}));
app.use('/api/auth', authRoutes);
app.use('/api/e2ee', e2eeRoutes);

app.get('/api/rtc/ice-servers', requireUser, (_req, res) => {
  if (!process.env.RTC_ICE_SERVERS) {
    return res.json([{ urls: 'stun:stun.l.google.com:19302' }]);
  }
  try {
    const servers = JSON.parse(process.env.RTC_ICE_SERVERS);
    if (!Array.isArray(servers) || !servers.length) throw new Error('Invalid ICE configuration');
    res.json(servers);
  } catch {
    res.status(500).json({ error: 'Call network configuration is unavailable.' });
  }
});

app.post('/api/upload', requireUser, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const serverUrl = process.env.SERVER_URL || `http://localhost:${PORT}`;
  res.json({ url: `${serverUrl}/uploads/${req.file.filename}` });
}, (error, _req, res, _next) => {
  if (error.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'Attachments must be 20 MB or smaller.' });
  }
  res.status(400).json({ error: 'Could not upload the attachment.' });
});

app.put('/api/users/profile', requireUser, async (req, res) => {
  const { full_name, avatar = '', about = '', status = 'Online' } = req.body;
  try {
    const result = await pool.query(
      'UPDATE users SET full_name = $1, avatar = $2, about = $3, status = $4 WHERE id = $5 RETURNING id, full_name, email, avatar, about, status',
      [full_name, avatar, about, status, res.locals.user.id]
    );
    res.json(result.rows[0]);
  } catch (err) { 
    res.status(500).json({ error: 'Failed to update profile' }); 
  }
});

app.get('/api/users', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, full_name, email, avatar, is_verified FROM users ORDER BY full_name ASC');
    res.json(result.rows);
  } catch (err) { 
    res.status(500).json({ error: 'Failed to fetch users' }); 
  }
});

app.post('/api/messages', requireUser, async (req, res) => {
  if (!req.body?.clientMessageId) return res.status(400).json({ error: 'Message ID is required' });
  const saved = await saveEncryptedMessage(req.body, res.locals.user);
  if (!saved.id) return res.status(422).json(saved);
  if (!saved.replayed) io.to(saved.room_id).emit('receive_message', saved);
  res.status(saved.replayed ? 200 : 201).json(saved);
});

app.get('/api/messages/:room_id', requireUser, requireRoom, async (req, res) => {
  try {
    const { room_id } = req.params;
    const result = await pool.query("SELECT * FROM messages WHERE room_id = $1 ORDER BY id ASC", [room_id]);
    res.json(result.rows);
  } catch (err) { 
    res.status(500).json({ error: 'Failed to fetch messages' }); 
  }
});

app.get('/api/trust/:room_id', requireUser, requireRoom, async (req, res) => {
  try {
    const { room_id } = req.params;
    const result = await pool.query('SELECT COUNT(*) FROM messages WHERE room_id = $1', [room_id]);
    const count = parseInt(result.rows[0].count, 10);
    
    let score = 10;
    let level = "New Contact";
    
    if (count > 50) { score = 98; level = "Highly Trusted"; }
    else if (count > 20) { score = 75; level = "Trusted"; }
    else if (count > 5) { score = 40; level = "Established"; }
    
    res.json({ score, level, count });
  } catch (err) { 
    res.status(500).json({ error: 'Failed to fetch trust score' }); 
  }
});

async function start() {
  const migrationDir = path.join(__dirname, 'migrations');
  for (const file of fs.readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort()) {
    await pool.query(fs.readFileSync(path.join(migrationDir, file), 'utf8'));
  }
  server.listen(PORT, () => console.log(`Nexus Backend running on port ${PORT}`));
}

start().catch(async error => {
  console.error('Database initialization failed:', error.message);
  process.exitCode = 1;
  await pool.end();
});
