# Student Election Council

GitHub project: [vedavyas058/serverelectioncouncil](https://github.com/vedavyas058/serverelectioncouncil)

Live app: [serverelectioncouncil.vercel.app](https://serverelectioncouncil.vercel.app)  
Render backend: [student-election-council-vu.onrender.com](https://student-election-council-vu.onrender.com)

## Student app features

- Email and SMS OTP sign-in with a resend countdown and clear delivery errors.
- Searchable candidate profiles and a searchable ballot with a choice confirmation step.
- Responsive navy, teal, and mint styling, keyboard focus states, and reduced-motion support.
- Candidate tally chart and CSV export for the existing browser-based demo results.
- Server-checked sign-in cookie for the election page and a working logout that clears it.

## Run locally

Requires Node.js 20 or newer. Install dependencies and copy `.env.example` to `.env`:

```sh
npm install
cp .env.example .env
npm start
```

Open `http://localhost:5000/login.html`. Students request one code by email and a separate code by SMS, then enter both to receive an eight-hour, HTTP-only sign-in cookie.

## Configure email and SMS

For Gmail, enable two-step verification and create an app password for the sender account. Put the sender address in `EMAIL` and the app password in `EMAIL_PASSWORD`. Do not use the normal Gmail account password.

For SMS, create a Twilio account, use an approved sender number, and set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER`. Student phone numbers must be in international E.164 format, such as `+15551234567`. Twilio trial accounts may only send to verified destination numbers.

Set a long random `OTP_SECRET` before deployment. Keep `.env` private and configure the same variables in the hosting provider's secret settings. Gmail and SMS delivery are unavailable until their credentials are set.

## OTP behavior

- Codes are generated on the server with a cryptographically secure random generator, expire after five minutes, and are stored as keyed hashes.
- Both email and SMS codes must be correct. Codes are limited to five verification attempts, resend requests to the same registration number are limited to once per minute, and each IP address can request at most five sets in ten minutes.
- The OTP request accepts a registration number plus email and phone supplied by the student. This prototype does not have an authoritative student directory, so it proves control of the supplied email and phone but does not prove that those contacts belong to the registration number. Before a real election, connect the request to a school-maintained roster and only send to the contacts on that roster.
- Existing vote totals and one-vote-per-student checks are stored in browser local storage. OTP protects entry to the election page, but vote recording and results are not server-side or tamper-resistant. Do not use this prototype for a binding election without moving voting, eligibility, and admin results to a properly secured backend.

## Configuration reference

See `.env.example` for the required variable names. Never commit `.env`, provider credentials, or real student contact data.

## Deploy to Render and Vercel

The Render Blueprint in `render.yaml` runs the Express app, provides a health check, and creates a private random `OTP_SECRET`. Add the Gmail and Twilio values under the service's environment settings before students use the OTP form. The service is live at `https://student-election-council-vu.onrender.com`.

The Vercel project serves the pages from `public/`. Its `/api/*` and `/election` rewrites point to `https://student-election-council-vu.onrender.com`, matching the Render Blueprint service name. The live app is `https://serverelectioncouncil.vercel.app`. If Render assigns a different service URL, update both destinations in `vercel.json` before deploying Vercel. Import this same repository in Vercel with the repository root selected; the Vercel configuration sets the static output directory.
