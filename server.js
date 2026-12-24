const crypto = require('node:crypto');
const express = require('express');
const path = require('node:path');
require('dotenv').config();

const app = express();
const PORT = Number(process.env.PORT || 5000);

const SESSION_TTL_SECONDS = 8 * 60 * 60;

const CANDIDATES = [
  'A Vivek',
  'B Harshit',
  'C Priya',
  'D Nithin'
];

const PUBLIC_ADMIN_IDS = new Set(['anyname']);

const OTP_SECRET =
  process.env.OTP_SECRET ||
  crypto.randomBytes(32).toString('hex');

const supabaseUrl = String(
  process.env.SUPABASE_URL || ''
).replace(/\/$/, '');

const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY;

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

// ================================
// SESSION MANAGEMENT
// ================================

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));

  return (
    a.length === b.length &&
    crypto.timingSafeEqual(a, b)
  );
}

function createSessionToken(claims) {
  const payload = Buffer.from(
    JSON.stringify({
      ...claims,
      expiresAt:
        Date.now() + SESSION_TTL_SECONDS * 1000,
    })
  ).toString('base64url');

  const signature = crypto
    .createHmac('sha256', OTP_SECRET)
    .update(payload)
    .digest('base64url');

  return `${payload}.${signature}`;
}

function readSession(req) {
  const cookie = req.headers.cookie || '';

  const match = cookie.match(
    /(?:^|;\s*)student_session=([^;]+)/
  );

  if (!match) return null;

  try {
    const [payload, signature] =
      decodeURIComponent(match[1]).split('.');

    if (!payload || !signature) return null;

    const expected = crypto
      .createHmac('sha256', OTP_SECRET)
      .update(payload)
      .digest('base64url');

    if (!constantTimeEqual(signature, expected)) {
      return null;
    }

    const session = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    );

    return session.expiresAt > Date.now()
      ? session
      : null;

  } catch {
    return null;
  }
}

function setSessionCookie(
  res,
  token,
  maxAge = SESSION_TTL_SECONDS
) {
  const secure =
    process.env.NODE_ENV === 'production'
      ? '; Secure'
      : '';

  res.setHeader(
    'Set-Cookie',
    `student_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`
  );
}

// ================================
// AUTHENTICATION MIDDLEWARE
// ================================

function requireStudent(req, res, next) {
  const session = readSession(req);

  if (
    !session ||
    session.role !== 'student' ||
    !session.registrationNumber
  ) {
    return res.status(401).json({
      error: 'Please sign in with your registration number.',
    });
  }

  req.student = session;
  next();
}

function requireAdmin(req, res, next) {
  const session = readSession(req);

  if (
    !session ||
    session.role !== 'admin' ||
    !PUBLIC_ADMIN_IDS.has(session.adminId) ||
    !validInstitution(
      session.institutionType,
      session.institutionName
    )
  ) {
    return res.status(401).json({
      error: 'Admin sign-in is required.',
    });
  }

  req.admin = session;
  next();
}

// ================================
// SUPABASE DATABASE
// ================================

async function ensureDatabase() {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      'Database is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to Render.'
    );
  }
}

