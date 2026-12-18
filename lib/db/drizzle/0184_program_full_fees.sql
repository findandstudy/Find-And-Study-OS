ALTER TABLE programs
  ADD COLUMN full_program_tuition_fee real CHECK (full_program_tuition_fee >= 0 AND full_program_tuition_fee < 'Infinity'::real),
  ADD COLUMN full_program_discounted_fee real CHECK (full_program_discounted_fee >= 0 AND full_program_discounted_fee < 'Infinity'::real),
  ADD COLUMN full_program_language_fee real CHECK (full_program_language_fee >= 0 AND full_program_language_fee < 'Infinity'::real),
  ADD COLUMN full_program_application_fee real CHECK (full_program_application_fee >= 0 AND full_program_application_fee < 'Infinity'::real),
  ADD COLUMN full_program_enrollment_fee real CHECK (full_program_enrollment_fee >= 0 AND full_program_enrollment_fee < 'Infinity'::real),
  ADD COLUMN full_program_adaptation_fee real CHECK (full_program_adaptation_fee >= 0 AND full_program_adaptation_fee < 'Infinity'::real),
  ADD COLUMN full_program_advanced_fee real CHECK (full_program_advanced_fee >= 0 AND full_program_advanced_fee < 'Infinity'::real),
  ADD COLUMN full_program_service_fee real CHECK (full_program_service_fee >= 0 AND full_program_service_fee < 'Infinity'::real);
