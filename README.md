# Student Election Council

GitHub project: [vedavyas058/serverelectioncouncil](https://github.com/vedavyas058/serverelectioncouncil)

Live app: [serverelectioncouncil.vercel.app](https://serverelectioncouncil.vercel.app)  
Render backend: [student-election-council-vu.onrender.com](https://student-election-council-vu.onrender.com)

## Features

- Student sign-in asks for the student’s roster email and sends one OTP only after the registration number, institution, and email all match the admin-maintained roster. No SMS provider or phone OTP is used because the project has no budget for paid SMS delivery.
- Students choose a college/university category and type the institution name in the sign-in field. Roster institution names appear as suggestions, and the typed name is checked against the official record without case sensitivity.
- Registration numbers and student emails are unique in the server database. OTP requests must match the official roster’s registration number and institution; students cannot choose a replacement email at sign-in.
- The server records ballots and allows one ballot per active registration number across browsers and devices. Candidate choices are stored separately from student records, while admins can see participation status.
- Institution-scoped admin accounts can add and disable roster entries and review participation and results for only their assigned college or university.
- Responsive navy, teal, and mint styling, candidate search, ballot confirmation, and a resend countdown.

## Free services and limitations

The project uses the free Render web service and can use a free Supabase Postgres database. Free hosting services have limits: Render sleeps after inactivity, and Supabase can pause a low-activity free project. Keep this in mind before relying on the site for a scheduled election. A standard Gmail account also has sending limits. There is no SMS OTP because a service that sends to all students is not reliably free.

Supabase Free currently includes a 500 MB database and can pause projects after a week of low activity. Render Free web services sleep after 15 minutes without traffic and can take about a minute to wake. Confirm current limits with the providers before an election:

- [Supabase pricing](https://supabase.com/pricing)
- [Supabase free project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)
- [Render free service limits](https://render.com/docs/free)
- [Gmail sending limits](https://support.google.com/mail/answer/22839)

## Set up the free database

Create a Supabase Free project. In the Supabase dashboard, open **SQL Editor**, paste in `schema.sql`, and run it once. In **Project Settings → API Keys**, copy the project URL and create a server-only **secret API key**. Add them to the Render service as `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Keep the secret key private; the app uses it only from the Render backend.

The app creates:

- `election_students`: official names, registration numbers, roster emails, institution, active status, and whether a ballot was submitted.
- `election_ballots`: candidate and institution totals without a registration number or email.

The roster is the source of truth. Before students can sign in, the election admin must add each eligible student from the official list. This is how the app can reject an unknown name, a registration/email mismatch, or a student trying to switch emails. If an entry is invalid, disable it in the admin portal; the audit record stays in the database.

## Configure email and admin access

For Gmail, enable 2-Step Verification and create an App Password. Use the full sender address for `EMAIL` and the App Password for `EMAIL_PASSWORD`. Do not use your normal Gmail password. Never paste these values into GitHub or chat; set them directly in Render's Environment settings.

Set these Render environment variables:

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Private Supabase secret API key |
| `ADMIN_ACCOUNTS` | Private JSON list of admin IDs, passwords, and their assigned institution |
| `EMAIL` | Full Gmail sender address |
| `EMAIL_PASSWORD` | Google App Password |
| `OTP_SECRET` | Render-generated long random secret |
| `NODE_ENV` | `production` |

The admin opens `/admin.html` and signs in with the admin ID, institution category, college/university name, and password configured in Render. Each account is restricted to its assigned institution for roster changes and results. You can choose any admin ID, such as `anyname`. Store the real password only in Render; the public GitHub repository must not contain a working admin password because anyone could access student records and election controls.

Set `ADMIN_ACCOUNTS` in Render as a JSON array. Add one object per institution administrator:

```json
[
  {
    "id": "anyname",
    "password": "choose-a-long-private-password",
    "institutionType": "College",
    "institutionName": "Example College"
  }
]
```

The ID can be any name, but the admin must enter the institution category and name exactly as configured (capitalization is ignored). Keep each password private. The portal shows roster identity and whether each student voted, but it does not show who they voted for.

## Run locally

Requires Node.js 20 or newer. Install dependencies and copy `.env.example` to `.env`:

```sh
npm install
cp .env.example .env
npm start
```

Open `http://localhost:5000/login.html`. A Postgres database and the environment values above are required for OTP, roster, ballot, and admin features.

## OTP and voting rules

- Email codes are six digits, generated on the server, stored as keyed hashes, and expire after five minutes. There are five attempts per code, a one-minute resend delay, and an IP request limit.
- OTP email goes to the roster email address; the student does not supply an alternate email during sign-in.
- A student must be on the official roster and select the matching institution. Duplicate registration numbers and emails cannot be added. The database enforces one ballot per active registration number.
- Ballots do not store a registration number. Student records store `voted_at` for duplicate prevention and admin participation review.
- Disabling a voter prevents future access and keeps the roster/audit record. It does not erase a ballot already submitted.
- This is a low-budget student project. The free hosting/database plans can sleep or pause, Gmail has sending limits, and free plans do not provide production election guarantees. Do not use it for a legally binding election without independent security review, authoritative roster checks, backup planning, and hosting suited to the election.

## Deploy to Render and Vercel

The Render Blueprint in `render.yaml` runs the Express service, provides a health check, and generates `OTP_SECRET`. Add the Supabase URL and secret API key, admin password, and Gmail values in Render Environment settings. The service is at `https://student-election-council-vu.onrender.com`.

The Vercel project serves pages from `public/`. Its `/api/*` and `/election` rewrites point to the Render backend. The live app is `https://serverelectioncouncil.vercel.app`. If Render assigns a different service URL, update both destinations in `vercel.json` before deploying Vercel.
