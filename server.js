const express  = require('express');
const cors     = require('cors');
const path     = require('path');
const fetch    = require('node-fetch');
const { v4: uuidv4 } = require('uuid');
const crypto   = require('crypto');
const cfg      = require('./config');

const app = express();
app.use(cors());
app.use(express.json());

/* ─── Auth: serve login.html for unauthenticated GET / ──────────────── */
app.use((req, res, next) => {
  // Skip API routes and static assets
  if (req.path.startsWith('/api/') || req.path.includes('.')) return next();
  // Let the static middleware handle it — auth check is done client-side
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

/* ─── IBM IAM token cache ────────────────────────────────────────────── */
let _iamToken   = null;
let _tokenExpAt = 0;

async function getIAMToken() {
  if (_iamToken && Date.now() < _tokenExpAt - 60_000) return _iamToken;

  const res = await fetch(cfg.IBM_IAM_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ibm:params:oauth:grant-type:apikey',
      apikey:     cfg.IBM_API_KEY,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`IAM token error ${res.status}: ${text}`);
  }

  const data = await res.json();
  _iamToken   = data.access_token;
  _tokenExpAt = Date.now() + data.expires_in * 1000;
  return _iamToken;
}

/* ─── User store (in-memory — replace with DB in production) ────────── */
const users = new Map();   // email → { id, firstName, lastName, email, company, passwordHash, createdAt }
const tokens = new Map();  // token → userId

function hashPassword(pw) {
  return crypto.createHash('sha256').update(pw + 'sba_salt_2025').digest('hex');
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/* seed a demo account */
(function seedDemo() {
  const id = uuidv4();
  users.set('demo@smartbiz.ai', {
    id, firstName: 'Demo', lastName: 'User',
    email: 'demo@smartbiz.ai', company: 'SmartBiz Inc.',
    passwordHash: hashPassword('demo1234'), createdAt: new Date(),
  });
})();

/* ─── Auth Routes ────────────────────────────────────────────────────── */

// Register
app.post('/api/auth/register', (req, res) => {
  const { firstName, lastName, email, company, password } = req.body;
  if (!firstName || !email || !password)
    return res.status(400).json({ error: 'firstName, email and password are required.' });
  if (password.length < 8)
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (users.has(email.toLowerCase()))
    return res.status(409).json({ error: 'An account with this email already exists.' });

  const id = uuidv4();
  const user = {
    id, firstName, lastName, email: email.toLowerCase(),
    company: company || '', passwordHash: hashPassword(password), createdAt: new Date(),
  };
  users.set(email.toLowerCase(), user);

  const token = generateToken();
  tokens.set(token, id);
  res.status(201).json({ token, user: sanitizeUser(user) });
});

// Login
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return res.status(400).json({ error: 'Email and password are required.' });

  const user = users.get(email.toLowerCase());
  if (!user || user.passwordHash !== hashPassword(password))
    return res.status(401).json({ error: 'Invalid email or password.' });

  const token = generateToken();
  tokens.set(token, user.id);
  res.json({ token, user: sanitizeUser(user) });
});

// Get current user
app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: sanitizeUser(req.user) });
});

// Free trial — creates a temporary guest account, no registration needed
app.post('/api/auth/trial', (req, res) => {
  const id    = uuidv4();
  const guestNum = users.size + 1;
  const user  = {
    id,
    firstName: 'Guest',
    lastName:  `User #${guestNum}`,
    email:     `guest_${id.slice(0, 8)}@trial.local`,
    company:   '',
    passwordHash: '',   // no password — trial accounts can't sign in with credentials
    isTrial:   true,
    trialMsgsLeft: 10,
    createdAt: new Date(),
  };
  users.set(user.email, user);

  const token = generateToken();
  tokens.set(token, id);
  res.status(201).json({ token, user: sanitizeUser(user) });
});

// Logout
app.post('/api/auth/logout', (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) tokens.delete(token);
  res.json({ ok: true });
});

