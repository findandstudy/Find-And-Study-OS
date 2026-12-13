import { ApiError, useGetOverviewStats } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";

// Financial results must not be used as placeholders across accounts, seasons or grants.
export const financialQueryOptions = {
  placeholderData: undefined,
  gcTime: 0,
  staleTime: 0,
  retry: false,
  refetchOnWindowFocus: true,
} as const;

export function useDashboardOverview(season: string, user?: { id: number; role: string } | null) {
  const query = useGetOverviewStats({ season }, {
    query: {
      ...financialQueryOptions,
      queryKey: ["/api/stats/overview", { season }, user?.id, user?.role],
      enabled: !!user,
    },
  });
  return {
    stats: query.isSuccess && query.isFetchedAfterMount ? query.data : undefined,
    isLoading: query.isLoading,
    error: query.error,
    retry: query.refetch,
  };
}

export function DashboardQueryError({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useI18n();
  const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
  return (
    <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
      {denied ? t("catalogPage.permissionDenied") : t("common.error")}
      {retry && <Button variant="outline" size="sm" onClick={() => retry()}>{t("common.retry")}</Button>}
    </div>
  );
}
