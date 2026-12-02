/** Queued, blocked or ambiguous attempts cannot advance delivery counters. */
export async function recordContractInvitationAcceptance(send: () => Promise<boolean>, markAccepted: () => Promise<void>): Promise<boolean> {
  if (await send() !== true) return false;
  await markAccepted();
  return true;
}
