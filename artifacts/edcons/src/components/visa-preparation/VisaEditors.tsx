import { useId, useState, type ReactNode } from "react";
import { VisaCountrySelect } from "./VisaCountrySelect";
import { Trash2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { SYSTEM_LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DialogFooter } from "@/components/ui/dialog";
import { visaSourceCoversRoute, VISA_REPORT_TOPICS, visaRequirementTopic } from "@workspace/api-zod";
import type {
  VisaInstructions,
  VisaRequirement,
  VisaRoute,
  VisaSourceContent,
  VisaStep,
} from "@workspace/api-zod";

export function VisaField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children(id)}
    </div>
  );
}

export function VisaSelect({
  value,
  onChange,
  label,
  options,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <VisaField label={label}>
      {(id) => (
        <select
          id={id}
          className="h-9 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-ring"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </VisaField>
  );
}

function VisaText({
  label,
  value,
  update,
  type = "text",
  multiline = false,
  locked = false,
}: {
  label: string;
  value: string;
  update: (value: string) => void;
  type?: string;
  multiline?: boolean;
  locked?: boolean;
}) {
  return (
    <VisaField label={label}>
      {(id) =>
        multiline ? (
          <Textarea
            id={id}
            rows={3}
            value={value}
            onChange={(event) => update(event.target.value)}
          />
        ) : (
          <Input
            id={id}
            type={type}
            value={value}
            readOnly={locked}
            onChange={(event) => update(event.target.value)}
          />
        )
      }
    </VisaField>
  );
}

function SaveDraft({ busy }: { busy: boolean }) {
  const { t } = useI18n();
  return (
    <DialogFooter>
      <Button type="submit" disabled={busy}>
        {busy ? t("common.saving") : t("visaPreparation.saveDraft")}
      </Button>
    </DialogFooter>
  );
}

const withUpdate = <T,>(items: T[], index: number, patch: Partial<T>) =>
  items.map((item, i) => (i === index ? { ...item, ...patch } : item));

export function VisaRouteEditor({
  initial,
  existing,
  sources,
  busy,
  onSave,
  section = "all",
  destinationLocked = false,
}: {
  section?: "all" | "requirements" | "steps";
  destinationLocked?: boolean;
  initial: VisaRoute;
  existing: boolean;
  sources: VisaSourceContent[];
  busy: boolean;
  onSave: (data: VisaRoute) => void;
}) {
  const { t } = useI18n();
  const [route, setRoute] = useState(initial);
  const update = (value: Partial<VisaRoute>) =>
    setRoute((previous) => ({ ...previous, ...value }));
  const sourceOptions = [
    { value: "", label: t("common.select") },
    ...sources
      .filter((source) => visaSourceCoversRoute(source, route.code))
      .map((source) => ({
        value: source.code,
        label: source.code + " · " + source.institution,
      })),
  ];
  const changeRequirement = (index: number, patch: Partial<VisaRequirement>) =>
    update({ requirements: withUpdate(route.requirements, index, patch) });
  const changeStep = (index: number, patch: Partial<VisaStep>) =>
    update({ steps: withUpdate(route.steps, index, patch) });
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(route);
      }}
    >
      {section === "all" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <VisaText
            label={t("visaPreparation.routeCode")}
            value={route.code}
            locked={existing}
            update={(code) => update({ code: code.toUpperCase() })}
          />
          <VisaText
            label={t("common.name")}
            value={route.name}
            update={(name) => update({ name })}
          />
          <VisaCountrySelect
            label={t("common.nationality")}
            value={route.nationality}
            onChange={(nationality) => update({ nationality })}
          />
          <VisaCountrySelect
            label={t("visaPreparation.residence")}
            value={route.residence}
            onChange={(residence) => update({ residence })}
          />
          <VisaCountrySelect
            label={t("visaPreparation.applicationCountry")}
            value={route.applicationCountry}
            onChange={(applicationCountry) => update({ applicationCountry })}
          />
          <VisaCountrySelect
            label={t("visaPreparation.destination")}
            value={route.destination}
            disabled={destinationLocked}
            onChange={(destination) => update({ destination })}
          />
          <VisaText
            label={t("visaPreparation.visaType")}
            value={route.visaType}
            update={(visaType) => update({ visaType })}
          />
          <VisaText
            label={t("visaPreparation.region")}
            value={route.consularRegion}
            update={(consularRegion) => update({ consularRegion })}
          />
          <VisaText
            label={t("visaPreparation.reviewOn")}
            value={route.reviewOn}
            type="date"
            update={(reviewOn) => update({ reviewOn })}
          />
        </div>
      ) : (
        <p className="rounded-lg bg-muted/40 p-3 text-sm">
          {route.name} · {route.code}
        </p>
      )}
      {section !== "steps" && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">{t("dashboard.documents")}</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                update({
                  requirements: [
                    ...route.requirements,
                    {
                      code: "TEST-",
                      name: "",
                      requirement: "required",
                      condition: "",
                      sourceCode: "",
                    },
                  ],
                })
              }
            >
              {t("common.add")}
            </Button>
          </div>
          {route.requirements.map((item, index) => (
            <div
              key={index}
              className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2"
            >
              <VisaText
                label={t("visaPreparation.documentCode")}
                value={item.code}
                update={(code) =>
                  changeRequirement(index, { code: code.toUpperCase() })
                }
              />
              <VisaText
                label={t("common.name")}
                value={item.name}
                update={(name) => changeRequirement(index, { name })}
              />
              <VisaSelect
                label={t("visaWorkflow.reportTopic")}
                value={visaRequirementTopic(item)}
                onChange={(topic) => changeRequirement(index, { topic: topic as VisaRequirement["topic"] })}
                options={VISA_REPORT_TOPICS.map(value => ({ value, label: t("visaWorkflow." + value) }))}
              />
              <VisaSelect
                label={t("common.type")}
                value={item.requirement}
                onChange={(value) =>
                  changeRequirement(index, {
                    requirement: value as VisaRequirement["requirement"],
                    ...(value === "conditional" ? {} : { condition: "" }),
                  })
                }
                options={[
                  { value: "required", label: t("common.required") },
                  { value: "optional", label: t("common.optional") },
                  {
                    value: "conditional",
                    label: t("visaPreparation.conditional"),
                  },
                ]}
              />
              <VisaSelect
                label={t("common.source")}
                value={item.sourceCode}
                onChange={(sourceCode) =>
                  changeRequirement(index, { sourceCode })
                }
                options={sourceOptions}
              />
              {item.requirement === "conditional" && (
                <VisaText
                  label={t("visaPreparation.condition")}
                  value={item.condition}
                  update={(condition) =>
                    changeRequirement(index, { condition })
                  }
                />
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="justify-self-end self-end"
                onClick={() =>
                  update({
                    requirements: route.requirements.filter(
                      (_, i) => index !== i,
                    ),
                  })
                }
              >
                <Trash2 className="size-4" />
                {t("common.remove")}
              </Button>
            </div>
          ))}
        </section>
      )}
      {section !== "requirements" && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">{t("visaPreparation.steps")}</h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                update({
                  steps: [
                    ...route.steps,
                    {
                      name: "",
                      description: "",
                      position:
                        Math.max(
                          0,
                          ...route.steps.map((step) => step.position),
                        ) + 1,
                      sourceCode: "",
                    },
                  ],
                })
              }
            >
              {t("common.add")}
            </Button>
          </div>
          {route.steps.map((item, index) => (
            <div
              key={index}
              className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2"
            >
              <VisaText
                label={t("visaPreparation.position")}
                value={String(item.position)}
                type="number"
                update={(position) =>
                  changeStep(index, { position: Number(position) })
                }
              />
              <VisaText
                label={t("common.name")}
                value={item.name}
                update={(name) => changeStep(index, { name })}
              />
              <VisaText
                label={t("common.description")}
                value={item.description}
                update={(description) => changeStep(index, { description })}
                multiline
              />
              <VisaSelect
                label={t("common.source")}
                value={item.sourceCode}
                onChange={(sourceCode) => changeStep(index, { sourceCode })}
                options={sourceOptions}
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="justify-self-end sm:col-start-2"
                onClick={() =>
                  update({
                    steps: route.steps.filter((_, i) => index !== i),
                  })
                }
              >
                <Trash2 className="size-4" />
                {t("common.remove")}
              </Button>
            </div>
          ))}
        </section>
      )}
      <SaveDraft busy={busy} />
    </form>
  );
}

