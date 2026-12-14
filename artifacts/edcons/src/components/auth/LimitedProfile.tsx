import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { ShieldCheck } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { performLogout } from "@/lib/logout";
import { Button } from "@/components/ui/button";

type Self = { accessMode?: string; firstName: string; lastName: string; email: string; phone?: string; nationality?: string };

export default function LimitedProfile({ denied }: { denied: boolean }) {
  const { lang, t } = useI18n();
  const tr = lang === "tr";
  const { data, isLoading, isError } = useQuery({
    queryKey: ["limited-student-profile"],
    queryFn: async ({ signal }) => {
      const row = await customFetch<Self>("/api/students/me", { signal, cache: "no-store" });
      if (row.accessMode !== "self_read_only") throw new Error("Session changed");
      return row;
    },
    enabled: !denied, retry: false, gcTime: 0, placeholderData: undefined,
  });
  const fields = data && !denied && !isError ? [
    [t("common.name"), [data.firstName, data.lastName].filter(Boolean).join(" ")],
    [t("common.email"), data.email],
    [t("common.phone"), data.phone],
    [t("common.nationality"), data.nationality],
  ] : [];
  return (
    <main className="grid min-h-dvh place-items-center bg-muted/40 p-4">
      <section className="w-full max-w-lg space-y-5 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="flex items-center gap-2 font-semibold text-primary">
          <ShieldCheck aria-hidden className="size-5" /> Find &amp; Study
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-semibold">{denied
            ? (tr ? "Erişim onayı bekleniyor" : "Access pending approval")
            : (tr ? "Öğrenci profilim" : "My student profile")}</h1>
          <p className="text-sm leading-relaxed text-muted-foreground" role="status">
            {denied ? (tr ? "Erişiminiz için yöneticinizle görüşün." : "Contact your administrator to review your access.")
              : isError ? t("common.error") : isLoading ? t("common.loading")
              : tr ? "Onay süresince yalnızca kendi bilgilerinizi görüntüleyebilirsiniz."
              : "While approval is pending, you can view only your own details."}
          </p>
        </div>
        {fields.length > 0 && <dl className="divide-y rounded-xl border px-4">
          {fields.map(([label, value]) => <div key={label} className="py-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="break-words text-sm font-medium" dir="auto">{value || "—"}</dd>
          </div>)}
        </dl>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => void performLogout()}>{t("common.signOut")}</Button>
          <Button onClick={() => window.location.reload()}>{t("common.retry")}</Button>
        </div>
      </section>
    </main>
  );
}
