# Nexus Secure Chat

A modern, privacy-focused messaging platform with end-to-end encryption, real-time collaboration, and AI-powered security analysis.

---

## Overview

Nexus Secure Chat is a full-stack messaging application built with React, Node.js, Socket.IO, and PostgreSQL. It combines strong client-side encryption with advanced features including live code collaboration, a shared whiteboard, WebRTC voice and video calls, and an AI-driven scam detection engine.

---

## Features

- **End-to-End Encryption** — New message bodies are encrypted in the browser with AES-GCM. Each message key is wrapped for the devices registered to both participants. If the recipient has no registered device, the message stays encrypted in the sender’s browser and sends automatically once the recipient registers a key and the sender has the app open. Clearing site data removes messages still queued on that device.
- **AI Spam & Scam Detection** — A small classifier runs in the browser and flags possible phishing, suspicious links, and crypto scams.
- **Trust Score Engine** — Each conversation builds a trust level based on interaction history (New Contact → Established → Trusted → Highly Trusted), displayed as a colour-coded shield.
- **Read Receipts** — Single grey tick (sent), double grey ticks (delivered), double blue ticks (read).
- **File Sharing** — Upload images and documents; image previews and downloadable links for other file types.
- **Shared Whiteboard** — Collaborative drawing with colour selection, synced in real time via WebSockets.
- **Live Code Editor** — Collaborative code editing powered by Monaco Editor (VS Code's engine) with Operational Transformation (OT).
- **WebRTC Calls** — Audio and video calls with STUN and configurable TURN, incoming-call notifications, microphone mute, and camera controls.
- **Online Presence** — Indicators show which contacts are currently online.
- **User Verification** — Verified badges for trusted contacts (admin-set in the database).
- **Message Deletion** — Hide messages for yourself or delete your own new messages for everyone. Older messages without an author account ID can only be hidden for yourself.

---

Each browser stores its private key in IndexedDB. Open Nexus Chat once on each device to register its public key before others send messages to it. Devices added later cannot read earlier encrypted messages. The server provides the public-key directory, so participants rely on its integrity. Older messages still use the legacy room-key format. A shared file URL is encrypted inside the message, while the file is stored by the server.

The scam classifier uses synthetic English examples and can miss scams or flag legitimate messages. Live code sessions synchronize concurrent edits in memory and reset when the server restarts.

## Tech Stack

| Area          | Technology                                                                        |
| ------------- | --------------------------------------------------------------------------------- |
| Frontend      | React (Vite), Tailwind CSS, Socket.IO-client, CryptoJS, Monaco Editor, Axios     |
| Backend       | Node.js, Express, Socket.IO, PostgreSQL (node-postgres), Multer                  |
| Real-time     | WebSockets (Socket.IO) for messaging, typing, and whiteboard; WebRTC for calls   |
| Security      | Web Crypto (AES-GCM, ECDH, HKDF), CryptoJS for legacy messages, JWT authentication               |
| Database      | PostgreSQL — `users` and `messages` tables                                        |
| Deployment    | Vercel (frontend), Render (backend), Neon or Render Postgres (database)           |

---

## Getting Started

### Prerequisites

- Node.js 22.12 or higher
- npm or yarn
- PostgreSQL (local or cloud, e.g., Neon)

### Installation

**1. Clone the repository**

```bash
git clone https://github.com/ZainAbbas-dev/nexus-secure-chat.git
cd nexus-secure-chat
```

**2. Backend setup**

```bash
cd server
npm install
```

Create a `.env` file in the `server` directory:

```env
PORT=5000
DATABASE_URL=postgresql://username:password@localhost:5432/nexus
JWT_SECRET=your_super_secret_key
CLIENT_URL=http://localhost:5173
SERVER_URL=http://localhost:5000
```

> For production, replace `DATABASE_URL` with your cloud PostgreSQL URI and set `CLIENT_URL` to your frontend domain.

**3. Database schema**

Run the following SQL against your PostgreSQL database:

```sql
CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  full_name VARCHAR(100),
  email VARCHAR(100) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  avatar TEXT,
  is_verified BOOLEAN DEFAULT false,
  about TEXT,
  status TEXT DEFAULT 'Online',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE messages (
  id SERIAL PRIMARY KEY,
  room_id VARCHAR(255) NOT NULL,
  author VARCHAR(100) NOT NULL,
  message TEXT,
  time VARCHAR(10),
  status VARCHAR(20) DEFAULT 'sent',
  is_deleted BOOLEAN DEFAULT false,
  deleted_for TEXT[] DEFAULT '{}',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

The backend runs database migrations at startup. The database role needs permission to create the device-key table and add message ownership metadata.

**4. Frontend setup**

```bash
cd ../client
npm install
```

Create a `.env` file in the `client` directory:

```env
VITE_API_URL=http://localhost:5000
```

> In production, set `VITE_API_URL` to your deployed backend URL (e.g., `https://your-backend.onrender.com`).

### Running Locally

Start the backend:

```bash
cd server
npm start
# or with auto-restart: npm run dev
```

Start the frontend:

```bash
cd client
npm run dev
```

Open `http://localhost:5173` in your browser.

---

### Password reset email

The sign-in form offers a single-use reset link that expires after 30 minutes. On the backend, set `RESEND_API_KEY` and `PASSWORD_RESET_FROM` (a sender on a domain verified in Resend). Set `CLIENT_URL` to the frontend origin. The backend needs HTTPS access to `api.resend.com`. Keep the API key in backend environment settings.

### Checks

Run `npm test --prefix client`, `npm run lint --prefix client`, and `npm run build --prefix client` from the repository root. Run `npm test --prefix server` for server tests. Set `NEXUS_TEST_DATABASE_URL` to a development PostgreSQL connection string to include database-backed tests. The test role needs permission to create and remove isolated schemas, and the client dependencies must be installed for the Socket.IO integration tests.

## Project Structure

```
nexus-chat/
├── client/                         # React frontend (Vite)
│   ├── public/
│   ├── src/
│   │   ├── pages/
│   │   │   ├── Login.jsx
│   │   │   └── ChatDashboard.jsx   # Main chat UI
│   │   ├── App.jsx
│   │   ├── main.jsx
│   │   └── index.css               # Tailwind entry
│   ├── package.json
│   └── vite.config.js
│
└── server/                         # Node.js backend
    ├── config/
    │   └── db.js                   # PostgreSQL pool
    ├── routes/
    │   └── authRoutes.js           # Authentication endpoints
    ├── uploads/                    # Temporary file storage
    ├── .env
    ├── package.json
    └── server.js                   # Express + Socket.IO entry point
```

---

## Deployment

This project uses a hybrid deployment model to preserve full real-time functionality.

| Layer    | Provider          | Notes                                      |
| -------- | ----------------- | ------------------------------------------ |
| Frontend | Vercel            | Set root directory to `client`             |
| Backend  | Render            | Required for WebSocket support             |
| Database | Neon / Render Postgres | Run the schema SQL once after provisioning |

### Vercel (Frontend)

1. Import the repository into Vercel.
2. Set the root directory to `client`.
3. Add the environment variable: `VITE_API_URL` = your Render backend URL.
4. Deploy.

### Render (Backend)

1. Create a new Web Service and connect your GitHub repository.
2. Set the root directory to `server`.
3. Build command: `npm install`
4. Start command: `node server.js`
5. Add `DATABASE_URL`, `JWT_SECRET`, `CLIENT_URL` (the Vercel origin), and `SERVER_URL` (the Render origin used in attachment URLs).
6. For networks that block direct peer connections, configure `RTC_ICE_SERVERS` on Render as a JSON array of WebRTC ICE server entries. The backend serves these entries to signed-in clients. Use app-scoped TURN credentials intended for client use and serve TURN over TLS for production.

> **Note:** File uploads are stored locally in `server/uploads`. For persistent uploads on Render, set `UPLOAD_DIR` to a writable directory on a persistent disk. The default container filesystem is cleared on redeploy.

---
## Screenshots

### Authentication
**Login & Sign Up**
![Login](screenshots/login.png)
![Signup](screenshots/signup.png)

### Main Interface
**Dashboard & Active Chat**
![Dashboard](screenshots/dashboard.png)
![Chat Dashboard](screenshots/chat-dashboard.png)

### Security & Identity
**Trust Score & User Profile**
![Trust Score Engine](screenshots/trust-score.png)
![User Profile](screenshots/profile.png)

### Real-Time Collaboration
**Shared Whiteboard & Live Code Sync**
![Shared Whiteboard](screenshots/shared-whiteboard.png)
![Live Code Sync](screenshots/live-code-sync.png)

### WebRTC Communications
**Audio & Video Calls**
![Audio Call](screenshots/audio-call.png)
![Video Call](screenshots/video-call.png)

---
## Contributing

Contributions are welcome. Please follow the steps below:

1. Fork the repository.
2. Create a feature branch: `git checkout -b feat/your-feature`.
3. Commit your changes: `git commit -m 'Add your feature'`.
4. Push to the branch: `git push origin feat/your-feature`.
5. Open a Pull Request.

For major changes, please open an issue first to discuss the proposed update.

---

## License

This project is licensed under the [MIT License](LICENSE).

---

## Acknowledgements

- [Vite](https://vitejs.dev) — fast frontend tooling
- [Tailwind CSS](https://tailwindcss.com) — utility-first CSS framework
- [Socket.IO](https://socket.io) — real-time engine
- [Monaco Editor](https://microsoft.github.io/monaco-editor/) — code editor component
- [CryptoJS](https://cryptojs.gitbook.io/docs/) — encryption library
- [Render](https://render.com) — backend hosting
- [Vercel](https://vercel.com) — frontend deployment
