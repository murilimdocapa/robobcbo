require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const socketIo = require('socket.io');

const { fetchLatestSequence } = require('./scraper');

const PORT = process.env.PORT || 4000;
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 3000);

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = socketIo(server, {
  cors: { origin: '*' }
});

// In-memory last known sequence to avoid duplicates
let lastKnown = null;

// simple endpoint for manual fetch
app.get('/api/latest', async (req, res) => {
  try {
    const seq = await fetchLatestSequence();
    return res.json({ ok: true, sequence: seq });
  } catch (err) {
    console.error('Error /api/latest:', err);
    return res.status(500).json({ ok: false, error: String(err) });
  }
});

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);
  // Send current known immediately if available
  if (lastKnown) socket.emit('update', lastKnown);

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});

// polling loop
async function pollingLoop() {
  try {
    const seq = await fetchLatestSequence();
    // seq should be an array like ['P','B','P','T',...]
    if (!seq) {
      // nothing parsed
      return;
    }
    // simple compare
    const key = JSON.stringify(seq);
    if (key !== JSON.stringify(lastKnown)) {
      lastKnown = seq;
      io.emit('update', seq);
      console.log('Emit update:', seq.slice(-10)); // log tail
    }
  } catch (err) {
    console.error('Polling error:', err);
  }
}

setInterval(pollingLoop, POLL_INTERVAL_MS);

// also do an initial call
pollingLoop();

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Endpoint: http://localhost:${PORT}/api/latest`);
});
