export const applicationEligibilityProblems = {
    ALTERNATIVES_ACCESS_DENIED: { status: 403, message: "You cannot access this alternative offer." },
    ALTERNATIVE_OFFER_LIMIT: { status: 409, message: "The alternative search requires a narrower reviewed scope." },
    ALTERNATIVE_OFFER_EMPTY: { status: 409, message: "No currently supported alternatives are ready to publish." },
    ALTERNATIVE_PREVIEW_EXPIRED: { status: 409, message: "Refresh the alternative preview before publishing." },
    ALTERNATIVE_CONTEXT_CHANGED: { status: 409, message: "The applicant or catalogue changed. Review a fresh preview." },
    ALTERNATIVE_OFFER_NOT_AVAILABLE: { status: 404, message: "Alternative offer unavailable." },
    ALTERNATIVE_DECISION_INVALID: { status: 422, message: "Choose an available option from this offer." },
    EMBED_PROGRAM_OUTSIDE_SCOPE: { status: 422, message: "Choose a program available in this widget." },
    EMBED_SCOPE_CHANGED: { status: 409, message: "The widget configuration changed. Reload before applying." },
    QUOTA_FULL: { status: 422, message: "Program quota is full. Please select another program." },
    PROGRAM_CURRENCY_REQUIRED: { status: 422, message: "Program currency must be configured before creating financial records." },
    PROGRAM_SERVICE_FEE_INVALID: { status: 422, message: "Program service fee is outside the supported monetary precision." },
    NATIONALITY_REQUIRED: { status: 422, message: "Select the student's nationality before applying." },
    NATIONALITY_NOT_ACCEPTED: { status: 422, message: "The institution's current verified policy does not accept this nationality." },
    ELIGIBILITY_CATALOG_REVIEW_REQUIRED: { status: 409, message: "The eligibility catalogue requires review." },
    ELIGIBILITY_STUDENT_UNAVAILABLE: { status: 404, message: "Student unavailable." },
    ELIGIBILITY_PROGRAM_UNAVAILABLE: { status: 422, message: "Program unavailable." },
    ELIGIBILITY_ASSESSMENT_INVALID: { status: 409, message: "Eligibility assessment requires review." },
    ELIGIBILITY_REVIEW_STAGE_UNAVAILABLE: { status: 409, message: "Admission review stage configuration requires review." },
} as const;
export class ApplicationEligibilityError extends Error {
    readonly status: number;
    constructor(readonly code: keyof typeof applicationEligibilityProblems) {
        super(applicationEligibilityProblems[code].message);
        this.status = applicationEligibilityProblems[code].status;
    }
}
