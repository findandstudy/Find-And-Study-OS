/** Finance form defaults are projections; they never reassign a CRM record. */
export function effectiveCommissionStaff(
  commissionStaff: number | null | undefined,
  applicationStaff: number | null | undefined,
  studentStaff: number | null | undefined,
) {
  return commissionStaff ?? applicationStaff ?? studentStaff ?? null;
}

/** A missing payee cannot acquire a new commission through a stale form rate. */
export function withoutUnassignedAgentCommission<T extends Record<string, any>>(body: T): T {
  if (body.agentId != null) return body;
  if (Number(body.agentPaid || 0) > 0 || Number(body.subAgentPaid || 0) > 0) {
    throw new Error("Historical agent payments exist. Reconcile the payment recipient before removing the agent.");
  }
  return {
    ...body, agentId: null, agentCommissionRate: 0, agentCommissionAmount: 0,
    subAgentId: null, subAgentCommissionRate: 0, subAgentCommissionAmount: 0,
  };
}
