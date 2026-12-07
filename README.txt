MAGNET POKER CLUB — ADMIN + MULTIPLAYER UPGRADE

Run on Android (Termux):
  cd ~/magnet/magnet_upgrade
  npm install
  npm start
Open on the same phone: http://localhost:3000

First-run admin (change the password after setup):
  Username: magnetadmin
  Password: MagnetPoker#8261

Features:
- Admin site title, subtitle, notice, accent/felt colors
- Admin logo and homepage image uploads (PNG/JPG/WEBP, max 2MB each)
- Classic / Midnight / Royal table themes
- User CHIP and role management; BAN / unBAN
- Admin live room list and close-room action
- Socket.IO room membership and synchronized Texas Hold'em deal, private hole cards,
  shared community cards, fold/check/call/raise actions, pot, and server-side showdown
- CHIP is virtual demo currency only; no real-money deposits or withdrawals

Important:
- This is a prototype. Keep it on a trusted network until you deploy with HTTPS,
  persistent storage, secure admin password, rate limiting and production review.
- In this local Android setup, other devices cannot connect through localhost.
  To play across devices, deploy the Node.js server to a public host and share its URL.
- Termux must remain open while the server is running.
