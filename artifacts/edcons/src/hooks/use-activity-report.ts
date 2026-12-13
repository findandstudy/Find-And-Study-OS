import { useGetActivitySummary, useGetKommoSummary } from "@workspace/api-client-react";
import type { ActivityRange } from "@workspace/i18n";
import { useAuth } from "@/hooks/use-auth";

// Both summaries describe the same user and the same half-open business interval.
export function useActivityReport(range: ActivityRange, from: Date, to: Date, staffId?: number) {
  const { user } = useAuth();
  const bounds = { from: from.toISOString(), to: to.toISOString(), staffId };
  const options = (path: string) => ({ query: {
    queryKey: [path, bounds, range, user?.id, user?.role],
    enabled: !!user, refetchOnWindowFocus: true, placeholderData: undefined, retry: false, gcTime: 0, staleTime: 0,
  } });
  const activityQ = useGetActivitySummary({ range, ...bounds }, options("/api/v1/activity/summary"));
  const kommoQ = useGetKommoSummary(bounds, options("/api/stats/kommo-summary"));
  const act = activityQ.isSuccess ? activityQ.data : undefined;
  const kom = kommoQ.isSuccess ? kommoQ.data : undefined;
  const loadingAct = activityQ.isPending;
  const loadingKom = kommoQ.isPending;
  const incomplete = (activityQ.isSuccess && ![act?.leadsViewed, act?.studentsViewed, act?.applicationsViewed,
    act?.messagesViewed, act?.activeDurationSeconds, act?.idleDurationSeconds].every(Number.isFinite))
    || (kommoQ.isSuccess && ![kom?.avgReplyTime, kom?.medianReplyTime, kom?.activeLeads, kom?.wonLeads,
      kom?.lostLeads, kom?.incomingMessages, kom?.outgoingMessages].every(Number.isFinite));
  const loadError = activityQ.error || kommoQ.error || incomplete;
  const retry = () => Promise.all([activityQ.refetch(), kommoQ.refetch()]);
  return { act, kom, loadingAct, loadingKom, loadError, retry };
}
