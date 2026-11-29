import { useState } from "react";
import type { VisaDestination } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { VisaField } from "./VisaEditors";
import { VisaCountrySelect, useVisaCountryNames } from "./VisaCountrySelect";
export function VisaDestinationEditor({
  initial,
  busy,
  onSave,
}: {
  initial?: VisaDestination;
  busy: boolean;
  onSave: (data: VisaDestination) => void;
}) {
  const { t } = useI18n(),
    name = useVisaCountryNames(),
    [entry, setEntry] = useState<VisaDestination>(
      initial ?? { country: "", name: "", notes: "", paused: false },
    );
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(entry);
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t("visaAdmin.coverageHint")}
      </p>
      <VisaCountrySelect
        label={t("visaPreparation.destination")}
        value={entry.country}
        disabled={Boolean(initial)}
        onChange={(country) =>
          setEntry({ ...entry, country, name: name(country) })
        }
      />
      <VisaField label={t("common.name")}>
        {(id) => (
          <Input
            id={id}
            required
            value={entry.name}
            onChange={(e) => setEntry({ ...entry, name: e.target.value })}
          />
        )}
      </VisaField>
      <VisaField label={t("common.notes")}>
        {(id) => (
          <Textarea
            id={id}
            value={entry.notes}
            maxLength={2000}
            onChange={(e) => setEntry({ ...entry, notes: e.target.value })}
          />
        )}
      </VisaField>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={entry.paused}
          onChange={(e) => setEntry({ ...entry, paused: e.target.checked })}
        />
        {t("visaAdmin.pause")}
      </label>
      <DialogFooter>
        <Button disabled={busy || !entry.country} type="submit">
          {t(busy ? "common.saving" : "common.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
