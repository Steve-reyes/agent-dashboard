const express = require('express');
const cors = require('cors');
const WebSocket = require('ws');
const { initDB } = require('./db.js');
const { apiRouter } = require('./routes/api.js');
const http = require('http');
const path = require('path');

const PORT = process.env.PORT || 4567;

const app = express();
const server = http.createServer(app);

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const db = initDB();
app.set('db', db);

// API routes
app.use('/api', apiRouter(express));

// WebSocket server
const wss = new WebSocket.Server({ server, path: '/ws' });

// Global WS clients registry
const wsClients = new Map();
globalThis.__wsClients = wsClients;
globalThis.__wss = wss;
app.locals.wsClients = wsClients;

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'connected' }));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`agent dashboard running on http://0.0.0.0:${PORT}`);
});
