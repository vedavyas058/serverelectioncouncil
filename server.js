const crypto = require('node:crypto');
const express = require('express');
const nodemailer = require('nodemailer');
const path = require('node:path');
require('dotenv').config();

const app = express();
const PORT = Number(process.env.PORT || 5000);
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const REQUEST_WINDOW_MS = 10 * 60 * 1000;
const REQUEST_MAX_PER_IP = 5;
const CANDIDATES = ['A Vivek', 'B Harshit', 'C Priya', 'D Nithin'];
const OTP_SECRET = process.env.OTP_SECRET || crypto.randomBytes(32).toString('hex');
const challenges = new Map();
const requestsByIp = new Map();
const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function digestOtp(registrationNumber, code) {
  return crypto.createHmac('sha256', OTP_SECRET)
    .update(`${registrationNumber}:email:${code}`)
    .digest('hex');
}

function createCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function createSessionToken(claims) {
  const payload = Buffer.from(JSON.stringify({
    ...claims,
    expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', OTP_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function readSession(req) {
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)student_session=([^;]+)/);
  if (!match) return null;
  try {
    const [payload, signature] = decodeURIComponent(match[1]).split('.');
    if (!payload || !signature) return null;
    const expected = crypto.createHmac('sha256', OTP_SECRET).update(payload).digest('base64url');
    if (!constantTimeEqual(signature, expected)) return null;
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

function setSessionCookie(res, token, maxAge = SESSION_TTL_SECONDS) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `student_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);
}

function requireStudent(req, res, next) {
  const session = readSession(req);
  if (!session || session.role !== 'student' || !session.registrationNumber) {
    return res.status(401).json({ error: 'Please sign in with your student email.' });
  }
  req.student = session;
  next();
}

function requireAdmin(req, res, next) {
  const session = readSession(req);
  if (!session || session.role !== 'admin' || !session.adminId || !validInstitution(session.institutionType, session.institutionName)) {
    return res.status(401).json({ error: 'Admin sign-in is required.' });
  }
  req.admin = session;
  next();
}

async function ensureDatabase() {
  if (!supabaseUrl || !supabaseKey) throw new Error('Database is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to Render.');
}

async function supabaseRequest(resource, options = {}) {
  await ensureDatabase();
  const headers = {
    apikey: supabaseKey,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  // New Supabase secret API keys are opaque API keys, not JWT bearer tokens.
  if (!supabaseKey.startsWith('sb_secret_')) {
    headers.Authorization = `Bearer ${supabaseKey}`;
  }
  const response = await fetch(`${supabaseUrl}/rest/v1/${resource}`, {
    ...options,
    headers,
  });
  const bodyText = await response.text();
  let body;
  try { body = bodyText ? JSON.parse(bodyText) : null; } catch { body = bodyText; }
  if (!response.ok) {
    const error = new Error(`Supabase request failed (${response.status}).`);
    error.status = response.status;
    error.code = body?.code;
    error.providerCode = response.headers.get('sb-error-code');
    error.providerMessage = typeof body?.message === 'string' ? body.message.slice(0, 240) : undefined;
    throw error;
  }
  return body;
}

async function databaseRoute(res, action) {
  try {
    await ensureDatabase();
    return await action();
  } catch (error) {
    console.error('Election database request failed:', JSON.stringify({
      message: error.message,
      code: error.code,
      providerCode: error.providerCode,
      providerMessage: error.providerMessage,
    }));
    return res.status(503).json({ error: 'Election records are unavailable. Check the database setup and try again.' });
  }
}

function getMailTransporter() {
  if (!process.env.EMAIL || !process.env.EMAIL_PASSWORD) {
    throw new Error('Email delivery is not configured. Set EMAIL and EMAIL_PASSWORD.');
  }
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.EMAIL, pass: process.env.EMAIL_PASSWORD },
  });
}

async function sendEmailOtp(email, code) {
  await getMailTransporter().sendMail({
    from: process.env.EMAIL,
    to: email,
    subject: 'Your Student Election Council sign-in code',
    text: `Your sign-in code is ${code}. It expires in 5 minutes. If you did not request it, ignore this email.`,
  });
}

function normalizeRegistrationNumber(value) {
  return String(value || '').trim().toUpperCase();
}

function validInstitution(type, name) {
  return ['College', 'University'].includes(type) && typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= 120;
}

function sameInstitutionName(left, right) {
  return String(left || '').trim().normalize('NFKC').toLocaleLowerCase('en')
    === String(right || '').trim().normalize('NFKC').toLocaleLowerCase('en');
}

function getAdminAccounts() {
  try {
    const accounts = JSON.parse(process.env.ADMIN_ACCOUNTS || '[]');
    if (!Array.isArray(accounts)) return [];
    return accounts.filter((account) => account && typeof account.id === 'string' && account.id.trim()
      && typeof account.password === 'string' && account.password
      && validInstitution(account.institutionType, account.institutionName));
  } catch {
    return [];
  }
}

function institutionFilter(admin) {
  return `&institution_type=eq.${encodeURIComponent(admin.institutionType)}&institution_name=eq.${encodeURIComponent(admin.institutionName)}`;
}

app.get('/api/institutions', async (req, res) => databaseRoute(res, async () => {
  const institutions = await supabaseRequest('rpc/get_active_institutions', { method: 'POST', body: '{}' });
  return res.json({ institutions });
}));

app.post('/api/otp/request', async (req, res) => databaseRoute(res, async () => {
  const registrationNumber = normalizeRegistrationNumber(req.body.registrationNumber);
  const suppliedEmail = String(req.body.email || '').trim().toLowerCase();
  const institutionType = String(req.body.institutionType || '');
  const institutionName = String(req.body.institutionName || '').trim();
  if (!/^[A-Z0-9-]{5,24}$/.test(registrationNumber)) {
    return res.status(400).json({ error: 'Enter a valid registration number.' });
  }
  if (suppliedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suppliedEmail)) {
    return res.status(400).json({ error: 'Enter a valid student email.' });
  }
  if (!validInstitution(institutionType, institutionName)) {
    return res.status(400).json({ error: 'Choose your college or university.' });
  }

  const now = Date.now();
  const requestHistory = (requestsByIp.get(req.ip) || []).filter((sentAt) => now - sentAt < REQUEST_WINDOW_MS);
  if (requestHistory.length >= REQUEST_MAX_PER_IP) {
    return res.status(429).json({ error: 'Too many code requests. Please try again later.' });
  }
  const prior = challenges.get(registrationNumber);
  if (prior && Date.now() - prior.createdAt < OTP_RESEND_MS) {
    return res.status(429).json({ error: 'Please wait one minute before requesting another code.' });
  }

  const roster = await supabaseRequest(`election_students?select=email,active,voted_at,institution_type,institution_name&registration_number=eq.${encodeURIComponent(registrationNumber)}&limit=1`);
  const student = roster[0];
  if (!student || !student.active || student.email.toLowerCase() !== suppliedEmail
    || student.institution_type !== institutionType || !sameInstitutionName(student.institution_name, institutionName)) {
    return res.status(403).json({ error: 'We could not match that registration number to an active student in the selected college or university. Contact your election admin.' });
  }
  if (student.voted_at) return res.status(409).json({ error: 'A ballot has already been recorded for this student.' });

  requestHistory.push(now);
  requestsByIp.set(req.ip, requestHistory);
  const emailCode = createCode();
  try {
    await sendEmailOtp(student.email, emailCode);
  } catch (error) {
    console.error('Email OTP delivery failed:', error.message);
    return res.status(503).json({ error: 'Could not deliver the email code. Check the email sender settings and try again.' });
  }
  challenges.set(registrationNumber, {
    emailHash: digestOtp(registrationNumber, emailCode),
    createdAt: Date.now(),
    expiresAt: Date.now() + OTP_TTL_MS,
    attempts: 0,
  });
  return res.json({ message: 'A sign-in code was sent to the email address on the student roster. It expires in 5 minutes.' });
}));

app.post('/api/otp/verify', async (req, res) => databaseRoute(res, async () => {
  const registrationNumber = normalizeRegistrationNumber(req.body.registrationNumber);
  const emailCode = String(req.body.emailCode || '').trim();
  const challenge = challenges.get(registrationNumber);
  if (!challenge || challenge.expiresAt <= Date.now()) {
    challenges.delete(registrationNumber);
    return res.status(400).json({ error: 'Your code expired. Request a new code and try again.' });
  }
  if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
    challenges.delete(registrationNumber);
    return res.status(429).json({ error: 'Too many incorrect attempts. Request a new code.' });
  }
  challenge.attempts += 1;
  const emailValid = /^\d{6}$/.test(emailCode)
    && constantTimeEqual(challenge.emailHash, digestOtp(registrationNumber, emailCode));
  if (!emailValid) return res.status(400).json({ error: 'That code is incorrect.' });

  const currentStudent = await supabaseRequest(`election_students?select=registration_number&registration_number=eq.${encodeURIComponent(registrationNumber)}&active=eq.true&voted_at=is.null&limit=1`);
  if (!currentStudent.length) {
    challenges.delete(registrationNumber);
    return res.status(403).json({ error: 'This roster entry is inactive or already voted. Contact your election admin.' });
  }
  challenges.delete(registrationNumber);
  setSessionCookie(res, createSessionToken({ role: 'student', registrationNumber }));
  return res.json({ registrationNumber, expiresIn: SESSION_TTL_SECONDS });
}));

app.get('/api/auth/session', (req, res) => {
  const session = readSession(req);
  if (!session || session.role !== 'student') return res.status(401).json({ authenticated: false });
  return res.json({ authenticated: true, registrationNumber: session.registrationNumber });
});

app.post('/api/auth/logout', (req, res) => {
  setSessionCookie(res, '', 0);
  return res.status(204).end();
});

app.get('/api/ballot/status', requireStudent, async (req, res) => databaseRoute(res, async () => {
  const result = await supabaseRequest(`election_students?select=full_name,institution_type,institution_name,voted_at,active&registration_number=eq.${encodeURIComponent(req.student.registrationNumber)}&limit=1`);
  const student = result[0];
  if (!student || !student.active) return res.status(403).json({ error: 'This student is not active on the election roster.' });
  return res.json({ fullName: student.full_name, institutionType: student.institution_type, institutionName: student.institution_name, votedAt: student.voted_at, active: student.active, candidates: CANDIDATES });
}));

app.post('/api/ballot/vote', requireStudent, async (req, res) => databaseRoute(res, async () => {
  const candidate = String(req.body.candidate || '');
  if (!CANDIDATES.includes(candidate)) return res.status(400).json({ error: 'Choose a valid candidate.' });
  try {
    const result = await supabaseRequest('rpc/cast_election_ballot', {
      method: 'POST',
      body: JSON.stringify({ p_registration_number: req.student.registrationNumber, p_candidate: candidate }),
    });
    if (result !== true) {
      return res.status(409).json({ error: 'A ballot has already been recorded or this roster entry is inactive.' });
    }
    return res.json({ message: 'Your vote was recorded. Thank you.' });
  } catch (error) {
    throw error;
  }
}));

app.post('/api/admin/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const institutionType = String(req.body.institutionType || '').trim();
  const institutionName = String(req.body.institutionName || '').trim();
  const password = String(req.body.password || '');
  const accounts = getAdminAccounts();
  if (!accounts.length) return res.status(503).json({ error: 'Set institution-scoped ADMIN_ACCOUNTS in Render before using the admin portal.' });
  if (!validInstitution(institutionType, institutionName)) {
    return res.status(400).json({ error: 'Choose your college or university and enter its name.' });
  }
  const account = accounts.find((item) => constantTimeEqual(username, item.id.trim())
    && item.institutionType === institutionType && sameInstitutionName(item.institutionName, institutionName));
  if (!account || !password || !constantTimeEqual(password, account.password)) {
    return res.status(401).json({ error: 'Admin ID or password is incorrect.' });
  }
  const admin = {
    role: 'admin', adminId: account.id.trim(),
    institutionType: account.institutionType, institutionName: account.institutionName.trim(),
  };
  setSessionCookie(res, createSessionToken(admin));
  return res.json({ authenticated: true, admin });
});

app.get('/api/admin/session', (req, res) => {
  const session = readSession(req);
  const authenticated = Boolean(session && session.role === 'admin' && session.adminId);
  return res.json({ authenticated, admin: authenticated ? {
    adminId: session.adminId, institutionType: session.institutionType, institutionName: session.institutionName,
  } : null });
});

app.post('/api/admin/logout', (req, res) => {
  setSessionCookie(res, '', 0);
  return res.status(204).end();
});

app.get('/api/admin/students', requireAdmin, async (req, res) => databaseRoute(res, async () => {
  const students = await supabaseRequest(`election_students?select=registration_number,full_name,email,institution_type,institution_name,active,voted_at,created_at&order=full_name${institutionFilter(req.admin)}`);
  return res.json({ students: students.map((student) => ({
    registrationNumber: student.registration_number, fullName: student.full_name, email: student.email,
    institutionType: student.institution_type, institutionName: student.institution_name,
    active: student.active, votedAt: student.voted_at, createdAt: student.created_at,
  })) });
}));

app.post('/api/admin/students', requireAdmin, async (req, res) => databaseRoute(res, async () => {
  const fullName = String(req.body.fullName || '').trim();
  const registrationNumber = normalizeRegistrationNumber(req.body.registrationNumber);
  const email = String(req.body.email || '').trim().toLowerCase();
  const institutionType = req.admin.institutionType;
  const institutionName = req.admin.institutionName.trim();
  if (fullName.length < 2 || fullName.length > 120) return res.status(400).json({ error: 'Enter the student’s name from the official roster.' });
  if (!/^[A-Z0-9-]{5,24}$/.test(registrationNumber)) return res.status(400).json({ error: 'Enter a valid registration number.' });
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid student email.' });
  if (!validInstitution(institutionType, institutionName)) return res.status(400).json({ error: 'Choose College or University and enter its name.' });
  try {
    await supabaseRequest('election_students', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        registration_number: registrationNumber, full_name: fullName, email,
        institution_type: institutionType, institution_name: institutionName,
      }),
    });
  } catch (error) {
    if (error.status === 409 || error.code === '23505') return res.status(409).json({ error: 'That registration number or email is already on the roster.' });
    throw error;
  }
  return res.status(201).json({ message: 'Student added to the official roster.' });
}));

app.patch('/api/admin/students/:registrationNumber', requireAdmin, async (req, res) => databaseRoute(res, async () => {
  const registrationNumber = normalizeRegistrationNumber(req.params.registrationNumber);
  const active = req.body.active;
  if (typeof active !== 'boolean') return res.status(400).json({ error: 'Choose whether to enable or disable the roster entry.' });
  const result = await supabaseRequest(`election_students?registration_number=eq.${encodeURIComponent(registrationNumber)}${institutionFilter(req.admin)}`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ active }),
  });
  if (!result.length) return res.status(404).json({ error: 'Roster entry not found.' });
  return res.json({ message: active ? 'Roster entry enabled.' : 'Roster entry disabled. Its vote audit remains preserved.' });
}));

app.get('/api/admin/results', requireAdmin, async (req, res) => databaseRoute(res, async () => {
  const results = await supabaseRequest('rpc/get_election_results', { method: 'POST', body: '{}' });
  return res.json({ results: results.filter((item) => item.institutionType === req.admin.institutionType
    && sameInstitutionName(item.institutionName, req.admin.institutionName)) });
}));

app.get('/healthz', async (req, res) => {
  return res.json({ status: 'ok', databaseConfigured: Boolean(supabaseUrl && supabaseKey) });
});

app.get('/election', (req, res) => {
  const session = readSession(req);
  if (!session || session.role !== 'student') return res.redirect('/login.html');
  res.sendFile(path.join(__dirname, 'protected', 'election.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));

app.listen(PORT, () => {
  console.log(`Student election platform listening on port ${PORT}`);
  if (!supabaseUrl || !supabaseKey) console.warn('Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before accepting voters.');
});