export function VisaSourceEditor({
  initial,
  existing,
  routes,
  busy,
  onSave,
}: {
  initial: VisaSourceContent;
  existing: boolean;
  routes: VisaRoute[];
  busy: boolean;
  onSave: (data: VisaSourceContent, pdf: File | null) => void;
}) {
  const { t } = useI18n();
  const [source, setSource] = useState(initial);
  const [pdf, setPdf] = useState<File | null>(null);
  const [routeSearch, setRouteSearch] = useState("");
  const update = (value: Partial<VisaSourceContent>) =>
    setSource((previous) => ({ ...previous, ...value }));
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(source, pdf);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <VisaText
          label={t("visaPreparation.sourceCode")}
          value={source.code}
          locked={existing}
          update={(code) => update({ code: code.toUpperCase() })}
        />
        <VisaSelect
          label={t("visaPreparation.routeCode")}
          value={source.routeCode}
          onChange={(routeCode) => update({ routeCode })}
          options={[
            { value: "", label: t("common.select") },
            ...routes
              .filter((route) => !existing || route.code === source.routeCode)
              .map((route) => ({ value: route.code, label: route.code })),
          ]}
        />
        <VisaText
          label={t("visaPreparation.institution")}
          value={source.institution}
          update={(institution) => update({ institution })}
        />
        <VisaText
          label={t("visaPreparation.officialUrl")}
          value={source.url}
          type="url"
          update={(url) => update({ url })}
        />
        <VisaSelect
          label={t("visaAdmin.authorityType")}
          value={source.authorityType ?? ""}
          onChange={(value) =>
            update({
              authorityType: value
                ? (value as VisaSourceContent["authorityType"])
                : undefined,
            })
          }
          options={[
            { value: "", label: t("common.select") },
            ...["government", "consulate", "authorized_provider"].map(
              (value) => ({ value, label: t("visaAdmin." + value) }),
            ),
          ]}
        />
        {source.authorityType === "authorized_provider" && (
          <VisaText
            label={t("visaAdmin.authorization")}
            value={source.authorizationUrl ?? ""}
            type="url"
            update={(authorizationUrl) =>
              update({ authorizationUrl: authorizationUrl || undefined })
            }
          />
        )}
        <VisaText
          label={t("visaPreparation.checkedOn")}
          value={source.checkedOn}
          type="date"
          update={(checkedOn) => update({ checkedOn })}
        />
        <VisaText
          label={t("visaPreparation.validThrough")}
          value={source.validThrough}
          type="date"
          update={(validThrough) => update({ validThrough })}
        />
      </div>
      <fieldset className="space-y-2 rounded-lg border p-3">
        <legend className="px-1 text-sm font-medium">
          {t("visaAdmin.sharedRoutes")}
        </legend>
        <Input
          aria-label={t("common.search")}
          placeholder={t("common.search")}
          value={routeSearch}
          onChange={(event) => setRouteSearch(event.target.value)}
        />
        <div className="grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2">
          {routes
            .filter(
              (route) =>
                route.code !== source.routeCode &&
                (route.name + " " + route.code)
                  .toLocaleLowerCase()
                  .includes(routeSearch.toLocaleLowerCase()),
            )
            .map((route) => (
              <label
                key={route.code}
                className="flex min-w-0 items-start gap-2 text-sm"
              >
                <input
                  type="checkbox"
                  checked={
                    source.additionalRouteCodes?.includes(route.code) ?? false
                  }
                  onChange={(event) => {
                    const codes = new Set(source.additionalRouteCodes ?? []);
                    if (event.target.checked) codes.add(route.code);
                    else codes.delete(route.code);
                    update({ additionalRouteCodes: [...codes].sort() });
                  }}
                />
                <span className="break-words">
                  {route.name} · {route.code}
                </span>
              </label>
            ))}
        </div>
      </fieldset>
      <VisaText
        label={t("visaPreparation.sourceText")}
        value={source.text}
        update={(text) => update({ text })}
        multiline
      />
      <VisaField label="PDF">
        {(id) => (
          <Input
            id={id}
            type="file"
            accept="application/pdf,.pdf"
            onChange={(event) => setPdf(event.target.files?.[0] ?? null)}
          />
        )}
      </VisaField>
      {source.pdf && (
        <p className="text-sm text-muted-foreground">{source.pdf.name}</p>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={source.conflict}
          onChange={(event) => update({ conflict: event.target.checked })}
        />
        {t("visaPreparation.sourceConflict")}
      </label>
      <SaveDraft busy={busy} />
    </form>
  );
}

export function VisaInstructionsEditor({
  initial,
  busy,
  onSave,
}: {
  initial: VisaInstructions;
  busy: boolean;
  onSave: (data: VisaInstructions) => void;
}) {
  const { t } = useI18n();
  const [instructions, setInstructions] = useState(initial);
  const update = (patch: Partial<VisaInstructions>) =>
    setInstructions((value) => ({ ...value, ...patch }));
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(instructions);
      }}
    >
      <VisaSelect
        label={t("nav.language")}
        value={instructions.language}
        onChange={(language) => update({ language })}
        options={SUPPORTED_LANGUAGES.map((value) => ({
          value,
          label: SYSTEM_LANGUAGE_LABELS[value] ?? value,
        }))}
      />
      <VisaText
        label={t("visaPreparation.tone")}
        value={instructions.tone}
        update={(tone) => update({ tone })}
      />
      <VisaSelect
        label={t("visaPreparation.format")}
        value={instructions.format}
        onChange={(format) =>
          update({ format: format as VisaInstructions["format"] })
        }
        options={[
          { value: "checklist", label: t("visaPreparation.checklist") },
          { value: "report", label: t("visaPreparation.report") },
        ]}
      />
      <VisaText
        label={t("visaPreparation.directions")}
        value={instructions.directions}
        update={(directions) => update({ directions })}
        multiline
      />
      <SaveDraft busy={busy} />
    </form>
  );
}
