-- ============================================================================
-- Enterprise Attendance Platform - Migration 026
-- Plan requests: additional-information round-trip.
--
-- Adds the tenant's response to an admin "more information required" request, so
-- the request can move MORE_INFO -> INFO_SUBMITTED and back to admin review. The
-- status column (VARCHAR) already accommodates the new UNDER_REVIEW /
-- INFO_SUBMITTED values, so only these columns are added. Additive.
-- ============================================================================

ALTER TABLE plan_requests
  ADD COLUMN info_response VARCHAR(1000) NULL AFTER decision_comment,
  ADD COLUMN info_responded_at DATETIME(6) NULL AFTER info_response;
