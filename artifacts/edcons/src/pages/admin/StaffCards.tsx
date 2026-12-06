import { ColumnHeader } from "@/components/ui/column-header";
import { TableRowActions } from "@/components/TableRowActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Table } from "@/components/ui/table";
import { AdminPageDescription, AdminPageHeader, AdminPageTitle } from "@/components/layout/AdminPage";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { customFetch } from "@workspace/api-client-react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Eye, Search, IdCard, MapPin, Loader2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";

type StaffRow = {
  id: number;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  role: string;
  avatarUrl: string | null;
  isActive: boolean;
  locationCountry: string | null;
  locationCity: string | null;
  timezone: string | null;
};

export default function StaffCardsPage() {
  const { t } = useI18n();
  const [rows, setRows] = useState<StaffRow[]>([]);
  const [search, setSearch] = useState("");
  const [roles, setRoles] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const q = search ? `?search=${encodeURIComponent(search)}` : "";
    customFetch<{ data: StaffRow[] }>(`/api/staff-cards${q}`)
      .then((data) => { if (!cancelled) setRows(data.data || []); })
      .catch((err: any) => { if (!cancelled) setError(String(err?.message || err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [search]);

  const visibleRows = rows.filter(row => (!roles.length || roles.includes(row.role)) &&
    (statusFilter === "all" || row.isActive === (statusFilter === "active")));

  return (
    <div className="space-y-6">
      <AdminPageHeader>
        <div className="flex items-center gap-3">
          <IdCard className="h-7 w-7 text-primary" />
          <div>
            <AdminPageTitle>{t("staffCards.title")}</AdminPageTitle>
            <AdminPageDescription>{t("staffCards.subtitle")}</AdminPageDescription>
          </div>
        </div>
      </AdminPageHeader>

      <div className="relative max-w-md">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder={t("staffCards.searchPlaceholder")}
          className="pl-9"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-8 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : error ? (
          <div className="p-8 text-center text-sm text-destructive">{error}</div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">{t("staffCards.empty")}</div>
        ) : (
          <Table>
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wider">
              <tr>
                <th className="p-3">{t("staffCards.col.name")}</th>
                <th className="p-3">{t("staffCards.col.email")}</th>
                <ColumnHeader asTh label={t("staffCards.col.role")} filter={{
                  type: "multi-select", value: roles, onChange: setRoles,
                  options: Array.from(new Set(rows.map(row => row.role))).sort().map(value => ({ value, label: value })),
                }} />
                <th className="p-3">{t("staffCards.col.location")}</th>
                <th className="p-3">{t("staffCards.col.timezone")}</th>
                <ColumnHeader asTh label={t("staffCards.col.status")} filter={{
                  type: "select", value: statusFilter, onChange: setStatusFilter,
                  options: [{ value: "active", label: t("staffCards.active") }, { value: "inactive", label: t("staffCards.inactive") }],
                }} />
                <th className="p-3 text-right">{t("staffCards.col.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 && <tr><td colSpan={7} className="py-12 text-center text-muted-foreground">{t("common.noResults")}</td></tr>}
              {visibleRows.map((r) => (
                <tr key={r.id} className="border-t hover:bg-muted/20">
                  <td className="p-3 font-medium">{[r.firstName, r.lastName].filter(Boolean).join(" ") || "—"}</td>
                  <td className="p-3 text-muted-foreground">{r.email}</td>
                  <td className="p-3"><Badge variant="secondary">{r.role}</Badge></td>
                  <td className="p-3 text-muted-foreground">
                    {r.locationCity || r.locationCountry ? (
                      <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{[r.locationCity, r.locationCountry].filter(Boolean).join(", ")}</span>
                    ) : "—"}
                  </td>
                  <td className="p-3 text-muted-foreground">{r.timezone || "—"}</td>
                  <td className="p-3">
                    <Badge variant={r.isActive ? "default" : "outline"}>
                      {r.isActive ? t("staffCards.active") : t("staffCards.inactive")}
                    </Badge>
                  </td>
                  <td className="p-3 text-right">
                    <TableRowActions recordLabel={[r.firstName, r.lastName].filter(Boolean).join(" ") || r.email || undefined}>
                      <DropdownMenuItem asChild>
                        <Link href={`/admin/staff-cards/${r.id}`}><Eye /> {t("staffCards.openCard")}</Link>
                      </DropdownMenuItem>
                    </TableRowActions>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
