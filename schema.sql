CREATE TABLE IF NOT EXISTS public.election_students (
  registration_number TEXT PRIMARY KEY
    CHECK (registration_number ~ '^[A-Z0-9-]{5,24}$'),

  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('College', 'University')),

  institution_name TEXT NOT NULL
    CHECK (char_length(trim(institution_name)) BETWEEN 2 AND 120),

  active BOOLEAN NOT NULL DEFAULT TRUE,

  voted_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Update the existing database without deleting records

ALTER TABLE public.election_students
  ALTER COLUMN registration_number SET NOT NULL;

-- Make old name and email columns optional if they exist

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'election_students'
      AND column_name = 'full_name'
  ) THEN
    ALTER TABLE public.election_students
      ALTER COLUMN full_name DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'election_students'
      AND column_name = 'email'
  ) THEN
    ALTER TABLE public.election_students
      ALTER COLUMN email DROP NOT NULL;
  END IF;
END;
$$;

-- Anonymous ballot storage

CREATE TABLE IF NOT EXISTS public.election_ballots (
  ballot_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

  candidate TEXT NOT NULL,

  institution_type TEXT NOT NULL
    CHECK (institution_type IN ('College', 'University')),

  institution_name TEXT NOT NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Database indexes

CREATE INDEX IF NOT EXISTS election_students_institution_idx
  ON public.election_students (
    institution_type,
    institution_name
  );

CREATE INDEX IF NOT EXISTS election_ballots_institution_idx
  ON public.election_ballots (
    institution_type,
    institution_name
  );

-- Database security

ALTER TABLE public.election_students
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.election_ballots
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.election_students
  FROM anon, authenticated;

REVOKE ALL ON TABLE public.election_ballots
  FROM anon, authenticated;

GRANT USAGE ON SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE
  ON public.election_students
  TO service_role;

GRANT SELECT, INSERT
  ON public.election_ballots
  TO service_role;

GRANT USAGE, SELECT
  ON ALL SEQUENCES IN SCHEMA public
  TO service_role;

-- Get active colleges and universities

CREATE OR REPLACE FUNCTION public.get_active_institutions()
RETURNS TABLE (
  "institutionType" TEXT,
  "institutionName" TEXT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT
    institution_type,
    institution_name
  FROM election_students
  WHERE active = TRUE
  ORDER BY institution_type, institution_name;
$$;

-- Record a vote and prevent duplicate voting

CREATE OR REPLACE FUNCTION public.cast_election_ballot(
  p_registration_number TEXT,
  p_candidate TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  student election_students%ROWTYPE;

BEGIN

  -- Validate candidate

  IF p_candidate IS NULL OR p_candidate NOT IN (
    'A Vivek',
    'B Harshit',
    'C Priya',
    'D Nithin'
  ) THEN
    RAISE EXCEPTION 'Invalid candidate';
  END IF;

  -- Only active students who have not voted can proceed

  UPDATE election_students
  SET voted_at = NOW()
  WHERE registration_number =
    UPPER(TRIM(p_registration_number))
    AND active = TRUE
    AND voted_at IS NULL
  RETURNING * INTO student;

  -- Reject duplicate votes or invalid registration numbers

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- Store anonymous ballot

  INSERT INTO election_ballots (
    candidate,
    institution_type,
    institution_name
  )
  VALUES (
    p_candidate,
    student.institution_type,
    student.institution_name
  );

  RETURN TRUE;

END;
$$;

-- Get election results

CREATE OR REPLACE FUNCTION public.get_election_results()
RETURNS TABLE (
  "institutionType" TEXT,
  "institutionName" TEXT,
  candidate TEXT,
  votes BIGINT
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    institution_type,
    institution_name,
    election_ballots.candidate,
    COUNT(*)
  FROM election_ballots
  GROUP BY
    institution_type,
    institution_name,
    election_ballots.candidate
  ORDER BY
    institution_type,
    institution_name,
    election_ballots.candidate;
$$;

-- Restrict database function access

REVOKE ALL ON FUNCTION
  public.get_active_institutions()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.cast_election_ballot(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.get_election_results()
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.get_active_institutions()
  TO service_role;

GRANT EXECUTE ON FUNCTION
  public.cast_election_ballot(TEXT, TEXT)
  TO service_role;

GRANT EXECUTE ON FUNCTION
  public.get_election_results()
  TO service_role;

NOTIFY pgrst, 'reload schema';
