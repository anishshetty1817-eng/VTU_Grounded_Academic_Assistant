import express, { Request, Response } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import fs from 'fs';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

app.use(express.json({ limit: '42mb' }));

const ragServiceUrl = (process.env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const authSessions = new Map<string, number>();
const authSessionUsernames = new Map<string, string>();
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const USERS_FILE = path.resolve(process.env.USERS_FILE || './rag_data/users.json');

interface LocalUser {
  username: string;
  passwordHash: string;
  salt: string;
}

function readUsers(): LocalUser[] {
  try {
    fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
    if (!fs.existsSync(USERS_FILE)) return [];
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')) as LocalUser[];
  } catch {
    return [];
  }
}

function saveUsers(users: LocalUser[]) {
  fs.mkdirSync(path.dirname(USERS_FILE), { recursive: true });
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
}

function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password: string, user: LocalUser) {
  const hash = hashPassword(password, user.salt);
  return safeEqual(hash, user.passwordHash);
}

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
  authSessionUsernames.delete(token);
    return false;
  }
  return true;
}

app.post('/api/auth/signup', (req: Request, res: Response) => {
  if (process.env.ALLOW_SIGNUP !== 'true') {
    return res.status(403).json({ error: 'Account signup is disabled.' });
  }
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-32 characters using letters, numbers, dots, underscores, or hyphens.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const users = readUsers();
  if (users.some((user) => user.username.toLowerCase() === username.toLowerCase())) {
    return res.status(409).json({ error: 'That username is already registered.' });
  }
  const salt = randomBytes(16).toString('hex');
  users.push({ username, salt, passwordHash: hashPassword(password, salt) });
  saveUsers(users);

  const token = randomBytes(32).toString('hex');
  authSessions.set(token, Date.now() + SESSION_TTL_MS);
  authSessionUsernames.set(token, username);
  res.cookie('vtustudy_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
  return res.json({ authenticated: true, username });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const envUsername = process.env.APP_USERNAME;
  const envPassword = process.env.APP_PASSWORD;
  const suppliedUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const suppliedPassword = typeof req.body?.password === 'string' ? req.body.password : '';

  const envMatch = !!envUsername && !!envPassword && safeEqual(suppliedUsername, envUsername) && safeEqual(suppliedPassword, envPassword);
  const localUser = readUsers().find((user) => user.username.toLowerCase() === suppliedUsername.toLowerCase());
  const localMatch = !!localUser && verifyPassword(suppliedPassword, localUser);
  if (!envMatch && !localMatch) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }

  const token = randomBytes(32).toString('hex');
  authSessions.set(token, Date.now() + SESSION_TTL_MS);
  authSessionUsernames.set(token, localUser?.username || envUsername || suppliedUsername);
  res.cookie('vtustudy_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
  return res.json({ authenticated: true, username: localUser?.username || envUsername || suppliedUsername });
});

app.get('/api/auth/session', (req: Request, res: Response) => {
  const token = sessionToken(req);
  const sessionUsername = token ? authSessionUsernames.get(token) : undefined;
  return res.json({ authenticated: hasSession(req), ...(sessionUsername ? { username: sessionUsername } : {}) });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const token = sessionToken(req);
  if (token) {
    authSessions.delete(token);
    authSessionUsernames.delete(token);
  }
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
