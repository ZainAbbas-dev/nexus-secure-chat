# Chat feature debugging and implementation plan

> For implementers. Use test-driven development to reproduce each defect and verification-before-completion to confirm checks.

**Goal** — Verify the README workflows in two browsers, fix behavior that fails, and prepare a Render and Vercel deployment for review.

**Architecture** — Keep Express, Socket.IO, PostgreSQL, React, and Monaco. Register public device keys through authenticated API calls. Encrypt new message bodies in the browser and retain compatibility with historical messages. Analyze incoming plaintext locally after decryption. Synchronize Monaco through versioned, transformed operations.

- [x] Test a two-browser workflow for login, presence, receipts, trust, upload, whiteboard, editing, media, and deletion.
- [x] Cover the key envelope with round-trip, multi-device, wrong-key, and tamper tests. Wire device registration and message encryption into chat. Report unavailable keys to the sender.
- [x] Verify local scam classification with phishing, suspicious URL, crypto, benign, and ordinary conversation cases.
- [x] Cover simultaneous editor operations and late joins. Exercise the editor in two independent browsers.
- [x] Verify lint, the production build, and application health.
- [ ] Deploy through connected Render and Vercel projects and verify the exact user-facing URL. Deployment access is pending.