async function supabaseRequest(resource, options = {}) {
  await ensureDatabase();

  const headers = {
    apikey: supabaseKey,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (!supabaseKey.startsWith('sb_secret_')) {
    headers.Authorization = `Bearer ${supabaseKey}`;
  }

  const response = await fetch(
    `${supabaseUrl}/rest/v1/${resource}`,
    {
      ...options,
      headers,
    }
  );

  const bodyText = await response.text();

  let body;

  try {
    body = bodyText ? JSON.parse(bodyText) : null;
  } catch {
    body = bodyText;
  }

  if (!response.ok) {
    const error = new Error(
      `Supabase request failed (${response.status}).`
    );

    error.status = response.status;
    error.code = body?.code;

    error.providerCode =
      response.headers.get('sb-error-code');

    error.providerMessage =
      typeof body?.message === 'string'
        ? body.message.slice(0, 240)
        : undefined;

    throw error;
  }

  return body;
}

async function databaseRoute(res, action) {
  try {
    await ensureDatabase();
    return await action();

  } catch (error) {
    console.error(
      'Election database request failed:',
      JSON.stringify({
        message: error.message,
        code: error.code,
        providerCode: error.providerCode,
        providerMessage: error.providerMessage,
      })
    );

    return res.status(503).json({
      error:
        'Election records are unavailable. Check the database setup and try again.',
    });
  }
}

// ================================
// VALIDATION FUNCTIONS
// ================================

function normalizeRegistrationNumber(value) {
  return String(value || '')
    .trim()
    .toUpperCase();
}

function validInstitution(type, name) {
  return (
    ['College', 'University'].includes(type) &&
    typeof name === 'string' &&
    name.trim().length >= 2 &&
    name.trim().length <= 120
  );
}

function sameInstitutionName(left, right) {
  return (
    String(left || '')
      .trim()
      .normalize('NFKC')
      .toLocaleLowerCase('en') ===
    String(right || '')
      .trim()
      .normalize('NFKC')
      .toLocaleLowerCase('en')
  );
}

function institutionFilter(admin) {
  return (
    `&institution_type=eq.${encodeURIComponent(admin.institutionType)}` +
    `&institution_name=eq.${encodeURIComponent(admin.institutionName)}`
  );
}

// ================================
// GET INSTITUTIONS
// ================================

app.get('/api/institutions', async (req, res) =>
  databaseRoute(res, async () => {

    const institutions = await supabaseRequest(
      'rpc/get_active_institutions',
      {
        method: 'POST',
        body: '{}',
      }
    );

    return res.json({ institutions });
  })
);

// ================================
// STUDENT LOGIN
// REGISTRATION NUMBER ONLY
// ================================

app.post('/api/auth/login', async (req, res) =>
  databaseRoute(res, async () => {

    const registrationNumber =
      normalizeRegistrationNumber(
        req.body.registrationNumber
      );

    const institutionType = String(
      req.body.institutionType || ''
    ).trim();

    const institutionName = String(
      req.body.institutionName || ''
    ).trim();

    if (!/^[A-Z0-9-]{5,24}$/.test(registrationNumber)) {
      return res.status(400).json({
        error: 'Enter a valid registration number.',
      });
    }

    if (!validInstitution(institutionType, institutionName)) {
      return res.status(400).json({
        error: 'Choose your college or university.',
      });
    }

    const roster = await supabaseRequest(
      `election_students?select=active,voted_at,institution_type,institution_name&registration_number=eq.${encodeURIComponent(registrationNumber)}&limit=1`
    );

    const student = roster[0];

    // Reject unregistered or inactive students

    if (
      !student ||
      !student.active ||
      student.institution_type !== institutionType ||
      !sameInstitutionName(
        student.institution_name,
        institutionName
      )
    ) {
      return res.status(403).json({
        error:
          'Registration number is not on the active roster for this institution.',
      });
    }

    // Reject students who have already voted

    if (student.voted_at) {
      return res.status(409).json({
        error: 'You have already voted.',
      });
    }

    // Create student login session

    setSessionCookie(
      res,
      createSessionToken({
        role: 'student',
        registrationNumber,
      })
    );

    return res.json({
      registrationNumber,
      expiresIn: SESSION_TTL_SECONDS,
    });
  })
);

// ================================
// STUDENT SESSION
// ================================

app.get('/api/auth/session', (req, res) => {
  const session = readSession(req);

  if (!session || session.role !== 'student') {
    return res.status(401).json({
      authenticated: false,
    });
  }

  return res.json({
    authenticated: true,
    registrationNumber: session.registrationNumber,
  });
});

// ================================
// STUDENT LOGOUT
// ================================

app.post('/api/auth/logout', (req, res) => {
  setSessionCookie(res, '', 0);
  return res.status(204).end();
});

// ================================
// BALLOT STATUS
// ================================

app.get(
  '/api/ballot/status',
  requireStudent,
  async (req, res) =>
    databaseRoute(res, async () => {

      const result = await supabaseRequest(
        `election_students?select=institution_type,institution_name,voted_at,active&registration_number=eq.${encodeURIComponent(req.student.registrationNumber)}&limit=1`
      );

      const student = result[0];

      if (!student || !student.active) {
        return res.status(403).json({
          error:
            'This student is not active on the election roster.',
        });
      }

      return res.json({
        fullName: req.student.registrationNumber,
        institutionType: student.institution_type,
        institutionName: student.institution_name,
        votedAt: student.voted_at,
        active: student.active,
        candidates: CANDIDATES,
      });
    })
);

// ================================
// CAST VOTE
// ================================

app.post(
  '/api/ballot/vote',
  requireStudent,
  async (req, res) =>
    databaseRoute(res, async () => {

      const candidate = String(
        req.body.candidate || ''
      );

      if (!CANDIDATES.includes(candidate)) {
        return res.status(400).json({
          error: 'Choose a valid candidate.',
        });
      }

      const result = await supabaseRequest(
        'rpc/cast_election_ballot',
        {
          method: 'POST',
          body: JSON.stringify({
            p_registration_number:
              req.student.registrationNumber,
            p_candidate: candidate,
          }),
        }
      );

      if (result !== true) {
        return res.status(409).json({
          error:
            'A ballot has already been recorded or this roster entry is inactive.',
        });
      }

      return res.json({
        message: 'Your vote was recorded. Thank you.',
      });
    })
);

// ================================
// ADMIN LOGIN
// ================================

app.post('/api/admin/login', (req, res) => {

  const username = String(
    req.body.username || ''
  ).trim();

  const institutionType = String(
    req.body.institutionType || ''
  ).trim();

  const institutionName = String(
    req.body.institutionName || ''
  ).trim();

  if (!validInstitution(institutionType, institutionName)) {
    return res.status(400).json({
      error:
        'Choose your college or university and enter its name.',
    });
  }

  if (!PUBLIC_ADMIN_IDS.has(username)) {
    return res.status(401).json({
      error: 'That admin ID is not listed in the README.',
    });
  }

  const admin = {
    role: 'admin',
    adminId: username,
    institutionType,
    institutionName: institutionName.trim(),
  };

  setSessionCookie(
    res,
    createSessionToken(admin)
  );

  return res.json({
    authenticated: true,
    admin,
  });
});

// ================================
// ADMIN SESSION
// ================================

app.get('/api/admin/session', (req, res) => {

  const session = readSession(req);

  const authenticated = Boolean(
    session &&
    session.role === 'admin' &&
    PUBLIC_ADMIN_IDS.has(session.adminId) &&
    validInstitution(
      session.institutionType,
      session.institutionName
    )
  );

  return res.json({
    authenticated,
    admin: authenticated
      ? {
          adminId: session.adminId,
          institutionType: session.institutionType,
          institutionName: session.institutionName,
        }
      : null,
  });
});

// ================================
// ADMIN LOGOUT
// ================================

app.post('/api/admin/logout', (req, res) => {
  setSessionCookie(res, '', 0);
  return res.status(204).end();
});

// ================================
// GET REGISTERED STUDENTS
// ================================

app.get(
  '/api/admin/students',
  requireAdmin,
  async (req, res) =>
    databaseRoute(res, async () => {

      const students = await supabaseRequest(
        `election_students?select=registration_number,institution_type,institution_name,active,voted_at,created_at&order=registration_number${institutionFilter(req.admin)}`
      );

      return res.json({
        students: students.map((student) => ({
          registrationNumber:
            student.registration_number,
          institutionType:
            student.institution_type,
          institutionName:
            student.institution_name,
          active: student.active,
          votedAt: student.voted_at,
          createdAt: student.created_at,
        })),
      });
    })
);

// ================================
// ADD STUDENT
// REGISTRATION NUMBER ONLY
// ================================

app.post(
  '/api/admin/students',
  requireAdmin,
  async (req, res) =>
    databaseRoute(res, async () => {

      const registrationNumber =
        normalizeRegistrationNumber(
          req.body.registrationNumber
        );

      const institutionType =
        req.admin.institutionType;

      const institutionName =
        req.admin.institutionName.trim();

      if (!/^[A-Z0-9-]{5,24}$/.test(registrationNumber)) {
        return res.status(400).json({
          error: 'Enter a valid registration number.',
        });
      }

      if (!validInstitution(institutionType, institutionName)) {
        return res.status(400).json({
          error:
            'Choose College or University and enter its name.',
        });
      }

      try {
        await supabaseRequest(
          'election_students',
          {
            method: 'POST',

            headers: {
              Prefer: 'return=minimal',
            },

            body: JSON.stringify({
              registration_number: registrationNumber,
              institution_type: institutionType,
              institution_name: institutionName,
            }),
          }
        );

      } catch (error) {

        // Prevent duplicate registration numbers

        if (
          error.status === 409 ||
          error.code === '23505'
        ) {
          return res.status(409).json({
            error:
              'That registration number is already on the roster.',
          });
        }

        throw error;
      }

      return res.status(201).json({
        message: 'Student added to the official roster.',
      });
    })
);

// ================================
// ENABLE OR DISABLE STUDENT
// ================================

app.patch(
  '/api/admin/students/:registrationNumber',
  requireAdmin,
  async (req, res) =>
    databaseRoute(res, async () => {

      const registrationNumber =
        normalizeRegistrationNumber(
          req.params.registrationNumber
        );

      const active = req.body.active;

      if (typeof active !== 'boolean') {
        return res.status(400).json({
          error:
            'Choose whether to enable or disable the roster entry.',
        });
      }

      const result = await supabaseRequest(
        `election_students?registration_number=eq.${encodeURIComponent(registrationNumber)}${institutionFilter(req.admin)}`,
        {
          method: 'PATCH',

          headers: {
            Prefer: 'return=representation',
          },

          body: JSON.stringify({ active }),
        }
      );

      if (!result.length) {
        return res.status(404).json({
          error: 'Roster entry not found.',
        });
      }

      return res.json({
        message: active
          ? 'Roster entry enabled.'
          : 'Roster entry disabled. Its vote audit remains preserved.',
      });
    })
);

// ================================
// ELECTION RESULTS
// ================================

app.get(
  '/api/admin/results',
  requireAdmin,
  async (req, res) =>
    databaseRoute(res, async () => {

      const results = await supabaseRequest(
        'rpc/get_election_results',
        {
          method: 'POST',
          body: '{}',
        }
      );

      return res.json({
        results: results.filter(
          (item) =>
            item.institutionType ===
              req.admin.institutionType &&
            sameInstitutionName(
              item.institutionName,
              req.admin.institutionName
            )
        ),
      });
    })
);

// ================================
// HEALTH CHECK
// ================================

app.get('/healthz', async (req, res) => {

  return res.json({
    status: 'ok',
    databaseConfigured: Boolean(
      supabaseUrl && supabaseKey
    ),
  });
});

// ================================
// PROTECTED ELECTION PAGE
// ================================

app.get('/election', (req, res) => {

  const session = readSession(req);

  if (!session || session.role !== 'student') {
    return res.redirect('/login.html');
  }

  res.sendFile(
    path.join(
      __dirname,
      'protected',
      'election.html'
    )
  );
});

// ================================
// STATIC FRONTEND
// ================================

app.use(
  express.static(
    path.join(__dirname, 'public')
  )
);

app.get('/', (req, res) => {

  res.sendFile(
    path.join(
      __dirname,
      'public',
      'login.html'
    )
  );
});

// ================================
// START SERVER
// ================================

app.listen(PORT, () => {

  console.log(
    `Student election platform listening on port ${PORT}`
  );

  if (!supabaseUrl || !supabaseKey) {
    console.warn(
      'Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before accepting voters.'
    );
  }
});
