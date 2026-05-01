const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(cors());
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || 'cloudgaming-secret-key-change-in-production';
const SESSION_LIMIT_FREE = 30 * 60 * 1000; // 30 minutes in ms

// ─── In-memory "database" (replace with PostgreSQL/MongoDB in production) ───
const users = new Map();
const sessions = new Map();
const sessionUsage = new Map(); // userId -> ms used today

const GAMES = [
  { id: 'g1', title: 'Pixel Quest', genre: 'RPG', thumbnail: '🗡️', tier: 'free', rating: 4.5, players: '12.4K', description: 'Classic dungeon crawler with modern flair' },
  { id: 'g2', title: 'Neon Racer', genre: 'Racing', thumbnail: '🏎️', tier: 'free', rating: 4.2, players: '8.1K', description: 'High-speed cyberpunk street racing' },
  { id: 'g3', title: 'Sky Fortress', genre: 'Strategy', thumbnail: '🏰', tier: 'free', rating: 4.7, players: '22.9K', description: 'Build empires in the clouds' },
  { id: 'g4', title: 'Deep Void', genre: 'FPS', thumbnail: '🚀', tier: 'pro', rating: 4.8, players: '41.2K', description: 'Sci-fi shooter in zero gravity' },
  { id: 'g5', title: 'Shadow Run', genre: 'Stealth', thumbnail: '🥷', tier: 'pro', rating: 4.6, players: '15.7K', description: 'Ninja parkour through neon cities' },
  { id: 'g6', title: 'Mech Wars', genre: 'Action', thumbnail: '🤖', tier: 'pro', rating: 4.9, players: '67.3K', description: 'Giant robot battles with friends' },
];

// ─── Middleware ───────────────────────────────────────────────────────────────
function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

// ─── Auth Routes ──────────────────────────────────────────────────────────────
app.post('/api/register', async (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password)
    return res.status(400).json({ error: 'All fields required' });
  if (users.has(email))
    return res.status(409).json({ error: 'Email already registered' });

  const hashed = await bcrypt.hash(password, 10);
  const user = { id: uuidv4(), username, email, password: hashed, tier: 'free', createdAt: Date.now() };
  users.set(email, user);

  const token = jwt.sign({ id: user.id, email, username, tier: 'free' }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, username, email, tier: 'free' } });
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  const user = users.get(email);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

  const token = jwt.sign({ id: user.id, email, username: user.username, tier: user.tier }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, username: user.username, email, tier: user.tier } });
});

// ─── Games Routes ─────────────────────────────────────────────────────────────
app.get('/api/games', auth, (req, res) => {
  const { tier } = req.user;
  const games = GAMES.map(g => ({
    ...g,
    locked: g.tier === 'pro' && tier === 'free'
  }));
  res.json(games);
});

// ─── Session Routes ───────────────────────────────────────────────────────────
app.post('/api/sessions/start', auth, (req, res) => {
  const { gameId } = req.body;
  const game = GAMES.find(g => g.id === gameId);
  if (!game) return res.status(404).json({ error: 'Game not found' });

  const { id: userId, tier } = req.user;

  // Check if pro game for free user
  if (game.tier === 'pro' && tier === 'free')
    return res.status(403).json({ error: 'Upgrade to Pro to play this game' });

  // Check existing session
  const existing = [...sessions.values()].find(s => s.userId === userId && s.status === 'active');
  if (existing) return res.status(409).json({ error: 'Session already active', session: existing });

  // Check daily limit for free tier
  if (tier === 'free') {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const usageKey = `${userId}:${todayStart}`;
    const used = sessionUsage.get(usageKey) || 0;
    if (used >= SESSION_LIMIT_FREE)
      return res.status(429).json({ error: 'Daily limit reached (30 min). Upgrade to Pro for unlimited play.' });
  }

  // Simulate VM allocation
  const session = {
    id: uuidv4(),
    userId,
    gameId,
    gameName: game.title,
    status: 'active',
    startedAt: Date.now(),
    server: `vm-${Math.floor(Math.random() * 100)}.cloudgaming.io`,
    region: ['us-east-1', 'eu-west-1', 'ap-southeast-1'][Math.floor(Math.random() * 3)],
    resolution: '1080p',
    fps: 60,
    latency: Math.floor(Math.random() * 30) + 10,
    streamUrl: `wss://stream.cloudgaming.io/session/${uuidv4()}`, // simulated
  };

  sessions.set(session.id, session);
  res.json({ session });
});

app.post('/api/sessions/:id/end', auth, (req, res) => {
  const session = sessions.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  if (session.userId !== req.user.id)
    return res.status(403).json({ error: 'Not your session' });

  const duration = Date.now() - session.startedAt;
  session.status = 'ended';
  session.endedAt = Date.now();
  session.duration = duration;

  // Track usage for free tier
  if (req.user.tier === 'free') {
    const todayStart = new Date().setHours(0, 0, 0, 0);
    const usageKey = `${req.user.id}:${todayStart}`;
    const prev = sessionUsage.get(usageKey) || 0;
    sessionUsage.set(usageKey, prev + duration);
  }

  sessions.set(session.id, session);
  res.json({ session, duration: Math.round(duration / 1000) });
});

app.get('/api/sessions/active', auth, (req, res) => {
  const session = [...sessions.values()].find(
    s => s.userId === req.user.id && s.status === 'active'
  );
  res.json({ session: session || null });
});

app.get('/api/usage', auth, (req, res) => {
  const todayStart = new Date().setHours(0, 0, 0, 0);
  const usageKey = `${req.user.id}:${todayStart}`;
  const used = sessionUsage.get(usageKey) || 0;
  res.json({
    usedMs: used,
    usedMin: Math.round(used / 60000),
    limitMin: req.user.tier === 'free' ? 30 : null,
    remainingMin: req.user.tier === 'free' ? Math.max(0, 30 - Math.round(used / 60000)) : null,
  });
});

// ─── Health ───────────────────────────────────────────────────────────────────
app.get('/api/health', (_, res) => res.json({ status: 'ok', uptime: process.uptime() }));

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`🎮 CloudGaming API running on port ${PORT}`));