function sanitizeUser(u) {
  return {
    id: u.id, firstName: u.firstName, lastName: u.lastName,
    email: u.email, company: u.company, createdAt: u.createdAt,
    isTrial: u.isTrial || false,
    trialMsgsLeft: u.isTrial ? (u.trialMsgsLeft ?? 10) : null,
  };
}

function requireAuth(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token || !tokens.has(token))
    return res.status(401).json({ error: 'Unauthorized. Please sign in.' });
  const userId = tokens.get(token);
  req.user = [...users.values()].find(u => u.id === userId);
  if (!req.user) return res.status(401).json({ error: 'User not found.' });
  next();
}

/* ─── Session store (in-memory) ─────────────────────────────────────── */
const sessions = new Map();

function getSession(id) {
  if (!sessions.has(id)) {
    sessions.set(id, { id, messages: [], businessContext: null, createdAt: new Date() });
  }
  return sessions.get(id);
}

/* ─── System prompt builder ─────────────────────────────────────────── */
const BASE_SYSTEM = `You are a Smart Business Agent — an expert AI assistant specialising in:
• Business strategy & planning
• Financial analysis & forecasting
• Market research & competitive intelligence
• Operations & process optimisation
• Sales, marketing & customer insights
• HR, talent management & culture
• Technology & digital transformation
• Risk management & compliance

You provide clear, structured, actionable advice tailored to the business context provided.
Use markdown formatting (headers, bullet points, tables) where it improves clarity.
When asked for analysis, always include: key findings, recommendations, and next steps.
Be concise yet comprehensive. Respond in the same language the user uses.`;

function buildSystemPrompt(ctx) {
  if (!ctx) return BASE_SYSTEM;
  return `${BASE_SYSTEM}

── BUSINESS CONTEXT ──────────────────────────────────────────────────────
Company     : ${ctx.companyName  || 'Not specified'}
Industry    : ${ctx.industry     || 'Not specified'}
Size        : ${ctx.size         || 'Not specified'}
Revenue     : ${ctx.revenue      || 'Not specified'}
Goals       : ${ctx.goals        || 'Not specified'}
Challenges  : ${ctx.challenges   || 'Not specified'}
──────────────────────────────────────────────────────────────────────────
Always consider this context in every response.`;
}

