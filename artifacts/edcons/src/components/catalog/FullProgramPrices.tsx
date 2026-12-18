import { fullProgramFeeRows, type FullProgramFees } from "@/lib/programFullFees";
import { useI18n } from "@/hooks/use-i18n";

export function FullProgramPrices({ program, compact = false }: {
  program: FullProgramFees & { currency?: string | null };
  compact?: boolean;
}) {
  const { lang } = useI18n();
  const rows = fullProgramFeeRows(program, lang);
  const discount = rows.find(row => row.key === "fullProgramDiscountedFee");
  const tuition = rows.find(row => row.key === "fullProgramTuitionFee");
  const visible = compact ? [discount ?? tuition].filter(row => row != null) : rows;
  if (!visible.length) return null;
  const format = (amount: number) => {
    const number = amount.toLocaleString(lang);
    return program.currency ? number + " " + program.currency : number;
  };
  return (
    <dl className={compact ? "mt-2 text-xs" : "grid grid-cols-1 gap-x-4 gap-y-2 rounded-lg border p-3 text-sm sm:grid-cols-2"}>
      {visible.map(row => (
        <div key={row.key} className="flex flex-wrap items-baseline justify-between gap-x-2">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="font-semibold"><bdi>{format(row.amount)}</bdi></dd>
        </div>
      ))}
    </dl>
  );
}
