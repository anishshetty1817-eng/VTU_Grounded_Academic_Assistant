import express, { Request, Response } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

app.use(express.json({ limit: '42mb' }));

const ragServiceUrl = (process.env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const authSessions = new Map<string, number>();
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function safeEqual(left: string, right: string) {
  if (left.length > 256 || right.length > 256) return false;
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest());
}

function sessionToken(req: Request) {
  const cookie = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('vtustudy_session='));
  return cookie?.slice('vtustudy_session='.length);
}

function hasSession(req: Request) {
  const token = sessionToken(req);
  const expiresAt = token ? authSessions.get(token) : undefined;
  if (!token || !expiresAt) return false;
  if (expiresAt <= Date.now()) {
    authSessions.delete(token);
    return false;
  }
  return true;
}

app.post('/api/auth/login', (req: Request, res: Response) => {
  const username = process.env.APP_USERNAME;
  const password = process.env.APP_PASSWORD;
  if (!username || !password) {
    return res.status(503).json({ error: 'Set APP_USERNAME and APP_PASSWORD in .env before signing in.' });
  }
  const suppliedUsername = typeof req.body?.username === 'string' ? req.body.username : '';
  const suppliedPassword = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!safeEqual(suppliedUsername, username) || !safeEqual(suppliedPassword, password)) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }

  const token = randomBytes(32).toString('hex');
  authSessions.set(token, Date.now() + SESSION_TTL_MS);
  res.cookie('vtustudy_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
  return res.json({ authenticated: true, username });
});

app.get('/api/auth/session', (req: Request, res: Response) =>
  res.json({ authenticated: hasSession(req), ...(hasSession(req) ? { username: process.env.APP_USERNAME } : {}) })
);

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const token = sessionToken(req);
  if (token) authSessions.delete(token);
  res.clearCookie('vtustudy_session', { httpOnly: true, sameSite: 'lax', path: '/' });
  return res.json({ authenticated: false });
});

app.use('/api', (req: Request, res: Response, next) => {
  if (req.path.startsWith('/auth/') || req.path === '/health') return next();
  if (!hasSession(req)) return res.status(401).json({ error: 'Please sign in to use VTU Study AI.' });
  return next();
});

async function forwardToRag(req: Request, res: Response, endpoint: string, requestBody = req.body) {
  try {
    const response = await fetch(`${ragServiceUrl}${endpoint}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      ...(req.method === 'GET' ? {} : { body: JSON.stringify(requestBody) }),
    });
    const data = await response.json();
    if (!response.ok && data.detail && !data.error) data.error = data.detail;
    return res.status(response.status).json(data);
  } catch (error) {
    console.error(`RAG service unavailable for ${endpoint}:`, error);
    return res.status(503).json({ error: 'The PDF retrieval service is unavailable. Start it and try again.' });
  }
}

app.post('/api/analyze-notes', (req: Request, res: Response) => {
  const noteContent = typeof req.body?.noteContent === 'string' ? req.body.noteContent.trim() : '';
  if (noteContent.length < 20) {
    return res.status(400).json({ error: 'Please provide at least 20 characters of study notes.' });
  }
  return forwardToRag(req, res, '/api/chat', {
    messages: [{
      sender: 'user',
      text: `Explain the concepts in these study notes using only relevant uploaded textbook passages. If the textbooks do not support a point, say so. Notes for topic retrieval: ${noteContent.slice(0, 3000)}`,
    }],
  });
});

app.post('/api/chat', (req: Request, res: Response) => forwardToRag(req, res, '/api/chat'));
app.get('/api/documents', (req: Request, res: Response) => forwardToRag(req, res, '/api/documents'));
app.get('/api/documents/:documentId/file', async (req: Request, res: Response) => {
  try {
    const response = await fetch(`${ragServiceUrl}/api/documents/${encodeURIComponent(req.params.documentId)}/file`);
    if (!response.ok) {
      const data = await response.json();
      return res.status(response.status).json({ error: data.detail || 'Uploaded PDF not found.' });
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    return res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error('RAG PDF file unavailable:', error);
    return res.status(503).json({ error: 'The PDF retrieval service is unavailable.' });
  }
});
app.get('/api/documents/:documentId/pages/:pageNumber/image', async (req: Request, res: Response) => {
  try {
    const response = await fetch(
      `${ragServiceUrl}/api/documents/${encodeURIComponent(req.params.documentId)}/pages/${encodeURIComponent(req.params.pageNumber)}/image`
    );
    if (!response.ok) {
      const data = await response.json();
      return res.status(response.status).json({ error: data.detail || 'Textbook page not found.' });
    }
    res.setHeader('Content-Type', 'image/png');
    return res.send(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error('RAG page image unavailable:', error);
    return res.status(503).json({ error: 'The PDF retrieval service is unavailable.' });
  }
});

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'VTUGround Academic Engine' });
});

// Vite Middleware for dev or static files for prod
async function setupVite() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VTUGround Server running at http://0.0.0.0:${PORT}`);
  });
}

setupVite();
