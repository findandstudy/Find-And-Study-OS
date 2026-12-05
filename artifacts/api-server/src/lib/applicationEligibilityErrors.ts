import type { Response } from "express";
import { ApplicationEligibilityError, applicationEligibilityProblems as problems } from "@workspace/portal-runner/admission/applicationEligibilityErrors";
export { ApplicationEligibilityError } from "@workspace/portal-runner/admission/applicationEligibilityErrors";
/** Only explicitly allowlisted domain messages reach clients. PostgreSQL,
 * provider, raw Error.code and operational logs retain existing redaction.
 */
export function respondApplicationEligibilityProblem(res: Response, error: unknown): boolean {
    if (!(error instanceof ApplicationEligibilityError))
        return false;
    const problem = problems[error.code];
    if (!problem)
        return false;
    res.status(problem.status).json({ code: error.code, error: problem.message });
    return true;
}
