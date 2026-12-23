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
const OTP_SECRET = process.env.OTP_SECRET || crypto.randomBytes(32).toString('hex');
const challenges = new Map();
const requestsByIp = new Map();

app.disable('x-powered-by');
app.use(express.json({ limit: '8kb' }));

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function digestOtp(registrationNumber, channel, code) {
  return crypto.createHmac('sha256', OTP_SECRET)
    .update(`${registrationNumber}:${channel}:${code}`)
    .digest('hex');
}

function createCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function createSessionToken(registrationNumber) {
  const payload = Buffer.from(JSON.stringify({
    registrationNumber,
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

function requireStudent(req, res, next) {
  const session = readSession(req);
  if (!session) return res.redirect('/login.html');
  req.student = session;
  next();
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
  const transporter = getMailTransporter();
  await transporter.sendMail({
    from: process.env.EMAIL,
    to: email,
    subject: 'Your Student Election Council sign-in code',
    text: `Your sign-in code is ${code}. It expires in 5 minutes. If you did not request it, ignore this email.`,
  });
}

async function sendSmsOtp(phone, code) {
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM_NUMBER) {
    throw new Error('SMS delivery is not configured. Set the Twilio account and sender variables.');
  }

  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_ACCOUNT_SID)}/Messages.json`;
  const body = new URLSearchParams({
    To: phone,
    From: TWILIO_FROM_NUMBER,
    Body: `Your Student Election Council sign-in code is ${code}. It expires in 5 minutes.`,
  });
  const authorization = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64');
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authorization}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new Error(`SMS provider rejected the message (${details.code || response.status}).`);
  }
}

app.post('/api/otp/request', async (req, res) => {
  const registrationNumber = String(req.body.registrationNumber || '').trim().toUpperCase();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();

  if (!/^[A-Z0-9-]{5,24}$/.test(registrationNumber)) {
    return res.status(400).json({ error: 'Enter a valid registration number.' });
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a phone number in international format, for example +15551234567.' });
  }

  const now = Date.now();
  const requestHistory = (requestsByIp.get(req.ip) || []).filter((sentAt) => now - sentAt < REQUEST_WINDOW_MS);
  if (requestHistory.length >= REQUEST_MAX_PER_IP) {
    return res.status(429).json({ error: 'Too many code requests. Please try again later.' });
  }
  requestHistory.push(now);
  requestsByIp.set(req.ip, requestHistory);

  const prior = challenges.get(registrationNumber);
  if (prior && Date.now() - prior.createdAt < OTP_RESEND_MS) {
    return res.status(429).json({ error: 'Please wait one minute before requesting another code.' });
  }

  const emailCode = createCode();
  const phoneCode = createCode();
  try {
    await Promise.all([
      sendEmailOtp(email, emailCode),
      sendSmsOtp(phone, phoneCode),
    ]);
  } catch (error) {
    console.error('OTP delivery failed:', error.message);
    return res.status(503).json({ error: 'Could not deliver both codes. Check the email and SMS provider settings and try again.' });
  }

  challenges.set(registrationNumber, {
    emailHash: digestOtp(registrationNumber, 'email', emailCode),
    phoneHash: digestOtp(registrationNumber, 'phone', phoneCode),
    createdAt: Date.now(),
    expiresAt: Date.now() + OTP_TTL_MS,
    attempts: 0,
  });
  return res.json({ message: 'Codes sent to your email and phone. They expire in 5 minutes.' });
});

app.post('/api/otp/verify', (req, res) => {
  const registrationNumber = String(req.body.registrationNumber || '').trim().toUpperCase();
  const emailCode = String(req.body.emailCode || '').trim();
  const phoneCode = String(req.body.phoneCode || '').trim();
  const challenge = challenges.get(registrationNumber);

  if (!challenge || challenge.expiresAt <= Date.now()) {
    challenges.delete(registrationNumber);
    return res.status(400).json({ error: 'Your codes expired. Request new codes and try again.' });
  }
  if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
    challenges.delete(registrationNumber);
    return res.status(429).json({ error: 'Too many incorrect attempts. Request new codes.' });
  }
  challenge.attempts += 1;

  const emailValid = /^\d{6}$/.test(emailCode)
    && constantTimeEqual(challenge.emailHash, digestOtp(registrationNumber, 'email', emailCode));
  const phoneValid = /^\d{6}$/.test(phoneCode)
    && constantTimeEqual(challenge.phoneHash, digestOtp(registrationNumber, 'phone', phoneCode));
  if (!emailValid || !phoneValid) {
    return res.status(400).json({ error: 'One or both codes are incorrect.' });
  }

  challenges.delete(registrationNumber);
  const sessionToken = createSessionToken(registrationNumber);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `student_session=${encodeURIComponent(sessionToken)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}${secure}`);
  return res.json({ registrationNumber, expiresIn: SESSION_TTL_SECONDS });
});

app.get('/api/auth/session', (req, res) => {
  const session = readSession(req);
  if (!session) return res.status(401).json({ authenticated: false });
  return res.json({ authenticated: true, registrationNumber: session.registrationNumber });
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'student_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  return res.status(204).end();
});

app.get('/healthz', (req, res) => {
  res.json({ status: 'ok' });
});

app.get('/election', requireStudent, (req, res) => {
  res.sendFile(path.join(__dirname, 'protected', 'election.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.listen(PORT, () => {
  console.log(`Student election platform listening on port ${PORT}`);
});