/* ─── WatsonX chat call ──────────────────────────────────────────────── */
async function watsonxChat(systemPrompt, messages) {
  const token = await getIAMToken();

  const payload = {
    project_id:        cfg.IBM_PROJECT_ID,
    model_id:          cfg.IBM_MODEL_ID,
    frequency_penalty: 0,
    max_tokens:        2000,
    presence_penalty:  0,
    temperature:       0,
    top_p:             1,
    messages: [
      { role: 'system', content: systemPrompt },
      ...messages,
    ],
  };

  const res = await fetch(cfg.IBM_WATSONX_URL, {
    method:  'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`WatsonX error ${res.status}: ${text}`);
  }

  const data = await res.json();
  return data.choices?.[0]?.message?.content ?? '*(empty response)*';
}

/* ─── Routes ─────────────────────────────────────────────────────────── */

// Create / get session — auth optional (works with or without token)
app.post('/api/session', (req, res) => {
  const token  = req.headers.authorization?.replace('Bearer ', '');
  const userId = token ? tokens.get(token) : null;
  const id      = uuidv4();
  const session = getSession(id);
  session.userId = userId || null;
  res.json({ sessionId: id, createdAt: session.createdAt });
});

// Save business context for a session
app.post('/api/session/:id/context', (req, res) => {
  const session = getSession(req.params.id);
  session.businessContext = req.body;
  res.json({ ok: true });
});

// Get session history
app.get('/api/session/:id/history', (req, res) => {
  const session = getSession(req.params.id);
  res.json({ messages: session.messages, context: session.businessContext });
});

// Clear session history
app.delete('/api/session/:id/history', (req, res) => {
  const session = getSession(req.params.id);
  session.messages = [];
  res.json({ ok: true });
});

// Main chat endpoint
app.post('/api/chat', async (req, res) => {
  const { sessionId, message } = req.body;
  if (!sessionId || !message?.trim()) {
    return res.status(400).json({ error: 'sessionId and message are required.' });
  }

  // Trial limit enforcement
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token && tokens.has(token)) {
    const userId  = tokens.get(token);
    const user    = [...users.values()].find(u => u.id === userId);
    if (user?.isTrial) {
      if (user.trialMsgsLeft <= 0) {
        return res.status(403).json({
          error: 'Your free trial of 10 messages has been used. Sign up for free to continue.',
          trialExpired: true,
        });
      }
      user.trialMsgsLeft--;
    }
  }

  const session = getSession(sessionId);
  session.messages.push({ role: 'user', content: message.trim() });

  // keep last 30 turns to stay within token limits
  const window = session.messages.slice(-30);

  try {
    const systemPrompt = buildSystemPrompt(session.businessContext);
    const reply        = await watsonxChat(systemPrompt, window);

    session.messages.push({ role: 'assistant', content: reply });

    // return updated trial quota so client can show the counter
    const trialMsgsLeft = (() => {
      if (!token || !tokens.has(token)) return null;
      const uid = tokens.get(token);
      const u   = [...users.values()].find(u => u.id === uid);
      return u?.isTrial ? u.trialMsgsLeft : null;
    })();

    res.json({ reply, messageCount: session.messages.length, trialMsgsLeft });
  } catch (err) {
    console.error('[chat error]', err.message);
    session.messages.pop(); // remove the failed user message
    res.status(500).json({ error: err.message });
  }
});

// Quick-prompt shortcuts
app.get('/api/prompts', (req, res) => {
  res.json({
    prompts: [
      { label: '📊 SWOT Analysis',          text: 'Perform a detailed SWOT analysis for my business.' },
      { label: '💰 Revenue Growth Plan',    text: 'Create a 90-day revenue growth plan with actionable steps.' },
      { label: '📈 Market Opportunity',     text: 'Identify the top 3 market opportunities I should pursue.' },
      { label: '⚙️ Operational Audit',      text: 'Audit my operations and suggest efficiency improvements.' },
      { label: '🎯 Marketing Strategy',     text: 'Build a lean marketing strategy for the next quarter.' },
      { label: '🤝 Customer Retention',     text: 'How can I improve customer retention and reduce churn?' },
      { label: '🛡️ Risk Assessment',        text: 'Identify the top business risks I face and mitigation strategies.' },
      { label: '🚀 Digital Transformation', text: 'What digital tools and processes should I adopt to modernise?' },
    ],
  });
});

// Stats for dashboard
app.get('/api/stats', (req, res) => {
  const allSessions = [...sessions.values()];
  const totalMessages = allSessions.reduce((s, sess) => s + sess.messages.length, 0);
  const userMessages  = allSessions.reduce((s, sess) => s + sess.messages.filter(m => m.role === 'user').length, 0);
  const aiMessages    = allSessions.reduce((s, sess) => s + sess.messages.filter(m => m.role === 'assistant').length, 0);
  res.json({
    totalSessions:  allSessions.length,
    totalMessages,
    userMessages,
    aiMessages,
    totalUsers:     users.size,
    uptime:         Math.floor(process.uptime()),
  });
});

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await getIAMToken();
    res.json({ status: 'ok', model: cfg.IBM_MODEL_ID, timestamp: new Date() });
  } catch (e) {
    res.status(503).json({ status: 'error', error: e.message });
  }
});

/* ─── Start ──────────────────────────────────────────────────────────── */
app.listen(cfg.PORT, () => {
  console.log(`\n🚀  Smart Business Agent running at http://localhost:${cfg.PORT}\n`);
});
